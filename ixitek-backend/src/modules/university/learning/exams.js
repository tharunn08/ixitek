// exams.js — sitting an exam and asking for a retake. Papers are built and
// graded on the server; the browser receives questions and options only, and
// correct answers are sent after a pass, never before and never after a fail.
const crypto = require("crypto");
const { query, one, tx, json } = require("../../../core/db.js");
const bus = require("../../../core/events.js");
const { AppError, conflict, notFound, badRequest } = require("../../../core/errors.js");
const { paging } = require("../../../core/paging.js");
const versions = require("../content/versions.js");
const { str, idOf, log, invalid } = require("../content/common.js");
const progress = require("./progress.js");
const events = require("./events.js");

const GRACE_MS = 15000;

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
/** Which questions, in which order, with which option order. */
function buildPaper(exam) {
  const n = Math.min(exam.questionCount || exam.questions.length, exam.questions.length);
  const picked = exam.randomQuestions ? shuffle(exam.questions).slice(0, n) : exam.questions.slice(0, n);
  return picked.map((q) => ({ id: q.id, order: exam.shuffleOptions ? shuffle([0, 1, 2, 3]) : [0, 1, 2, 3] }));
}
/** The paper as the learner sees it. Contains no answer key. */
function paperJson(exam, paper) {
  const by = new Map(exam.questions.map((q) => [q.id, q]));
  return paper.map((p, i) => ({ id: p.id, no: i + 1, question: by.get(p.id).question, options: p.order.map((o) => by.get(p.id).options[o]) }));
}
function cleanAnswers(paper, answers) {
  const out = {};
  for (const p of paper) {
    const v = answers && answers[p.id];
    if (Number.isInteger(v) && v >= 0 && v <= 3) out[p.id] = v;
  }
  return out;
}
function grade(exam, paper, answers) {
  const by = new Map(exam.questions.map((q) => [q.id, q]));
  const correct = paper.filter((p) => answers[p.id] !== undefined && p.order[answers[p.id]] === by.get(p.id).correct).length;
  return { correct, total: paper.length, score: Math.round((correct / paper.length) * 10000) / 100, passed: correct * 100 >= exam.passPercent * paper.length };
}
/** Question by question with the right answers — only ever built for a passed attempt or for staff. */
function reviewJson(exam, paper, answers) {
  const by = new Map(exam.questions.map((q) => [q.id, q]));
  return paper.map((p, i) => {
    const q = by.get(p.id);
    const chosen = answers[p.id];
    return { no: i + 1, question: q.question, options: p.order.map((o) => q.options[o]), chosen: chosen === undefined ? null : chosen, correct: p.order.indexOf(q.correct), explanation: q.explanation };
  });
}

const attemptJson = (a) => ({ id: String(a.id), attemptNo: a.attempt_no, status: a.status, score: a.score_percent === null ? null : Number(a.score_percent), correct: a.correct_count, total: a.question_total, passPercent: a.pass_percent, passed: a.passed === null ? null : Boolean(a.passed), startedAt: a.started_at, expiresAt: a.expires_at, submittedAt: a.submitted_at });
const retakeJson = (r) => ({ id: String(r.id), status: r.status, note: r.student_note, remarks: r.remarks, requestedAt: r.created_at, decidedAt: r.decided_at, used: Boolean(r.used_attempt_id) });

