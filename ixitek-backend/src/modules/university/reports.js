// reports.js — overview figures, analytics and Excel exports. Every number is
// calculated from the recorded data at the time of the request.
const ExcelJS = require("exceljs");
const { query, one } = require("../../core/db.js");
const { badRequest } = require("../../core/errors.js");
const { str, idOf } = require("./content/common.js");
const students = require("./learning/students.js");

const DAY = 864e5;
const n = (v) => Number(v || 0);
const rate = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** Shared filters: course, module, lesson and a date range in Indian time. */
function filters(q) {
  const day = (v, plus = 0) => {
    if (!v) return null;
    const d = new Date(`${str(v, 10)}T00:00:00+05:30`);
    if (Number.isNaN(d.getTime())) throw badRequest("Choose a valid date.");
    return new Date(d.getTime() + plus);
  };
  const f = { course: idOf(q.course), module: idOf(q.module), lesson: idOf(q.lesson), from: day(q.from), to: day(q.to, DAY) };
  if (f.from && f.to && f.from >= f.to) throw badRequest("The start date is after the end date.");
  return f;
}
const lessonSql = (f, a = "l", m = "m") => [f.course && `${m}.course_id = :course`, f.module && `${m}.id = :module`, f.lesson && `${a}.id = :lesson`].filter(Boolean);
const dateSql = (f, col) => [f.from && `${col} >= :from`, f.to && `${col} < :to`].filter(Boolean);
const and = (list) => (list.length ? ` AND ${list.join(" AND ")}` : "");
/** Only the parameters a statement really uses. */
const params = (f, sql) => Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== null && new RegExp(`:${k}\\b`).test(sql)));
const q1 = (sql, f) => one(sql, params(f, sql));
const qa = (sql, f) => query(sql, params(f, sql));

