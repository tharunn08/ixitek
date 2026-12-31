// publishing.js — what learners see. Working copies are edited freely; only
// publishing (now, or at a scheduled time) turns them into a new immutable
// version. A course version is a manifest that pins the exact version of each
// module, lesson, exam and video, so every enrolment always has one exact,
// reproducible course.
const { query, one, tx, json } = require("../../../core/db.js");
const jobs = require("../../../core/jobs.js");
const { badRequest, conflict } = require("../../../core/errors.js");
const versions = require("./versions.js");
const options = require("../options.js");
const { row, log, str, invalid, applyOrder } = require("./common.js");

const s = (v) => (v === null || v === undefined ? null : String(v));

// ── Snapshots of the working copies ──
async function videoSnapshot(video, versionRow, conn) {
  const caps = await query("SELECT language, label, vtt, is_default FROM uni_video_captions WHERE video_id = :id ORDER BY language", { id: video.id }, conn);
  return {
    title: video.title, description: video.description || "", language: video.language,
    videoVersionId: s(versionRow.id), versionNo: versionRow.version_no, durationMs: Number(versionRow.duration_ms),
    captions: caps.map((c) => ({ language: c.language, label: c.label, vtt: c.vtt, isDefault: Boolean(c.is_default) })),
  };
}
async function examSnapshot(exam, conn) {
  const qs = await query("SELECT id, question, options_json, correct_index, explanation FROM uni_questions WHERE exam_id = :id AND removed_at IS NULL ORDER BY sort_order, id", { id: exam.id }, conn);
  return {
    questionCount: exam.question_count, durationMinutes: exam.duration_minutes, passPercent: exam.pass_percent,
    randomQuestions: Boolean(exam.random_questions), shuffleOptions: Boolean(exam.shuffle_options),
    questions: qs.map((q) => ({ id: s(q.id), question: q.question, options: json(q.options_json, []), correct: q.correct_index, explanation: q.explanation || "" })),
  };
}
const moduleSnapshot = (m) => ({ title: m.title, description: m.description || "", objectives: json(m.objectives_json, []) });
async function lessonSnapshot(l, { videoV, examV }, conn) {
  const res = await query(
    "SELECT r.id, r.title, r.file_id, f.original_name, f.mime, f.bytes FROM uni_lesson_resources r JOIN files f ON f.id = r.file_id WHERE r.lesson_id = :id AND r.removed_at IS NULL ORDER BY r.sort_order, r.id",
    { id: l.id }, conn
  );
  return {
    title: l.title, description: l.description || "", completionRule: l.completion_rule, watchPercent: l.watch_percent, videoId: s(l.video_id), videoV: s(videoV), examV: s(examV),
    resources: res.map((r) => ({ id: s(r.id), fileId: s(r.file_id), title: r.title, name: r.original_name, mime: r.mime, bytes: Number(r.bytes) })),
    ...(json(l.tracks_json, null) ? { tracks: json(l.tracks_json) } : {}),
  };
}
async function courseFields(c, conn) {
  const pre = await query("SELECT requires_course_id AS id FROM uni_course_prerequisites WHERE course_id = :id ORDER BY requires_course_id", { id: c.id }, conn);
  return {
    title: c.title, slug: c.slug, summary: c.summary, description: c.description || "", objectives: json(c.objectives_json, []), category: c.category, difficulty: c.difficulty,
    accessType: c.access_type, priceAmount: s(c.price_amount), priceCurrency: c.price_currency, estimatedMinutes: c.estimated_minutes,
    thumbFileId: s(c.thumb_file_id), bannerFileId: s(c.banner_file_id), prerequisites: pre.map((p) => s(p.id)),
    // Only when used, so courses published earlier do not look changed.
    ...(c.more_coming ? { moreComing: true } : {}), ...(json(c.certificates_json, []).length ? { certificates: json(c.certificates_json, []) } : {}),
  };
}
/** Published modules and lessons in their current order. */
async function manifest(courseId, conn) {
  const rows = await query(
    `SELECT m.id AS mid, m.published_version_id AS mv, l.id AS lid, l.published_version_id AS lv
       FROM uni_modules m JOIN uni_lessons l ON l.module_id = m.id AND l.status = 'published' AND l.published_version_id IS NOT NULL
      WHERE m.course_id = :c AND m.status = 'published' AND m.published_version_id IS NOT NULL
      ORDER BY m.sort_order, m.id, l.sort_order, l.id`,
    { c: courseId }, conn
  );
  const mods = [];
  for (const r of rows) {
    let m = mods.find((x) => x.id === s(r.mid));
    if (!m) mods.push((m = { id: s(r.mid), v: s(r.mv), lessons: [] }));
    m.lessons.push({ id: s(r.lid), v: s(r.lv) });
  }
  return mods;
}