/** Where the learner stands with one lesson's exam. */
async function stateFor(a, conn = null) {
  if (a.lesson.completionRule !== "video_and_exam") return null;
  const attempts = await query("SELECT * FROM uni_exam_attempts WHERE enrollment_id = :e AND lesson_id = :l ORDER BY attempt_no", { e: a.enrollment.id, l: a.lesson.id }, conn);
  const retakes = await query("SELECT * FROM uni_retake_requests WHERE enrollment_id = :e AND lesson_id = :l ORDER BY id", { e: a.enrollment.id, l: a.lesson.id }, conn);
  const row = a.row || {};
  const v = await versions.get(row.exam_version_id || a.lesson.examV, conn);
  const last = attempts[attempts.length - 1] || null;
  const req = retakes[retakes.length - 1] || null;
  let state;
  if (row.exam_passed_at) state = "passed";
  else if (last && last.status === "in_progress") state = "in_progress";
  else if (!row.video_completed_at) state = "locked";
  else if (!last) state = "available";
  else if (req && String(req.attempt_id) === String(last.id) && req.status === "approved" && !req.used_attempt_id) state = "retake_approved";
  else if (req && String(req.attempt_id) === String(last.id) && req.status === "pending") state = "retake_pending";
  else if (req && String(req.attempt_id) === String(last.id) && req.status === "rejected") state = "retake_rejected";
  else state = "failed";
  const s = v.snapshot;
  return { state, version: v.no, questions: Math.min(s.questionCount || s.questions.length, s.questions.length), durationMinutes: s.durationMinutes, passPercent: s.passPercent, bestScore: row.best_score === null || row.best_score === undefined ? null : Number(row.best_score), attempts: attempts.map(attemptJson), retake: req ? retakeJson(req) : null };
}

async function finalize(conn, attempt, answers, status) {
  const exam = (await versions.get(attempt.exam_version_id, conn)).snapshot;
  const paper = json(attempt.paper_json);
  const g = grade({ ...exam, passPercent: attempt.pass_percent }, paper, answers);
  await query(
    `UPDATE uni_exam_attempts SET status = :s, answers_json = :a, correct_count = :c, score_percent = :p, passed = :ok, submitted_at = CURRENT_TIMESTAMP(3) WHERE id = :id AND status = 'in_progress'`,
    { s: status, a: JSON.stringify(answers), c: g.correct, p: g.score, ok: g.passed ? 1 : 0, id: attempt.id }, conn
  );
  const e = await one("SELECT * FROM uni_enrollments WHERE id = :id FOR UPDATE", { id: attempt.enrollment_id }, conn);
  await query(`UPDATE uni_lesson_progress SET best_score = GREATEST(COALESCE(best_score, 0), :p) ${g.passed ? ", exam_passed_at = COALESCE(exam_passed_at, CURRENT_TIMESTAMP(3))" : ""} WHERE enrollment_id = :e AND lesson_id = :l`, { p: g.score, e: e.id, l: attempt.lesson_id }, conn);
  await events.add(conn, { studentId: e.student_id, enrollmentId: e.id, courseId: e.course_id, lessonId: attempt.lesson_id, type: g.passed ? "exam_passed" : "exam_failed", data: { attemptId: String(attempt.id), attemptNo: attempt.attempt_no, score: g.score, correct: g.correct, total: g.total, timeUp: status === "expired" } });
  if (g.passed) await progress.completeLesson(conn, e, attempt.lesson_id);
  return g;
}

