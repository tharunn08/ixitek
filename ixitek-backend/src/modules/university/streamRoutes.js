// streamRoutes.js — delivers the encrypted HLS stream. There is no permanent
// URL: every playlist, key, segment and caption request needs (1) a signed
// token that expires within minutes, (2) the signed-in user it was made for,
// (3) a playback session that is still open.
const express = require("express");
const fs = require("fs");
const { query, one, json } = require("../../core/db.js");
const storage = require("../../core/storage.js");
const { AppError, ah, notFound } = require("../../core/errors.js");
const { requireAuth } = require("../../middleware/auth.js");
const keys = require("./media/keys.js");
const progress = require("./learning/progress.js");

const router = express.Router();
const refuse = (code, message) => new AppError(403, code, message);

async function session(req) {
  const t = keys.readStreamToken(req.params.token);
  if (!t) throw refuse("TOKEN_EXPIRED", "This video link has expired. Reload the lesson.");
  if (String(req.user.id) !== t.userId) {
    await progress.flag({ userId: req.user.id, sessionId: t.sessionId, kind: "link_of_another_learner", details: { ownerUserId: t.userId }, ip: req.ip });
    throw refuse("TOKEN_INVALID", "This video link belongs to another account.");
  }
  const s = await one(
    `SELECT s.id, s.user_id, s.enrollment_id, s.lesson_id, s.ended_at, s.last_heartbeat_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${progress.SESSION_TIMEOUT_SECONDS} SECOND) AS stale,
            v.id AS vid, v.video_id, v.hls_prefix, v.keys_json, v.renditions_json, v.custom_thumb_key, v.auto_thumb_key, v.files_removed_at
       FROM uni_playback_sessions s JOIN uni_video_versions v ON v.id = s.video_version_id WHERE s.id = :id AND s.user_id = :u`,
    { id: t.sessionId, u: req.user.id }
  );
  if (!s || s.ended_at || Number(s.stale)) throw refuse("SESSION_ENDED", "This playback session has ended. Reload the lesson.");
  if (!s.hls_prefix || s.files_removed_at) throw notFound("Video not available.");
  return s;
}
function sendFile(res, next, key, type, cache) {
  const file = storage.driver().pathFor(key);
  fs.stat(file, (err, st) => {
    if (err) return next(notFound("Video part not found."));
    res.set({ "Content-Type": type, "Content-Length": String(st.size), "Cache-Control": cache });
    fs.createReadStream(file).on("error", next).pipe(res);
  });
}
async function captionText(s, language) {
  if (!s.enrollment_id) return (await one("SELECT vtt FROM uni_video_captions WHERE video_id = :v AND language = :l", { v: s.video_id, l: language }))?.vtt;
  const e = await one("SELECT course_version_id FROM uni_enrollments WHERE id = :id", { id: s.enrollment_id });
  const l = (await progress.effective(e.course_version_id)).lessons.find((x) => x.id === String(s.lesson_id));
  return l && l.video && (l.video.captions.find((c) => c.language === language) || {}).vtt;
}

router.get("/:token/*", requireAuth, ah(async (req, res, next) => {
  const s = await session(req);
  const p = req.params[0];
  let m;
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  if (p === "master.m3u8") return sendFile(res, next, `${s.hls_prefix}/master.m3u8`, "application/vnd.apple.mpegurl", "private, no-store");
  if (p === "poster.jpg") {
    const k = s.custom_thumb_key || s.auto_thumb_key;
    if (!k) throw notFound();
    return sendFile(res, next, k, k.endsWith(".webp") ? "image/webp" : k.endsWith(".png") ? "image/png" : "image/jpeg", "private, max-age=300");
  }
  if ((m = /^captions\/([A-Za-z0-9-]{2,20})\.vtt$/.exec(p))) {
    const text = await captionText(s, m[1]);
    if (!text) throw notFound("Captions not found.");
    return res.set({ "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "private, no-store" }).send(text);
  }
  m = /^(v\d)\/(index\.m3u8|key|seg_(\d{5})\.ts)$/.exec(p);
  if (!m || !json(s.renditions_json, []).some((r) => r.name === m[1])) throw notFound("Video part not found.");
  if (m[2] === "index.m3u8") return sendFile(res, next, `${s.hls_prefix}/${m[1]}/index.m3u8`, "application/vnd.apple.mpegurl", "private, no-store");
  if (m[2] === "key") return res.set({ "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store" }).send(keys.open(json(s.keys_json, {})[m[1]]));
  // Remember what was delivered: watched time is accepted only for these parts.
  if (s.enrollment_id) await query("INSERT IGNORE INTO uni_playback_segments (session_id, seq) VALUES (:s, :n)", { s: s.id, n: Number(m[3]) });
  return sendFile(res, next, `${s.hls_prefix}/${m[1]}/${m[2]}`, "video/mp2t", "private, no-store");
}));

module.exports = router;