/** Write a new version unless nothing changed. Returns { id, no, changed }. */
async function versionIfChanged({ type, entity, snapshot, ctx, note, restoredFromId }, conn) {
  if (entity.published_version_id) {
    const cur = await versions.get(type === "video" ? await latestVideoContentVersion(entity.id, conn) : entity.published_version_id, conn);
    if (cur.checksum === versions.checksum(snapshot) && !restoredFromId) return { id: cur.id, no: cur.no, changed: false };
  }
  const v = await versions.create({ type, id: entity.id, snapshot, note, restoredFromId, user: ctx.user }, conn);
  return { ...v, changed: true };
}
/** uni_videos.published_version_id points at the file; its content version is the newest `video` snapshot. */
async function latestVideoContentVersion(videoId, conn = null) {
  const r = await one("SELECT id FROM uni_versions WHERE entity_type = 'video' AND entity_id = :id ORDER BY version_no DESC LIMIT 1", { id: videoId }, conn);
  return r ? s(r.id) : null;
}

// ── What still has to be done before something can be published ──
async function lessonProblems(l, conn = null) {
  const out = [];
  if (!l.video_id) out.push("Add a video.");
  else {
    const v = await one(
      `SELECT v.status, v.published_version_id, cv.upload_status, cv.processing_status FROM uni_videos v LEFT JOIN uni_video_versions cv ON cv.id = v.current_version_id WHERE v.id = :id AND v.deleted_at IS NULL`,
      { id: l.video_id }, conn
    );
    if (!v) out.push("The video was deleted. Choose another one.");
    else if (v.status === "archived") out.push("The video is archived. Choose another one or restore it.");
    else if (!v.published_version_id && v.upload_status !== "uploaded") out.push("The video upload is not finished.");
    else if (!v.published_version_id && v.processing_status === "failed") out.push("Video processing failed. Retry it or upload another file.");
    else if (!v.published_version_id && v.processing_status !== "ready") out.push("The video is still processing.");
  }
  if (l.completion_rule === "video_and_exam") {
    const e = await one("SELECT e.question_count, (SELECT COUNT(*) FROM uni_questions q WHERE q.exam_id = e.id AND q.removed_at IS NULL) AS n FROM uni_exams e WHERE e.lesson_id = :id", { id: l.id }, conn);
    const n = e ? Number(e.n) : 0;
    if (!n) out.push("Add exam questions, or set the lesson to “video only”.");
    else if (e.question_count && e.question_count > n) out.push(`The exam asks ${e.question_count} questions but the bank has ${n}.`);
  }
  return out;
}

// ── Publishing ──
const note = (ctx, fallback) => str(ctx.note, 500) || fallback;

async function publishVideoIn(conn, video, ctx, { restoredFromId = null, versionRow = null } = {}) {
  const ver = versionRow || (video.current_version_id && (await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: video.current_version_id }, conn)));
  if (!ver || ver.processing_status !== "ready" || ver.files_removed_at) throw conflict(ver && ver.processing_status === "failed" ? "This video failed to process. Retry it or upload another file before publishing." : "This video is not ready yet. Publishing is possible once processing has finished.");
  const v = await versionIfChanged({ type: "video", entity: video, snapshot: await videoSnapshot(video, ver, conn), ctx, note: note(ctx, video.published_version_id ? "Video updated" : "First published"), restoredFromId }, conn);
  await query("UPDATE uni_videos SET status = 'published', published_version_id = :v, published_at = CURRENT_TIMESTAMP(3), updated_by = :u WHERE id = :id", { v: ver.id, u: ctx.user ? ctx.user.id : null, id: video.id }, conn);
  if (v.changed) await log(ctx, "video.published", "video", video.id, { after: { version: v.no, file: ver.version_no }, reason: ctx.note }, conn);
  return v;
}

/** Lessons whose *published* snapshot matches a JSON field, with their course. */
function publishedLessonsWhere(field, value, conn) {
  return query(
    `SELECT l.*, m.course_id FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id JOIN uni_versions v ON v.id = l.published_version_id
      WHERE l.status = 'published' AND JSON_UNQUOTE(JSON_EXTRACT(v.snapshot_json, '$.${field}')) = :v`,
    { v: String(value) }, conn
  );
}
/** New lesson version that changes only the given fields of the published one (draft edits are not leaked). */
async function patchPublishedLesson(conn, lesson, patch, ctx, why) {
  const cur = await versions.get(lesson.published_version_id, conn);
  const v = await versionIfChanged({ type: "lesson", entity: lesson, snapshot: { ...cur.snapshot, ...patch }, ctx, note: why }, conn);
  if (v.changed) await query("UPDATE uni_lessons SET published_version_id = :v WHERE id = :id", { v: v.id, id: lesson.id }, conn);
  return v;
}

