// events.js — the learner timeline (append-only).
const { query } = require("../../../core/db.js");
function add(conn, { studentId, enrollmentId = null, courseId = null, lessonId = null, type, data = null, actorId = null }) {
  return query(
    "INSERT INTO uni_learning_events (student_id, enrollment_id, course_id, lesson_id, event_type, data_json, actor_user_id) VALUES (:s, :e, :c, :l, :t, :d, :a)",
    { s: studentId, e: enrollmentId, c: courseId, l: lessonId, t: type, d: data ? JSON.stringify(data) : null, a: actorId }, conn
  );
}
module.exports = { add };
