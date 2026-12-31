// views.js — what learners (and admin previews) receive. Learner views are
// built from published snapshots only and never contain an answer key.
const { query, one, tx, json } = require("../../../core/db.js");
const { notFound, conflict } = require("../../../core/errors.js");
const versions = require("../content/versions.js");
const publishing = require("../content/publishing.js");
const options = require("../options.js");
const { row, str } = require("../content/common.js");
const progress = require("./progress.js");
const exams = require("./exams.js");

const image = (id, base = "/api/university/images/") => (id ? `${base}${id}` : null);
const secondsOf = (lessons) => Math.round(lessons.reduce((n, l) => n + (l.video ? l.video.durationMs : 0), 0) / 1000);

function courseCard(snap, lessons, modules, base) {
  return {
    slug: snap.slug, title: snap.title, summary: snap.summary, category: snap.category, difficulty: snap.difficulty, accessType: snap.accessType, priceAmount: snap.priceAmount, priceCurrency: snap.priceCurrency, estimatedMinutes: snap.estimatedMinutes,
    thumb: image(snap.thumbFileId, base), banner: image(snap.bannerFileId, base), modules: modules.length, lessons: lessons.length, videoSeconds: secondsOf(lessons), moreComing: Boolean(snap.moreComing), certificates: snap.certificates || [],
  };
}
const outline = (modules) => modules.map((m) => ({ id: m.id, title: m.title, description: m.description, objectives: m.objectives, lessons: m.lessons.map((l) => ({ id: l.id, title: l.title, durationMs: l.video ? l.video.durationMs : null, hasExam: l.completionRule === "video_and_exam", downloads: (l.resources || []).length })) }));

/** Published courses for the public University page, with the visitor's own enrolments. */
async function catalogue(user) {
  const o = await options.load();
  const rows = await query("SELECT id, published_version_id FROM uni_courses WHERE status = 'published' ORDER BY sort_order, id");
  const courses = [];
  for (const c of rows) {
    const eff = await progress.effective(c.published_version_id);
    if (eff.lessons.length) courses.push({ id: String(c.id), ...courseCard(eff.course, eff.lessons, eff.modules) });
  }
  return { enrollmentOpen: o.enrollment_open, passPercent: o.pass_percent, watchPercent: o.watch_percent, courses, me: await me(user) };
}

async function me(user) {
  if (!user) return null;
  const s = await one("SELECT * FROM uni_students WHERE user_id = :u", { u: user.id });
  if (!s) return { registered: false, name: user.name, email: user.email, mobile: user.phone || "" };
  const rows = await query(
    `SELECT e.id, e.course_id, e.status, e.progress_percent, e.last_accessed_at, e.completed_at, e.last_lesson_id, e.course_version_id, c.slug, c.status AS course_status, x.certificate_no
       FROM uni_enrollments e JOIN uni_courses c ON c.id = e.course_id LEFT JOIN uni_certificates x ON x.enrollment_id = e.id AND x.status = 'valid' WHERE e.student_id = :s ORDER BY COALESCE(e.last_accessed_at, e.enrolled_at) DESC`,
    { s: s.id }
  );
  const enrollments = [];
  for (const e of rows) {
    const snap = (await versions.get(e.course_version_id)).snapshot;
    enrollments.push({ id: String(e.id), courseId: String(e.course_id), slug: e.slug, title: snap.title, status: e.status, available: ["published", "archived"].includes(e.course_status), progress: e.progress_percent, lastAccessedAt: e.last_accessed_at, completedAt: e.completed_at, certificateNo: e.certificate_no });
  }
  return { registered: true, name: s.name, email: s.email, mobile: s.mobile, status: s.status, enrollments };
}