/** Publish the newest ready file, details and captions of a video, and carry them into every published lesson that uses it. */
async function publishVideo(videoId, ctx, opts = {}) {
  return tx(async (conn) => {
    const video = await row("video", videoId, conn, { lock: true });
    if (video.status === "archived") throw conflict("This video is archived. Restore it from the archive first.");
    let versionRow = null;
    if (opts.videoVersionId) {
      versionRow = await one("SELECT * FROM uni_video_versions WHERE id = :v AND video_id = :id", { v: opts.videoVersionId, id: video.id }, conn);
      if (!versionRow) throw badRequest("That file does not belong to this video.");
      await query("UPDATE uni_videos SET current_version_id = :v WHERE id = :id", { v: versionRow.id, id: video.id }, conn);
    }
    const v = await publishVideoIn(conn, video, ctx, { versionRow, restoredFromId: opts.restoredFromId });
    const lessons = await publishedLessonsWhere("videoId", video.id, conn);
    const courses = new Set();
    for (const l of lessons) {
      const r = await patchPublishedLesson(conn, l, { videoV: v.id }, ctx, `Video “${video.title}” updated`);
      if (r.changed) courses.add(String(l.course_id));
      if (opts.resetProgress) await resetLessonVideoProgress(conn, l, ctx);
    }
    for (const c of courses) await release(conn, c, ctx, opts, `Video “${video.title}” updated`);
    return { version: v.no, changed: v.changed, lessons: lessons.length };
  });
}

/** Explicit admin reset. The previous state is kept in the learner timeline. */
async function resetLessonVideoProgress(conn, lesson, ctx) {
  await query(
    `INSERT INTO uni_learning_events (student_id, enrollment_id, course_id, lesson_id, event_type, data_json, actor_user_id)
     SELECT e.student_id, e.id, e.course_id, p.lesson_id, 'video_progress_reset',
            JSON_OBJECT('watchedPercent', p.watched_percent, 'positionMs', p.position_ms, 'videoVersionId', p.video_version_id, 'videoCompletedAt', p.video_completed_at, 'reason', :r), :u
       FROM uni_lesson_progress p JOIN uni_enrollments e ON e.id = p.enrollment_id
      WHERE p.lesson_id = :l AND p.completed_at IS NULL AND (p.watched_percent > 0 OR p.position_ms > 0)`,
    { l: lesson.id, u: ctx.user ? ctx.user.id : null, r: str(ctx.note, 300) }, conn
  );
  await query("UPDATE uni_lesson_progress SET watched_json = NULL, watched_percent = 0, position_ms = 0, video_completed_at = NULL WHERE lesson_id = :l AND completed_at IS NULL", { l: lesson.id }, conn);
}

async function publishExamIn(conn, lesson, ctx, { restoredFromId = null } = {}) {
  if (lesson.completion_rule !== "video_and_exam") return null;
  const exam = await one("SELECT * FROM uni_exams WHERE lesson_id = :id FOR UPDATE", { id: lesson.id }, conn);
  if (!exam) throw conflict("This lesson has no exam yet.");
  const snap = await examSnapshot(exam, conn);
  if (!snap.questions.length) throw conflict("Add at least one question before publishing the exam.");
  if (snap.questionCount && snap.questionCount > snap.questions.length) throw conflict(`The exam asks ${snap.questionCount} questions but the bank has ${snap.questions.length}.`);
  const v = await versionIfChanged({ type: "exam", entity: exam, snapshot: snap, ctx, note: note(ctx, exam.published_version_id ? "Exam updated" : "First published"), restoredFromId }, conn);
  if (v.changed) {
    await query("UPDATE uni_exams SET published_version_id = :v WHERE id = :id", { v: v.id, id: exam.id }, conn);
    await log(ctx, "exam.published", "exam", lesson.id, { after: { version: v.no, questions: snap.questions.length }, reason: ctx.note }, conn);
  }
  return v;
}

/**
 * Learners who already sat an exam keep the version they sat, also for
 * retakes. With refreshExams the admin explicitly moves those who have not
 * passed to the new version; it is recorded in each learner's timeline.
 */
async function refreshExamPins(conn, lesson, examV, ctx) {
  const params = { l: lesson.id, v: examV.id };
  await query(
    `INSERT INTO uni_learning_events (student_id, enrollment_id, course_id, lesson_id, event_type, data_json, actor_user_id)
     SELECT e.student_id, e.id, e.course_id, p.lesson_id, 'exam_updated', JSON_OBJECT('version', :no), :u
       FROM uni_lesson_progress p JOIN uni_enrollments e ON e.id = p.enrollment_id
      WHERE p.lesson_id = :l AND p.exam_passed_at IS NULL AND p.exam_version_id IS NOT NULL AND p.exam_version_id <> :v
        AND NOT EXISTS (SELECT 1 FROM uni_exam_attempts a WHERE a.enrollment_id = p.enrollment_id AND a.lesson_id = p.lesson_id AND a.status = 'in_progress')`,
    { ...params, no: examV.no, u: ctx.user ? ctx.user.id : null }, conn
  );
  await query(
    `UPDATE uni_lesson_progress p SET p.exam_version_id = NULL
      WHERE p.lesson_id = :l AND p.exam_passed_at IS NULL AND p.exam_version_id IS NOT NULL AND p.exam_version_id <> :v
        AND NOT EXISTS (SELECT 1 FROM uni_exam_attempts a WHERE a.enrollment_id = p.enrollment_id AND a.lesson_id = p.lesson_id AND a.status = 'in_progress')`,
    params, conn
  );
}

