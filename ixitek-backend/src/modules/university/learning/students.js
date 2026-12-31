// students.js — University registration (on the existing Ixitek account),
// enrolment, and student management for staff.
const { query, queryText, one, tx, json } = require("../../../core/db.js");
const User = require("../../../models/User.js");
const audit = require("../../../core/audit.js");
const bus = require("../../../core/events.js");
const { AppError, badRequest, conflict, notFound } = require("../../../core/errors.js");
const { paging } = require("../../../core/paging.js");
const versions = require("../content/versions.js");
const options = require("../options.js");
const { str, idOf, row, log, invalid } = require("../content/common.js");
const progress = require("./progress.js");
const exams = require("./exams.js");
const events = require("./events.js");

// ── Normalised contact details ──
/** "+91XXXXXXXXXX" for any common Indian spelling; other countries need the + prefix. */
function normalizeMobile(value) {
  const v = String(value || "").replace(/[\s().-]/g, "").replace(/^00/, "+");
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(v);
  if (m) return `+91${m[1]}`;
  return /^\+(?!91)[1-9]\d{7,14}$/.test(v) ? v : null;
}
/** The same mailbox always gives the same key (Gmail ignores dots and +tags). */
function emailKey(email) {
  const e = String(email || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.split("+")[0].replace(/\./g, "");
  return `${local}@${domain}`;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ .,'’()-]*$/;
function cleanName(v) {
  const name = str(v, 150).replace(/\s+/g, " ");
  if (name.length < 2) throw invalid("name", "Enter your full name.");
  if (!NAME_RE.test(name)) throw invalid("name", "Enter the name in English letters, exactly as it should appear on the certificate.");
  return name;
}
function cleanMobile(v) {
  const m = normalizeMobile(v);
  if (!m) throw invalid("mobile", "Enter a valid mobile number. For numbers outside India, start with + and the country code.");
  return m;
}
const taken = (field, message, extra = {}) => new AppError(409, "DUPLICATE", message, { [field]: message, field, ...extra });

/**
 * Register a learner. Signed-in visitors keep their account; others get a
 * normal Ixitek customer account in the same step.
 */
async function register(body, { user, req }) {
  const name = cleanName(body.name);
  const mobile = cleanMobile(body.mobile);
  const email = user ? user.email : str(body.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw invalid("email", "Enter a valid email address.");
  const key = emailKey(email);
  if (!user) {
    const pw = String(body.password || "");
    if (pw.length < 8 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) throw invalid("password", "Use at least 8 characters, with a letter and a number.");
    if (await User.findByEmail(email)) throw taken("email", "You already have an Ixitek account with this email. Sign in to continue.", { signIn: true });
  } else {
    const mine = await one("SELECT id FROM uni_students WHERE user_id = :u", { u: user.id });
    if (mine) throw conflict("You are already registered for Ixitek University.");
  }
  if (await one("SELECT id FROM uni_students WHERE email_key = :k", { k: key })) throw taken("email", "A learner with this email address is already registered. Sign in to continue.", { signIn: true });
  if (await one("SELECT id FROM uni_students WHERE mobile = :m", { m: mobile })) throw taken("mobile", "This mobile number is already registered with another account. Sign in with that account, or contact Ixitek.", {});
  try {
    return await tx(async (conn) => {
      let u = user;
      if (!u) {
        u = await User.create({ name, email, phone: mobile, password: String(body.password), role: "customer" }, conn);
        await audit.record({ req, actorId: u.id, actorEmail: u.email, action: "user.register", entityType: "user", entityId: u.id }, conn);
      } else if (!u.phone) await query("UPDATE users SET phone = :m WHERE id = :id", { m: mobile, id: u.id }, conn);
      const r = await query("INSERT INTO uni_students (user_id, name, mobile, email, email_key, last_active_at) VALUES (:u, :n, :m, :e, :k, CURRENT_TIMESTAMP(3))", { u: u.id, n: name, m: mobile, e: email, k: key }, conn);
      await events.add(conn, { studentId: r.insertId, type: "registered" });
      await audit.record({ req, actorId: u.id, actorEmail: u.email, action: "university.student.registered", entityType: "university_student", entityId: r.insertId, after: { name } }, conn);
      return u;
    });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw /mobile/.test(err.message) ? taken("mobile", "This mobile number is already registered.") : taken("email", "This email address is already registered. Sign in to continue.", { signIn: true });
    throw err;
  }
}

// ── Enrolment ──
async function missingPrerequisites(studentId, ids, conn = null) {
  if (!ids.length) return [];
  return queryText("SELECT c.id, c.title, c.slug FROM uni_courses c WHERE c.id IN (?) AND NOT EXISTS (SELECT 1 FROM uni_enrollments e WHERE e.course_id = c.id AND e.student_id = ? AND e.status = 'completed')", [ids, studentId || 0], conn);
}
async function insertEnrollment(conn, { student, course, status, source, by = null }) {
  const r = await query(
    `INSERT INTO uni_enrollments (student_id, course_id, course_version_id, status, source, activated_at, created_by) VALUES (:s, :c, :v, :st, :src, ${status === "active" ? "CURRENT_TIMESTAMP(3)" : "NULL"}, :u)`,
    { s: student.id, c: course.id, v: course.published_version_id, st: status, src: source, u: by }, conn
  );
  await events.add(conn, { studentId: student.id, enrollmentId: r.insertId, courseId: course.id, type: status === "pending" ? "enrollment_requested" : "enrolled", data: { source }, actorId: by });
  await bus.emit(status === "pending" ? "university.enrollment_requested" : "university.enrolled", { enrollmentId: String(r.insertId) }, conn, { key: String(r.insertId) });
  return String(r.insertId);
}
async function enroll(user, slug) {
  if (!(await options.load()).enrollment_open) throw conflict("Enrolment is closed at the moment.");
  return tx(async (conn) => {
    const student = await progress.studentOf(user, conn);
    const c = await one("SELECT * FROM uni_courses WHERE slug = :s AND status = 'published' FOR UPDATE", { s: str(slug, 160) }, conn);
    if (!c) throw notFound("Course not found.");
    const has = await one("SELECT id, status FROM uni_enrollments WHERE student_id = :s AND course_id = :c", { s: student.id, c: c.id }, conn);
    if (has) return { enrollmentId: String(has.id), status: has.status, already: true };
    const snap = (await versions.get(c.published_version_id, conn)).snapshot;
    const missing = await missingPrerequisites(student.id, snap.prerequisites || [], conn);
    if (missing.length) throw new AppError(403, "PREREQUISITES", `Complete ${missing.map((m) => `“${m.title}”`).join(" and ")} first.`, { courses: missing.map((m) => ({ title: m.title, slug: m.slug })) });
    // Paid courses start after Ixitek has confirmed the payment.
    const status = snap.accessType === "paid" ? "pending" : "active";
    return { enrollmentId: await insertEnrollment(conn, { student, course: c, status, source: "self" }), status };
  });
}

/** The learner chooses the certificate to work towards. It can change until the course is finished. */
async function chooseTrack(user, slug, key) {
  return tx(async (conn) => {
    const student = await progress.studentOf(user, conn);
    const c = await one("SELECT * FROM uni_courses WHERE slug = :s", { s: str(slug, 160) }, conn);
    const e = c && (await one("SELECT * FROM uni_enrollments WHERE student_id = :s AND course_id = :c FOR UPDATE", { s: student.id, c: c.id }, conn));
    if (!c) throw notFound("Course not found.");
    progress.assertEnrollment(e, c);
    const snap = (await versions.get(e.course_version_id, conn)).snapshot;
    const cert = progress.trackOf(snap, String(key || ""));
    if (!cert) throw new AppError(400, "BAD_REQUEST", "Choose one of the certificates of this course.");
    if (e.track === cert.key) return;
    if (e.status === "completed") throw conflict("You finished this course and have your certificate. Contact Ixitek to work towards another one.");
    await query("UPDATE uni_enrollments SET track = :t WHERE id = :id", { t: cert.key, id: e.id }, conn);
    await events.add(conn, { studentId: student.id, enrollmentId: e.id, courseId: c.id, type: "certificate_chosen", data: { certificate: cert.title, before: progress.trackOf(snap, e.track)?.title || null } });
    await progress.recalculate(conn, e.id);
  });
}

// ── Staff: students ──
const studentJson = (s) => ({ id: String(s.id), userId: String(s.user_id), name: s.name, mobile: s.mobile, email: s.email, status: s.status, suspendedReason: s.suspended_reason, registeredAt: s.registered_at, lastActiveAt: s.last_active_at });
function studentWhere(q) {
  const where = ["1 = 1"];
  const p = {};
  const text = str(q.q, 100);
  if (text) {
    where.push("(s.name LIKE :q OR s.email LIKE :q OR s.mobile LIKE :m)");
    const digits = text.replace(/\D/g, "");
    Object.assign(p, { q: `%${text}%`, m: digits.length >= 3 ? `%${digits.slice(-10)}%` : `%${text}%` });
  }
  if (["active", "suspended"].includes(q.status)) (where.push("s.status = :st"), (p.st = q.status));
  if (idOf(q.course)) (where.push("EXISTS (SELECT 1 FROM uni_enrollments x WHERE x.student_id = s.id AND x.course_id = :c)"), (p.c = idOf(q.course)));
  return { w: where.join(" AND "), p };
}
async function list(req) {
  const pg = paging(req, { def: 25, max: 100 });
  const { w, p } = studentWhere(req.query);
  const rows = await query(
    `SELECT s.*, (SELECT COUNT(*) FROM uni_enrollments e WHERE e.student_id = s.id) AS enrollments, (SELECT COUNT(*) FROM uni_enrollments e WHERE e.student_id = s.id AND e.status = 'completed') AS completed,
            (SELECT COUNT(*) FROM uni_certificates c WHERE c.student_id = s.id AND c.status = 'valid') AS certificates,
            (SELECT COALESCE(SUM(p.learning_ms), 0) FROM uni_lesson_progress p JOIN uni_enrollments e ON e.id = p.enrollment_id WHERE e.student_id = s.id) AS learning_ms
       FROM uni_students s WHERE ${w} ORDER BY s.id DESC ${pg.sql}`, p
  );
  const t = await one(`SELECT COUNT(*) AS n FROM uni_students s WHERE ${w}`, p);
  return { total: Number(t.n), page: pg.page, limit: pg.limit, students: rows.map((s) => ({ ...studentJson(s), enrollments: Number(s.enrollments), completed: Number(s.completed), certificates: Number(s.certificates), learningMs: Number(s.learning_ms) })) };
}
const find = async (id, conn = null, lock = false) => {
  const s = idOf(id) && (await one(`SELECT * FROM uni_students WHERE id = :id${lock ? " FOR UPDATE" : ""}`, { id: idOf(id) }, conn));
  if (!s) throw notFound("Student not found.");
  return s;
};

async function detail(id) {
  const s = await find(id);
  const rows = await query("SELECT e.*, c.title, c.slug, v.version_no FROM uni_enrollments e JOIN uni_courses c ON c.id = e.course_id JOIN uni_versions v ON v.id = e.course_version_id WHERE e.student_id = :s ORDER BY e.id DESC", { s: s.id });
  const enrollments = [];
  for (const e of rows) enrollments.push({ ...enrollmentJson(e), courseVersion: e.version_no, ...(await lessonsOf(e)) });
  const certs = await query("SELECT id, certificate_no, course_title, status, issued_at FROM uni_certificates WHERE student_id = :s ORDER BY id DESC", { s: s.id });
  const flags = await query("SELECT f.kind, f.details_json, f.ip, f.created_at, l.title AS lesson FROM uni_playback_flags f LEFT JOIN uni_lessons l ON l.id = f.lesson_id WHERE f.user_id = :u ORDER BY f.id DESC LIMIT 50", { u: s.user_id });
  return {
    ...studentJson(s), enrollments, learningMs: enrollments.reduce((n, e) => n + e.learningMs, 0),
    certificates: certs.map((c) => ({ id: String(c.id), certificateNo: c.certificate_no, course: c.course_title, status: c.status, issuedAt: c.issued_at })),
    flags: flags.map((f) => ({ kind: f.kind, details: json(f.details_json, {}), ip: f.ip, lesson: f.lesson, at: f.created_at })),
  };
}
const enrollmentJson = (e) => ({ id: String(e.id), courseId: String(e.course_id), course: e.title, status: e.status, source: e.source, progress: e.progress_percent, enrolledAt: e.enrolled_at, activatedAt: e.activated_at, completedAt: e.completed_at, lastAccessedAt: e.last_accessed_at, suspendedReason: e.suspended_reason });

/** Modules and lessons of one enrolment with completion, scores, attempts and retakes. */
async function lessonsOf(e) {
  const eff = await progress.effective(e.course_version_id, null, e.track);
  const rows = await query("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e", { e: e.id });
  const seq = progress.sequence(eff, rows);
  const attempts = await query("SELECT * FROM uni_exam_attempts WHERE enrollment_id = :e ORDER BY lesson_id, attempt_no", { e: e.id });
  const retakes = await query("SELECT * FROM uni_retake_requests WHERE enrollment_id = :e ORDER BY id", { e: e.id });
  const lesson = (x) => {
    const r = x.row;
    return {
      id: x.lesson.id, title: x.lesson.title, unlocked: x.unlocked, completed: x.completed, watchedPercent: r ? Number(r.watched_percent) : 0, learningMs: r ? Number(r.learning_ms) : 0, videoCompletedAt: r ? r.video_completed_at : null, bestScore: r && r.best_score !== null ? Number(r.best_score) : null, examPassedAt: r ? r.exam_passed_at : null, completedAt: r ? r.completed_at : null, firstOpenedAt: r ? r.first_opened_at : null, lastOpenedAt: r ? r.last_opened_at : null,
      attempts: attempts.filter((a) => String(a.lesson_id) === x.lesson.id).map(exams.attemptJson), retakes: retakes.filter((a) => String(a.lesson_id) === x.lesson.id).map(exams.retakeJson),
    };
  };
  const modules = eff.modules.map((m) => {
    const ls = m.lessons.map((l) => lesson(seq.find((x) => x.lesson.id === l.id)));
    return { id: m.id, title: m.title, lessons: ls, completed: ls.every((l) => l.completed) };
  });
  return { modules, lessonsTotal: seq.length, lessonsCompleted: seq.filter((x) => x.completed).length, learningMs: rows.reduce((n, r) => n + Number(r.learning_ms), 0) };
}

/** Everything that happened, newest first: records, playback and staff decisions. */
async function timeline(id, req) {
  const s = await find(id);
  const pg = paging(req, { def: 50, max: 200 });
  const rows = await query(
    `SELECT * FROM (
       SELECT v.created_at AS at, v.event_type AS type, v.data_json AS data, c.title AS course, l.title AS lesson, u.email AS actor, v.id AS sort_id
         FROM uni_learning_events v LEFT JOIN uni_courses c ON c.id = v.course_id LEFT JOIN uni_lessons l ON l.id = v.lesson_id LEFT JOIN users u ON u.id = v.actor_user_id WHERE v.student_id = :s
       UNION ALL
       SELECT p.started_at, 'video_watched', JSON_OBJECT('learningMs', p.accepted_ms, 'until', DATE_FORMAT(p.last_heartbeat_at, '%Y-%m-%dT%H:%i:%s.000Z')), c.title, l.title, NULL, 0
         FROM uni_playback_sessions p JOIN uni_enrollments e ON e.id = p.enrollment_id JOIN uni_courses c ON c.id = e.course_id LEFT JOIN uni_lessons l ON l.id = p.lesson_id WHERE e.student_id = :s AND p.accepted_ms > 0
     ) t ORDER BY at DESC, sort_id DESC ${pg.sql}`, { s: s.id }
  );
  const n = await one("SELECT (SELECT COUNT(*) FROM uni_learning_events WHERE student_id = :s) + (SELECT COUNT(*) FROM uni_playback_sessions p JOIN uni_enrollments e ON e.id = p.enrollment_id WHERE e.student_id = :s AND p.accepted_ms > 0) AS n", { s: s.id });
  return { total: Number(n.n), page: pg.page, limit: pg.limit, events: rows.map((r) => ({ at: r.at, type: r.type, data: json(r.data, {}), course: r.course, lesson: r.lesson, actor: r.actor })) };
}

async function update(id, body, ctx) {
  const name = cleanName(body.name);
  const mobile = cleanMobile(body.mobile);
  return tx(async (conn) => {
    const s = await find(id, conn, true);
    const dup = await one("SELECT id FROM uni_students WHERE mobile = :m AND id <> :id", { m: mobile, id: s.id }, conn);
    if (dup) throw taken("mobile", "Another student already uses this mobile number.");
    await query("UPDATE uni_students SET name = :n, mobile = :m WHERE id = :id", { n: name, m: mobile, id: s.id }, conn);
    await events.add(conn, { studentId: s.id, type: "details_changed", data: { nameBefore: s.name, name }, actorId: ctx.user.id });
    await log(ctx, "student.updated", "student", s.id, { before: { name: s.name, mobile: s.mobile }, after: { name, mobile } }, conn);
  });
}
const reasonOf = (v) => {
  const r = str(v, 500);
  if (r.length < 3) throw invalid("reason", "Enter a reason.");
  return r;
};
async function setStatus(id, { status, reason }, ctx) {
  if (!["active", "suspended"].includes(status)) throw badRequest("Choose active or suspended.");
  const why = status === "suspended" ? reasonOf(reason) : str(reason, 500) || null;
  return tx(async (conn) => {
    const s = await find(id, conn, true);
    if (s.status === status) return;
    await query("UPDATE uni_students SET status = :st, suspended_reason = :r, suspended_at = :at WHERE id = :id", { st: status, r: status === "suspended" ? why : null, at: status === "suspended" ? new Date() : null, id: s.id }, conn);
    if (status === "suspended") await progress.endAll(s.user_id, conn);
    await events.add(conn, { studentId: s.id, type: status === "suspended" ? "suspended" : "reactivated", data: { reason: why }, actorId: ctx.user.id });
    await log(ctx, `student.${status === "suspended" ? "suspended" : "reactivated"}`, "student", s.id, { before: { status: s.status }, after: { status }, reason: why }, conn);
  });
}

// ── Staff: enrolments ──
const ENR_FROM = "FROM uni_enrollments e JOIN uni_students s ON s.id = e.student_id JOIN uni_courses c ON c.id = e.course_id JOIN uni_versions v ON v.id = e.course_version_id LEFT JOIN uni_lessons l ON l.id = e.last_lesson_id";
function enrollmentWhere(q) {
  const { w, p } = studentWhere({ q: q.q });
  const where = [w];
  if (["pending", "active", "suspended", "completed"].includes(q.status)) (where.push("e.status = :est"), (p.est = q.status));
  if (idOf(q.course)) (where.push("e.course_id = :c"), (p.c = idOf(q.course)));
  if (q.from) (where.push("e.enrolled_at >= :from"), (p.from = new Date(`${str(q.from, 10)}T00:00:00+05:30`)));
  if (q.to) (where.push("e.enrolled_at < :to"), (p.to = new Date(new Date(`${str(q.to, 10)}T00:00:00+05:30`).getTime() + 864e5)));
  for (const k of ["from", "to"]) if (p[k] && Number.isNaN(p[k].getTime())) throw badRequest("Choose a valid date.");
  return { w: where.join(" AND "), p };
}
async function listEnrollments(req) {
  const pg = paging(req, { def: 25, max: 100 });
  const { w, p } = enrollmentWhere(req.query);
  const rows = await query(
    `SELECT e.*, c.title, s.name, s.email, s.mobile, s.status AS student_status, v.version_no, l.title AS last_lesson, (SELECT COALESCE(SUM(x.learning_ms), 0) FROM uni_lesson_progress x WHERE x.enrollment_id = e.id) AS learning_ms
       ${ENR_FROM} WHERE ${w} ORDER BY (e.status = 'pending') DESC, e.id DESC ${pg.sql}`, p
  );
  const t = await one(`SELECT COUNT(*) AS n ${ENR_FROM} WHERE ${w}`, p);
  return { total: Number(t.n), page: pg.page, limit: pg.limit, enrollments: rows.map((e) => ({ ...enrollmentJson(e), courseVersion: e.version_no, lastLesson: e.last_lesson, learningMs: Number(e.learning_ms), student: { id: String(e.student_id), name: e.name, email: e.email, mobile: e.mobile, status: e.student_status } })) };
}
async function adminEnroll({ studentId, courseId }, ctx) {
  return tx(async (conn) => {
    const s = await find(studentId, conn, true);
    const c = await row("course", courseId, conn, { lock: true });
    if (c.status !== "published") throw conflict("Only published courses can take enrolments.");
    if (await one("SELECT id FROM uni_enrollments WHERE student_id = :s AND course_id = :c", { s: s.id, c: c.id }, conn)) throw conflict("This student is already enrolled in this course.");
    const id = await insertEnrollment(conn, { student: s, course: c, status: "active", source: "admin", by: ctx.user.id });
    await log(ctx, "enrollment.created", "enrollment", id, { after: { student: s.email, course: c.title } }, conn);
    return { id };
  });
}
async function setEnrollmentStatus(id, { status, reason }, ctx) {
  if (!["active", "suspended"].includes(status)) throw badRequest("Choose active or suspended.");
  const why = status === "suspended" ? reasonOf(reason) : str(reason, 500) || null;
  return tx(async (conn) => {
    const e = idOf(id) && (await one("SELECT e.*, s.user_id FROM uni_enrollments e JOIN uni_students s ON s.id = e.student_id WHERE e.id = :id FOR UPDATE", { id: idOf(id) }, conn));
    if (!e) throw notFound("Enrolment not found.");
    // A finished course that was suspended goes back to finished.
    const next = status === "active" && e.completed_at ? "completed" : status;
    if (e.status === next) return;
    await query("UPDATE uni_enrollments SET status = :s, suspended_reason = :r, activated_at = COALESCE(activated_at, IF(:s2 = 'suspended', NULL, CURRENT_TIMESTAMP(3))) WHERE id = :id", { s: next, s2: next, r: status === "suspended" ? why : null, id: e.id }, conn);
    if (status === "suspended") await progress.endAll(e.user_id, conn);
    const type = status === "suspended" ? "enrollment_suspended" : e.status === "pending" ? "enrollment_activated" : "enrollment_reactivated";
    await events.add(conn, { studentId: e.student_id, enrollmentId: e.id, courseId: e.course_id, type, data: { reason: why }, actorId: ctx.user.id });
    await log(ctx, type.replace("enrollment_", "enrollment."), "enrollment", e.id, { before: { status: e.status }, after: { status: next }, reason: why }, conn);
    if (type === "enrollment_activated") await bus.emit("university.enrolled", { enrollmentId: String(e.id) }, conn, { key: `act:${e.id}` });
  });
}
/** Explicit reset of one lesson's video progress for one learner. The old values stay in the timeline and audit log. */
async function resetLesson(enrollmentId, lessonId, reason, ctx) {
  const why = reasonOf(reason);
  return tx(async (conn) => {
    const e = idOf(enrollmentId) && (await one("SELECT e.*, s.user_id FROM uni_enrollments e JOIN uni_students s ON s.id = e.student_id WHERE e.id = :id FOR UPDATE", { id: idOf(enrollmentId) }, conn));
    if (!e) throw notFound("Enrolment not found.");
    if (e.status === "completed") throw conflict("This course is completed and certified, so its progress cannot be reset.");
    const r = await one("SELECT * FROM uni_lesson_progress WHERE enrollment_id = :e AND lesson_id = :l FOR UPDATE", { e: e.id, l: idOf(lessonId) }, conn);
    if (!r) throw notFound("This learner has not opened that lesson yet.");
    if (r.completed_at) throw conflict("This lesson is already completed. Exam history and completed lessons are never reset.");
    const before = { watchedPercent: Number(r.watched_percent), positionMs: Number(r.position_ms), videoCompletedAt: r.video_completed_at };
    await query("UPDATE uni_lesson_progress SET watched_json = NULL, watched_percent = 0, position_ms = 0, video_completed_at = NULL WHERE id = :id", { id: r.id }, conn);
    await progress.endAll(e.user_id, conn);
    await events.add(conn, { studentId: e.student_id, enrollmentId: e.id, courseId: e.course_id, lessonId: r.lesson_id, type: "video_progress_reset", data: { ...before, reason: why }, actorId: ctx.user.id });
    await log(ctx, "student.progress_reset", "enrollment", e.id, { before: { lessonId: String(r.lesson_id), ...before }, reason: why }, conn);
  });
}

module.exports = { register, enroll, chooseTrack, missingPrerequisites, list, detail, timeline, update, setStatus, listEnrollments, adminEnroll, setEnrollmentStatus, resetLesson, lessonsOf, studentWhere, enrollmentWhere, studentJson, normalizeMobile, emailKey, ENR_FROM };