/** Public course page. */
async function coursePage(slug, user) {
  const c = await one("SELECT id, published_version_id FROM uni_courses WHERE slug = :s AND status = 'published'", { s: str(slug, 160) });
  if (!c) throw notFound("Course not found.");
  const eff = await progress.effective(c.published_version_id);
  if (!eff.lessons.length) throw notFound("Course not found.");
  const student = user ? await one("SELECT id FROM uni_students WHERE user_id = :u", { u: user.id }) : null;
  const pre = eff.course.prerequisites || [];
  const missing = new Set((await require("./students.js").missingPrerequisites(student && student.id, pre)).map((m) => String(m.id)));
  const preRows = [];
  for (const p of pre) {
    const r = await one("SELECT id, title, slug, status FROM uni_courses WHERE id = :id", { id: p });
    if (r) preRows.push({ title: r.title, slug: r.slug, available: r.status === "published", done: !missing.has(String(r.id)) });
  }
  const mine = await me(user);
  const o = await options.load();
  return {
    id: String(c.id), ...courseCard(eff.course, eff.lessons, eff.modules), description: eff.course.description, objectives: eff.course.objectives, outline: outline(eff.modules), prerequisites: preRows,
    enrollmentOpen: o.enrollment_open, me: mine, enrollment: mine && mine.registered ? mine.enrollments.find((e) => e.courseId === String(c.id)) || null : null,
  };
}

const lessonItem = (st) => ({
  id: st.lesson.id, title: st.lesson.title, durationMs: st.lesson.video ? st.lesson.video.durationMs : null, hasExam: st.lesson.completionRule === "video_and_exam", unlocked: st.unlocked, completed: st.completed,
  watchedPercent: st.row ? Number(st.row.watched_percent) : 0, videoCompleted: Boolean(st.row && st.row.video_completed_at), bestScore: st.row && st.row.best_score !== null ? Number(st.row.best_score) : null,
});

/** The learner's own course: modules, lessons, locks and progress. */
async function learnerCourse(user, slug) {
  const student = await progress.studentOf(user);
  const c = await one("SELECT * FROM uni_courses WHERE slug = :s", { s: str(slug, 160) });
  if (!c) throw notFound("Course not found.");
  let e = await one("SELECT * FROM uni_enrollments WHERE student_id = :s AND course_id = :c", { s: student.id, c: c.id });
  progress.assertEnrollment(e, c);
  if (e.status === "active") {
    await tx((conn) => progress.recalculate(conn, e.id));
    e = await one("SELECT * FROM uni_enrollments WHERE id = :id", { id: e.id });
  }
  const eff = await progress.effective(e.course_version_id, null, e.track);
  const seq = progress.sequence(eff, await query("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e", { e: e.id }));
  const cert = await one("SELECT certificate_no FROM uni_certificates WHERE enrollment_id = :e AND status = 'valid'", { e: e.id });
  const next = seq.find((x) => x.unlocked && !x.completed);
  return {
    slug: c.slug, title: eff.course.title, summary: eff.course.summary, thumb: image(eff.course.thumbFileId), status: e.status, progress: e.status === "completed" ? 100 : e.progress_percent, completedAt: e.completed_at, certificateNo: cert ? cert.certificate_no : null, version: eff.version, moreComing: Boolean(eff.course.moreComing), certificates: eff.course.certificates || [], track: progress.trackOf(eff.course, e.track)?.key || null,
    modules: eff.modules.map((m) => ({ id: m.id, title: m.title, description: m.description, objectives: m.objectives, lessons: m.lessons.map((l) => lessonItem(seq.find((x) => x.lesson.id === l.id))) })),
    lessonsTotal: seq.length, lessonsCompleted: seq.filter((x) => x.completed).length, nextLessonId: next ? next.lesson.id : null, lastLessonId: e.last_lesson_id ? String(e.last_lesson_id) : null,
  };
}