async function publishExam(lessonId, ctx, opts = {}) {
  return tx(async (conn) => {
    const l = await row("lesson", lessonId, conn, { lock: true });
    const v = await publishExamIn(conn, l, ctx, opts);
    if (!v) throw conflict("This lesson is set to “video only”, so its exam is not used.");
    if (opts.refreshExams) await refreshExamPins(conn, l, v, ctx);
    if (l.status === "published") {
      const m = await row("module", l.module_id, conn);
      const r = await patchPublishedLesson(conn, l, { examV: v.id }, ctx, "Exam updated");
      if (r.changed) await release(conn, m.course_id, ctx, opts, `Exam of “${l.title}” updated`);
    }
    return { version: v.no, changed: v.changed };
  });
}

async function publishLessonIn(conn, lessonId, ctx, { restoredFromId = null, refreshExams = false } = {}) {
  const l = await row("lesson", lessonId, conn, { lock: true });
  const problems = await lessonProblems(l, conn);
  if (problems.length) throw conflict(`“${l.title}” cannot be published yet. ${problems.join(" ")}`, { problems });
  const video = await row("video", l.video_id, conn, { lock: true });
  // A finished replacement stays unpublished until the admin publishes it in the Video Library.
  let videoV;
  if (video.published_version_id && video.status === "published") videoV = { id: await latestVideoContentVersion(video.id, conn) };
  else {
    const file = video.published_version_id ? await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: video.published_version_id }, conn) : null;
    videoV = await publishVideoIn(conn, video, { ...ctx, note: null }, { versionRow: file });
  }
  const examV = await publishExamIn(conn, l, ctx);
  if (examV && refreshExams) await refreshExamPins(conn, l, examV, ctx);
  const v = await versionIfChanged({ type: "lesson", entity: l, snapshot: await lessonSnapshot(l, { videoV: videoV.id, examV: examV && examV.id }, conn), ctx, note: note(ctx, l.published_version_id ? "Lesson updated" : "First published"), restoredFromId }, conn);
  await query("UPDATE uni_lessons SET status = 'published', published_version_id = :v, published_at = CURRENT_TIMESTAMP(3), publish_at = NULL, publish_error = NULL, updated_by = :u WHERE id = :id", { v: v.id, u: ctx.user ? ctx.user.id : null, id: l.id }, conn);
  const becameLive = l.status !== "published";
  if (v.changed || becameLive) await log(ctx, "lesson.published", "lesson", l.id, { before: { status: l.status }, after: { version: v.no }, reason: ctx.note }, conn);
  return { lesson: l, version: v.no, changed: v.changed || becameLive };
}

async function publishLesson(lessonId, ctx, opts = {}) {
  return tx(async (conn) => {
    const r = await publishLessonIn(conn, lessonId, ctx, opts);
    const m = await row("module", r.lesson.module_id, conn);
    if (r.changed) await release(conn, m.course_id, ctx, opts, `Lesson “${r.lesson.title}” published`);
    const c = await row("course", m.course_id, conn);
    const waiting = m.status !== "published" ? "module" : c.status !== "published" ? "course" : null;
    return { version: r.version, changed: r.changed, waitingFor: waiting };
  });
}

/** Publish every draft lesson of a module that is complete; incomplete ones stay drafts. */
async function publishReadyLessons(conn, moduleId, ctx) {
  const done = [];
  for (const l of await query("SELECT * FROM uni_lessons WHERE module_id = :id AND status = 'draft' ORDER BY sort_order, id", { id: moduleId }, conn)) {
    if ((await lessonProblems(l, conn)).length) continue;
    await publishLessonIn(conn, l.id, ctx);
    done.push(String(l.id));
  }
  return done;
}

async function publishModuleIn(conn, moduleId, ctx, { includeReady = false, restoredFromId = null } = {}) {
  const m = await row("module", moduleId, conn, { lock: true });
  const lessons = includeReady ? await publishReadyLessons(conn, m.id, ctx) : [];
  const v = await versionIfChanged({ type: "module", entity: m, snapshot: moduleSnapshot(m), ctx, note: note(ctx, m.published_version_id ? "Module updated" : "First published"), restoredFromId }, conn);
  await query("UPDATE uni_modules SET status = 'published', published_version_id = :v, published_at = CURRENT_TIMESTAMP(3), updated_by = :u WHERE id = :id", { v: v.id, u: ctx.user ? ctx.user.id : null, id: m.id }, conn);
  const changed = v.changed || m.status !== "published";
  if (changed) await log(ctx, "module.published", "module", m.id, { before: { status: m.status }, after: { version: v.no }, reason: ctx.note }, conn);
  return { module: m, version: v.no, changed: changed || lessons.length > 0, lessons };
}
async function publishModule(moduleId, ctx, opts = {}) {
  return tx(async (conn) => {
    const r = await publishModuleIn(conn, moduleId, ctx, opts);
    if (r.changed) await release(conn, r.module.course_id, ctx, opts, `Module “${r.module.title}” published`);
    return { version: r.version, changed: r.changed, publishedLessons: r.lessons.length };
  });
}