async function start(user, lessonId, req) {
  return tx(async (conn) => {
    const a = await progress.access(user, lessonId, { conn, lock: true });
    if (a.lesson.completionRule !== "video_and_exam") throw conflict("This lesson has no exam.");
    const r = await progress.ensureRow(conn, a);
    if (r.exam_passed_at) throw conflict("You have already passed this exam.");
    const attempts = await query("SELECT * FROM uni_exam_attempts WHERE enrollment_id = :e AND lesson_id = :l ORDER BY attempt_no FOR UPDATE", { e: a.enrollment.id, l: a.lesson.id }, conn);
    let last = attempts[attempts.length - 1] || null;
    if (last && last.status === "in_progress") {
      if (!last.expires_at || new Date(last.expires_at).getTime() + GRACE_MS > Date.now()) return sitting(last, conn);
      await finalize(conn, last, cleanAnswers(json(last.paper_json), json(last.answers_json, {})), "expired");
      return { expired: true, attemptId: String(last.id) };
    }
    if (!r.video_completed_at) throw new AppError(403, "VIDEO_REQUIRED", `Watch at least ${a.lesson.watchPercent}% of the video to open the exam.`);
    let retake = null;
    if (last) {
      retake = await one("SELECT * FROM uni_retake_requests WHERE attempt_id = :a AND status = 'approved' AND used_attempt_id IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE", { a: last.id }, conn);
      if (!retake) throw new AppError(403, "RETAKE_REQUIRED", "You need an approved retake before you can sit this exam again.");
    }
    // The exam version is fixed at the first attempt and stays for retakes.
    const examV = r.exam_version_id || a.lesson.examV;
    const exam = (await versions.get(examV, conn)).snapshot;
    const paper = buildPaper(exam);
    const ins = await query(
      `INSERT INTO uni_exam_attempts (enrollment_id, lesson_id, exam_version_id, attempt_no, paper_json, answers_json, question_total, pass_percent, started_at, expires_at, ip)
       VALUES (:e, :l, :v, :n, :p, '{}', :t, :pp, CURRENT_TIMESTAMP(3), ${exam.durationMinutes ? "DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL :d MINUTE)" : "NULL"}, :ip)`,
      { e: a.enrollment.id, l: a.lesson.id, v: examV, n: (last ? last.attempt_no : 0) + 1, p: JSON.stringify(paper), t: paper.length, pp: exam.passPercent, ip: req.ip || null, ...(exam.durationMinutes ? { d: exam.durationMinutes } : {}) }, conn
    );
    if (retake) await query("UPDATE uni_retake_requests SET used_attempt_id = :a WHERE id = :id", { a: ins.insertId, id: retake.id }, conn);
    await query("UPDATE uni_lesson_progress SET exam_version_id = :v WHERE id = :id", { v: examV, id: r.id }, conn);
    last = await one("SELECT * FROM uni_exam_attempts WHERE id = :id", { id: ins.insertId }, conn);
    await events.add(conn, { studentId: a.student.id, enrollmentId: a.enrollment.id, courseId: a.enrollment.course_id, lessonId: a.lesson.id, type: "exam_started", data: { attemptId: String(last.id), attemptNo: last.attempt_no } });
    return sitting(last, conn);
  });
}
async function sitting(a, conn) {
  const exam = (await versions.get(a.exam_version_id, conn)).snapshot;
  const paper = json(a.paper_json);
  return { attempt: attemptJson(a), remainingMs: a.expires_at ? Math.max(0, new Date(a.expires_at).getTime() - Date.now()) : null, answers: cleanAnswers(paper, json(a.answers_json, {})), questions: paperJson(exam, paper) };
}

async function own(user, attemptId, conn, lock = false) {
  const a = idOf(attemptId) && (await one(`SELECT a.* FROM uni_exam_attempts a JOIN uni_enrollments e ON e.id = a.enrollment_id JOIN uni_students s ON s.id = e.student_id WHERE a.id = :id AND s.user_id = :u${lock ? " FOR UPDATE" : ""}`, { id: idOf(attemptId), u: user.id }, conn));
  if (!a) throw notFound("Exam attempt not found.");
  await progress.studentOf(user, conn);
  return a;
}
const timeUp = (a) => a.expires_at && new Date(a.expires_at).getTime() + GRACE_MS < Date.now();

