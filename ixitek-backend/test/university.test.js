// Ixitek University, end to end through the HTTP API with real (generated)
// videos: content workflow, resumable uploads, transcoding, protected
// playback, validated progress, exams, retakes, versions and certificates.
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { request, db, resetDb, buildApp, createUser, agentFor, jobs } = require("./helpers.js");
const ffmpeg = require("../src/modules/university/media/ffmpeg.js");
const worker = require("../src/modules/university/media/worker.js");
const maintenance = require("../src/modules/university/maintenance.js");
const storage = require("../src/core/storage.js");
const vtt = require("../src/modules/university/media/vtt.js");
const { config } = require("../src/core/config.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "uni-test-"));
const A = "/api/admin/university";
const U = "/api/university";
let server;
let owner;
let content; // content_manager
let support; // support_manager
let staff; // staff: read only
let customer; // no admin access
let S = {}; // shared ids

const ok = (r, status) => (assert.ok(status ? r.status === status : r.status < 300, `${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`), r.body);
const refused = (r, status, pattern) => {
  assert.equal(r.status, status, `${r.req?.path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  if (pattern) assert.match(r.body.error, pattern);
  return r.body;
};

function makeVideo(name, { seconds = 20, size = "320x240", audio = true } = {}) {
  const file = path.join(TMP, name);
  execFileSync(ffmpeg.binary().path, ["-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=15:duration=${seconds}`, ...(audio ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:a", "aac"] : []), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", file], { stdio: "ignore" });
  return file;
}
async function upload(agent, file, body = {}, { skip = [], stopAfter = Infinity } = {}) {
  const buf = fs.readFileSync(file);
  const { upload: u } = ok(await agent.post(`${A}/uploads`).send({ fileName: path.basename(file), bytes: buf.length, fingerprint: `${path.basename(file)}|${buf.length}`, ...body }));
  let sent = 0;
  for (let i = 0; i < u.totalChunks && sent < stopAfter; i++) {
    if (u.received.includes(i) || skip.includes(i)) continue;
    ok(await agent.put(`${A}/uploads/${u.id}/chunks/${i}`).set("Content-Type", "application/octet-stream").send(buf.subarray(i * u.chunkBytes, (i + 1) * u.chunkBytes)));
    sent++;
  }
  return { ...u, sent };
}
async function uploadAndProcess(agent, file, body) {
  const u = await upload(agent, file, body);
  ok(await agent.post(`${A}/uploads/${u.id}/complete`));
  await worker.drain();
  return u;
}
const question = (n, correct = 0) => ({ question: `Test question ${n}?`, options: [`right-${n}`, `wrong-a-${n}`, `wrong-b-${n}`, `wrong-c-${n}`].map((o, i, all) => all[(i + 4 - correct) % 4]), correct, explanation: `Because ${n}.` });
async function addQuestions(lessonId, n) {
  for (let i = 1; i <= n; i++) ok(await content.post(`${A}/exams/${lessonId}/questions`).send(question(i, i % 4)));
}
async function learner(name, mobile, email) {
  const agent = request.agent(server);
  const r = await agent.post(`${U}/register`).send({ name, mobile, email, password: "Learn2026x" });
  ok(r, 201);
  const wrap = (m) => (url) => agent[m](url).set("X-CSRF-Token", r.body.csrfToken);
  return { agent, csrf: r.body.csrfToken, get: (u) => agent.get(u), post: wrap("post"), put: wrap("put"), userId: r.body.user.id };
}
/** Plays a video like the real player: fetch parts, report ranges; the clock is moved in the database. */
async function play(l, lessonId, ranges, { rate = 1, fetchSegments = true, session = null } = {}) {
  const s = session || ok(await l.post(`${U}/lessons/${lessonId}/playback`), 201);
  let last;
  for (const [a, b] of ranges) {
    if (fetchSegments) for (let i = Math.floor(a / 6000); i <= Math.floor((b - 1) / 6000); i++) ok(await l.get(s.src.replace("master.m3u8", `v0/seg_${String(i).padStart(5, "0")}.ts`)));
    await db.query("UPDATE uni_playback_sessions SET last_heartbeat_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL :s SECOND) WHERE id = :id", { s: Math.ceil((b - a) / 1000 / rate), id: s.sessionId });
    last = ok(await l.post(`${U}/playback/${s.sessionId}/heartbeat`).send({ ranges: [[a, b]], positionMs: b, rate }));
  }
  return { ...s, last };
}
/** Answers every question right ("right-N" is always correct) or wrong. */
const answersFor = (questions, wrong = 0) => Object.fromEntries(questions.map((q, i) => [q.id, i < wrong ? q.options.findIndex((o) => !o.startsWith("right-")) : q.options.findIndex((o) => o.startsWith("right-"))]));

before(async () => {
  assert.ok(ffmpeg.binary(), "ffmpeg is required for these tests");
  await fs.promises.rm(path.join(config.storage.localDir, "university"), { recursive: true, force: true });
  await resetDb();
  process.env.EMAIL_PROVIDER = "log";
  server = buildApp().listen(0);
  owner = await agentFor(server, await createUser("owner"));
  content = await agentFor(server, await createUser("content_manager"));
  support = await agentFor(server, await createUser("support_manager"));
  staff = await agentFor(server, await createUser("staff"));
  customer = await agentFor(server, await createUser("customer"));
  S.videoA = makeVideo("lesson-a.mp4", { seconds: 20, size: "1280x720" });
  S.videoB = makeVideo("lesson-b.mp4", { seconds: 13 });
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

test("admin permissions: customers have no access, staff can only read, roles are enforced per action", async () => {
  refused(await request(server).get(`${A}/overview`), 401);
  refused(await customer.get(`${A}/overview`), 403);
  ok(await staff.get(`${A}/overview`));
  refused(await staff.post(`${A}/courses`).send({ title: "X" }), 403);
  refused(await support.post(`${A}/courses`).send({ title: "X" }), 403);
  refused(await content.put(`${A}/settings`).send({ pass_percent: 10 }), 403);
  refused(await content.post(`${A}/retakes/1/decision`).send({ decision: "approved" }), 403);
  refused(await content.post(`${A}/certificates/1/revoke`).send({ reason: "test" }), 403);
  refused(await staff.get(`${A}/reports/students.xlsx`), 403);
  // CSRF protection of the existing admin login applies here too.
  refused(await owner.agent.post(`${A}/courses`).send({ title: "No token" }), 403);
});

test("create a course with modules and lessons, edit and reorder them", async () => {
  refused(await content.post(`${A}/courses`).send({ title: " " }), 422, /course name/);
  S.course = ok(await content.post(`${A}/courses`).send({ title: "Fiber Test Course", summary: "Short summary", description: "Long text", objectives: ["One", "Two"], category: "Networking", difficulty: "beginner", estimatedMinutes: 90 }), 201).id;
  S.m1 = ok(await content.post(`${A}/courses/${S.course}/modules`).send({ title: "Module 1", objectives: "First\nSecond" }), 201).id;
  S.m2 = ok(await content.post(`${A}/courses/${S.course}/modules`).send({ title: "Module 2" }), 201).id;
  S.l1 = ok(await content.post(`${A}/modules/${S.m1}/lessons`).send({ title: "Lesson 1" }), 201).id;
  S.l2 = ok(await content.post(`${A}/modules/${S.m1}/lessons`).send({ title: "Lesson 2" }), 201).id;
  S.l3 = ok(await content.post(`${A}/modules/${S.m2}/lessons`).send({ title: "Lesson 3", completionRule: "video_only" }), 201).id;
  ok(await content.put(`${A}/courses/${S.course}/modules/order`).send({ ids: [S.m2, S.m1] }));
  ok(await content.put(`${A}/modules/${S.m1}/lessons/order`).send({ ids: [S.l2, S.l1] }));
  let c = ok(await content.get(`${A}/courses/${S.course}`)).course;
  assert.deepEqual(c.modules.map((m) => m.id), [S.m2, S.m1]);
  assert.deepEqual(c.modules[1].lessons.map((l) => l.id), [S.l2, S.l1]);
  ok(await content.put(`${A}/courses/${S.course}/modules/order`).send({ ids: [S.m1, S.m2] }));
  ok(await content.put(`${A}/modules/${S.m1}/lessons/order`).send({ ids: [S.l1, S.l2] }));
  refused(await content.put(`${A}/courses/${S.course}/modules/order`).send({ ids: [S.m1, "99999"] }), 409);
  ok(await content.post(`${A}/lessons/${S.l3}/move`).send({ moduleId: S.m1 }));
  ok(await content.post(`${A}/lessons/${S.l3}/move`).send({ moduleId: S.m2 }));
  const upd = ok(await content.put(`${A}/courses/${S.course}`).send({ title: "Fiber Optics Test", description: "Better text" })).course;
  assert.equal(upd.title, "Fiber Optics Test");
  assert.equal(upd.accessType, "free");
  const l = ok(await content.get(`${A}/lessons/${S.l1}`)).lesson;
  assert.equal(l.watchPercent, 90);
  assert.equal(l.exam.passPercent, 80);
  // A prerequisite circle is refused.
  const other = ok(await content.post(`${A}/courses`).send({ title: "Advanced" }), 201).id;
  ok(await content.put(`${A}/courses/${other}`).send({ prerequisites: [S.course] }));
  refused(await content.put(`${A}/courses/${S.course}`).send({ prerequisites: [other] }), 422, /circle/);
  S.advanced = other;
});

test("course artwork is checked by content and private until the course is public", async () => {
  refused(await content.post(`${A}/courses/${S.course}/images/thumb`).attach("file", Buffer.from("<svg onload=alert(1)>"), "x.png"), 422, /JPG, PNG or WebP/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC", "base64");
  S.thumb = ok(await content.post(`${A}/courses/${S.course}/images/thumb`).attach("file", png, "thumb.png"), 201).fileId;
  ok(await staff.get(`${A}/files/${S.thumb}`));
  refused(await request(server).get(`${U}/images/${S.thumb}`), 404);
});

test("video upload: format, size and content are validated", async () => {
  refused(await content.post(`${A}/uploads`).send({ fileName: "notes.pdf", bytes: 5000 }), 422, /not supported/);
  refused(await content.post(`${A}/uploads`).send({ fileName: "big.mp4", bytes: 99 * 1024 ** 3 }), 422, /limit is 2 GB/);
  const fake = path.join(TMP, "fake.mp4");
  fs.writeFileSync(fake, Buffer.alloc(4096, "plain text pretending "));
  const { upload: u } = ok(await content.post(`${A}/uploads`).send({ fileName: "fake.mp4", bytes: 4096, title: "Fake" }));
  refused(await content.put(`${A}/uploads/${u.id}/chunks/0`).set("Content-Type", "application/octet-stream").send(fs.readFileSync(fake)), 422, /not a video/);
  assert.equal(ok(await content.get(`${A}/videos/${u.videoId}`)).video.status, "failed");
  refused(await staff.post(`${A}/uploads`).send({ fileName: "a.mp4", bytes: 5000 }), 403);
  ok(await content.del(`${A}/videos/${u.videoId}`));
});

test("an interrupted upload continues where it stopped; parts can arrive in any order", async () => {
  // Pad with a trailing `free` box, so the file needs several chunks.
  const big = path.join(TMP, "big.mp4");
  const src = fs.readFileSync(S.videoA);
  const pad = Buffer.alloc(11 * 1024 * 1024);
  pad.writeUInt32BE(pad.length, 0);
  pad.write("free", 4, "latin1");
  fs.writeFileSync(big, Buffer.concat([src, pad]));
  const first = await upload(content, big, { title: "Lesson 1 video", lessonId: S.l1, language: "en", description: "About fiber" }, { skip: [1] });
  assert.ok(first.totalChunks >= 3);
  assert.equal(ok(await content.get(`${A}/videos/${first.videoId}`)).video.status, "uploading");
  const missing = refused(await content.post(`${A}/uploads/${first.id}/complete`), 409);
  assert.deepEqual(missing.details.missing, [1]);
  refused(await owner.put(`${A}/uploads/${first.id}/chunks/1`).set("Content-Type", "application/octet-stream").send(Buffer.alloc(10)), 403, /another team member/);
  refused(await content.put(`${A}/uploads/${first.id}/chunks/1`).set("Content-Type", "application/octet-stream").send(Buffer.alloc(10)), 400, /incomplete/);
  const again = await upload(content, big, { lessonId: S.l1 });
  assert.equal(again.id, first.id, "same upload continues");
  assert.equal(again.sent, 1, "only the missing part is sent");
  ok(await content.post(`${A}/uploads/${first.id}/complete`));
  S.v1 = first.videoId;
  let v = ok(await content.get(`${A}/videos/${S.v1}`)).video;
  assert.deepEqual([v.uploadStatus, v.processingStatus, v.publishingStatus, v.status], ["uploaded", "queued", "draft", "processing"]);
  refused(await content.post(`${A}/videos/${S.v1}/publish`).send({}), 409, /not ready/);
  refused(await content.post(`${A}/lessons/${S.l1}/publish`).send({}), 409, /still processing/);
  const stored = storage.driver().pathFor((await db.one("SELECT source_key FROM uni_video_versions WHERE video_id = :v", { v: S.v1 })).source_key);
  assert.ok(fs.readFileSync(stored).equals(fs.readFileSync(big)), "stored file is identical");
  await worker.drain();
  v = ok(await content.get(`${A}/videos/${S.v1}`)).video;
  assert.equal(v.status, "ready");
  assert.deepEqual(v.file.renditions.map((r) => r.height), [360, 720]);
  assert.ok(Math.abs(v.file.durationMs - 20000) < 500, `duration ${v.file.durationMs}`);
  assert.ok(v.file.hasThumb);
  assert.equal(v.lessons[0].id, S.l1);
  assert.equal((await content.get(`${A}/videos/${S.v1}/thumb`)).headers["content-type"], "image/jpeg");
});

test("a damaged file fails with a clear message and can be retried or replaced", async () => {
  const broken = path.join(TMP, "broken.mp4");
  const b = Buffer.alloc(20000, 7);
  b.writeUInt32BE(24, 0);
  b.write("ftypisom", 4, "latin1");
  fs.writeFileSync(broken, b);
  const u = await uploadAndProcess(content, broken, { title: "Broken" });
  let v = ok(await content.get(`${A}/videos/${u.videoId}`)).video;
  assert.equal(v.status, "failed");
  assert.match(v.file.error, /damaged/);
  assert.equal(ok(await content.get(`${A}/overview`)).videos.failed, 1);
  assert.equal(ok(await content.get("/api/admin/attention")).counts.universityVideos, 1);
  ok(await content.post(`${A}/videos/${u.videoId}/retry`));
  await worker.drain();
  assert.equal(ok(await content.get(`${A}/videos/${u.videoId}`)).video.status, "failed");
  await uploadAndProcess(content, S.videoB, { videoId: u.videoId });
  v = ok(await content.get(`${A}/videos/${u.videoId}`)).video;
  assert.equal(v.status, "ready");
  assert.equal(v.versions.length, 2);
  ok(await content.del(`${A}/videos/${u.videoId}/versions/${v.versions[1].id}/files`));
  S.v2 = u.videoId;
});

test("work left by a stopped server is picked up again", async () => {
  const [row] = await db.query("SELECT id FROM uni_video_versions WHERE video_id = :v ORDER BY version_no DESC LIMIT 1", { v: S.v2 });
  await db.query("UPDATE uni_video_versions SET processing_status = 'processing', locked_by = 'gone:1', heartbeat_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 5 MINUTE) WHERE id = :id", { id: row.id });
  assert.equal(await worker.drain(), 1);
  assert.equal(ok(await content.get(`${A}/videos/${S.v2}`)).video.status, "ready");
});

test("a restart in the middle of processing puts the video back without using up a try", async () => {
  const [row] = await db.query("SELECT id FROM uni_video_versions WHERE video_id = :v ORDER BY version_no DESC LIMIT 1", { v: S.v2 });
  const state = () => db.one("SELECT processing_status, attempts, locked_by, error_message FROM uni_video_versions WHERE id = :id", { id: row.id });
  await db.query("UPDATE uni_video_versions SET processing_status = 'queued', attempts = 0, locked_by = NULL WHERE id = :id", { id: row.id });
  for (let round = 0; round < 4; round++) {
    const work = worker.drain();
    while ((await state()).processing_status !== "processing") await new Promise((r) => setTimeout(r, 10));
    const stopper = setInterval(() => worker.stop(), 20); // whichever step is running
    assert.equal(await work, 0);
    clearInterval(stopper);
    assert.deepEqual({ ...(await state()) }, { processing_status: "queued", attempts: 0, locked_by: null, error_message: null }, `round ${round}`);
  }
  assert.equal(await worker.drain(), 1);
  assert.equal(ok(await content.get(`${A}/videos/${S.v2}`)).video.status, "ready");
});

test("the app calls its own address only while it has work to do", async () => {
  const keepAwake = require("../src/core/keepAwake.js");
  const hits = [];
  const site = require("node:http").createServer((req, res) => (hits.push(req.url), res.end("{}"))).listen(0);
  const url = `http://127.0.0.1:${site.address().port}`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const a = keepAwake.hold({ url, everyMs: 15 });
    const b = keepAwake.hold({ url, everyMs: 15 });
    await wait(80);
    a();
    a();
    const during = hits.length;
    assert.ok(during >= 2 && hits.every((h) => h.startsWith("/api/health?awake=")), hits.join());
    await wait(60);
    assert.ok(hits.length > during, "still awake for the second holder");
    b();
    await wait(30);
    const after = hits.length;
    await wait(60);
    assert.equal(hits.length, after, "silent when nothing is running");
    const off = keepAwake.hold({ everyMs: 5 });
    await wait(30);
    off();
    assert.equal(hits.length, after, "never outside production");
  } finally {
    site.close();
  }
});

test("several videos can be assigned to lessons at once, and reassigned", async () => {
  refused(await content.post(`${A}/videos/bulk-assign`).send({ assignments: [{ videoId: S.v1, lessonId: S.l1 }, { videoId: S.v2, lessonId: S.l1 }] }), 400, /same lesson/);
  const u3 = await uploadAndProcess(content, S.videoB, { title: "Third", fingerprint: "third" });
  S.v3 = u3.videoId;
  ok(await content.post(`${A}/videos/bulk-assign`).send({ assignments: [{ videoId: S.v2, lessonId: S.l3 }, { videoId: S.v3, lessonId: S.l2 }] }));
  ok(await content.post(`${A}/videos/bulk-assign`).send({ assignments: [{ videoId: S.v2, lessonId: S.l2 }, { videoId: S.v3, lessonId: S.l3 }] }));
  assert.deepEqual(ok(await content.get(`${A}/videos/${S.v2}`)).video.lessons.map((l) => l.id), [S.l2]);
  assert.deepEqual(ok(await content.get(`${A}/videos/${S.v3}`)).video.lessons.map((l) => l.id), [S.l3]);
});

test("captions: SRT and VTT are converted, checked and editable", async () => {
  const srt = "1\n00:00:01,000 --> 00:00:03,500\nHello <b>fiber</b>\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line";
  const v = ok(await content.put(`${A}/videos/${S.v1}/captions`).send({ language: "en", label: "English", vtt: srt })).video;
  assert.match(v.captions[0].vtt, /^WEBVTT\n\n00:00:01\.000 --> 00:00:03\.500\nHello fiber\n/);
  refused(await content.put(`${A}/videos/${S.v1}/captions`).send({ language: "hi", vtt: "WEBVTT\n\n00:00:05.000 --> 00:00:02.000\nBackwards" }), 422, /ends before/);
  const cues = ok(await content.post(`${A}/captions/parse`).send({ text: v.captions[0].vtt })).cues;
  cues[0].text = "Hello optics";
  ok(await content.put(`${A}/videos/${S.v1}/captions`).send({ language: "en", label: "English", vtt: vtt.build(cues) }));
  assert.match(ok(await content.get(`${A}/videos/${S.v1}`)).video.captions[0].vtt, /Hello optics/);
});

test("exam questions need four different options and one correct answer", async () => {
  refused(await content.post(`${A}/exams/${S.l1}/questions`).send({ question: "Q?", options: ["a", "b", "c", ""], correct: 0 }), 422, /four answer options/);
  refused(await content.post(`${A}/exams/${S.l1}/questions`).send({ question: "Q?", options: ["a", "A", "c", "d"], correct: 0 }), 422, /same/);
  refused(await content.post(`${A}/exams/${S.l1}/questions`).send({ question: "Q?", options: ["a", "b", "c", "d"] }), 422, /correct answer/);
  await addQuestions(S.l1, 6);
  await addQuestions(S.l2, 5);
  let e = ok(await content.put(`${A}/exams/${S.l1}`).send({ questionCount: 5, durationMinutes: 10, passPercent: 80, randomQuestions: true })).exam;
  assert.equal(e.questions.length, 6);
  const ids = e.questions.map((q) => q.id).reverse();
  ok(await content.put(`${A}/exams/${S.l1}/questions/order`).send({ ids }));
  ok(await content.put(`${A}/exams/${S.l1}/questions/${ids[0]}`).send({ ...question(66, 2) }));
  ok(await content.post(`${A}/exams/${S.l1}/questions`).send(question(99)));
  e = ok(await content.get(`${A}/exams/${S.l1}`)).exam;
  ok(await content.del(`${A}/exams/${S.l1}/questions/${e.questions[6].id}`));
  e = ok(await content.get(`${A}/exams/${S.l1}`)).exam;
  assert.equal(e.questions[0].question, "Test question 66?");
  assert.equal(e.questions.length, 6);
  refused(await staff.get(`${A}/exams/${S.l1}`), 403); // answer keys need the content permission
});

test("downloads are checked by content", async () => {
  refused(await content.post(`${A}/lessons/${S.l1}/resources`).attach("file", Buffer.from("MZ not a pdf"), "tool.pdf"), 422, /not a valid PDF/);
  refused(await content.post(`${A}/lessons/${S.l1}/resources`).attach("file", Buffer.from("MZ"), "tool.exe"), 422, /not supported/);
  S.res = ok(await content.post(`${A}/lessons/${S.l1}/resources`).field("title", "Handout").attach("file", Buffer.from("%PDF-1.4 test"), "hand out ₹.pdf"), 201).id;
  const f = await staff.get(`${A}/lessons/${S.l1}/resources/${S.res}/file`);
  assert.equal(f.headers["content-type"], "application/pdf");
  assert.match(f.headers["content-disposition"], /hand%20out%20%E2%82%B9\.pdf/);
});

test("nothing is visible to learners before publishing; publishing follows the workflow", async () => {
  assert.equal(ok(await request(server).get(`${U}/courses`)).courses.length, 0);
  refused(await request(server).get(`${U}/courses/fiber-optics-test`), 404);
  refused(await content.post(`${A}/courses/${S.course}/publish`).send({}), 409, /no published lesson/);
  refused(await support.post(`${A}/lessons/${S.l1}/publish`).send({}), 403);
  // Admin preview of the unpublished course, video and exam.
  const p = ok(await content.get(`${A}/courses/${S.course}/preview`));
  assert.equal(p.learn.modules[0].lessons[0].draft, true);
  assert.equal(ok(await content.get(`${A}/lessons/${S.l1}/preview`)).lesson.exam.questions, 5);
  const pv = ok(await content.post(`${A}/lessons/${S.l1}/preview/playback`), 201);
  ok(await content.get(pv.src));
  const paper = ok(await content.post(`${A}/lessons/${S.l1}/preview/exam`).send({}));
  assert.ok(!JSON.stringify(paper.questions).includes("correct"));
  const marked = ok(await content.post(`${A}/lessons/${S.l1}/preview/exam`).send({ paper: paper.paper, answers: answersFor(paper.questions) }));
  assert.equal(marked.attempt.score, 100);

  const r1 = ok(await content.post(`${A}/lessons/${S.l1}/publish`).send({}));
  assert.equal(r1.waitingFor, "module");
  assert.equal(ok(await request(server).get(`${U}/courses`)).courses.length, 0, "a published lesson in a draft module stays hidden");
  ok(await content.post(`${A}/modules/${S.m1}/publish`).send({}));
  ok(await content.post(`${A}/courses/${S.course}/publish`).send({ note: "Launch" }));
  let c = ok(await request(server).get(`${U}/courses/fiber-optics-test`)).course;
  assert.deepEqual(c.outline.flatMap((m) => m.lessons.map((l) => l.id)), [S.l1], "draft lessons stay hidden");
  assert.ok(!JSON.stringify(c).includes("right-"), "no exam content on the public page");
  ok(await request(server).get(c.thumb));
  // The rest is published together with the course.
  ok(await content.post(`${A}/courses/${S.course}/publish`).send({ includeReady: true }));
  c = ok(await request(server).get(`${U}/courses/fiber-optics-test`)).course;
  assert.deepEqual(c.outline.flatMap((m) => m.lessons.map((l) => l.id)), [S.l1, S.l2, S.l3]);
  assert.equal(ok(await content.get(`${A}/courses/${S.course}`)).course.hasChanges, false);
});

test("registration: name, mobile and email, no duplicates in any spelling", async () => {
  const reg = (b) => request(server).post(`${U}/register`).send({ name: "Asha Rao", mobile: "98450 12345", email: "asha.rao@gmail.com", password: "Learn2026x", ...b });
  refused(await reg({ name: "" }), 422);
  refused(await reg({ name: "ಆಶಾ" }), 422, /English letters/);
  refused(await reg({ mobile: "12345" }), 422, /mobile/);
  refused(await reg({ email: "nope" }), 422, /email/);
  refused(await reg({ password: "short" }), 422);
  S.asha = await learner("Asha Rao", "98450 12345", "asha.rao@gmail.com");
  assert.equal((await db.one("SELECT mobile FROM uni_students WHERE email = 'asha.rao@gmail.com'")).mobile, "+919845012345");
  refused(await reg({}), 409, /already have an Ixitek account/);
  assert.equal(refused(await reg({ email: "ASHARAO+x@googlemail.com" }), 409).code, "DUPLICATE");
  refused(await reg({ email: "other@test.local", mobile: "+91-98450-12345" }), 409, /mobile number is already registered/);
  // An existing Ixitek customer adds the learner profile to the same login.
  const r = ok(await customer.post(`${U}/register`).send({ name: "Existing Customer", mobile: "+44 7911 123456", email: "ignored@test.local" }), 201);
  assert.equal(r.me.email, "customer@test.local");
  refused(await customer.post(`${U}/register`).send({ name: "Existing Customer", mobile: "9845000000" }), 409);
});

test("enrolment, prerequisites, and lessons locked in order", async () => {
  const a = S.asha;
  refused(await request(server).get(`${U}/learn/fiber-optics-test`), 401);
  refused(await a.get(`${U}/learn/fiber-optics-test`), 403, /Enrol/);
  refused(await a.post(`${U}/lessons/${S.l1}/playback`), 403);
  ok(await a.post(`${U}/courses/fiber-optics-test/enroll`), 201);
  assert.equal(ok(await a.post(`${U}/courses/fiber-optics-test/enroll`)).already, true);
  refused(await a.post(`${U}/courses/advanced/enroll`), 404); // draft course
  const c = ok(await a.get(`${U}/learn/fiber-optics-test`)).course;
  assert.deepEqual(c.modules.flatMap((m) => m.lessons.map((l) => l.unlocked)), [true, false, false]);
  for (const call of [a.post(`${U}/lessons/${S.l2}/open`), a.post(`${U}/lessons/${S.l2}/playback`), a.post(`${U}/lessons/${S.l2}/exam`), a.get(`${U}/lessons/${S.l2}/resources/1`)]) refused(await call, 403, /previous lessons/);
  const l = ok(await a.post(`${U}/lessons/${S.l1}/open`)).lesson;
  assert.equal(l.exam.state, "locked");
  assert.equal((await a.get(`${U}/lessons/${S.l1}/resources/${S.res}`)).status, 200);
  refused(await a.post(`${U}/lessons/${S.l1}/exam`), 403, /Watch at least 90%/);
});

test("playback is encrypted, signed, bound to the learner and expires", async () => {
  const a = S.asha;
  const s = ok(await a.post(`${U}/lessons/${S.l1}/playback`), 201);
  assert.deepEqual(s.watermark, { name: "Asha Rao", email: "asha.rao@gmail.com" });
  const master = await a.get(s.src);
  assert.match(master.text, /#EXT-X-STREAM-INF:BANDWIDTH=\d+,RESOLUTION=640x360\nv0\/index\.m3u8/);
  assert.equal(master.headers["cache-control"], "private, no-store");
  const base = s.src.replace("master.m3u8", "");
  const list = (await a.get(`${base}v0/index.m3u8`)).text;
  const iv = /#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0x([0-9a-f]{32})/i.exec(list)[1];
  const bin = (r) => r.buffer(true).parse((res, cb) => { const d = []; res.on("data", (x) => d.push(x)); res.on("end", () => cb(null, Buffer.concat(d))); });
  const key = (await bin(a.get(`${base}v0/key`))).body;
  assert.equal(key.length, 16);
  const seg = (await bin(a.get(`${base}v0/seg_00000.ts`))).body;
  assert.notEqual(seg[0], 0x47, "the segment is encrypted");
  const d = crypto.createDecipheriv("aes-128-cbc", key, Buffer.from(iv, "hex"));
  const plain = Buffer.concat([d.update(seg), d.final()]);
  assert.equal(plain[0], 0x47);
  assert.equal(plain[188], 0x47, "decrypts to a valid transport stream");
  const row = await db.one("SELECT keys_json, hls_prefix FROM uni_video_versions WHERE video_id = :v AND processing_status = 'ready'", { v: S.v1 });
  assert.ok(!JSON.stringify(row.keys_json).includes(key.toString("base64")), "the key is not stored in the clear");
  assert.ok(!fs.readdirSync(storage.driver().pathFor(`${row.hls_prefix}/v0`)).includes("key"));
  assert.match((await a.get(`${base}captions/en.vtt`)).text, /Hello optics/);

  refused(await request(server).get(s.src), 401); // the link alone is useless
  S.ravi = await learner("Ravi Kumar", "9845012346", "ravi@test.local");
  refused(await S.ravi.get(s.src), 403, /another account/);
  assert.equal((await db.one("SELECT kind FROM uni_playback_flags WHERE user_id = :u", { u: S.ravi.userId })).kind, "link_of_another_learner");
  const parts = s.token.split(".");
  refused(await a.get(`${U}/stream/${parts[0]}.${parts[1]}.${(Date.now() + 9e9).toString(36)}.${parts[3]}/master.m3u8`), 403, /expired/);
  refused(await a.get(`${base}v0/..%2f..%2fposter.jpg`), 404);
  refused(await a.get(`${base}v7/index.m3u8`), 404);
  // No public path to originals or processed files.
  for (const p of ["/university/source", `/${row.hls_prefix}/master.m3u8`, `/data/storage/${row.hls_prefix}/master.m3u8`]) assert.ok(!/EXTM3U/.test((await request(server).get(p)).text || ""));
  // Closed sessions stop delivering.
  await db.query("UPDATE uni_playback_sessions SET last_heartbeat_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 10 MINUTE) WHERE id = :id", { id: s.sessionId });
  refused(await a.get(s.src), 403, /ended/);
});

test("watched time is validated: seeking, forged reports and skipping do not count; the position resumes", async () => {
  const a = S.asha;
  const s = ok(await a.post(`${U}/lessons/${S.l1}/playback`), 201);
  // Claim the whole video at once: nothing was delivered.
  let h = ok(await a.post(`${U}/playback/${s.sessionId}/heartbeat`).send({ ranges: [[0, 20000]], positionMs: 20000, rate: 1 }));
  assert.equal(h.watchedPercent, 0);
  // Download everything, then claim it without the time having passed.
  for (let i = 0; i < 4; i++) ok(await a.get(s.src.replace("master.m3u8", `v0/seg_0000${i}.ts`)));
  h = ok(await a.post(`${U}/playback/${s.sessionId}/heartbeat`).send({ ranges: [[0, 20000]], positionMs: 20000, rate: 1 }));
  assert.ok(h.watchedPercent < 15, `only real time counts, got ${h.watchedPercent}%`);
  assert.equal(h.videoCompleted, false);
  const kinds = (await db.query("SELECT kind FROM uni_playback_flags WHERE user_id = :u", { u: a.userId })).map((r) => r.kind);
  assert.ok(kinds.includes("faster_than_real_time"));
  // Watch 0–8 s, jump to 14–20 s: the gap stays unwatched and the exam stays closed.
  const p = await play(a, S.l1, [[0, 8000], [14000, 20000]]);
  assert.ok(p.last.watchedPercent >= 68 && p.last.watchedPercent <= 72, `got ${p.last.watchedPercent}`);
  refused(await a.post(`${U}/lessons/${S.l1}/exam`), 403, /90%/);
  const row = await db.one("SELECT learning_ms, position_ms FROM uni_lesson_progress WHERE lesson_id = :l AND enrollment_id = (SELECT id FROM uni_enrollments ORDER BY id LIMIT 1)", { l: S.l1 });
  assert.ok(Number(row.learning_ms) >= 13500 && Number(row.learning_ms) <= 17500, `learning time ${row.learning_ms}`);
  // Leave in the middle and continue there on the next visit.
  await play(a, S.l1, [[8000, 11000]]);
  const again = ok(await a.post(`${U}/lessons/${S.l1}/playback`), 201);
  assert.equal(again.positionMs, 11000);
  const end = await play(a, S.l1, [[11000, 15000]], { session: again });
  assert.equal(end.last.videoCompleted, true);
  assert.equal(end.last.justCompleted, true);
  assert.equal(ok(await a.post(`${U}/lessons/${S.l1}/open`)).lesson.exam.state, "available");
  // Reaching the end by skipping continues at the first part still missing.
  const { resumeAt } = require("../src/modules/university/learning/progress.js");
  assert.equal(resumeAt({ position: 20000, ranges: [[0, 6000], [14000, 20000]], duration: 20000, done: false }), 6000);
  assert.equal(resumeAt({ position: 20000, ranges: [[0, 20000]], duration: 20000, done: true }), 0);
  assert.equal(resumeAt({ position: 9000, ranges: [[0, 9000]], duration: 20000, done: false }), 9000);
});

test("one device at a time: the newest wins and the older one stops", async () => {
  const a = S.asha;
  const first = ok(await a.post(`${U}/lessons/${S.l1}/playback`).set("User-Agent", "Phone"), 201);
  ok(await a.post(`${U}/lessons/${S.l1}/playback`).set("User-Agent", "Laptop"), 201);
  const r = refused(await a.post(`${U}/playback/${first.sessionId}/heartbeat`).send({ ranges: [] }), 409, /another device/);
  assert.equal(r.details.reason, "other_device");
  refused(await a.get(first.src), 403, /ended/);
  assert.ok((await db.query("SELECT kind FROM uni_playback_flags WHERE user_id = :u", { u: a.userId })).some((f) => f.kind === "second_device"));
});

test("exam: no answers before submission, below 80% fails, a retake needs approval", async () => {
  const a = S.asha;
  let e = ok(await a.post(`${U}/lessons/${S.l1}/exam`), 201);
  assert.equal(e.questions.length, 5);
  assert.ok(!/correct|explanation|Because/.test(JSON.stringify(e.questions)), "no answer key in the paper");
  assert.ok(e.remainingMs > 590000);
  ok(await a.put(`${U}/attempts/${e.attempt.id}/answers`).send({ answers: { [e.questions[0].id]: 1 } }));
  const same = ok(await a.post(`${U}/lessons/${S.l1}/exam`));
  assert.equal(same.attempt.id, e.attempt.id, "reopening continues the same attempt");
  assert.equal(same.answers[e.questions[0].id], 1);
  refused(await S.ravi.get(`${U}/attempts/${e.attempt.id}`), 404);
  // 3 of 5 = 60 %.
  let r = ok(await a.post(`${U}/attempts/${e.attempt.id}/submit`).send({ answers: answersFor(e.questions, 2) }));
  assert.deepEqual([r.attempt.score, r.attempt.passed], [60, false]);
  assert.equal(r.review, null, "a failed exam does not reveal the answers");
  // Handing in again changes nothing.
  r = ok(await a.post(`${U}/attempts/${e.attempt.id}/submit`).send({ answers: answersFor(e.questions) }));
  assert.equal(r.attempt.score, 60);
  refused(await a.post(`${U}/lessons/${S.l1}/exam`), 403, /approved retake/);
  refused(await a.post(`${U}/lessons/${S.l2}/open`), 403);

  ok(await a.post(`${U}/lessons/${S.l1}/retake`).send({ note: "Please" }), 201);
  refused(await a.post(`${U}/lessons/${S.l1}/retake`).send({}), 409, /already waiting/);
  assert.equal(ok(await support.get("/api/admin/attention")).counts.universityRetakes, 1);
  let q = ok(await support.get(`${A}/retakes?status=pending`)).requests[0];
  assert.deepEqual([q.student.name, q.lesson, q.previousScore, q.note], ["Asha Rao", "Lesson 1", 60, "Please"]);
  refused(await support.post(`${A}/retakes/${q.id}/decision`).send({ decision: "rejected" }), 422, /why/);
  ok(await support.post(`${A}/retakes/${q.id}/decision`).send({ decision: "rejected", remarks: "Watch part 2 again" }));
  refused(await support.post(`${A}/retakes/${q.id}/decision`).send({ decision: "approved" }), 409, /already decided/);
  const st = ok(await a.post(`${U}/lessons/${S.l1}/open`)).lesson.exam;
  assert.deepEqual([st.state, st.retake.remarks], ["retake_rejected", "Watch part 2 again"]);
  refused(await a.post(`${U}/lessons/${S.l1}/exam`), 403);
  ok(await a.post(`${U}/lessons/${S.l1}/retake`).send({}), 201);
  q = ok(await support.get(`${A}/retakes?status=pending`)).requests[0];
  ok(await support.post(`${A}/retakes/${q.id}/decision`).send({ decision: "approved" }));
});

test("a published exam that was already sat is not changed silently; versions are kept", async () => {
  const a = S.asha;
  const before_ = ok(await content.get(`${A}/exams/${S.l1}`)).exam;
  assert.equal(before_.learnersWithAttempts, 1);
  ok(await content.put(`${A}/exams/${S.l1}`).send({ passPercent: 100, questionCount: 6 }));
  assert.equal(ok(await content.get(`${A}/exams/${S.l1}`)).exam.hasChanges, true);
  // Drafted changes do not reach learners.
  assert.equal(ok(await a.post(`${U}/lessons/${S.l1}/open`)).lesson.exam.passPercent, 80);
  ok(await content.post(`${A}/exams/${S.l1}/publish`).send({ note: "Harder" }));
  // Asha sat version 1, so her retake stays on version 1; a new learner gets version 2.
  const e = ok(await a.post(`${U}/lessons/${S.l1}/exam`), 201);
  assert.deepEqual([e.attempt.attemptNo, e.attempt.passPercent, e.questions.length], [2, 80, 5]);
  const r = ok(await a.post(`${U}/attempts/${e.attempt.id}/submit`).send({ answers: answersFor(e.questions, 1) }));
  assert.deepEqual([r.attempt.score, r.attempt.passed], [80, true], "80 % passes");
  assert.equal(r.review.length, 5);
  assert.ok(r.review.every((x) => x.options[x.correct].startsWith("right-")));
  ok(await S.ravi.post(`${U}/courses/fiber-optics-test/enroll`), 201);
  assert.equal(ok(await S.ravi.post(`${U}/lessons/${S.l1}/open`)).lesson.exam.passPercent, 100);
  const hist = ok(await content.get(`${A}/versions/exam/${S.l1}`)).versions;
  assert.deepEqual(hist.map((v) => [v.version, v.byEmail, v.note]), [[2, "content_manager@test.local", "Harder"], [1, "content_manager@test.local", "First published"]]);
  assert.equal(ok(await content.get(`${A}/versions/${hist[1].id}`)).version.snapshot.passPercent, 80);
  // Restore version 1: becomes version 3, history is untouched.
  ok(await content.post(`${A}/versions/${hist[1].id}/restore`).send({ note: "Too hard" }));
  const h2 = ok(await content.get(`${A}/versions/exam/${S.l1}`)).versions;
  assert.deepEqual(h2.map((v) => [v.version, v.restoredFrom]), [[3, 1], [2, null], [1, null]]);
  assert.equal(ok(await S.ravi.post(`${U}/lessons/${S.l1}/open`)).lesson.exam.passPercent, 80);
  // Retakes and attempts are all kept.
  assert.equal(Number((await db.one("SELECT COUNT(*) AS c FROM uni_retake_requests")).c), 2);
});

test("passing unlocks the next lesson", async () => {
  const c = ok(await S.asha.get(`${U}/learn/fiber-optics-test`)).course;
  assert.deepEqual(c.modules.flatMap((m) => m.lessons.map((l) => [l.completed, l.unlocked])), [[true, true], [false, true], [false, false]]);
  assert.equal(c.progress, 33);
});

test("replacing a published video keeps lesson settings, progress and the previous version", async () => {
  const a = S.asha;
  await play(a, S.l2, [[0, 6000]]);
  const old = ok(await content.get(`${A}/videos/${S.v2}`)).video;
  const longer = makeVideo("lesson-b-new.mp4", { seconds: 16 });
  await uploadAndProcess(content, longer, { videoId: S.v2 });
  let v = ok(await content.get(`${A}/videos/${S.v2}`)).video;
  assert.equal(v.replacementWaiting, true);
  assert.equal(v.publishedVersionId, old.publishedVersionId, "learners keep the old file until the admin publishes");
  assert.ok(Math.abs(ok(await a.post(`${U}/lessons/${S.l2}/playback`), 201).durationMs - 13000) < 600);
  ok(await content.post(`${A}/videos/${S.v2}/publish`).send({ note: "Better sound" }));
  v = ok(await content.get(`${A}/videos/${S.v2}`)).video;
  assert.equal(v.status, "published");
  assert.ok(v.versions.find((x) => x.id === old.publishedVersionId).keptForLearners, "the previous published file is kept");
  assert.ok(v.history.some((h) => h.action === "replacement_uploaded"));
  const s = ok(await a.post(`${U}/lessons/${S.l2}/playback`), 201);
  assert.ok(Math.abs(s.durationMs - 16000) < 600);
  assert.ok(s.watchedPercent > 40, "progress is preserved");
  const l = ok(await content.get(`${A}/lessons/${S.l2}`)).lesson;
  assert.deepEqual([l.status, l.exam.questions, l.watchPercent], ["published", 5, 90]);
  refused(await content.del(`${A}/videos/${S.v2}`), 409, /Archive it instead/);
  refused(await content.post(`${A}/videos/${S.v2}/status`).send({ status: "archived" }), 409, /published lesson/);
  // Restore the first file.
  const hist = ok(await content.get(`${A}/versions/video/${S.v2}`)).versions;
  ok(await content.post(`${A}/versions/${hist[hist.length - 1].id}/restore`).send({ note: "Back" }));
  assert.ok(Math.abs(ok(await a.post(`${U}/lessons/${S.l2}/playback`), 201).durationMs - 13000) < 600);
  // Resetting progress is a separate, privileged and recorded choice.
  refused(await content.post(`${A}/videos/${S.v2}/publish`).send({ resetProgress: true, note: "x reset" }), 403);
});

test("a draft change in a published lesson stays private when its video is updated", async () => {
  ok(await content.put(`${A}/lessons/${S.l2}`).send({ title: "Secret draft title" }));
  ok(await content.put(`${A}/videos/${S.v2}/captions`).send({ language: "en", label: "English", vtt: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nNew captions" }));
  ok(await content.post(`${A}/videos/${S.v2}/publish`).send({}));
  const page = JSON.stringify(ok(await request(server).get(`${U}/courses/fiber-optics-test`)));
  assert.ok(!page.includes("Secret draft title"));
  const s = ok(await S.asha.post(`${U}/lessons/${S.l2}/playback`), 201);
  assert.match((await S.asha.get(s.src.replace("master.m3u8", "captions/en.vtt"))).text, /New captions/);
  ok(await content.put(`${A}/lessons/${S.l2}`).send({ title: "Lesson 2" }));
  assert.equal(ok(await content.get(`${A}/lessons/${S.l2}`)).lesson.hasChanges, false);
});

test("existing learners: 'keep' leaves them on their version, 'move' takes them along", async () => {
  ok(await content.put(`${A}/lessons/${S.l3}`).send({ title: "Lesson 3 (new)" }));
  ok(await content.post(`${A}/lessons/${S.l3}/publish`).send({ transition: "keep", note: "Only for new learners" }));
  const titles = async (l) => ok(await l.get(`${U}/learn/fiber-optics-test`)).course.modules.flatMap((m) => m.lessons.map((x) => x.title));
  assert.ok(!(await titles(S.asha)).includes("Lesson 3 (new)"));
  const n = await learner("New Learner", "9845012399", "new@test.local");
  ok(await n.post(`${U}/courses/fiber-optics-test/enroll`), 201);
  assert.ok((await titles(n)).includes("Lesson 3 (new)"));
  ok(await content.put(`${A}/lessons/${S.l3}`).send({ title: "Lesson 3" }));
  ok(await content.post(`${A}/lessons/${S.l3}/publish`).send({ transition: "move" }));
  await jobs.drain();
  assert.ok((await titles(n)).includes("Lesson 3"));
  assert.ok((await titles(S.asha)).includes("Lesson 3"));
  assert.equal(ok(await S.asha.get(`${U}/learn/fiber-optics-test`)).course.progress, 33, "progress is preserved");
});

test("an unpublished lesson disappears for everyone, also for learners on an older version", async () => {
  ok(await content.post(`${A}/lessons/${S.l3}/status`).send({ status: "draft", note: "Fix" }));
  assert.equal(ok(await S.asha.get(`${U}/learn/fiber-optics-test`)).course.lessonsTotal, 2);
  refused(await S.asha.post(`${U}/lessons/${S.l3}/open`), 404);
  assert.ok(!JSON.stringify(ok(await request(server).get(`${U}/courses/fiber-optics-test`))).includes("Lesson 3"));
  ok(await content.post(`${A}/lessons/${S.l3}/publish`).send({}));
  assert.equal(ok(await S.asha.get(`${U}/learn/fiber-optics-test`)).course.lessonsTotal, 3);
});

test("scheduled lessons and courses are published at their time; failures are shown", async () => {
  refused(await content.put(`${A}/courses/${S.advanced}/schedule`).send({ publishAt: new Date(Date.now() - 1000).toISOString() }), 422, /future/);
  ok(await content.put(`${A}/courses/${S.advanced}/schedule`).send({ publishAt: new Date(Date.now() + 3600e3).toISOString() }));
  assert.equal((await maintenance.tick()).awake, true, "stays awake on the day of a scheduled publication");
  assert.equal(ok(await content.get(`${A}/courses/${S.advanced}`)).course.status, "draft", "not before its time");
  await db.query("UPDATE uni_courses SET publish_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = :id", { id: S.advanced });
  await maintenance.tick();
  let c = ok(await content.get(`${A}/courses/${S.advanced}`)).course;
  assert.equal(c.status, "draft");
  assert.match(c.publishError, /no published lesson/);
  const m = ok(await content.post(`${A}/courses/${S.advanced}/modules`).send({ title: "Adv module" }), 201).id;
  const l = ok(await content.post(`${A}/modules/${m}/lessons`).send({ title: "Adv lesson", completionRule: "video_only" }), 201).id;
  ok(await content.post(`${A}/videos/${S.v3}/assign`).send({ lessonId: l, mode: "also" }));
  ok(await content.put(`${A}/courses/${S.advanced}/schedule`).send({ publishAt: new Date(Date.now() + 3600e3).toISOString() }));
  await db.query("UPDATE uni_courses SET publish_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = :id", { id: S.advanced });
  await maintenance.tick();
  assert.equal((await maintenance.tick()).awake, false);
  c = ok(await content.get(`${A}/courses/${S.advanced}`)).course;
  assert.deepEqual([c.status, c.publishAt, c.publishError, c.modules[0].lessons[0].status], ["published", null, null, "published"]);
  refused(await S.asha.post(`${U}/courses/advanced/enroll`), 403, /Complete “Fiber Optics Test” first/);
});

test("finishing every lesson completes the course and issues one certificate", async () => {
  const a = S.asha;
  await play(a, S.l2, [[0, 6000], [6000, 12500]]);
  const e = ok(await a.post(`${U}/lessons/${S.l2}/exam`), 201);
  assert.equal(ok(await a.post(`${U}/attempts/${e.attempt.id}/submit`).send({ answers: answersFor(e.questions) })).attempt.passed, true);
  const p = await play(a, S.l3, [[0, 6000], [6000, 12500]]);
  assert.equal(p.last.videoCompleted, true);
  const c = ok(await a.get(`${U}/learn/fiber-optics-test`)).course;
  assert.deepEqual([c.status, c.progress], ["completed", 100]);
  S.cert = c.certificateNo;
  assert.match(S.cert, /^IXU-\d{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  const v = ok(await request(server).get(`${U}/certificates/${S.cert}`)).certificate;
  assert.deepEqual([v.holder, v.course, v.status], ["Asha Rao", "Fiber Optics Test", "valid"]);
  assert.ok(!/gmail|98450/.test(JSON.stringify(v)), "no contact details in the public check");
  refused(await request(server).get(`${U}/certificates/IXU-2026-AAAA-AAAA`), 404);
  assert.match((await request(server).get(`${U}/certificates/${S.cert}/qr.svg`)).body.toString() || "", /svg/);
  const pdf = await a.get(`${U}/certificates/${S.cert}/pdf`).buffer(true).parse((res, cb) => { const d = []; res.on("data", (x) => d.push(x)); res.on("end", () => cb(null, Buffer.concat(d))); });
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
  refused(await S.ravi.get(`${U}/certificates/${S.cert}/pdf`), 404);
  await jobs.drain();
  const mail = await db.one("SELECT status, attachments_json FROM email_messages WHERE template = 'university_certificate'");
  assert.match(JSON.stringify(mail.attachments_json), /certificate/);
  // The prerequisite is met now.
  ok(await a.post(`${U}/courses/advanced/enroll`), 201);
});

test("certificates: revoke with a reason and reissue; the old number stays traceable", async () => {
  const cert = ok(await owner.get(`${A}/certificates?q=${S.cert}`)).certificates[0];
  refused(await owner.post(`${A}/certificates/${cert.id}/revoke`).send({}), 422, /reason/);
  ok(await owner.post(`${A}/certificates/${cert.id}/revoke`).send({ reason: "Name spelled wrong" }));
  assert.equal(ok(await request(server).get(`${U}/certificates/${S.cert}`)).certificate.status, "revoked");
  const st = ok(await support.get(`${A}/students?q=98450-12345`)).students[0];
  ok(await support.put(`${A}/students/${st.id}`).send({ name: "Asha R Rao", mobile: st.mobile }));
  const n = ok(await owner.post(`${A}/certificates/${cert.id}/reissue`).send({ reason: "Corrected name" }));
  const v = ok(await request(server).get(`${U}/certificates/${n.certificateNo}`)).certificate;
  assert.deepEqual([v.holder, v.status], ["Asha R Rao", "valid"]);
  refused(await owner.post(`${A}/certificates/${cert.id}/reissue`).send({ reason: "Again" }), 409);
  assert.equal(Number((await db.one("SELECT COUNT(*) AS c FROM uni_certificates")).c), 2);
});

test("time limit: answers saved in time are marked, later ones are not", async () => {
  const r = S.ravi;
  await play(r, S.l1, [[0, 6000], [6000, 12000], [12000, 19000]]);
  const e = ok(await r.post(`${U}/lessons/${S.l1}/exam`), 201);
  const all = answersFor(e.questions);
  const first = Object.fromEntries(Object.entries(all).slice(0, 1));
  ok(await r.put(`${U}/attempts/${e.attempt.id}/answers`).send({ answers: first }));
  await db.query("UPDATE uni_exam_attempts SET expires_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 2 MINUTE) WHERE id = :id", { id: e.attempt.id });
  refused(await r.put(`${U}/attempts/${e.attempt.id}/answers`).send({ answers: all }), 409, /time is over/);
  await maintenance.tick();
  const res = ok(await r.get(`${U}/attempts/${e.attempt.id}`));
  assert.deepEqual([res.attempt.status, res.attempt.score, res.attempt.passed], ["expired", 20, false]);
});

test("students: search, timeline, suspension stops access at once, exports", async () => {
  const find = async (q) => ok(await support.get(`${A}/students?q=${encodeURIComponent(q)}`)).students.map((s) => s.name);
  assert.deepEqual(await find("ravi@"), ["Ravi Kumar"]);
  assert.deepEqual(await find("9845012346"), ["Ravi Kumar"]);
  assert.deepEqual(await find("Kumar"), ["Ravi Kumar"]);
  const s = ok(await support.get(`${A}/students?q=ravi`)).students[0];
  const d = ok(await support.get(`${A}/students/${s.id}`)).student;
  const l = d.enrollments[0].modules[0].lessons[0];
  assert.deepEqual([l.attempts.length, l.bestScore, l.completed], [1, 20, false]);
  assert.ok(d.learningMs > 15000);
  const t = ok(await support.get(`${A}/students/${s.id}/timeline`)).events.map((e) => e.type);
  for (const x of ["registered", "enrolled", "lesson_opened", "video_watched", "video_completed", "exam_started", "exam_failed"]) assert.ok(t.includes(x), `timeline has ${x}: ${t}`);
  const at = ok(await support.get(`${A}/attempts/${l.attempts[0].id}`));
  assert.equal(at.review.length, 5);

  const play_ = ok(await S.ravi.post(`${U}/lessons/${S.l1}/playback`), 201);
  refused(await support.post(`${A}/students/${s.id}/status`).send({ status: "suspended" }), 422, /reason/);
  ok(await support.post(`${A}/students/${s.id}/status`).send({ status: "suspended", reason: "Shared login" }));
  refused(await S.ravi.get(play_.src), 403);
  refused(await S.ravi.post(`${U}/lessons/${S.l1}/open`), 403, /suspended/);
  ok(await S.ravi.get("/api/auth/me")); // the Ixitek customer login itself is not affected
  ok(await support.post(`${A}/students/${s.id}/status`).send({ status: "active" }));
  ok(await S.ravi.post(`${U}/lessons/${S.l1}/open`));

  const ExcelJS = require("exceljs");
  for (const [type, sheets] of [["students", 1], ["progress", 3], ["courses", 2]]) {
    const r = await support.get(`${A}/reports/${type}.xlsx`).buffer(true).parse((res, cb) => { const b = []; res.on("data", (x) => b.push(x)); res.on("end", () => cb(null, Buffer.concat(b))); });
    assert.equal(r.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    assert.equal(wb.worksheets.length, sheets);
    assert.ok(wb.worksheets[0].rowCount >= 2, `${type} has rows`);
  }
});

test("resetting a learner's video progress is privileged, recorded and never touches exams", async () => {
  const s = ok(await owner.get(`${A}/students?q=new@test.local`)).students[0];
  const l = await agentFor(server, { email: "new@test.local", password: "Learn2026x" });
  await play(l, S.l1, [[0, 6000]]);
  const e = ok(await owner.get(`${A}/students/${s.id}`)).student.enrollments[0];
  refused(await support.post(`${A}/enrollments/${e.id}/lessons/${S.l1}/reset`).send({ reason: "Test" }), 403);
  ok(await owner.post(`${A}/enrollments/${e.id}/lessons/${S.l1}/reset`).send({ reason: "Wrong video shown" }));
  assert.equal(Number((await db.one("SELECT watched_percent FROM uni_lesson_progress WHERE enrollment_id = :e AND lesson_id = :l", { e: e.id, l: S.l1 })).watched_percent), 0);
  const ev = ok(await owner.get(`${A}/students/${s.id}/timeline`)).events.find((x) => x.type === "video_progress_reset");
  assert.ok(ev.data.watchedPercent > 20 && ev.data.reason === "Wrong video shown");
});

test("duplicating a course copies everything except learner data", async () => {
  const r = ok(await content.post(`${A}/courses/${S.course}/duplicate`).send({}), 201);
  const c = ok(await content.get(`${A}/courses/${r.id}`)).course;
  const src = ok(await content.get(`${A}/courses/${S.course}`)).course;
  assert.deepEqual([c.title, c.status, c.learners], ["Copy of Fiber Optics Test", "draft", 0]);
  const shape = (x) => x.modules.map((m) => [m.title, m.lessons.map((l) => [l.title, l.exam, l.watchPercent, l.completionRule, l.resources, l.video && l.video.id])]);
  assert.deepEqual(shape(c), shape(src));
  assert.equal(ok(await content.get(`${A}/exams/${c.modules[0].lessons[0].id}`)).exam.questions.length, 6);
  S.copy = r.id;
});

test("course files: export, import as a draft, and exact error places", async () => {
  const file = ok(await content.get(`${A}/courses/${S.course}/file`));
  const r = ok(await content.post(`${A}/courses/import`).send({ ...file, course: { ...file.course, title: "Imported" } }), 201);
  assert.deepEqual([r.modules, r.lessons, r.questions], [2, 3, 11]);
  assert.equal(ok(await content.get(`${A}/courses/${r.id}`)).course.status, "draft");
  file.modules[0].lessons[1].exam.questions[2].correct = 9;
  refused(await content.post(`${A}/courses/import`).send(file), 400, /Module 1, lesson 2, question 3: Mark the correct answer/);
  refused(await content.post(`${A}/courses/import`).send({ hello: 1 }), 400);
});

test("restoring an earlier course version brings its lessons and order back; newer lessons become drafts", async () => {
  const hist = ok(await content.get(`${A}/versions/course/${S.course}`)).versions;
  const good = hist[0];
  const extra = ok(await content.post(`${A}/modules/${S.m2}/lessons`).send({ title: "Extra", completionRule: "video_only" }), 201).id;
  ok(await content.post(`${A}/videos/${S.v3}/assign`).send({ lessonId: extra, mode: "also" }));
  ok(await content.put(`${A}/courses/${S.course}/modules/order`).send({ ids: [S.m2, S.m1] }));
  ok(await content.put(`${A}/courses/${S.course}`).send({ title: "Changed title" }));
  ok(await content.post(`${A}/courses/${S.course}/publish`).send({ includeReady: true, transition: "move" }));
  let page = ok(await request(server).get(`${U}/courses/fiber-optics-test`)).course;
  assert.deepEqual([page.title, page.outline.map((m) => m.title), page.lessons], ["Changed title", ["Module 2", "Module 1"], 4]);
  ok(await content.post(`${A}/versions/${good.id}/restore`).send({ note: "Undo" }));
  page = ok(await request(server).get(`${U}/courses/fiber-optics-test`)).course;
  assert.deepEqual([page.title, page.outline.map((m) => m.title), page.lessons], ["Fiber Optics Test", ["Module 1", "Module 2"], 3]);
  assert.equal(ok(await content.get(`${A}/lessons/${extra}`)).lesson.status, "draft", "kept, not deleted");
  // The finished learner stays on the version she completed.
  assert.equal(ok(await S.asha.get(`${U}/learn/fiber-optics-test`)).course.status, "completed");
});

test("archiving a course keeps every learner record and closes enrolment", async () => {
  const count = async () => JSON.stringify(await db.one("SELECT (SELECT COUNT(*) FROM uni_enrollments) e, (SELECT COUNT(*) FROM uni_lesson_progress) p, (SELECT COUNT(*) FROM uni_exam_attempts) a, (SELECT COUNT(*) FROM uni_certificates) c, (SELECT COUNT(*) FROM uni_retake_requests) r"));
  const before_ = await count();
  ok(await content.post(`${A}/courses/${S.course}/status`).send({ status: "archived", note: "Old" }));
  assert.equal(await count(), before_);
  refused(await request(server).get(`${U}/courses/fiber-optics-test`), 404);
  refused(await customer.post(`${U}/courses/fiber-optics-test/enroll`), 404);
  ok(await S.ravi.post(`${U}/lessons/${S.l1}/open`)); // enrolled learners can finish
  assert.equal(ok(await request(server).get(`${U}/certificates/${S.cert}`)).certificate.status, "revoked");
  ok(await content.post(`${A}/courses/${S.course}/status`).send({ status: "draft" }));
  refused(await S.ravi.post(`${U}/lessons/${S.l1}/open`), 403, /being updated/);
  ok(await content.post(`${A}/courses/${S.course}/publish`).send({}));
  ok(await S.ravi.post(`${U}/lessons/${S.l1}/open`));
});

test("paid courses start after an admin confirms the payment", async () => {
  ok(await content.put(`${A}/courses/${S.copy}`).send({ title: "Paid Course", accessType: "paid" }));
  refused(await content.post(`${A}/courses/${S.copy}/publish`).send({ includeReady: true }), 422, /price/);
  ok(await content.put(`${A}/courses/${S.copy}`).send({ priceAmount: "4999", priceCurrency: "INR", slug: "paid-course" }));
  ok(await content.post(`${A}/courses/${S.copy}/publish`).send({ includeReady: true }));
  assert.equal(ok(await S.ravi.post(`${U}/courses/paid-course/enroll`), 201).status, "pending");
  refused(await S.ravi.get(`${U}/learn/paid-course`), 403, /activation/);
  const e = ok(await support.get(`${A}/enrollments?status=pending`)).enrollments[0];
  assert.equal(e.student.name, "Ravi Kumar");
  ok(await support.post(`${A}/enrollments/${e.id}/status`).send({ status: "active", reason: "Paid by UPI" }));
  ok(await S.ravi.get(`${U}/learn/paid-course`));
});

test("overview, analytics and the activity log show real figures", async () => {
  const o = ok(await owner.get(`${A}/overview`));
  assert.equal(o.students.registered, 4);
  assert.equal(o.certificates.valid, 1);
  assert.equal(o.certificates.revoked, 1);
  assert.ok(o.students.active >= 2);
  assert.ok(o.daily.length === 30 && o.daily.some((d) => d.learners > 0));
  const l1 = o.lessonStats.find((l) => l.id === S.l1);
  assert.deepEqual([l1.sat, l1.passed, l1.failed, l1.passRate], [2, 1, 1, 50]);
  const f = ok(await owner.get(`${A}/overview?course=${S.course}&module=${S.m1}&lesson=${S.l1}&from=2020-01-01&to=2020-01-02`));
  assert.deepEqual([f.exams.attempts, f.lessonStats.length, f.lessons.total], [0, 1, 1]);
  const log = ok(await owner.get(`${A}/activity?area=retake`));
  assert.deepEqual(log.entries.map((e) => e.action), ["retake.approved", "retake.rejected"]);
  assert.ok(ok(await owner.get(`${A}/playback-flags`)).total >= 2);
});

test("settings are validated; the storage check finds missing files", async () => {
  refused(await owner.put(`${A}/settings`).send({ pass_percent: 500 }), 422);
  ok(await owner.put(`${A}/settings`).send({ certificate_signatory: "Test Signatory", max_upload_mb: 100 }));
  refused(await content.post(`${A}/uploads`).send({ fileName: "a.mp4", bytes: 200 * 1024 * 1024 }), 422, /100 MB/);
  assert.equal(ok(await owner.get(`${A}/settings`)).system.processor.available, true);
  let c = ok(await owner.post(`${A}/storage/check`));
  assert.deepEqual(c.problems, []);
  const row = await db.one("SELECT hls_prefix FROM uni_video_versions WHERE id = (SELECT current_version_id FROM uni_videos WHERE id = :v)", { v: S.v3 });
  await storage.driver().remove(`${row.hls_prefix}/v0/seg_00001.ts`);
  c = ok(await owner.post(`${A}/storage/check`));
  assert.match(c.problems[0].problem, /Process the video again/);
  ok(await content.post(`${A}/videos/${S.v3}/retry`));
  await worker.drain();
  assert.deepEqual(ok(await owner.post(`${A}/storage/check`)).problems, []);
});

test("abandoned uploads and orphaned files are cleaned up; learner records are not", async () => {
  const u = await upload(content, S.videoB, { title: "Abandoned", fingerprint: "abandoned" });
  await db.query("UPDATE uni_uploads SET last_chunk_at = DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 4 DAY) WHERE id = :id", { id: u.id });
  const orphan = storage.driver().pathFor("university/hls/999999-dead");
  fs.mkdirSync(orphan, { recursive: true });
  fs.utimesSync(orphan, new Date(Date.now() - 3 * 864e5), new Date(Date.now() - 3 * 864e5));
  const progress = (await db.one("SELECT COUNT(*) AS c FROM uni_lesson_progress")).c;
  await jobs.enqueue("university.cleanup", {});
  await jobs.drain();
  assert.equal(ok(await content.get(`${A}/videos/${u.videoId}`)).video.status, "failed");
  assert.ok(!fs.existsSync(storage.driver().pathFor(`university/uploads/${u.id}`)));
  assert.ok(!fs.existsSync(orphan));
  assert.equal((await db.one("SELECT COUNT(*) AS c FROM uni_lesson_progress")).c, progress);
  // An unpublished video can be deleted with its files; the history stays.
  const key = (await db.one("SELECT source_key FROM uni_video_versions WHERE video_id = :v AND files_removed_at IS NULL AND source_key IS NOT NULL LIMIT 1", { v: S.v3 })).source_key;
  assert.ok(await storage.driver().exists(key));
  const w = await uploadAndProcess(content, S.videoB, { title: "To delete", fingerprint: "delete-me" });
  const f = await db.one("SELECT source_key, hls_prefix FROM uni_video_versions WHERE video_id = :v", { v: w.videoId });
  ok(await content.del(`${A}/videos/${w.videoId}`));
  assert.ok(!(await storage.driver().exists(f.source_key)) && !(await storage.driver().exists(`${f.hls_prefix}/master.m3u8`)));
  refused(await content.get(`${A}/videos/${w.videoId}`), 404);
  assert.ok(Number((await db.one("SELECT COUNT(*) AS c FROM audit_logs WHERE entity_type = 'university_video' AND entity_id = :v", { v: String(w.videoId) })).c) >= 3);
});

test("SEO: the course page has its own metadata, learner pages are not indexed", async () => {
  const seo = require("../src/modules/seo/seo.js");
  const meta = (p) => seo.metaFor({ path: p, protocol: "https", get: () => "www.ixitek.com" });
  assert.match((await meta("/university/courses/fiber-optics-test")).title, /^Fiber Optics Test \| Ixitek University$/);
  assert.equal((await meta("/university/courses/nope")).status, 404);
  assert.equal((await meta("/university/learn/fiber-optics-test")).noindex, true);
  assert.match((await request(server).get("/sitemap.xml")).text, /\/university\/courses\/fiber-optics-test</);
});

test("video keys stay readable when MEDIA_KEY_SECRET is added later", () => {
  const keys = require("../src/modules/university/media/keys.js");
  const before = process.env.MEDIA_KEY_SECRET;
  try {
    delete process.env.MEDIA_KEY_SECRET;
    const old = keys.seal(Buffer.from("0123456789abcdef"));
    process.env.MEDIA_KEY_SECRET = "a-separate-secret-for-video-keys-0001";
    assert.equal(keys.open(old).toString(), "0123456789abcdef");
    const fresh = keys.seal(Buffer.from("fedcba9876543210"));
    assert.notEqual(fresh.kid, old.kid);
    process.env.MEDIA_KEY_SECRET = "another-secret-that-never-sealed-it-02";
    assert.throws(() => keys.open(fresh), /different MEDIA_KEY_SECRET/);
  } finally {
    if (before === undefined) delete process.env.MEDIA_KEY_SECRET; else process.env.MEDIA_KEY_SECRET = before;
  }
});

test("a course published module by module: no certificate before the last lesson, then one by role", async () => {
  // As in the course plan: shared lessons first, then lessons for one role only.
  const certificates = [{ title: "Ixitek Sales Engineer" }, { title: "Ixitek Technical Support Engineer" }];
  refused(await content.post(`${A}/courses/import`).send({ format: "ixitek-university-course/1", course: { title: "Roles", certificates: [certificates[0], certificates[0]] }, modules: [] }), 400, /twice/);
  const lesson = (title, tracks) => ({ title, completionRule: "video_only", tracks });
  const imported = ok(await content.post(`${A}/courses/import`).send({
    format: "ixitek-university-course/1", course: { title: "Roles", moreComing: true, certificates },
    modules: [{ title: "Shared", lessons: [lesson("One"), lesson("Two")] }, { title: "By role", lessons: [lesson("Sell", ["ixitek-sales-engineer"]), lesson("Test", ["ixitek-technical-support-engineer"]), lesson("Handover")] }],
  }), 201);
  const get = async () => ok(await content.get(`${A}/courses/${imported.id}`)).course;
  let c = await get();
  assert.deepEqual([c.moreComing, c.certificates.map((x) => x.key)], [true, ["ixitek-sales-engineer", "ixitek-technical-support-engineer"]]);
  const L = Object.fromEntries(c.modules.flatMap((m) => m.lessons).map((l) => [l.title, l]));
  assert.deepEqual([L.One.tracks, L.Sell.tracks, L.Sell.certificates.length], [[], ["ixitek-sales-engineer"], 2]);
  const v = await uploadAndProcess(content, S.videoB, { title: "Roles video", fingerprint: "roles" });
  for (const l of Object.values(L)) ok(await content.post(`${A}/videos/${v.videoId}/assign`).send({ lessonId: l.id, mode: "also" }));

  // Only lesson one goes live.
  ok(await content.post(`${A}/lessons/${L.One.id}/publish`).send({}));
  ok(await content.post(`${A}/modules/${c.modules[0].id}/publish`).send({}));
  ok(await content.post(`${A}/courses/${c.id}/publish`).send({}));
  const page = ok(await request(server).get(`${U}/courses/roles`)).course;
  assert.deepEqual([page.lessons, page.moreComing, page.certificates.map((x) => x.title)], [1, true, certificates.map((x) => x.title)]);
  const all = [[0, 6000], [6000, 12500]];
  const mine = async (l) => ok(await l.get(`${U}/learn/roles`)).course;
  const sales = await learner("Sana Sales", "9845000101", "sana@example.com");
  const tech = await learner("Tej Tech", "9845000102", "tej@example.com");
  for (const l of [sales, tech]) {
    ok(await l.post(`${U}/courses/roles/enroll`), 201);
    await play(l, L.One.id, all);
    const m = await mine(l);
    assert.deepEqual([m.status, m.lessonsCompleted, m.lessonsTotal, m.certificateNo], ["active", 1, 1, null], "every open lesson is done, but the course is not");
  }
  refused(await sales.post(`${U}/courses/roles/certificate`).send({ certificate: "ceo" }), 400);
  assert.equal(ok(await sales.post(`${U}/courses/roles/certificate`).send({ certificate: "ixitek-sales-engineer" })).course.track, "ixitek-sales-engineer");

  // The rest goes live. "keep" does not leave learners behind on the unfinished course.
  const publish = (body = {}) => content.post(`${A}/courses/${c.id}/publish`).send({ includeReady: true, transition: "keep", ...body });
  for (const n of ["Two", "Sell", "Test", "Handover"]) ok(await content.post(`${A}/lessons/${L[n].id}/publish`).send({ transition: "keep" }));
  ok(await publish());
  await worker.drain();
  const names = (m) => m.modules.flatMap((x) => x.lessons.map((l) => l.title));
  assert.deepEqual(names(await mine(sales)), ["One", "Two", "Sell", "Handover"]);
  assert.deepEqual(names(await mine(tech)), ["One", "Two", "Handover"], "before choosing, only the shared lessons");
  refused(await sales.post(`${U}/lessons/${L.Test.id}/open`), 404);
  for (const n of ["Two", "Sell", "Handover"]) await play(sales, L[n].id, all);
  assert.deepEqual([(await mine(sales)).status, (await mine(sales)).certificateNo], ["active", null], "still announced as unfinished");

  // Course complete: the finished learner gets the certificate without doing anything.
  ok(await content.put(`${A}/courses/${c.id}`).send({ moreComing: false }));
  c = await get();
  assert.equal(c.hasChanges, true);
  ok(await publish());
  await worker.drain();
  const s = await mine(sales);
  assert.equal(s.status, "completed");
  const cert = ok(await request(server).get(`${U}/certificates/${s.certificateNo}`)).certificate;
  assert.deepEqual([cert.award, cert.course, cert.holder], ["Ixitek Sales Engineer", "Roles", "Sana Sales"]);
  refused(await sales.post(`${U}/courses/roles/certificate`).send({ certificate: "ixitek-technical-support-engineer" }), 409, /finished/);
  await jobs.drain();
  const mail = await db.one("SELECT subject FROM email_messages WHERE template = 'university_certificate' AND to_email = 'sana@example.com'");
  assert.equal(mail.subject, "Your certificate: Ixitek Sales Engineer");

  // The other role: nothing before the choice, then only its own lessons are needed.
  for (const n of ["Two", "Handover"]) await play(tech, L[n].id, all);
  assert.equal((await mine(tech)).certificateNo, null, "no certificate without a choice");
  const t1 = ok(await tech.post(`${U}/courses/roles/certificate`).send({ certificate: "ixitek-technical-support-engineer" })).course;
  assert.deepEqual([t1.status, names(t1)], ["active", ["One", "Two", "Test", "Handover"]]);
  await play(tech, L.Test.id, all);
  const t2 = await mine(tech);
  assert.equal(ok(await request(server).get(`${U}/certificates/${t2.certificateNo}`)).certificate.award, "Ixitek Technical Support Engineer");
  const pdf = await tech.get(`${U}/certificates/${t2.certificateNo}/pdf`).buffer(true).parse((res, cb) => { const d = []; res.on("data", (x) => d.push(x)); res.on("end", () => cb(null, Buffer.concat(d))); });
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
  if (process.env.KEEP_CERT) fs.writeFileSync(process.env.KEEP_CERT, pdf.body);

  // Renaming a certificate keeps lessons and learners; export, import and copy carry everything.
  ok(await content.put(`${A}/courses/${c.id}`).send({ certificates: [{ ...c.certificates[0], title: "Sales Engineer (Ixitek)" }, c.certificates[1]] }));
  const file = ok(await content.get(`${A}/courses/${c.id}/file`));
  assert.deepEqual([file.course.certificates[0], file.modules[1].lessons[0].tracks, file.course.moreComing], [{ key: "ixitek-sales-engineer", title: "Sales Engineer (Ixitek)" }, ["ixitek-sales-engineer"], false]);
  const copy = ok(await content.post(`${A}/courses/${c.id}/duplicate`).send({}), 201);
  assert.deepEqual(ok(await content.get(`${A}/courses/${copy.id}`)).course.modules[1].lessons.map((l) => l.tracks.length), [1, 1, 0]);
});

test("the preview picture also works on servers with more than 64 processor cores", async () => {
  // This ffmpeg behaves as on such a server: 96 threads unless a limit is given after the input.
  const real = ffmpeg.binary().path;
  const fake = path.join(TMP, "ffmpeg-96-cores.js");
  fs.writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), i = a.indexOf("-i");
if (i >= 0) a.splice(i + 2, 0, "-threads", "96");
const r = require("child_process").spawnSync(${JSON.stringify(real)}, a, { stdio: "inherit" });
process.exit(r.status);
`, { mode: 0o755 });
  const script = `const f = require(${JSON.stringify(path.resolve(__dirname, "../src/modules/university/media/ffmpeg.js"))}); f.poster(process.argv[1], process.argv[2], 3000).then(() => process.exit(f.binary().path === process.env.FFMPEG_PATH ? 0 : 3), (e) => (console.error(e.message), process.exit(1)));`;
  const out = path.join(TMP, "poster.jpg");
  const r = require("child_process").spawnSync(process.execPath, ["-e", script, S.videoA, out], { env: { ...process.env, FFMPEG_PATH: fake }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.statSync(out).size > 1000);
});