/**
 * New course version from the course's *published* details and the current
 * published lessons. Does nothing while the course itself is not live.
 */
async function release(conn, courseId, ctx, { transition } = {}, why = null, { fields = null, restoredFromId = null } = {}) {
  const c = await row("course", courseId, conn, { lock: true });
  if (!fields && !["published", "archived"].includes(c.status)) return null;
  const base = fields || (await versions.get(c.published_version_id, conn)).snapshot;
  const snapshot = { ...base, modules: await manifest(c.id, conn) };
  const v = await versionIfChanged({ type: "course", entity: c, snapshot, ctx, note: note(ctx, why || "Course updated"), restoredFromId }, conn);
  if (!v.changed) return v;
  await query("UPDATE uni_courses SET published_version_id = :v WHERE id = :id", { v: v.id, id: c.id }, conn);
  // While lessons are still being added, every learner follows the newest version.
  const mode = base.moreComing || (c.published_version_id && (await versions.get(c.published_version_id, conn)).snapshot.moreComing) ? "move" : ["move", "keep"].includes(transition) ? transition : (await options.load()).transition;
  if (mode === "move" && c.published_version_id) {
    // Learners who finished stay on the version they completed.
    const p = { v: v.id, c: c.id };
    await query(
      `INSERT INTO uni_learning_events (student_id, enrollment_id, course_id, event_type, data_json, actor_user_id)
       SELECT student_id, id, course_id, 'course_updated', JSON_OBJECT('version', :no, 'note', :n), :u FROM uni_enrollments WHERE course_id = :c AND status <> 'completed' AND course_version_id <> :v`,
      { ...p, no: v.no, n: note(ctx, why || ""), u: ctx.user ? ctx.user.id : null }, conn
    );
    await query("UPDATE uni_enrollments SET course_version_id = :v WHERE course_id = :c AND status <> 'completed'", p, conn);
    await jobs.enqueue("university.recalculate", { courseId: String(c.id) }, { maxAttempts: 3 }, conn);
  }
  await log(ctx, "course.version", "course", c.id, { after: { version: v.no, note: note(ctx, why || ""), existingLearners: mode } }, conn);
  return v;
}

async function publishCourse(courseId, ctx, opts = {}) {
  return tx(async (conn) => {
    const c = await row("course", courseId, conn, { lock: true });
    let lessons = 0;
    if (opts.includeReady) {
      for (const m of await query("SELECT * FROM uni_modules WHERE course_id = :id AND status = 'draft' ORDER BY sort_order, id", { id: c.id }, conn)) {
        const ready = await publishReadyLessons(conn, m.id, ctx);
        lessons += ready.length;
        const has = await one("SELECT 1 AS x FROM uni_lessons WHERE module_id = :id AND status = 'published' LIMIT 1", { id: m.id }, conn);
        if (has) await publishModuleIn(conn, m.id, ctx);
      }
      for (const m of await query("SELECT id FROM uni_modules WHERE course_id = :id AND status = 'published'", { id: c.id }, conn)) lessons += (await publishReadyLessons(conn, m.id, ctx)).length;
    }
    const mods = await manifest(c.id, conn);
    if (!mods.length) throw conflict("This course has no published lesson yet. Publish at least one module with one lesson first.");
    if (c.access_type === "paid" && !(Number(c.price_amount) > 0)) throw invalid("priceAmount", "Enter the price of this paid course before publishing it.");
    const v = await release(conn, c.id, ctx, opts, c.published_version_id ? "Course updated" : "First published", { fields: await courseFields(c, conn), restoredFromId: opts.restoredFromId });
    await query("UPDATE uni_courses SET status = 'published', published_at = COALESCE(published_at, CURRENT_TIMESTAMP(3)), publish_at = NULL, publish_error = NULL, archived_at = NULL, updated_by = :u WHERE id = :id", { u: ctx.user ? ctx.user.id : null, id: c.id }, conn);
    await log(ctx, "course.published", "course", c.id, { before: { status: c.status }, after: { version: v.no, lessonsPublished: lessons }, reason: ctx.note }, conn);
    return { version: v.no, changed: v.changed || c.status !== "published", publishedLessons: lessons };
  });
}