async function lessonView(user, lessonId) {
  const a = await progress.openLesson(user, lessonId);
  const rows = await query("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e", { e: a.enrollment.id });
  a.seq = progress.sequence(a.eff, rows);
  const i = a.seq.findIndex((x) => x.lesson.id === a.lesson.id);
  a.row = a.seq[i].row;
  const l = a.lesson;
  const mod = a.eff.modules.find((m) => m.lessons.some((x) => x.id === l.id));
  const next = a.seq[i + 1];
  return {
    ...lessonItem(a.seq[i]), module: mod.title, description: l.description, completionRule: l.completionRule, watchPercent: l.watchPercent, hasVideo: Boolean(l.video), poster: l.video ? `/api/university/lessons/${l.id}/poster` : null, positionMs: a.row && l.video ? progress.resumeAt({ position: Number(a.row.position_ms), ranges: json(a.row.watched_json, []), duration: l.video.durationMs, done: Boolean(a.row.video_completed_at) }) : 0,
    resources: (l.resources || []).map((r) => ({ id: r.id, title: r.title, name: r.name, bytes: r.bytes })), exam: await exams.stateFor(a),
    previous: i > 0 ? { id: a.seq[i - 1].lesson.id, title: a.seq[i - 1].lesson.title } : null, next: next ? { id: next.lesson.id, title: next.lesson.title, unlocked: next.unlocked } : null, courseCompleted: a.enrollment.status === "completed",
  };
}
/** Storage key of the lesson's preview picture (only for a lesson the learner may open). */
async function posterKey(user, lessonId) {
  const a = await progress.access(user, lessonId);
  const v = a.lesson.video && (await one("SELECT custom_thumb_key, auto_thumb_key FROM uni_video_versions WHERE id = :id AND files_removed_at IS NULL", { id: a.lesson.video.videoVersionId }));
  const key = v && (v.custom_thumb_key || v.auto_thumb_key);
  if (!key) throw notFound("No picture.");
  return key;
}
async function resourceFile(user, lessonId, resourceId) {
  const a = await progress.access(user, lessonId);
  const r = (a.lesson.resources || []).find((x) => x.id === String(resourceId));
  if (!r) throw notFound("Download not found.");
  return r.fileId;
}

/** Is this image part of a course that is public? */
async function isPublicImage(fileId) {
  const rows = await query("SELECT published_version_id FROM uni_courses WHERE status IN ('published','archived') AND published_version_id IS NOT NULL");
  const map = await versions.getMany(rows.map((r) => r.published_version_id));
  return [...map.values()].some((v) => v.snapshot.thumbFileId === String(fileId) || v.snapshot.bannerFileId === String(fileId));
}