/** Keep answers while the learner works, so a lost connection loses nothing. */
async function saveAnswers(user, attemptId, answers) {
  return tx(async (conn) => {
    const a = await own(user, attemptId, conn, true);
    if (a.status !== "in_progress") throw conflict("This exam was already handed in.");
    if (timeUp(a)) throw new AppError(409, "TIME_UP", "The exam time is over.");
    await query("UPDATE uni_exam_attempts SET answers_json = :a WHERE id = :id", { a: JSON.stringify(cleanAnswers(json(a.paper_json), answers)), id: a.id }, conn);
    return { saved: true };
  });
}
async function submit(user, attemptId, answers) {
  await tx(async (conn) => {
    const a = await own(user, attemptId, conn, true);
    if (a.status !== "in_progress") return;
    const paper = json(a.paper_json);
    // After the time limit only answers saved in time count.
    if (timeUp(a)) await finalize(conn, a, cleanAnswers(paper, json(a.answers_json, {})), "expired");
    else await finalize(conn, a, cleanAnswers(paper, answers || json(a.answers_json, {})), "submitted");
  });
  return result(user, attemptId);
}
async function result(user, attemptId) {
  const a = await own(user, attemptId);
  if (a.status === "in_progress") return { inProgress: true, ...(await sitting(a)) };
  const out = { attempt: attemptJson(a), review: null };
  if (a.passed) out.review = reviewJson((await versions.get(a.exam_version_id)).snapshot, json(a.paper_json), json(a.answers_json, {}));
  const e = await one("SELECT e.status, c.certificate_no FROM uni_enrollments e LEFT JOIN uni_certificates c ON c.enrollment_id = e.id AND c.status = 'valid' WHERE e.id = :id", { id: a.enrollment_id });
  out.courseCompleted = e.status === "completed";
  out.certificateNo = e.certificate_no || null;
  return out;
}
/** Hand in timed exams the learner never came back to. */
async function expireOpen() {
  const rows = await query("SELECT id FROM uni_exam_attempts WHERE status = 'in_progress' AND expires_at IS NOT NULL AND expires_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 MINUTE) LIMIT 200");
  for (const { id } of rows) {
    await tx(async (conn) => {
      const a = await one("SELECT * FROM uni_exam_attempts WHERE id = :id FOR UPDATE", { id }, conn);
      if (a.status === "in_progress") await finalize(conn, a, cleanAnswers(json(a.paper_json), json(a.answers_json, {})), "expired");
    });
  }
  return rows.length;
}

// ── Retakes ──
async function requestRetake(user, lessonId, note) {
  return tx(async (conn) => {
    const a = await progress.access(user, lessonId, { conn, lock: true });
    const st = await stateFor(a, conn);
    if (!st || !["failed", "retake_rejected"].includes(st.state)) {
      throw conflict({ retake_pending: "Your retake request is already waiting for a decision.", retake_approved: "Your retake is approved. You can start the exam.", passed: "You have already passed this exam." }[st && st.state] || "A retake can be requested only after a failed exam.");
    }
    const last = st.attempts[st.attempts.length - 1];
    const r = await query("INSERT INTO uni_retake_requests (attempt_id, enrollment_id, lesson_id, student_note) VALUES (:a, :e, :l, :n)", { a: last.id, e: a.enrollment.id, l: a.lesson.id, n: str(note, 1000) || null }, conn);
    await events.add(conn, { studentId: a.student.id, enrollmentId: a.enrollment.id, courseId: a.enrollment.course_id, lessonId: a.lesson.id, type: "retake_requested", data: { requestId: String(r.insertId), score: last.score } });
    await bus.emit("university.retake_requested", { requestId: String(r.insertId) }, conn, { key: String(r.insertId) });
    return { id: String(r.insertId) };
  });
}

const RETAKE_FROM = `FROM uni_retake_requests r JOIN uni_exam_attempts a ON a.id = r.attempt_id JOIN uni_enrollments e ON e.id = r.enrollment_id JOIN uni_students s ON s.id = e.student_id
  JOIN uni_lessons l ON l.id = r.lesson_id JOIN uni_modules m ON m.id = l.module_id JOIN uni_courses c ON c.id = e.course_id LEFT JOIN users u ON u.id = r.decided_by LEFT JOIN uni_exam_attempts n ON n.id = r.used_attempt_id`;