/** draft (hidden, records kept) or archived. Never deletes learner records. */
async function setStatus(type, id, status, ctx, opts = {}) {
  if (!["draft", "archived"].includes(status)) throw badRequest("Choose draft or archived.");
  return tx(async (conn) => {
    const e = await row(type, id, conn, { lock: true });
    if (e.status === status) return { status };
    if (type === "video") {
      const used = await publishedLessonsWhere("videoId", e.id, conn);
      if (used.length) throw conflict(`This video is used by the published lesson “${used[0].title}”. Give that lesson another video, or unpublish it, first.`);
    }
    const extra = type === "course" ? `, archived_at = ${status === "archived" ? "CURRENT_TIMESTAMP(3)" : "NULL"}, publish_at = NULL` : type === "lesson" ? ", publish_at = NULL" : "";
    await query(`UPDATE ${{ course: "uni_courses", module: "uni_modules", lesson: "uni_lessons", video: "uni_videos" }[type]} SET status = :s${extra}, updated_by = :u WHERE id = :id`, { s: status, u: ctx.user ? ctx.user.id : null, id: e.id }, conn);
    await log(ctx, `${type}.${status === "archived" ? "archived" : e.status === "archived" ? "unarchived" : "unpublished"}`, type, e.id, { before: { status: e.status }, after: { status }, reason: ctx.note }, conn);
    // Hidden lessons must disappear for everyone, so all learners move to the new version.
    if (e.status === "published" && type === "lesson") await release(conn, (await row("module", e.module_id, conn)).course_id, ctx, { ...opts, transition: "move" }, `Lesson “${e.title}” ${status === "archived" ? "archived" : "unpublished"}`);
    if (e.status === "published" && type === "module") await release(conn, e.course_id, ctx, { ...opts, transition: "move" }, `Module “${e.title}” ${status === "archived" ? "archived" : "unpublished"}`);
    return { status };
  });
}

// ── Scheduling ──
async function schedule(type, id, at, ctx) {
  if (!["course", "lesson"].includes(type)) throw badRequest("Only courses and lessons can be scheduled.");
  if (at && at.getTime() < Date.now() + 30000) throw invalid("publishAt", "Choose a time in the future.");
  return tx(async (conn) => {
    const e = await row(type, id, conn, { lock: true });
    if (at && e.status === "archived") throw conflict("Take this out of the archive before scheduling it.");
    await query(`UPDATE ${type === "course" ? "uni_courses" : "uni_lessons"} SET publish_at = :a, publish_error = NULL, updated_by = :u WHERE id = :id`, { a: at, u: ctx.user.id, id: e.id }, conn);
    await log(ctx, at ? `${type}.scheduled` : `${type}.schedule_cancelled`, type, e.id, { before: { publishAt: e.publish_at }, after: { publishAt: at } }, conn);
    return { publishAt: at };
  });
}

/** Publish everything that is due. A failure is shown on the item and never blocks the others. */
/** Is a scheduled publication due within the next `hours`? */
async function dueWithin(hours) {
  const r = await one(
    `SELECT EXISTS(SELECT 1 FROM uni_courses WHERE publish_at IS NOT NULL AND publish_error IS NULL AND publish_at <= DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL :h HOUR))
         OR EXISTS(SELECT 1 FROM uni_lessons WHERE publish_at IS NOT NULL AND publish_error IS NULL AND publish_at <= DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL :h HOUR)) AS due`,
    { h: hours }
  );
  return Boolean(Number(r.due));
}

async function runDue() {
  let done = 0;
  for (const [type, table, fn] of [["lesson", "uni_lessons", publishLesson], ["course", "uni_courses", (id, ctx) => publishCourse(id, ctx, { includeReady: true })]]) {
    for (const r of await query(`SELECT t.id, u.id AS uid, u.email FROM ${table} t LEFT JOIN users u ON u.id = t.updated_by WHERE t.publish_at IS NOT NULL AND t.publish_at <= CURRENT_TIMESTAMP(3) AND t.publish_error IS NULL ORDER BY t.publish_at, t.id`)) {
      const ctx = { user: r.uid ? { id: r.uid, email: r.email } : null, note: "Scheduled publication" };
      try {
        await fn(r.id, ctx);
        done++;
      } catch (err) {
        await query(`UPDATE ${table} SET publish_error = :e WHERE id = :id`, { e: String(err.expose ? err.message : "Unexpected error. Publish it by hand.").slice(0, 1000), id: r.id });
        await log({ user: null }, `${type}.schedule_failed`, type, r.id, { after: { error: String(err.message).slice(0, 500) } });
      }
    }
  }
  return done;
}

