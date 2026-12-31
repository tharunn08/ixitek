// /api/admin/university — the management API behind the 13 admin pages.
// Uses the existing admin login, CSRF protection and role permissions:
//   university.read · content · publish · students · certificates · reports · settings
const express = require("express");
const multer = require("multer");
const { requireAuth } = require("../../middleware/auth.js");
const { requirePermission, can } = require("../../core/rbac.js");
const { query, one, json } = require("../../core/db.js");
const { ah, badRequest, notFound, forbidden } = require("../../core/errors.js");
const { paging } = require("../../core/paging.js");
const storage = require("../../core/storage.js");
const { config } = require("../../core/config.js");
const { str, idOf, dateOrNull, row, log } = require("./content/common.js");
const courses = require("./content/courses.js");
const publishing = require("./content/publishing.js");
const versions = require("./content/versions.js");
const files = require("./content/files.js");
const uploads = require("./media/uploads.js");
const videos = require("./media/videos.js");
const vtt = require("./media/vtt.js");
const ffmpeg = require("./media/ffmpeg.js");
const worker = require("./media/worker.js");
const progress = require("./learning/progress.js");
const students = require("./learning/students.js");
const exams = require("./learning/exams.js");
const certificates = require("./learning/certificates.js");
const views = require("./learning/views.js");
const reports = require("./reports.js");
const options = require("./options.js");

const router = express.Router();
router.use(requireAuth, requirePermission("admin.access", "university.read"));
router.use((req, res, next) => (res.set("Cache-Control", "private, no-store"), next()));

const content = requirePermission("university.content");
const publish = requirePermission("university.publish");
const manageStudents = requirePermission("university.students");
const manageCertificates = requirePermission("university.certificates");
const exportReports = requirePermission("university.reports");
const manageSettings = requirePermission("university.settings");
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } }).single("file");
const resourceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } }).single("file");

const ctx = (req) => ({ req, user: req.user, note: str(req.body && (req.body.note || req.body.reason), 500) || null });
/** Publishing choices shared by every publish call. */
const how = (req) => ({ transition: req.body?.transition, refreshExams: Boolean(req.body?.refreshExams), includeReady: Boolean(req.body?.includeReady) });
const done = (res, extra = {}) => res.json({ ok: true, ...extra });

