// notifications.js — University events → emails (sent by the job worker).
const bus = require("../../core/events.js");
const { one } = require("../../core/db.js");
const settings = require("../../core/settings.js");
const email = require("../email/emailService.js");
const certificates = require("./learning/certificates.js");

const inbox = async () => String((await settings.get("email.sales_inbox", "")) || process.env.SALES_INBOX || "").trim();
const enrollment = (id) => one("SELECT e.id, s.name, s.email, s.mobile, c.title, c.slug FROM uni_enrollments e JOIN uni_students s ON s.id = e.student_id JOIN uni_courses c ON c.id = e.course_id WHERE e.id = :id", { id });
const retake = (id) =>
  one(
    `SELECT r.*, s.name, s.email, c.title AS course, c.slug, l.id AS lid, l.title AS lesson, a.score_percent, a.pass_percent FROM uni_retake_requests r JOIN uni_enrollments e ON e.id = r.enrollment_id JOIN uni_students s ON s.id = e.student_id
       JOIN uni_courses c ON c.id = e.course_id JOIN uni_lessons l ON l.id = r.lesson_id JOIN uni_exam_attempts a ON a.id = r.attempt_id WHERE r.id = :id`, { id }
  );

bus.on("university.enrolled", async ({ enrollmentId }) => {
  const e = await enrollment(enrollmentId);
  if (e) await email.queue("university_enrolled", e.email, { name: e.name, course: e.title, slug: e.slug }, { key: enrollmentId, related: { type: "university_enrollment", id: e.id } });
});
bus.on("university.enrollment_requested", async ({ enrollmentId }) => {
  const e = await enrollment(enrollmentId);
  const to = await inbox();
  if (e && to) await email.queue("university_enrollment_requested_internal", to, { name: e.name, email: e.email, mobile: e.mobile, course: e.title }, { key: enrollmentId, related: { type: "university_enrollment", id: e.id } });
});
bus.on("university.retake_requested", async ({ requestId }) => {
  const r = await retake(requestId);
  const to = await inbox();
  if (r && to) await email.queue("university_retake_requested_internal", to, { name: r.name, email: r.email, course: r.course, lesson: r.lesson, score: Number(r.score_percent), pass: r.pass_percent, note: r.student_note }, { key: requestId, related: { type: "university_retake", id: r.id } });
});
bus.on("university.retake_decided", async ({ requestId }) => {
  const r = await retake(requestId);
  if (r) await email.queue("university_retake_decided", r.email, { name: r.name, course: r.course, lesson: r.lesson, slug: r.slug, lessonId: String(r.lid), approved: r.status === "approved", remarks: r.remarks }, { key: requestId, related: { type: "university_retake", id: r.id } });
});
bus.on("university.certificate_issued", async ({ certificateIds, certificateId }) => {
  // One email with every certificate of the course. (Events queued before several were possible carry one id.)
  const list = [];
  for (const id of certificateIds || [certificateId]) list.push(await certificates.byId(id));
  const c = list[0];
  await email.queue("university_certificate", c.email, { name: c.holder, course: c.course, certificates: list.map((x) => ({ title: x.award, certificateNo: x.certificateNo, verifyUrl: x.verifyUrl })) }, { key: c.id, related: { type: "university_certificate", id: c.certificateNo }, attachments: list.map((x) => ({ kind: "certificate", id: x.id })) });
});
