// maintenance.js — periodic work: scheduled publishing, exams that ran out of
// time, abandoned uploads, orphaned files, and old technical rows. Learner
// progress, exam history, certificates and audit records are never touched.
const jobs = require("../../core/jobs.js");
const { query, tx } = require("../../core/db.js");
const log = require("../../core/logger.js");
const { config } = require("../../core/config.js");
const publishing = require("./content/publishing.js");
const exams = require("./learning/exams.js");
const progress = require("./learning/progress.js");
const uploads = require("./media/uploads.js");
const videos = require("./media/videos.js");
const worker = require("./media/worker.js");
const keepAwake = require("../../core/keepAwake.js");

const AWAKE_HOURS = 24;
let release = null;

/** Every 30 seconds: publish what is due and hand in expired exams. */
async function tick() {
  const published = await publishing.runDue();
  const expired = await exams.expireOpen();
  // A sleeping app publishes late, so stay awake during the day before.
  const due = await publishing.dueWithin(AWAKE_HOURS);
  if (due && !release) release = keepAwake.hold();
  if (!due && release) release = release() || null;
  return { published, expired, awake: due };
}

jobs.register("university.recalculate", async ({ courseId }) => {
  const rows = await query("SELECT id FROM uni_enrollments WHERE course_id = :c AND status <> 'completed'", { c: courseId });
  for (const r of rows) await tx((conn) => progress.recalculate(conn, r.id));
  return { enrollments: rows.length };
});
jobs.register("university.cleanup", async () => {
  const expired = await uploads.expireOld();
  const orphans = await videos.sweepOrphans();
  // Delivery logs are only needed while a session can still report progress.
  const seg = await query("DELETE s FROM uni_playback_segments s JOIN uni_playback_sessions p ON p.id = s.session_id WHERE p.last_heartbeat_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 2 DAY)");
  await query("DELETE FROM uni_playback_sessions WHERE enrollment_id IS NULL AND last_heartbeat_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 2 DAY) AND id NOT IN (SELECT session_id FROM uni_playback_flags WHERE session_id IS NOT NULL)");
  await query("UPDATE uni_playback_sessions SET ended_at = last_heartbeat_at, end_reason = 'timeout' WHERE ended_at IS NULL AND last_heartbeat_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR)");
  return { expired, orphans, segments: seg.affectedRows };
});

let timer = null;
function start() {
  if (!config.jobs.enabled || timer) return;
  worker.start();
  require("../../core/scheduler.js").every("university.cleanup", { periodHours: 6 });
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    await tick().catch((err) => log.error("[university] maintenance error", { err }));
    busy = false;
  }, 30000);
  timer.unref();
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  if (release) release = release() || null;
  worker.stop();
}

module.exports = { start, stop, tick };