// ── Overview, tree, reports ──
router.get("/overview", ah(async (req, res) => res.json(await reports.overview(req.query))));
router.get("/tree", ah(async (req, res) => res.json({ courses: await courses.tree() })));
router.get("/reports", ah(async (req, res) => {
  const f = reports.filters(req.query);
  res.json({ courses: await reports.courseStats(f), lessons: await reports.lessonStats(f) });
}));
router.get("/reports/:type.xlsx", exportReports, ah(async (req, res) => {
  const buf = await reports.exportXlsx(req.params.type, req.query);
  await log(ctx(req), "report.exported", "report", req.params.type, { after: { filters: req.query } });
  res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="ixitek-university-${req.params.type}-${new Date().toISOString().slice(0, 10)}.xlsx"` }).send(buf);
}));

// ── Courses ──
router.get("/courses", ah(async (req, res) => res.json({ courses: await courses.listCourses(req.query) })));
router.post("/courses", content, ah(async (req, res) => res.status(201).json({ id: await courses.createCourse(req.body, ctx(req)) })));
router.post("/courses/import", content, ah(async (req, res) => res.status(201).json(await courses.importCourse(req.body, ctx(req)))));
router.put("/courses/order", content, ah(async (req, res) => done(res, await courses.reorder("course", null, req.body.ids, ctx(req)))));
router.get("/courses/:id", ah(async (req, res) => res.json({ course: await courses.courseDetail(req.params.id) })));
router.put("/courses/:id", content, ah(async (req, res) => (await courses.updateCourse(req.params.id, req.body, ctx(req)), res.json({ course: await courses.courseDetail(req.params.id) }))));
router.post("/courses/:id/images/:kind", content, imageUpload, ah(async (req, res) => {
  if (!["thumb", "banner"].includes(req.params.kind)) throw badRequest("Unknown image.");
  await row("course", req.params.id);
  const img = await files.readImage(req.file, { width: req.params.kind === "banner" ? 1920 : 1280 });
  const id = await files.save({ ...img, name: req.file.originalname.slice(0, 200) }, "university_image", req.user.id);
  await courses.setCourseImage(req.params.id, req.params.kind, id, ctx(req));
  res.status(201).json({ fileId: id });
}));
router.delete("/courses/:id/images/:kind", content, ah(async (req, res) => (await courses.setCourseImage(req.params.id, req.params.kind, null, ctx(req)), done(res))));
router.post("/courses/:id/duplicate", content, ah(async (req, res) => res.status(201).json(await courses.duplicateCourse(req.params.id, req.body, ctx(req)))));
router.get("/courses/:id/file", content, ah(async (req, res) => {
  const data = await courses.exportCourse(req.params.id, ctx(req));
  res.set("Content-Disposition", `attachment; filename="course-${idOf(req.params.id)}.json"`).json(data);
}));
router.post("/courses/:id/publish", publish, ah(async (req, res) => done(res, await publishing.publishCourse(req.params.id, ctx(req), how(req)))));
router.get("/courses/:id/preview", ah(async (req, res) => res.json(await views.previewCourse(req.params.id))));
router.post("/courses/:id/modules", content, ah(async (req, res) => res.status(201).json({ id: await courses.createModule(req.params.id, req.body, ctx(req)) })));
router.put("/courses/:id/modules/order", content, ah(async (req, res) => done(res, await courses.reorder("module", req.params.id, req.body.ids, ctx(req)))));

// ── Modules ──
router.put("/modules/:id", content, ah(async (req, res) => (await courses.updateModule(req.params.id, req.body, ctx(req)), done(res))));
router.post("/modules/:id/publish", publish, ah(async (req, res) => done(res, await publishing.publishModule(req.params.id, ctx(req), how(req)))));
router.post("/modules/:id/lessons", content, ah(async (req, res) => res.status(201).json({ id: await courses.createLesson(req.params.id, req.body, ctx(req)) })));
router.put("/modules/:id/lessons/order", content, ah(async (req, res) => done(res, await courses.reorder("lesson", req.params.id, req.body.ids, ctx(req)))));

// ── Lessons ──
router.get("/lessons", ah(async (req, res) => {
  const where = ["1 = 1"];
  const p = {};
  if (idOf(req.query.course)) (where.push("m.course_id = :c"), (p.c = idOf(req.query.course)));
  if (idOf(req.query.module)) (where.push("m.id = :m"), (p.m = idOf(req.query.module)));
  if (["draft", "published", "archived"].includes(req.query.status)) (where.push("l.status = :s"), (p.s = req.query.status));
  else where.push("l.status <> 'archived' AND m.status <> 'archived' AND c.status <> 'archived'");
  if (str(req.query.q, 100)) (where.push("l.title LIKE :q"), (p.q = `%${str(req.query.q, 100)}%`));
  res.json({ lessons: await courses.lessonRows(where.join(" AND "), p) });
}));
router.get("/lessons/:id", ah(async (req, res) => res.json({ lesson: await courses.lessonDetail(req.params.id) })));
router.put("/lessons/:id", content, ah(async (req, res) => (await courses.updateLesson(req.params.id, req.body, ctx(req)), res.json({ lesson: await courses.lessonDetail(req.params.id) }))));
router.post("/lessons/:id/move", content, ah(async (req, res) => (await courses.moveLesson(req.params.id, req.body.moduleId, ctx(req)), done(res))));
router.post("/lessons/:id/publish", publish, ah(async (req, res) => done(res, await publishing.publishLesson(req.params.id, ctx(req), how(req)))));
router.post("/lessons/:id/resources", content, resourceUpload, ah(async (req, res) => {
  await row("lesson", req.params.id);
  const f = files.readResource(req.file);
  const fileId = await files.save(f, "university_resource", req.user.id);
  res.status(201).json({ id: await courses.addResource(req.params.id, { title: str(req.body.title, 200) || f.name.replace(/\.[^.]+$/, ""), fileId }, ctx(req)) });
}));
router.put("/lessons/:id/resources/:rid", content, ah(async (req, res) => (await courses.updateResource(req.params.id, req.params.rid, req.body, ctx(req)), done(res))));
router.delete("/lessons/:id/resources/:rid", content, ah(async (req, res) => (await courses.removeResource(req.params.id, req.params.rid, ctx(req)), done(res))));
router.get("/lessons/:id/resources/:rid/file", ah(async (req, res, next) => {
  const r = await one("SELECT file_id FROM uni_lesson_resources WHERE id = :r AND lesson_id = :l", { r: idOf(req.params.rid), l: idOf(req.params.id) });
  const f = r && (await files.find(r.file_id));
  if (!f) throw notFound("Download not found.");
  // A PDF can open in the browser; everything else is a download.
  files.send(res, next, f, { download: !(req.query.view && f.mime === "application/pdf") });
}));
router.get("/lessons/:id/preview", ah(async (req, res) => res.json({ lesson: await views.previewLesson(req.params.id) })));
router.post("/lessons/:id/preview/playback", ah(async (req, res) => res.status(201).json(await views.previewPlayback(req.user, req.params.id, req))));
router.post("/lessons/:id/preview/exam", content, ah(async (req, res) => res.json(await views.previewExam(req.params.id, req.body || {}))));

// Unpublish (→ draft), archive, take out of the archive, schedule — same rules for every type.
const TYPE = { courses: "course", modules: "module", lessons: "lesson", videos: "video" };
router.post("/:type(courses|modules|lessons|videos)/:id/status", publish, ah(async (req, res) => done(res, await publishing.setStatus(TYPE[req.params.type], req.params.id, req.body.status, ctx(req), how(req)))));
router.put("/:type(courses|lessons)/:id/schedule", publish, ah(async (req, res) => done(res, await publishing.schedule(TYPE[req.params.type], req.params.id, dateOrNull(req.body.publishAt, "publishAt"), ctx(req)))));

// ── Exams and question bank ──
router.get("/exams/:lessonId", content, ah(async (req, res) => res.json({ exam: await courses.examJson(req.params.lessonId) })));
router.put("/exams/:lessonId", content, ah(async (req, res) => (await courses.updateExam(req.params.lessonId, req.body, ctx(req)), res.json({ exam: await courses.examJson(req.params.lessonId) }))));
router.post("/exams/:lessonId/publish", publish, ah(async (req, res) => done(res, await publishing.publishExam(req.params.lessonId, ctx(req), how(req)))));
router.post("/exams/:lessonId/questions", content, ah(async (req, res) => res.status(201).json({ id: await courses.saveQuestion(req.params.lessonId, null, req.body, ctx(req)) })));
router.put("/exams/:lessonId/questions/order", content, ah(async (req, res) => (await courses.reorderQuestions(req.params.lessonId, req.body.ids, ctx(req)), done(res))));
router.put("/exams/:lessonId/questions/:qid", content, ah(async (req, res) => done(res, { id: await courses.saveQuestion(req.params.lessonId, req.params.qid, req.body, ctx(req)) })));
router.delete("/exams/:lessonId/questions/:qid", content, ah(async (req, res) => (await courses.removeQuestion(req.params.lessonId, req.params.qid, ctx(req)), done(res))));

// ── Version history ──
router.get("/versions/:type(course|module|lesson|exam|video)/:id", ah(async (req, res) => {
  let id = idOf(req.params.id);
  if (req.params.type === "exam") id = (await one("SELECT id FROM uni_exams WHERE lesson_id = :l", { l: id }))?.id;
  if (!id) throw notFound();
  res.json({ versions: await versions.history(req.params.type, id) });
}));
router.get("/versions/:id", content, ah(async (req, res) => {
  const v = await versions.get(idOf(req.params.id));
  // A course version is shown with its modules, lessons and exams resolved.
  const out = { id: v.id, type: v.type, version: v.no, at: v.createdAt, by: v.createdBy, note: v.note, snapshot: v.snapshot };
  if (v.type === "course") {
    const map = await versions.getMany(v.snapshot.modules.flatMap((m) => [m.v, ...m.lessons.map((l) => l.v)]));
    out.outline = v.snapshot.modules.map((m) => ({ title: map.get(m.v).snapshot.title, version: map.get(m.v).no, lessons: m.lessons.map((l) => ({ title: map.get(l.v).snapshot.title, version: map.get(l.v).no })) }));
  }
  if (v.type === "lesson") {
    const map = await versions.getMany([v.snapshot.videoV, v.snapshot.examV]);
    const vid = map.get(v.snapshot.videoV);
    const ex = map.get(v.snapshot.examV);
    out.linked = { video: vid ? { title: vid.snapshot.title, version: vid.no, durationMs: vid.snapshot.durationMs } : null, exam: ex ? { version: ex.no, questions: ex.snapshot.questions.length } : null };
  }
  if (v.type === "video") out.snapshot = { ...v.snapshot, captions: v.snapshot.captions.map((c) => ({ language: c.language, label: c.label, isDefault: c.isDefault })) };
  res.json({ version: out });
}));
router.post("/versions/:id/restore", publish, ah(async (req, res) => done(res, await publishing.restore(idOf(req.params.id), ctx(req), how(req)))));

// ── Video uploads (resumable) ──
router.get("/uploads", content, ah(async (req, res) => res.json({ uploads: await uploads.mine(ctx(req)) })));
router.post("/uploads", content, ah(async (req, res) => {
  if (req.body.publishWhenReady && !(await can(req.user, "university.publish"))) throw forbidden("You can upload videos, but publishing needs the University publish permission.");
  res.status(201).json({ upload: await uploads.start(req.body, ctx(req)) });
}));
router.get("/uploads/:id", content, ah(async (req, res) => res.json({ upload: await uploads.status(req.params.id, ctx(req)) })));
router.put("/uploads/:id/chunks/:n", content, express.raw({ type: "application/octet-stream", limit: uploads.CHUNK_BYTES + 1024 }), ah(async (req, res) => res.json(await uploads.chunk(req.params.id, req.params.n, req.body, ctx(req)))));
router.post("/uploads/:id/complete", content, ah(async (req, res) => done(res, await uploads.complete(req.params.id, ctx(req)))));
router.delete("/uploads/:id", content, ah(async (req, res) => res.json(await uploads.cancel(req.params.id, ctx(req)))));

// ── Video library ──
router.get("/videos", ah(async (req, res) => res.json(await videos.list(req))));
router.get("/videos/progress", ah(async (req, res) => res.json({ videos: await videos.progress(String(req.query.ids || "").split(",")) })));
router.post("/videos/bulk-assign", content, ah(async (req, res) => done(res, await videos.bulkAssign(req.body.assignments, ctx(req)))));
router.get("/videos/:id", ah(async (req, res) => res.json({ video: await videos.detail(req.params.id) })));
router.put("/videos/:id", content, ah(async (req, res) => (await videos.update(req.params.id, req.body, ctx(req)), res.json({ video: await videos.detail(req.params.id) }))));
router.post("/videos/:id/assign", content, ah(async (req, res) => (await videos.assign(req.params.id, req.body, ctx(req)), done(res))));
router.post("/videos/:id/retry", content, ah(async (req, res) => (await videos.retry(req.params.id, ctx(req)), done(res))));
router.post("/videos/:id/publish", publish, ah(async (req, res) => {
  const reset = Boolean(req.body?.resetProgress);
  if (reset && !(await can(req.user, "university.settings"))) throw forbidden("Resetting learner progress needs the University settings permission.");
  if (reset && str(req.body.note, 500).length < 3) throw badRequest("Enter a reason for resetting learner progress.");
  done(res, await publishing.publishVideo(req.params.id, ctx(req), { ...how(req), resetProgress: reset }));
}));
router.delete("/videos/:id", content, ah(async (req, res) => (await videos.remove(req.params.id, ctx(req)), done(res))));
router.delete("/videos/:id/versions/:vid/files", content, ah(async (req, res) => (await videos.removeVersionFiles(req.params.id, req.params.vid, ctx(req)), done(res))));
router.post("/videos/:id/preview", ah(async (req, res) => {
  const v = await row("video", req.params.id);
  const want = idOf(req.body?.versionId) || v.current_version_id;
  const f = await one("SELECT id FROM uni_video_versions WHERE id = :f AND video_id = :v", { f: want, v: v.id });
  if (!f) throw notFound("That file was not found.");
  const caps = await query("SELECT language, label, is_default FROM uni_video_captions WHERE video_id = :v ORDER BY language", { v: v.id });
  res.status(201).json(await progress.startPreview(req.user, f.id, caps.map((c) => ({ language: c.language, label: c.label, isDefault: Boolean(c.is_default) })), req));
}));
router.get("/videos/:id/thumb", ah(async (req, res, next) => {
  const v = await row("video", req.params.id);
  const c = await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: idOf(req.query.version) || v.current_version_id });
  const key = c && String(c.video_id) === String(v.id) && videos.thumbKey(c);
  if (!key || !(await storage.driver().exists(key))) throw notFound("No thumbnail yet.");
  res.set({ "Content-Type": key.endsWith(".webp") ? "image/webp" : key.endsWith(".png") ? "image/png" : "image/jpeg", "Cache-Control": "private, max-age=60" });
  storage.driver().stream(key).on("error", next).pipe(res);
}));
router.post("/videos/:id/thumb", content, imageUpload, ah(async (req, res) => (await videos.setThumb(req.params.id, await files.readImage(req.file, { width: 1280 }), ctx(req)), done(res))));
router.delete("/videos/:id/thumb", content, ah(async (req, res) => (await videos.setThumb(req.params.id, null, ctx(req)), done(res))));
router.put("/videos/:id/captions", content, ah(async (req, res) => (await videos.saveCaption(req.params.id, req.body, ctx(req)), res.json({ video: await videos.detail(req.params.id) }))));
router.delete("/videos/:id/captions/:lang", content, ah(async (req, res) => (await videos.removeCaption(req.params.id, req.params.lang, ctx(req)), done(res))));
/** Check a caption file and return its cues for the editor. */
router.post("/captions/parse", content, ah(async (req, res) => res.json({ cues: vtt.parse(req.body.text) })));
router.get("/files/:id", ah(async (req, res, next) => {
  const f = /^\d+$/.test(req.params.id) ? await files.find(req.params.id) : null;
  if (!f || f.purpose !== "university_image") throw notFound("Image not found.");
  files.send(res, next, f, { cache: "private, max-age=300" });
}));

// ── Students, enrolments, retakes ──
router.get("/students", ah(async (req, res) => res.json(await students.list(req))));
router.get("/students/:id", ah(async (req, res) => res.json({ student: await students.detail(req.params.id) })));
router.get("/students/:id/timeline", ah(async (req, res) => res.json(await students.timeline(req.params.id, req))));
router.put("/students/:id", manageStudents, ah(async (req, res) => (await students.update(req.params.id, req.body, ctx(req)), done(res))));
router.post("/students/:id/status", manageStudents, ah(async (req, res) => (await students.setStatus(req.params.id, req.body, ctx(req)), done(res))));
router.get("/enrollments", ah(async (req, res) => res.json(await students.listEnrollments(req))));
router.post("/enrollments", manageStudents, ah(async (req, res) => res.status(201).json(await students.adminEnroll(req.body, ctx(req)))));
router.post("/enrollments/:id/status", manageStudents, ah(async (req, res) => (await students.setEnrollmentStatus(req.params.id, req.body, ctx(req)), done(res))));
router.post("/enrollments/:id/lessons/:lid/reset", manageSettings, ah(async (req, res) => (await students.resetLesson(req.params.id, req.params.lid, req.body.reason, ctx(req)), done(res))));
router.get("/attempts/:id", ah(async (req, res) => res.json(await exams.adminAttempt(req.params.id))));
router.get("/retakes", ah(async (req, res) => res.json(await exams.listRetakes(req))));
router.post("/retakes/:id/decision", manageStudents, ah(async (req, res) => (await exams.decideRetake(req.params.id, req.body, ctx(req)), done(res))));

// ── Certificates ──
router.get("/certificates", ah(async (req, res) => res.json(await certificates.list(req))));
router.post("/certificates/:id/revoke", manageCertificates, ah(async (req, res) => (await certificates.revoke(req.params.id, req.body.reason, ctx(req)), done(res))));
router.post("/certificates/:id/reissue", manageCertificates, ah(async (req, res) => done(res, await certificates.reissue(req.params.id, req.body.reason, ctx(req)))));

// ── Settings, storage check, activity log ──
router.get("/settings", ah(async (req, res) => {
  const bin = ffmpeg.binary();
  res.json({
    settings: await options.load(),
    system: {
      processor: bin ? { available: true, version: bin.version } : { available: false }, waiting: await worker.pending(), freeBytes: await storage.driver().freeBytes(),
      storagePersistent: config.storage.persistent, ownMediaSecret: Boolean(process.env.MEDIA_KEY_SECRET), emailConfigured: (await require("../email/emailService.js").status()).delivers,
      protection: { encryptedStreaming: true, signedUrls: true, watermark: true, drm: false },
    },
  });
}));
router.put("/settings", manageSettings, ah(async (req, res) => {
  const { before, after } = await options.save(req.body, req.user.id);
  await log(ctx(req), "settings.updated", "settings", "university", { before, after });
  res.json({ settings: after });
}));
router.post("/storage/check", manageSettings, ah(async (req, res) => res.json(await videos.verifyStorage())));
router.get("/activity", ah(async (req, res) => {
  const pg = paging(req, { def: 50, max: 200 });
  const where = ["action LIKE 'university.%'"];
  const p = {};
  const area = str(req.query.area, 40);
  if (/^[a-z_]+$/.test(area)) (where.push("action LIKE :a"), (p.a = `university.${area}.%`));
  const q = str(req.query.q, 100);
  if (q) (where.push("(actor_email LIKE :q OR action LIKE :q OR reason LIKE :q OR CAST(after_json AS CHAR) LIKE :q)"), (p.q = `%${q}%`));
  const f = reports.filters({ from: req.query.from, to: req.query.to });
  if (f.from) (where.push("created_at >= :from"), (p.from = f.from));
  if (f.to) (where.push("created_at < :to"), (p.to = f.to));
  const w = where.join(" AND ");
  const rows = await query(`SELECT id, actor_email, action, entity_type, entity_id, before_json, after_json, reason, ip, created_at FROM audit_logs WHERE ${w} ORDER BY id DESC ${pg.sql}`, p);
  const t = await one(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${w}`, p);
  res.json({ total: Number(t.n), page: pg.page, limit: pg.limit, entries: rows.map((r) => ({ id: String(r.id), at: r.created_at, by: r.actor_email || "system", action: r.action.replace(/^university\./, ""), entity: r.entity_type.replace(/^university_/, ""), entityId: r.entity_id, before: json(r.before_json), after: json(r.after_json), reason: r.reason, ip: r.ip })) });
}));
router.get("/playback-flags", ah(async (req, res) => {
  const pg = paging(req, { def: 25, max: 100 });
  const rows = await query(`SELECT f.*, s.id AS sid, s.name, s.email, l.title AS lesson FROM uni_playback_flags f LEFT JOIN uni_students s ON s.user_id = f.user_id LEFT JOIN uni_lessons l ON l.id = f.lesson_id ORDER BY f.id DESC ${pg.sql}`);
  const t = await one("SELECT COUNT(*) AS n FROM uni_playback_flags");
  res.json({ total: Number(t.n), page: pg.page, limit: pg.limit, flags: rows.map((f) => ({ id: String(f.id), at: f.created_at, kind: f.kind, details: json(f.details_json, {}), ip: f.ip, lesson: f.lesson, student: f.sid ? { id: String(f.sid), name: f.name, email: f.email } : null })) });
}));

module.exports = router;