// ── Restoring an earlier version ──
async function restoreExamIn(conn, lessonId, snap, ctx) {
  const exam = await one("SELECT * FROM uni_exams WHERE lesson_id = :id FOR UPDATE", { id: lessonId }, conn);
  const u = ctx.user ? ctx.user.id : null;
  await query("UPDATE uni_exams SET question_count = :n, duration_minutes = :d, pass_percent = :p, random_questions = :r, shuffle_options = :s, updated_by = :u WHERE id = :id", { n: snap.questionCount, d: snap.durationMinutes, p: snap.passPercent, r: snap.randomQuestions ? 1 : 0, s: snap.shuffleOptions ? 1 : 0, u, id: exam.id }, conn);
  await query("UPDATE uni_questions SET removed_at = COALESCE(removed_at, CURRENT_TIMESTAMP(3)) WHERE exam_id = :id", { id: exam.id }, conn);
  let i = 0;
  for (const q of snap.questions) {
    const p = { q: q.question, o: JSON.stringify(q.options), c: q.correct, e: q.explanation || null, n: ++i, u, id: q.id, x: exam.id };
    await query("UPDATE uni_questions SET question = :q, options_json = :o, correct_index = :c, explanation = :e, sort_order = :n, removed_at = NULL, updated_by = :u WHERE id = :id AND exam_id = :x", p, conn);
  }
}
async function restoreLessonIn(conn, lessonId, snap, ctx) {
  await query("UPDATE uni_lessons SET title = :t, description = :d, completion_rule = :c, watch_percent = :w, tracks_json = :tr, video_id = :v, updated_by = :u WHERE id = :id", { tr: snap.tracks && snap.tracks.length ? JSON.stringify(snap.tracks) : null, t: snap.title, d: snap.description || null, c: snap.completionRule, w: snap.watchPercent, v: snap.videoId, u: ctx.user ? ctx.user.id : null, id: lessonId }, conn);
  await query("UPDATE uni_lesson_resources SET removed_at = COALESCE(removed_at, CURRENT_TIMESTAMP(3)) WHERE lesson_id = :id", { id: lessonId }, conn);
  let i = 0;
  for (const r of snap.resources || []) await query("UPDATE uni_lesson_resources SET removed_at = NULL, title = :t, sort_order = :n WHERE id = :id AND lesson_id = :l", { t: r.title, n: ++i, id: r.id, l: lessonId }, conn);
  if (snap.examV) await restoreExamIn(conn, lessonId, (await versions.get(snap.examV, conn)).snapshot, ctx);
}
const restoreModuleIn = (conn, id, snap, ctx) =>
  query("UPDATE uni_modules SET title = :t, description = :d, objectives_json = :o, updated_by = :u WHERE id = :id", { t: snap.title, d: snap.description || null, o: JSON.stringify(snap.objectives || []), u: ctx.user ? ctx.user.id : null, id }, conn);

/**
 * Bring an earlier version back as the working copy and publish it as a new
 * version (history is never rewritten). Restoring a course version also
 * restores its modules, lessons, exams and order; lessons added since then
 * become drafts, they are not deleted.
 */
