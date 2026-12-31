// progress.js — what a learner may open, and what counts as watched.
//
// The browser is never trusted. It reports which parts it played; the server
// accepts only time that (a) fits in the real time since the last report,
// (b) lies in stream segments that were really delivered in this session.
// Seeking forward therefore never counts, and lesson order, the watch
// requirement and exam results are decided here only.
const crypto = require("crypto");
const { query, one, tx, json } = require("../../../core/db.js");
const { AppError, conflict, notFound } = require("../../../core/errors.js");
const versions = require("../content/versions.js");
const { idOf } = require("../content/common.js");
const options = require("../options.js");
const keys = require("../media/keys.js");
const events = require("./events.js");
const certificates = require("./certificates.js");

const HEARTBEAT_SECONDS = 10;
const SESSION_TIMEOUT_SECONDS = 180;

// ── Time ranges ──
function merge(ranges, gap = 750) {
  const out = [];
  for (const [a, b] of ranges.filter((r) => r[1] > r[0]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
function intersect(a, b) {
  const out = [];
  for (const [s1, e1] of a) for (const [s2, e2] of b) if (Math.min(e1, e2) > Math.max(s1, s2)) out.push([Math.max(s1, s2), Math.min(e1, e2)]);
  return out;
}
const total = (ranges) => ranges.reduce((n, [a, b]) => n + b - a, 0);
const percentOf = (ranges, durationMs) => Math.min(100, Math.round((total(ranges) / Math.max(1, durationMs)) * 10000) / 100);

/**
 * Where playback continues: the last valid position. Someone who reached the
 * end but skipped parts continues at the first part still missing.
 */
function resumeAt({ position, ranges, duration, done }) {
  if (position < duration - 3000) return Math.max(0, position);
  if (done) return 0;
  const first = merge(ranges)[0];
  return first && first[0] <= 1000 && first[1] < duration - 3000 ? first[1] : 0;
}

// ── The course as this learner has it ──
/** Certificates a course offers, and the one a learner chose (null = none yet, or it no longer exists). */
const trackOf = (course, track) => ((course.certificates || []).find((c) => c.key === track) || null);
/** Does a lesson belong to this certificate? A lesson without a valid certificate is for everyone. */
function inTrack(course, lesson, track) {
  const keys = (course.certificates || []).map((c) => c.key);
  const only = (lesson.tracks || []).filter((k) => keys.includes(k));
  return !only.length || only.includes(track);
}
/**
 * Pinned course version, minus anything that is no longer published. With a
 * `track` (a certificate key, or null when none is chosen) only the lessons
 * that this learner takes; without it, every lesson.
 */
async function effective(courseVersionId, conn = null, track = undefined) {
  const cv = await versions.get(courseVersionId, conn);
  const mods = cv.snapshot.modules || [];
  const live = await query("SELECT l.id FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE m.course_id = :c AND l.status = 'published' AND m.status = 'published'", { c: cv.entityId }, conn);
  const liveIds = new Set(live.map((r) => String(r.id)));
  const map = await versions.getMany(mods.flatMap((m) => [m.v, ...m.lessons.map((l) => l.v)]), conn);
  const videos = await versions.getMany(mods.flatMap((m) => m.lessons.map((l) => map.get(l.v)?.snapshot.videoV)), conn);
  const modules = mods
    .map((m) => ({ id: m.id, ...map.get(m.v).snapshot, lessons: m.lessons.filter((l) => liveIds.has(l.id) && (track === undefined || inTrack(cv.snapshot, map.get(l.v).snapshot, track))).map((l) => ({ id: l.id, versionId: l.v, ...map.get(l.v).snapshot, video: videos.get(map.get(l.v).snapshot.videoV)?.snapshot || null })) }))
    .filter((m) => m.lessons.length);
  return { courseId: cv.entityId, version: cv.no, course: cv.snapshot, modules, lessons: modules.flatMap((m) => m.lessons) };
}

async function studentOf(user, conn = null) {
  const s = await one("SELECT * FROM uni_students WHERE user_id = :u", { u: user.id }, conn);
  if (!s) throw new AppError(403, "NOT_REGISTERED", "Register for Ixitek University first.");
  if (s.status !== "active") throw new AppError(403, "SUSPENDED", "Your Ixitek University access is suspended. Contact Ixitek support.");
  return s;
}
function assertEnrollment(e, course) {
  if (!e) throw new AppError(403, "NOT_ENROLLED", "Enrol in this course first.");
  if (e.status === "pending") throw new AppError(403, "PENDING", "Your enrolment is waiting for activation by Ixitek.");
  if (e.status === "suspended") throw new AppError(403, "SUSPENDED", "Your access to this course is suspended. Contact Ixitek support.");
  if (!["published", "archived"].includes(course.status)) throw new AppError(403, "UNAVAILABLE", "This course is being updated and is not available at the moment. Your progress is saved.");
}

/** Lessons in order with locked/open/completed. A lesson opens when every earlier one is complete. */
function sequence(eff, rows) {
  const by = new Map(rows.map((r) => [String(r.lesson_id), r]));
  let open = true;
  return eff.lessons.map((l) => {
    const p = by.get(l.id) || null;
    const completed = Boolean(p && p.completed_at);
    const st = { lesson: l, row: p, completed, unlocked: open || completed };
    if (!completed) open = false;
    return st;
  });
}

/** Everything a learner request on one lesson needs, or a clear refusal. */
async function access(user, lessonId, { conn = null, lock = false, unlocked = true } = {}) {
  const id = idOf(lessonId);
  const student = await studentOf(user, conn);
  const c = id && (await one("SELECT c.id, c.status, c.slug FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id JOIN uni_courses c ON c.id = m.course_id WHERE l.id = :id", { id }, conn));
  if (!c) throw notFound("Lesson not found.");
  const enrollment = await one(`SELECT * FROM uni_enrollments WHERE student_id = :s AND course_id = :c${lock ? " FOR UPDATE" : ""}`, { s: student.id, c: c.id }, conn);
  assertEnrollment(enrollment, c);
  const eff = await effective(enrollment.course_version_id, conn, enrollment.track);
  const rows = await query("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e", { e: enrollment.id }, conn);
  const seq = sequence(eff, rows);
  const state = seq.find((x) => x.lesson.id === id);
  if (!state) throw notFound("Lesson not found.");
  if (unlocked && !state.unlocked) throw new AppError(403, "LOCKED", "Complete the previous lessons first.");
  return { student, enrollment, course: c, eff, seq, lesson: state.lesson, state, row: state.row };
}

async function ensureRow(conn, a) {
  await query("INSERT IGNORE INTO uni_lesson_progress (enrollment_id, lesson_id, first_opened_at) VALUES (:e, :l, CURRENT_TIMESTAMP(3))", { e: a.enrollment.id, l: a.lesson.id }, conn);
  return one("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e AND lesson_id = :l FOR UPDATE", { e: a.enrollment.id, l: a.lesson.id }, conn);
}

async function touch(conn, a) {
  await query("UPDATE uni_enrollments SET last_lesson_id = :l, last_accessed_at = CURRENT_TIMESTAMP(3) WHERE id = :e", { l: a.lesson.id, e: a.enrollment.id }, conn);
  await query("UPDATE uni_students SET last_active_at = CURRENT_TIMESTAMP(3) WHERE id = :s", { s: a.student.id }, conn);
}

/** Learner opens a lesson page. */
async function openLesson(user, lessonId) {
  return tx(async (conn) => {
    const a = await access(user, lessonId, { conn, lock: true });
    const first = !a.row;
    const r = await ensureRow(conn, a);
    const lastOpen = r.last_opened_at ? new Date(r.last_opened_at).getTime() : 0;
    await query("UPDATE uni_lesson_progress SET last_opened_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { id: r.id }, conn);
    await touch(conn, a);
    if (first || Date.now() - lastOpen > 30 * 60 * 1000) await events.add(conn, { studentId: a.student.id, enrollmentId: a.enrollment.id, courseId: a.enrollment.course_id, lessonId: a.lesson.id, type: "lesson_opened", data: { first } });
    return a;
  });
}

// ── Playback sessions ──
async function versionFile(videoVersionId) {
  const v = await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: videoVersionId });
  if (!v || !v.hls_prefix || v.files_removed_at) throw conflict("This video is not available at the moment. Please try again later.");
  return v;
}
async function flag({ userId, sessionId = null, lessonId = null, kind, details = {}, ip = null }, conn = null) {
  // One flag per kind, session and 10 minutes is enough for a review.
  const dup = await one("SELECT id FROM uni_playback_flags WHERE user_id = :u AND kind = :k AND session_id <=> :s AND created_at > DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 10 MINUTE) LIMIT 1", { u: userId, k: kind, s: sessionId }, conn);
  if (!dup) await query("INSERT INTO uni_playback_flags (user_id, session_id, lesson_id, kind, details_json, ip) VALUES (:u, :s, :l, :k, :d, :ip)", { u: userId, s: sessionId, l: lessonId, k: kind, d: JSON.stringify(details), ip }, conn);
}
const STREAM = (token) => `/api/university/stream/${token}/master.m3u8`;
const captionList = (snap) => (snap.captions || []).map((c) => ({ language: c.language, label: c.label, isDefault: c.isDefault }));

async function startPlayback(user, lessonId, req) {
  const { max_sessions: maxSessions, max_playback_rate: maxRate } = await options.load();
  const ua = String(req.get("user-agent") || "").slice(0, 300);
  const sid = crypto.randomUUID();
  const out = await tx(async (conn) => {
    const a = await access(user, lessonId, { conn, lock: true });
    if (!a.lesson.video) throw conflict("This lesson has no video.");
    const file = await versionFile(a.lesson.video.videoVersionId);
    const r = await ensureRow(conn, a);
    let ranges = json(r.watched_json, []);
    let position = Number(r.position_ms);
    const duration = Number(file.duration_ms);
    if (r.video_version_id && String(r.video_version_id) !== String(file.id)) {
      // The video was replaced: progress is kept, only limited to the new length.
      ranges = intersect(ranges, [[0, duration]]);
      position = Math.min(position, Math.max(0, duration - 5000));
    }
    await query("UPDATE uni_lesson_progress SET video_version_id = :v, watched_json = :w, position_ms = :p, last_opened_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { v: file.id, w: JSON.stringify(ranges), p: position, id: r.id }, conn);
    await touch(conn, a);

    // Newest device wins: older sessions above the limit are closed.
    const open = await query(
      `SELECT * FROM uni_playback_sessions WHERE user_id = :u AND enrollment_id IS NOT NULL AND ended_at IS NULL AND last_heartbeat_at > DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${SESSION_TIMEOUT_SECONDS} SECOND) ORDER BY started_at DESC FOR UPDATE`,
      { u: user.id }, conn
    );
    for (const o of open.slice(Math.max(0, maxSessions - 1))) {
      await query("UPDATE uni_playback_sessions SET ended_at = CURRENT_TIMESTAMP(3), end_reason = 'other_device' WHERE id = :id", { id: o.id }, conn);
      if (o.ip !== (req.ip || null) || o.user_agent !== ua) await flag({ userId: user.id, sessionId: o.id, lessonId: a.lesson.id, kind: "second_device", details: { previousIp: o.ip, newIp: req.ip || null, previousDevice: o.user_agent, newDevice: ua }, ip: req.ip }, conn);
    }
    await query("INSERT INTO uni_playback_sessions (id, user_id, enrollment_id, lesson_id, video_version_id, ip, user_agent) VALUES (:id, :u, :e, :l, :v, :ip, :ua)", { id: sid, u: user.id, e: a.enrollment.id, l: a.lesson.id, v: file.id, ip: req.ip || null, ua }, conn);
    return { a, duration, position, ranges, percent: Number(r.watched_percent), done: Boolean(r.video_completed_at) };
  });
  // Players without Media Source (older iPhones) cannot renew the link while
  // playing, so theirs lasts for the lesson. It still needs the open session.
  const ttl = req.body && req.body.native ? Math.min(6 * 3600e3, out.duration * 2 + 30 * 60e3) : undefined;
  const token = keys.streamToken(sid, user.id, ttl);
  return {
    sessionId: sid, token, src: STREAM(token), watched: out.ranges, durationMs: out.duration, positionMs: resumeAt(out), watchedPercent: out.percent, videoCompleted: out.done, watchPercent: out.a.lesson.watchPercent,
    captions: captionList(out.a.lesson.video), watermark: { name: out.a.student.name, email: out.a.student.email }, maxRate, heartbeatSeconds: HEARTBEAT_SECONDS,
  };
}

/** Admin preview: same protected stream, no learner record. */
async function startPreview(user, videoVersionId, captions, req) {
  const file = await versionFile(videoVersionId);
  const sid = crypto.randomUUID();
  await query("INSERT INTO uni_playback_sessions (id, user_id, video_version_id, ip, user_agent) VALUES (:id, :u, :v, :ip, :ua)", { id: sid, u: user.id, v: file.id, ip: req.ip || null, ua: String(req.get("user-agent") || "").slice(0, 300) });
  const token = keys.streamToken(sid, user.id);
  return { sessionId: sid, token, src: STREAM(token), durationMs: Number(file.duration_ms), watched: [], positionMs: 0, watchedPercent: 0, videoCompleted: false, watchPercent: 0, captions, watermark: { name: user.name, email: user.email }, maxRate: 2, heartbeatSeconds: HEARTBEAT_SECONDS, preview: true };
}

const ENDED = {
  other_device: "This video was opened on another device or tab. Only one can play at a time.",
  video_updated: "This video was updated.",
  access_changed: "Your access has changed. Reload the page.",
};
const cleanRanges = (list, duration) =>
  (Array.isArray(list) ? list : []).slice(0, 100).map((r) => (Array.isArray(r) ? [Math.round(Number(r[0])), Math.round(Number(r[1]))] : [NaN, NaN]))
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b > a && a < duration + 1000).map(([a, b]) => [a, Math.min(b, duration)]).filter(([a, b]) => b > a);

/** Progress report from the player, every few seconds. body: { ranges: [[fromMs,toMs]], positionMs, rate }. */
async function heartbeat(user, sessionId, body, req) {
  const { max_playback_rate: maxRate } = await options.load();
  const flags = [];
  const result = await tx(async (conn) => {
    const s = await one(
      `SELECT p.*, TIMESTAMPDIFF(MICROSECOND, p.last_heartbeat_at, CURRENT_TIMESTAMP(3)) DIV 1000 AS elapsed, v.duration_ms, v.segment_ms
         FROM uni_playback_sessions p JOIN uni_video_versions v ON v.id = p.video_version_id WHERE p.id = :id AND p.user_id = :u FOR UPDATE`,
      { id: String(sessionId).slice(0, 36), u: user.id }, conn
    );
    if (!s) throw notFound("Playback session not found.");
    if (s.ended_at) throw new AppError(409, "SESSION_ENDED", ENDED[s.end_reason] || "This playback session has ended.", { reason: s.end_reason });
    if (!s.enrollment_id) {
      await query("UPDATE uni_playback_sessions SET last_heartbeat_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { id: s.id }, conn);
      return { preview: true };
    }
    const duration = Number(s.duration_ms);
    const claimed = merge(cleanRanges(body.ranges, duration), 0);
    const elapsed = Math.min(Math.max(0, Number(s.elapsed)), 120000);

    // (b) only delivered segments, with one segment of tolerance on each side.
    let ranges = claimed;
    if (claimed.length) {
      const segs = await query("SELECT seq FROM uni_playback_segments WHERE session_id = :id", { id: s.id }, conn);
      const delivered = merge(segs.map(({ seq }) => [(seq - 1) * s.segment_ms, (seq + 2) * s.segment_ms]), 0);
      ranges = intersect(claimed, delivered);
    }
    const undelivered = total(claimed) - total(ranges);
    // (a) never more than real time allows at the fastest permitted speed.
    let budget = Math.round(elapsed * maxRate + 1500);
    const accepted = [];
    for (const [a, b] of ranges) {
      if (budget <= 0) break;
      const end = Math.min(b, a + budget);
      accepted.push([a, end]);
      budget -= end - a;
    }
    const ok = total(accepted);
    const tooFast = total(ranges) - ok;
    if (undelivered > 3 * s.segment_ms) flags.push({ kind: "claimed_unplayed_video", details: { seconds: Math.round(undelivered / 1000) } });
    if (tooFast > 10000) flags.push({ kind: "faster_than_real_time", details: { claimedSeconds: Math.round(total(ranges) / 1000), possibleSeconds: Math.round((elapsed * maxRate) / 1000) } });

    const enr = await one("SELECT e.*, st.status AS student_status, c.status AS course_status FROM uni_enrollments e JOIN uni_students st ON st.id = e.student_id JOIN uni_courses c ON c.id = e.course_id WHERE e.id = :id FOR UPDATE", { id: s.enrollment_id }, conn);
    if (enr.student_status !== "active") throw new AppError(403, "SUSPENDED", "Your Ixitek University access is suspended. Contact Ixitek support.");
    assertEnrollment(enr, { status: enr.course_status });
    const eff = await effective(enr.course_version_id, conn, enr.track);
    const lesson = eff.lessons.find((l) => l.id === String(s.lesson_id));
    if (!lesson) throw new AppError(409, "SESSION_ENDED", "This lesson is no longer available.", { reason: "access_changed" });
    const r = await one("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e AND lesson_id = :l FOR UPDATE", { e: enr.id, l: s.lesson_id }, conn);

    const watched = merge([...json(r.watched_json, []), ...accepted]);
    const percent = Math.max(Number(r.watched_percent), percentOf(watched, duration));
    const rate = Math.min(maxRate, Math.max(0.25, Number(body.rate) || 1));
    // Learning time is accepted playback in real minutes, never "tab open" time.
    const learned = Math.min(Math.round(ok / rate), elapsed + 500);
    // Resume from the last position that was really reached.
    const reached = watched.length ? Math.max(...watched.map((x) => x[1])) : 0;
    const want = Math.round(Number(body.positionMs));
    const position = Number.isFinite(want) && want >= 0 ? Math.min(want, Math.max(reached, Number(r.position_ms) || 0), duration) : Number(r.position_ms);
    const nowDone = !r.video_completed_at && percent >= lesson.watchPercent;
    await query(
      `UPDATE uni_lesson_progress SET watched_json = :w, watched_percent = :p, position_ms = :pos, learning_ms = learning_ms + :lm, video_version_id = :v ${nowDone ? ", video_completed_at = CURRENT_TIMESTAMP(3)" : ""} WHERE id = :id`,
      { w: JSON.stringify(watched), p: percent, pos: position, lm: learned, v: s.video_version_id, id: r.id }, conn
    );
    await query("UPDATE uni_playback_sessions SET last_heartbeat_at = CURRENT_TIMESTAMP(3), accepted_ms = accepted_ms + :a, rejected_ms = rejected_ms + :r WHERE id = :id", { a: ok, r: undelivered + tooFast, id: s.id }, conn);
    if (learned > 0) {
      // Days are counted in Indian time (UTC+5:30).
      await query("INSERT INTO uni_learning_days (enrollment_id, lesson_id, day, learning_ms) VALUES (:e, :l, DATE(DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 330 MINUTE)), :m) ON DUPLICATE KEY UPDATE learning_ms = learning_ms + VALUES(learning_ms)", { e: enr.id, l: s.lesson_id, m: learned }, conn);
      await query("UPDATE uni_enrollments SET last_accessed_at = CURRENT_TIMESTAMP(3), last_lesson_id = :l WHERE id = :e", { l: s.lesson_id, e: enr.id }, conn);
      await query("UPDATE uni_students SET last_active_at = CURRENT_TIMESTAMP(3) WHERE id = :s", { s: enr.student_id }, conn);
    }
    if (nowDone) {
      await events.add(conn, { studentId: enr.student_id, enrollmentId: enr.id, courseId: enr.course_id, lessonId: s.lesson_id, type: "video_completed", data: { watchedPercent: percent } });
      if (lesson.completionRule === "video_only") await completeLesson(conn, enr, s.lesson_id);
    }
    return { watchedPercent: percent, videoCompleted: nowDone || Boolean(r.video_completed_at), justCompleted: nowDone, watched, acceptedMs: ok, userLesson: s.lesson_id };
  });
  for (const f of flags) await flag({ userId: user.id, sessionId, lessonId: result.userLesson, ...f, ip: req.ip });
  delete result.userLesson;
  return { ...result, token: keys.streamToken(sessionId, user.id) };
}

async function endPlayback(user, sessionId) {
  await query("UPDATE uni_playback_sessions SET ended_at = CURRENT_TIMESTAMP(3), end_reason = 'closed' WHERE id = :id AND user_id = :u AND ended_at IS NULL", { id: String(sessionId).slice(0, 36), u: user.id });
}
/** Close every open session of a user (suspension). */
const endAll = (userId, conn = null) => query("UPDATE uni_playback_sessions SET ended_at = CURRENT_TIMESTAMP(3), end_reason = 'access_changed' WHERE user_id = :u AND ended_at IS NULL AND enrollment_id IS NOT NULL", { u: userId }, conn);

// ── Completion ──
async function completeLesson(conn, enr, lessonId) {
  const r = await query("UPDATE uni_lesson_progress SET completed_at = CURRENT_TIMESTAMP(3) WHERE enrollment_id = :e AND lesson_id = :l AND completed_at IS NULL", { e: enr.id, l: lessonId }, conn);
  if (r.affectedRows) await events.add(conn, { studentId: enr.student_id, enrollmentId: enr.id, courseId: enr.course_id, lessonId, type: "lesson_completed" });
  await recalculate(conn, enr.id);
}

/** Refresh the course percentage; finish the course and issue the certificate when everything is done. */
async function recalculate(conn, enrollmentId) {
  const e = await one("SELECT * FROM uni_enrollments WHERE id = :id FOR UPDATE", { id: enrollmentId }, conn);
  if (!e || e.status === "completed") return e;
  const eff = await effective(e.course_version_id, conn, e.track);
  const rows = await query("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e", { e: e.id }, conn);
  const seq = sequence(eff, rows);
  const done = seq.filter((x) => x.completed).length;
  const pct = seq.length ? Math.floor((done / seq.length) * 100) : 0;
  // Not finished while more lessons are announced, or before a certificate is chosen.
  const open = eff.course.moreComing || ((eff.course.certificates || []).length > 0 && !trackOf(eff.course, e.track));
  if (e.status === "active" && seq.length && done === seq.length && !open) {
    await query("UPDATE uni_enrollments SET status = 'completed', progress_percent = 100, completed_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { id: e.id }, conn);
    await events.add(conn, { studentId: e.student_id, enrollmentId: e.id, courseId: e.course_id, type: "course_completed" });
    await certificates.issue(conn, e.id);
  } else if (pct !== e.progress_percent) await query("UPDATE uni_enrollments SET progress_percent = :p WHERE id = :id", { p: pct, id: e.id }, conn);
  return e;
}

module.exports = {
  effective, trackOf, inTrack, access, studentOf, assertEnrollment, sequence, ensureRow, openLesson, startPlayback, startPreview, heartbeat, endPlayback, endAll, completeLesson, recalculate, flag, captionList,
  merge, intersect, total, percentOf, resumeAt, SESSION_TIMEOUT_SECONDS,
};