async function overview(q) {
  const f = filters(q);
  const L = lessonSql(f);
  const E = [f.course && "e.course_id = :course", (f.module || f.lesson) && `EXISTS (SELECT 1 FROM uni_lesson_progress p JOIN uni_lessons l ON l.id = p.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE p.enrollment_id = e.id${and(L)})`].filter(Boolean);
  // "Active" = validated playback or an exam in the period (last 30 days when no dates are chosen).
  const period = f.from || f.to ? f : { ...f, from: new Date(Date.now() - 30 * DAY) };
  const [reg, enr, crs, mods, les, vids, active, retakes, certs, attempts, pendingEnr, flags] = await Promise.all([
    q1(`SELECT COUNT(*) AS c FROM uni_students s WHERE 1 = 1${and(dateSql(f, "s.registered_at"))}`, f),
    q1(`SELECT COUNT(*) AS c, COUNT(DISTINCT e.student_id) AS students, COALESCE(SUM(e.completed_at IS NOT NULL), 0) AS done, COALESCE(AVG(IF(e.completed_at IS NOT NULL, 100, e.progress_percent)), 0) AS avg_progress FROM uni_enrollments e WHERE e.status <> 'pending'${and([...E, ...dateSql(f, "e.enrolled_at")])}`, f),
    q1(`SELECT COUNT(*) AS c, COALESCE(SUM(status = 'published'), 0) AS pub, COALESCE(SUM(status = 'draft'), 0) AS draft FROM uni_courses c WHERE c.status <> 'archived'${f.course ? " AND c.id = :course" : ""}`, f),
    q1(`SELECT COUNT(*) AS c, COALESCE(SUM(m.status = 'published'), 0) AS pub FROM uni_modules m WHERE m.status <> 'archived'${and([f.course && "m.course_id = :course", f.module && "m.id = :module"].filter(Boolean))}`, f),
    q1(`SELECT COUNT(*) AS c, COALESCE(SUM(l.status = 'published' AND m.status = 'published'), 0) AS pub FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE l.status <> 'archived' AND m.status <> 'archived'${and(L)}`, f),
    q1(
      `SELECT COUNT(*) AS c, COALESCE(SUM(cv.upload_status = 'uploaded' AND cv.processing_status IN ('waiting','queued','processing')), 0) AS waiting, COALESCE(SUM(cv.upload_status = 'uploading'), 0) AS uploading,
              COALESCE(SUM(cv.upload_status = 'failed' OR cv.processing_status = 'failed'), 0) AS failed, COALESCE(SUM(v.status = 'published'), 0) AS pub
         FROM uni_videos v LEFT JOIN uni_video_versions cv ON cv.id = v.current_version_id WHERE v.deleted_at IS NULL AND v.status <> 'archived'${L.length ? ` AND EXISTS (SELECT 1 FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE l.video_id = v.id${and(L)})` : ""}`, f
    ),
    q1(
      `SELECT COUNT(DISTINCT x.student_id) AS c FROM (
         SELECT e.student_id FROM uni_playback_sessions p JOIN uni_enrollments e ON e.id = p.enrollment_id JOIN uni_lessons l ON l.id = p.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE p.accepted_ms > 0${and([...L, ...dateSql(period, "p.started_at")])}
         UNION SELECT e.student_id FROM uni_exam_attempts a JOIN uni_enrollments e ON e.id = a.enrollment_id JOIN uni_lessons l ON l.id = a.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE 1 = 1${and([...L, ...dateSql(period, "a.started_at")])}) x`, period
    ),
    q1(`SELECT COUNT(*) AS c FROM uni_retake_requests r JOIN uni_lessons l ON l.id = r.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE r.status = 'pending'${and(L)}`, f),
    q1(`SELECT COALESCE(SUM(c.status = 'valid'), 0) AS valid, COALESCE(SUM(c.status = 'revoked'), 0) AS revoked FROM uni_certificates c WHERE 1 = 1${and([f.course && "c.course_id = :course", ...dateSql(f, "c.issued_at")].filter(Boolean))}`, f),
    q1(`SELECT COUNT(*) AS c, COALESCE(SUM(a.passed = 1), 0) AS passed, COALESCE(SUM(a.passed = 0), 0) AS failed FROM uni_exam_attempts a JOIN uni_lessons l ON l.id = a.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE a.status <> 'in_progress'${and([...L, ...dateSql(f, "a.submitted_at")])}`, f),
    q1(`SELECT COUNT(*) AS c FROM uni_enrollments e WHERE e.status = 'pending'${f.course ? " AND e.course_id = :course" : ""}`, f),
    one("SELECT COUNT(*) AS c FROM uni_playback_flags WHERE created_at > DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 7 DAY)"),
  ]);
  return {
    students: { registered: n(reg.c), enrolled: n(enr.students), active: n(active.c), activeDays: f.from || f.to ? null : 30 },
    enrollments: { total: n(enr.c), completed: n(enr.done), completionRate: rate(n(enr.done), n(enr.c)), averageProgress: Math.round(n(enr.avg_progress)), pending: n(pendingEnr.c) },
    courses: { total: n(crs.c), published: n(crs.pub), draft: n(crs.draft) }, modules: { total: n(mods.c), published: n(mods.pub) }, lessons: { total: n(les.c), published: n(les.pub) },
    videos: { total: n(vids.c), published: n(vids.pub), waiting: n(vids.waiting), uploading: n(vids.uploading), failed: n(vids.failed) },
    exams: { attempts: n(attempts.c), passed: n(attempts.passed), failed: n(attempts.failed), passRate: rate(n(attempts.passed), n(attempts.c)) },
    retakesPending: n(retakes.c), certificates: { valid: n(certs.valid), revoked: n(certs.revoked) }, playbackFlags7d: n(flags.c),
    daily: await daily(f, L), courseStats: await courseStats(f), lessonStats: await lessonStats(f),
  };
}