async function restore(versionId, ctx, opts = {}) {
  const v = await versions.get(versionId);
  const id = v.entityId;
  if (v.type === "video") {
    await tx(async (conn) => {
      const video = await row("video", id, conn, { lock: true });
      await query("UPDATE uni_videos SET title = :t, description = :d, language = :l, updated_by = :u WHERE id = :id", { t: v.snapshot.title, d: v.snapshot.description || null, l: v.snapshot.language, u: ctx.user.id, id: video.id }, conn);
      await query("DELETE FROM uni_video_captions WHERE video_id = :id", { id: video.id }, conn);
      for (const c of v.snapshot.captions || []) await query("INSERT INTO uni_video_captions (video_id, language, label, vtt, is_default, created_by) VALUES (:v, :l, :b, :t, :d, :u)", { v: video.id, l: c.language, b: c.label, t: c.vtt, d: c.isDefault ? 1 : 0, u: ctx.user.id }, conn);
    });
    const r = await publishVideo(id, ctx, { ...opts, videoVersionId: v.snapshot.videoVersionId, restoredFromId: v.id });
    await log(ctx, "video.restored", "video", id, { after: { fromVersion: v.no, version: r.version }, reason: ctx.note });
    return r;
  }
  if (v.type === "exam") {
    const exam = await one("SELECT lesson_id FROM uni_exams WHERE id = :id", { id });
    await tx((conn) => restoreExamIn(conn, exam.lesson_id, v.snapshot, ctx));
    const r = await publishExam(exam.lesson_id, ctx, { ...opts, restoredFromId: v.id });
    await log(ctx, "exam.restored", "exam", exam.lesson_id, { after: { fromVersion: v.no, version: r.version }, reason: ctx.note });
    return r;
  }
  if (v.type === "lesson") {
    await tx((conn) => restoreLessonIn(conn, id, v.snapshot, ctx));
    const r = await publishLesson(id, ctx, { ...opts, restoredFromId: v.id });
    await log(ctx, "lesson.restored", "lesson", id, { after: { fromVersion: v.no, version: r.version }, reason: ctx.note });
    return r;
  }
  if (v.type === "module") {
    await tx((conn) => restoreModuleIn(conn, id, v.snapshot, ctx));
    const r = await publishModule(id, ctx, { ...opts, restoredFromId: v.id });
    await log(ctx, "module.restored", "module", id, { after: { fromVersion: v.no, version: r.version }, reason: ctx.note });
    return r;
  }
  const c = v.snapshot;
  await tx(async (conn) => {
    await row("course", id, conn, { lock: true });
    const u = ctx.user.id;
    await query(
      `UPDATE uni_courses SET title = :t, summary = :s, description = :d, objectives_json = :o, category = :cat, difficulty = :diff, access_type = :a, price_amount = :pa, price_currency = :pc, estimated_minutes = :m, more_coming = :mc, certificates_json = :cj, thumb_file_id = :tf, banner_file_id = :bf, updated_by = :u WHERE id = :id`,
      { mc: c.moreComing ? 1 : 0, cj: c.certificates && c.certificates.length ? JSON.stringify(c.certificates) : null, t: c.title, s: c.summary, d: c.description || null, o: JSON.stringify(c.objectives || []), cat: c.category, diff: c.difficulty, a: c.accessType, pa: c.priceAmount, pc: c.priceCurrency, m: c.estimatedMinutes, tf: c.thumbFileId, bf: c.bannerFileId, u, id }, conn
    );
    await query("DELETE FROM uni_course_prerequisites WHERE course_id = :id", { id }, conn);
    for (const p of c.prerequisites || []) await query("INSERT INTO uni_course_prerequisites (course_id, requires_course_id) VALUES (:id, :p)", { id, p }, conn);
    const keepM = [];
    const keepL = [];
    for (const m of c.modules) {
      await restoreModuleIn(conn, m.id, (await versions.get(m.v, conn)).snapshot, ctx);
      await query("UPDATE uni_modules SET status = 'published', published_version_id = :v WHERE id = :id", { v: m.v, id: m.id }, conn);
      keepM.push(m.id);
      for (const l of m.lessons) {
        const ls = (await versions.get(l.v, conn)).snapshot;
        await restoreLessonIn(conn, l.id, ls, ctx);
        await query("UPDATE uni_lessons SET module_id = :m, status = 'published', published_version_id = :v WHERE id = :id", { m: m.id, v: l.v, id: l.id }, conn);
        if (ls.examV) await query("UPDATE uni_exams SET published_version_id = :v WHERE lesson_id = :id", { v: ls.examV, id: l.id }, conn);
        keepL.push(l.id);
      }
    }
    const mods = await query("SELECT id, status FROM uni_modules WHERE course_id = :id ORDER BY sort_order, id", { id }, conn);
    await applyOrder("uni_modules", [...keepM, ...mods.map((m) => String(m.id)).filter((x) => !keepM.includes(x))], conn);
    for (const m of mods) {
      const mid = String(m.id);
      const ls = await query("SELECT id, status FROM uni_lessons WHERE module_id = :id ORDER BY sort_order, id", { id: mid }, conn);
      const ordered = (c.modules.find((x) => x.id === mid) || { lessons: [] }).lessons.map((l) => l.id);
      await applyOrder("uni_lessons", [...ordered, ...ls.map((l) => String(l.id)).filter((x) => !ordered.includes(x))], conn);
      for (const l of ls) if (l.status === "published" && !keepL.includes(String(l.id))) await query("UPDATE uni_lessons SET status = 'draft' WHERE id = :id", { id: l.id }, conn);
      if (m.status === "published" && !keepM.includes(mid)) await query("UPDATE uni_modules SET status = 'draft' WHERE id = :id", { id: mid }, conn);
    }
  });
  const r = await publishCourse(id, ctx, { ...opts, restoredFromId: v.id });
  await log(ctx, "course.restored", "course", id, { after: { fromVersion: v.no, version: r.version }, reason: ctx.note });
  return r;
}

// ── State shown in the admin panel ──
/** True when the working copy differs from what learners see. */
async function hasChanges(type, e, conn = null) {
  if (!e.published_version_id) return false;
  if (type === "course") {
    const cur = await versions.get(e.published_version_id, conn);
    return versions.checksum({ ...(await courseFields(e, conn)), modules: await manifest(e.id, conn) }) !== cur.checksum;
  }
  if (type === "module") return versions.checksum(moduleSnapshot(e)) !== (await versions.get(e.published_version_id, conn)).checksum;
  if (type === "exam") return versions.checksum(await examSnapshot(e, conn)) !== (await versions.get(e.published_version_id, conn)).checksum;
  if (type === "video") {
    if (String(e.current_version_id) !== String(e.published_version_id)) return true;
    const ver = await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: e.published_version_id }, conn);
    const cur = await versions.get(await latestVideoContentVersion(e.id, conn), conn);
    return versions.checksum(await videoSnapshot(e, ver, conn)) !== cur.checksum;
  }
  const cur = (await versions.get(e.published_version_id, conn));
  const snap = await lessonSnapshot(e, { videoV: cur.snapshot.videoId === s(e.video_id) ? cur.snapshot.videoV : "changed", examV: e.completion_rule === "video_and_exam" ? cur.snapshot.examV : null }, conn);
  if (versions.checksum(snap) !== cur.checksum) return true;
  const exam = await one("SELECT * FROM uni_exams WHERE lesson_id = :id", { id: e.id }, conn);
  return Boolean(exam && exam.published_version_id && e.completion_rule === "video_and_exam" && (await hasChanges("exam", exam, conn)));
}

module.exports = {
  publishCourse, publishModule, publishLesson, publishVideo, publishExam, setStatus, schedule, runDue, dueWithin, restore, hasChanges, lessonProblems, manifest,
  courseFields, moduleSnapshot, lessonSnapshot, examSnapshot, videoSnapshot, latestVideoContentVersion, publishedLessonsWhere,
};