// ── Admin preview: the same views, built from the unpublished working copies ──
async function workingCourse(courseId) {
  const c = await row("course", courseId);
  const snap = await publishing.courseFields(c);
  const modules = [];
  for (const m of await query("SELECT * FROM uni_modules WHERE course_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: c.id })) {
    const lessons = [];
    for (const l of await query("SELECT * FROM uni_lessons WHERE module_id = :id AND status <> 'archived' ORDER BY sort_order, id", { id: m.id })) {
      const file = await previewFile(l);
      lessons.push({ id: String(l.id), status: l.status, ...(await publishing.lessonSnapshot(l, {})), video: file ? { videoVersionId: String(file.id), durationMs: Number(file.duration_ms) } : null });
    }
    modules.push({ id: String(m.id), status: m.status, ...publishing.moduleSnapshot(m), lessons });
  }
  return { course: snap, modules, lessons: modules.flatMap((m) => m.lessons) };
}
/** Newest playable file of a lesson's video. */
async function previewFile(l) {
  if (!l.video_id) return null;
  return one(
    `SELECT cv.* FROM uni_videos v JOIN uni_video_versions cv ON cv.video_id = v.id WHERE v.id = :id AND v.deleted_at IS NULL AND cv.hls_prefix IS NOT NULL AND cv.files_removed_at IS NULL AND (cv.id = v.current_version_id OR cv.id = v.published_version_id) ORDER BY cv.version_no DESC LIMIT 1`,
    { id: l.video_id }
  );
}
async function previewCourse(courseId) {
  const w = await workingCourse(courseId);
  const base = "/api/admin/university/files/";
  const pre = [];
  for (const p of w.course.prerequisites) {
    const r = await one("SELECT title, slug, status FROM uni_courses WHERE id = :id", { id: p });
    if (r) pre.push({ title: r.title, slug: r.slug, available: r.status === "published", done: false });
  }
  const states = new Map(w.modules.flatMap((m) => m.lessons.map((l) => [l.id, m.status === "published" && l.status === "published"])));
  return {
    page: { id: String(courseId), ...courseCard(w.course, w.lessons, w.modules, base), description: w.course.description, objectives: w.course.objectives, outline: outline(w.modules), prerequisites: pre, enrollmentOpen: true, me: null, enrollment: null },
    learn: {
      slug: w.course.slug, title: w.course.title, summary: w.course.summary, thumb: image(w.course.thumbFileId, base), status: "preview", moreComing: Boolean(w.course.moreComing), certificates: w.course.certificates || [], track: null, progress: 0, certificateNo: null, lessonsTotal: w.lessons.length, lessonsCompleted: 0, nextLessonId: w.lessons[0] ? w.lessons[0].id : null, lastLessonId: null,
      modules: w.modules.map((m) => ({ id: m.id, title: m.title, description: m.description, objectives: m.objectives, lessons: m.lessons.map((l) => ({ id: l.id, title: l.title, durationMs: l.video ? l.video.durationMs : null, hasExam: l.completionRule === "video_and_exam", unlocked: true, completed: false, watchedPercent: 0, videoCompleted: false, bestScore: null, draft: !states.get(l.id) })) })),
    },
  };
}
async function previewLesson(lessonId) {
  const l = await row("lesson", lessonId);
  const m = await row("module", l.module_id);
  const w = await workingCourse(m.course_id);
  const i = w.lessons.findIndex((x) => x.id === String(l.id));
  if (i < 0) throw notFound("This lesson or its module is archived.");
  const x = w.lessons[i];
  const e = await one("SELECT * FROM uni_exams WHERE lesson_id = :id", { id: l.id });
  const snap = await publishing.examSnapshot(e);
  const near = (y) => (y ? { id: y.id, title: y.title, unlocked: true } : null);
  return {
    id: x.id, courseId: String(m.course_id), title: x.title, module: m.title, description: x.description, durationMs: x.video ? x.video.durationMs : null, hasVideo: Boolean(x.video), poster: x.video ? `/api/admin/university/videos/${x.videoId}/thumb?version=${x.video.videoVersionId}` : null, hasExam: x.completionRule === "video_and_exam", completionRule: x.completionRule, watchPercent: x.watchPercent, unlocked: true, completed: false, watchedPercent: 0, videoCompleted: false, positionMs: 0, bestScore: null,
    resources: x.resources.map((r) => ({ id: r.id, title: r.title, name: r.name, bytes: r.bytes })),
    exam: x.completionRule === "video_and_exam" ? { state: snap.questions.length ? "available" : "empty", version: null, questions: Math.min(snap.questionCount || snap.questions.length, snap.questions.length), durationMinutes: snap.durationMinutes, passPercent: snap.passPercent, bestScore: null, attempts: [], retake: null } : null,
    previous: near(w.lessons[i - 1]), next: near(w.lessons[i + 1]), courseCompleted: false,
  };
}
async function previewPlayback(user, lessonId, req) {
  const l = await row("lesson", lessonId);
  const f = await previewFile(l);
  if (!f) throw conflict("This lesson has no processed video yet.");
  const caps = await query("SELECT language, label, is_default FROM uni_video_captions WHERE video_id = :v ORDER BY language", { v: l.video_id });
  return progress.startPreview(user, f.id, caps.map((c) => ({ language: c.language, label: c.label, isDefault: Boolean(c.is_default) })), req);
}
/** A practice paper and its marking for staff. Nothing is stored. */
async function previewExam(lessonId, body) {
  await row("lesson", lessonId);
  const snap = await publishing.examSnapshot(await one("SELECT * FROM uni_exams WHERE lesson_id = :id", { id: lessonId }));
  if (!snap.questions.length) throw conflict("This exam has no questions yet.");
  if (!body.paper) {
    const paper = exams.buildPaper(snap);
    return { paper, questions: exams.paperJson(snap, paper), attempt: { id: "preview", attemptNo: 1, status: "in_progress", total: paper.length, passPercent: snap.passPercent }, remainingMs: snap.durationMinutes ? snap.durationMinutes * 60000 : null, answers: {} };
  }
  const known = new Set(snap.questions.map((q) => q.id));
  const paper = (Array.isArray(body.paper) ? body.paper : []).filter((p) => known.has(String(p.id)) && Array.isArray(p.order) && [...p.order].sort().join() === "0,1,2,3").map((p) => ({ id: String(p.id), order: p.order }));
  if (!paper.length) throw conflict("The questions changed. Start the preview exam again.");
  const answers = exams.cleanAnswers(paper, body.answers);
  const g = exams.grade(snap, paper, answers);
  return { attempt: { id: "preview", attemptNo: 1, status: "submitted", score: g.score, correct: g.correct, total: g.total, passPercent: snap.passPercent, passed: g.passed }, review: exams.reviewJson(snap, paper, answers), courseCompleted: false, certificateNo: null };
}

module.exports = { catalogue, me, coursePage, learnerCourse, lessonView, posterKey, resourceFile, isPublicImage, previewCourse, previewLesson, previewPlayback, previewExam, previewFile };