async function listRetakes(req) {
  const pg = paging(req, { def: 25, max: 100 });
  const where = ["1 = 1"];
  const p = {};
  if (["pending", "approved", "rejected"].includes(req.query.status)) (where.push("r.status = :st"), (p.st = req.query.status));
  if (idOf(req.query.course)) (where.push("e.course_id = :c"), (p.c = idOf(req.query.course)));
  if (idOf(req.query.lesson)) (where.push("r.lesson_id = :l"), (p.l = idOf(req.query.lesson)));
  const q = str(req.query.q, 100);
  if (q) (where.push("(s.name LIKE :q OR s.email LIKE :q OR s.mobile LIKE :q)"), (p.q = `%${q}%`));
  const w = where.join(" AND ");
  const rows = await query(
    `SELECT r.*, s.id AS sid, s.name, s.email, s.mobile, c.title AS course, l.title AS lesson, m.title AS module, a.score_percent, a.pass_percent, a.attempt_no, a.submitted_at, u.email AS decided_by_email, n.score_percent AS new_score, n.passed AS new_passed, n.status AS new_status
       ${RETAKE_FROM} WHERE ${w} ORDER BY (r.status = 'pending') DESC, r.id DESC ${pg.sql}`, p
  );
  const t = await one(`SELECT COUNT(*) AS n ${RETAKE_FROM} WHERE ${w}`, p);
  return {
    total: Number(t.n), page: pg.page, limit: pg.limit,
    requests: rows.map((r) => ({
      ...retakeJson(r), student: { id: String(r.sid), name: r.name, email: r.email, mobile: r.mobile }, course: r.course, module: r.module, lesson: r.lesson, lessonId: String(r.lesson_id), previousScore: Number(r.score_percent), passPercent: r.pass_percent, attemptNo: r.attempt_no, attemptedAt: r.submitted_at, decidedBy: r.decided_by_email,
      result: r.new_status && r.new_status !== "in_progress" ? { score: Number(r.new_score), passed: Boolean(r.new_passed) } : null,
    })),
  };
}
async function decideRetake(id, { decision, remarks }, ctx) {
  if (!["approved", "rejected"].includes(decision)) throw badRequest("Choose approve or reject.");
  const text = str(remarks, 1000);
  if (decision === "rejected" && text.length < 3) throw invalid("remarks", "Tell the learner why the request is rejected.");
  return tx(async (conn) => {
    const r = idOf(id) && (await one("SELECT r.*, e.student_id, e.course_id FROM uni_retake_requests r JOIN uni_enrollments e ON e.id = r.enrollment_id WHERE r.id = :id FOR UPDATE", { id: idOf(id) }, conn));
    if (!r) throw notFound("Retake request not found.");
    if (r.status !== "pending") throw conflict("This request was already decided.");
    await query("UPDATE uni_retake_requests SET status = :s, remarks = :m, decided_by = :u, decided_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { s: decision, m: text || null, u: ctx.user.id, id: r.id }, conn);
    await events.add(conn, { studentId: r.student_id, enrollmentId: r.enrollment_id, courseId: r.course_id, lessonId: r.lesson_id, type: `retake_${decision}`, data: { requestId: String(r.id), remarks: text || undefined }, actorId: ctx.user.id });
    await log(ctx, `retake.${decision}`, "retake", r.id, { before: { status: "pending" }, after: { status: decision }, reason: text || null }, conn);
    await bus.emit("university.retake_decided", { requestId: String(r.id) }, conn, { key: String(r.id) });
  });
}

/** One attempt with every answer, for staff. */
async function adminAttempt(id) {
  const a = idOf(id) && (await one("SELECT a.*, s.name, l.title AS lesson, v.version_no FROM uni_exam_attempts a JOIN uni_enrollments e ON e.id = a.enrollment_id JOIN uni_students s ON s.id = e.student_id JOIN uni_lessons l ON l.id = a.lesson_id JOIN uni_versions v ON v.id = a.exam_version_id WHERE a.id = :id", { id: idOf(id) }));
  if (!a) throw notFound("Exam attempt not found.");
  return { attempt: attemptJson(a), student: a.name, lesson: a.lesson, examVersion: a.version_no, review: a.status === "in_progress" ? null : reviewJson((await versions.get(a.exam_version_id)).snapshot, json(a.paper_json), json(a.answers_json, {})) };
}

module.exports = { start, saveAnswers, submit, result, stateFor, expireOpen, requestRetake, listRetakes, decideRetake, adminAttempt, buildPaper, paperJson, cleanAnswers, grade, reviewJson, attemptJson, retakeJson };