/** Learners and learning minutes per day (last 30 days, or the chosen range up to a year). */
async function daily(f, L) {
  const end = f.to ? new Date(f.to.getTime() - DAY) : new Date();
  let start = f.from || new Date(end.getTime() - 29 * DAY);
  if ((end - start) / DAY > 366) start = new Date(end.getTime() - 366 * DAY);
  const key = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
  const sql = `SELECT DATE_FORMAT(d.day, '%Y-%m-%d') AS day, COUNT(DISTINCT e.student_id) AS learners, SUM(d.learning_ms) AS ms
     FROM uni_learning_days d JOIN uni_enrollments e ON e.id = d.enrollment_id JOIN uni_lessons l ON l.id = d.lesson_id JOIN uni_modules m ON m.id = l.module_id WHERE d.day BETWEEN :d1 AND :d2${and(L)} GROUP BY d.day`;
  const rows = await query(sql, { ...params(f, sql), d1: key(start), d2: key(end) });
  const by = new Map(rows.map((r) => [r.day, r]));
  const out = [];
  for (let t = start.getTime(); key(new Date(t)) <= key(end); t += DAY) {
    const r = by.get(key(new Date(t)));
    out.push({ day: key(new Date(t)), learners: r ? n(r.learners) : 0, minutes: r ? Math.round(n(r.ms) / 60000) : 0 });
  }
  return out;
}

async function courseStats(f) {
  const rows = await qa(
    `SELECT c.id, c.title, c.status, COUNT(e.id) AS enrolled, COALESCE(SUM(e.completed_at IS NOT NULL), 0) AS done, COALESCE(SUM(e.status = 'active' AND e.last_accessed_at IS NULL), 0) AS not_started, COALESCE(AVG(IF(e.completed_at IS NOT NULL, 100, e.progress_percent)), 0) AS avg_progress,
            (SELECT COALESCE(SUM(p.learning_ms), 0) FROM uni_lesson_progress p JOIN uni_enrollments x ON x.id = p.enrollment_id WHERE x.course_id = c.id) AS ms
       FROM uni_courses c LEFT JOIN uni_enrollments e ON e.course_id = c.id AND e.status <> 'pending'${and(dateSql(f, "e.enrolled_at"))}
      WHERE (c.status <> 'archived' OR e.id IS NOT NULL)${f.course ? " AND c.id = :course" : ""} GROUP BY c.id, c.title, c.status, c.sort_order ORDER BY c.sort_order, c.id`, f
  );
  return rows.map((r) => ({ id: String(r.id), course: r.title, status: r.status, enrolled: n(r.enrolled), completed: n(r.done), notStarted: n(r.not_started), completionRate: rate(n(r.done), n(r.enrolled)), averageProgress: Math.round(n(r.avg_progress)), learningMinutes: Math.round(n(r.ms) / 60000) }));
}

/** Pass and failure per lesson. "Failed" = learners who sat the exam and have not passed yet. */
async function lessonStats(f) {
  const rows = await qa(
    `SELECT l.id, l.title, l.status, m.title AS module, c.title AS course,
            (SELECT COUNT(*) FROM uni_lesson_progress p WHERE p.lesson_id = l.id) AS opened, (SELECT COUNT(*) FROM uni_lesson_progress p WHERE p.lesson_id = l.id AND p.video_completed_at IS NOT NULL) AS watched,
            (SELECT COUNT(*) FROM uni_lesson_progress p WHERE p.lesson_id = l.id AND p.completed_at IS NOT NULL) AS done,
            COUNT(a.id) AS attempts, COUNT(DISTINCT a.enrollment_id) AS sat, COUNT(DISTINCT IF(a.passed = 1, a.enrollment_id, NULL)) AS passed, COUNT(DISTINCT IF(a.passed = 1 AND a.attempt_no = 1, a.enrollment_id, NULL)) AS first_time, AVG(a.score_percent) AS avg_score
       FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id JOIN uni_courses c ON c.id = m.course_id
       LEFT JOIN uni_exam_attempts a ON a.lesson_id = l.id AND a.status <> 'in_progress'${and(dateSql(f, "a.submitted_at"))}
      WHERE l.status <> 'archived'${and(lessonSql(f))} GROUP BY l.id, l.title, l.status, m.title, c.title, c.sort_order, m.sort_order, l.sort_order ORDER BY c.sort_order, m.sort_order, l.sort_order`, f
  );
  return rows.map((r) => {
    const sat = n(r.sat);
    const passed = n(r.passed);
    return { id: String(r.id), course: r.course, module: r.module, lesson: r.title, status: r.status, opened: n(r.opened), videoCompleted: n(r.watched), completed: n(r.done), attempts: n(r.attempts), sat, passed, failed: sat - passed, passRate: rate(passed, sat), failRate: rate(sat - passed, sat), firstTimePassRate: rate(n(r.first_time), sat), averageScore: r.avg_score === null ? null : Math.round(n(r.avg_score) * 10) / 10 };
  });
}

// ── Excel ──
const BOLD = { bold: true, color: { argb: "FFFFFFFF" } };
function sheet(wb, name, cols, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width, fmt]) => ({ header, key, width: width || 16, style: fmt ? { numFmt: fmt } : {} }));
  ws.getRow(1).font = BOLD;
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B4F9C" } };
  // Text is always written as text, so a name can never run as a formula.
  rows.forEach((r) => ws.addRow(r));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}
// Excel has no time zones: dates are written as Indian time.
const ist = (d) => (d ? new Date(new Date(d).getTime() + 330 * 60000) : null);
const DT = "dd-mmm-yyyy hh:mm";
const mins = (ms) => Math.round(n(ms) / 6000) / 10;

async function exportXlsx(type, q) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Ixitek University";
  wb.created = new Date();
  const LIMIT = 20000;
  if (type === "students") {
    const { w, p } = students.studentWhere(q);
    const rows = await query(
      `SELECT s.*, (SELECT COUNT(*) FROM uni_enrollments e WHERE e.student_id = s.id) AS enr, (SELECT COUNT(*) FROM uni_enrollments e WHERE e.student_id = s.id AND e.status = 'completed') AS done, (SELECT COUNT(*) FROM uni_certificates c WHERE c.student_id = s.id AND c.status = 'valid') AS certs,
              (SELECT COALESCE(SUM(p.learning_ms), 0) FROM uni_lesson_progress p JOIN uni_enrollments e ON e.id = p.enrollment_id WHERE e.student_id = s.id) AS ms FROM uni_students s WHERE ${w} ORDER BY s.id LIMIT ${LIMIT}`, p
    );
    sheet(wb, "Students", [["Name", "name", 28], ["Mobile", "mobile", 18], ["Email", "email", 32], ["Status", "status", 12], ["Registered (IST)", "reg", 20, DT], ["Last active (IST)", "last", 20, DT], ["Courses", "enr", 10], ["Completed", "done", 11], ["Valid certificates", "certs", 17], ["Learning time (min)", "ms", 19, "0.0"]],
      rows.map((s) => ({ name: s.name, mobile: s.mobile, email: s.email, status: s.status, reg: ist(s.registered_at), last: ist(s.last_active_at), enr: n(s.enr), done: n(s.done), certs: n(s.certs), ms: mins(s.ms) })));
  } else if (type === "progress") {
    const { w, p } = students.enrollmentWhere(q);
    const enr = await query(`SELECT e.*, c.title, s.name, s.email, s.mobile, v.version_no, l.title AS last_lesson, (SELECT GROUP_CONCAT(certificate_no ORDER BY id SEPARATOR ', ') FROM uni_certificates x WHERE x.enrollment_id = e.id AND x.status = 'valid') AS cert ${students.ENR_FROM} WHERE ${w} ORDER BY e.id LIMIT 5000`, p);
    const summary = [];
    const lessons = [];
    const attempts = [];
    for (const e of enr) {
      const d = await students.lessonsOf(e);
      const base = { name: e.name, mobile: e.mobile, email: e.email, course: e.title };
      summary.push({ ...base, status: e.status, enrolled: ist(e.enrolled_at), progress: (e.completed_at ? 100 : e.progress_percent) / 100, done: d.lessonsCompleted, total: d.lessonsTotal, last: e.last_lesson, access: ist(e.last_accessed_at), ms: mins(d.learningMs), completed: ist(e.completed_at), cert: e.cert, version: e.version_no });
      for (const m of d.modules) for (const l of m.lessons) {
        lessons.push({ ...base, module: m.title, lesson: l.title, state: l.completed ? "completed" : l.unlocked ? (l.firstOpenedAt ? "in progress" : "open") : "locked", watched: l.watchedPercent / 100, ms: mins(l.learningMs), best: l.bestScore === null ? null : l.bestScore / 100, tries: l.attempts.length, retakes: l.retakes.length, done: ist(l.completedAt) });
        for (const a of l.attempts) attempts.push({ ...base, module: m.title, lesson: l.title, no: a.attemptNo, status: a.status.replace("_", " "), score: a.score === null ? null : a.score / 100, pass: a.passPercent / 100, result: a.passed === null ? "" : a.passed ? "passed" : "failed", start: ist(a.startedAt), end: ist(a.submittedAt) });
      }
    }
    const who = [["Name", "name", 26], ["Mobile", "mobile", 17], ["Email", "email", 30], ["Course", "course", 30]];
    sheet(wb, "Enrolments", [...who, ["Status", "status", 12], ["Enrolled (IST)", "enrolled", 20, DT], ["Progress", "progress", 10, "0%"], ["Lessons done", "done", 13], ["Lessons", "total", 9], ["Last lesson", "last", 30], ["Last access (IST)", "access", 20, DT], ["Learning time (min)", "ms", 19, "0.0"], ["Completed (IST)", "completed", 20, DT], ["Certificate", "cert", 22], ["Course version", "version", 14]], summary);
    sheet(wb, "Lessons", [...who, ["Module", "module", 28], ["Lesson", "lesson", 32], ["State", "state", 12], ["Watched", "watched", 10, "0%"], ["Learning time (min)", "ms", 19, "0.0"], ["Best score", "best", 11, "0%"], ["Attempts", "tries", 10], ["Retake requests", "retakes", 15], ["Completed (IST)", "done", 20, DT]], lessons);
    sheet(wb, "Exam attempts", [...who, ["Module", "module", 28], ["Lesson", "lesson", 32], ["Attempt", "no", 9], ["Status", "status", 13], ["Score", "score", 9, "0%"], ["Pass mark", "pass", 10, "0%"], ["Result", "result", 10], ["Started (IST)", "start", 20, DT], ["Handed in (IST)", "end", 20, DT]], attempts);
  } else if (type === "courses") {
    const f = filters(q);
    sheet(wb, "Courses", [["Course", "course", 36], ["Status", "status", 12], ["Enrolled", "enrolled", 10], ["Not started", "notStarted", 12], ["Completed", "completed", 11], ["Completion rate", "cr", 15, "0.0%"], ["Average progress", "ap", 16, "0%"], ["Learning time (min)", "learningMinutes", 19]], (await courseStats(f)).map((c) => ({ ...c, cr: c.completionRate === null ? null : c.completionRate / 100, ap: c.averageProgress / 100 })));
    sheet(wb, "Lessons", [["Course", "course", 32], ["Module", "module", 28], ["Lesson", "lesson", 34], ["Opened", "opened", 9], ["Video completed", "videoCompleted", 15], ["Completed", "completed", 11], ["Sat the exam", "sat", 13], ["Passed", "passed", 9], ["Not passed yet", "failed", 14], ["Pass rate", "pr", 10, "0.0%"], ["First-time pass rate", "fr", 19, "0.0%"], ["Average score", "av", 13, "0.0%"], ["Attempts", "attempts", 10]],
      (await lessonStats(f)).map((l) => ({ ...l, pr: l.passRate === null ? null : l.passRate / 100, fr: l.firstTimePassRate === null ? null : l.firstTimePassRate / 100, av: l.averageScore === null ? null : l.averageScore / 100 })));
  } else throw badRequest("Unknown report.");
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { overview, courseStats, lessonStats, filters, exportXlsx };
