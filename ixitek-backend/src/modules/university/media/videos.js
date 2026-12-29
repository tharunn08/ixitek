// videos.js — the Video Library: details, files, captions, thumbnails,
// lesson assignment, replacement, history and cleanup.
const fs = require("fs");
const path = require("path");
const { query, queryText, one, tx, json } = require("../../../core/db.js");
const storage = require("../../../core/storage.js");
const { badRequest, conflict, notFound } = require("../../../core/errors.js");
const { paging } = require("../../../core/paging.js");
const { str, idOf, row, log, invalid } = require("../content/common.js");
const publishing = require("../content/publishing.js");
const vtt = require("./vtt.js");

/** Uploading | Processing | Ready | Failed | Published | Archived, plus the three separate states. */
function states(v, c) {
  const upload = c ? c.upload_status : "failed";
  const processing = c ? c.processing_status : "waiting";
  const live = v.status === "published" && v.published_version_id !== null;
  const newest = live && String(v.published_version_id) === String(v.current_version_id);
  let status = "ready";
  if (v.status === "archived") status = "archived";
  else if (upload === "uploading") status = "uploading";
  else if (upload === "failed" || processing === "failed") status = "failed";
  else if (processing !== "ready") status = "processing";
  else if (newest) status = "published";
  return { status, uploadStatus: upload, processingStatus: processing, publishingStatus: v.status, live, replacementWaiting: live && !newest };
}

const versionJson = (c) => ({
  id: String(c.id), version: c.version_no, fileName: c.original_name, bytes: Number(c.bytes), durationMs: c.duration_ms === null ? null : Number(c.duration_ms), width: c.width, height: c.height,
  uploadStatus: c.upload_status, processingStatus: c.processing_status, progress: c.progress_percent, error: c.error_message, attempts: c.attempts,
  renditions: json(c.renditions_json, []).map((r) => ({ height: Math.min(r.width, r.height), bandwidth: r.bandwidth })), storedBytes: (c.files_removed_at ? 0 : Number(c.bytes)) + Number(c.hls_bytes), createdAt: c.created_at, uploadedAt: c.uploaded_at, processedAt: c.processed_at,
  hasThumb: Boolean(c.custom_thumb_key || c.auto_thumb_key), customThumb: Boolean(c.custom_thumb_key), filesRemovedAt: c.files_removed_at, uploadedBy: c.uploaded_by_name || null,
});

const LIST_FROM = `FROM uni_videos v LEFT JOIN uni_video_versions c ON c.id = v.current_version_id`;
const STATUS_SQL = {
  archived: "v.status = 'archived'",
  uploading: "v.status <> 'archived' AND c.upload_status = 'uploading'",
  failed: "v.status <> 'archived' AND (c.id IS NULL OR c.upload_status = 'failed' OR c.processing_status = 'failed')",
  processing: "v.status <> 'archived' AND c.upload_status = 'uploaded' AND c.processing_status IN ('waiting','queued','processing')",
  ready: "v.status <> 'archived' AND c.upload_status = 'uploaded' AND c.processing_status = 'ready' AND NOT (v.status = 'published' AND v.published_version_id = v.current_version_id)",
  published: "v.status = 'published' AND v.published_version_id = v.current_version_id",
};

async function lessonsFor(ids) {
  if (!ids.length) return new Map();
  const rows = await queryText(
    `SELECT l.id, l.title, l.status, l.video_id, m.id AS module_id, m.title AS module_title, c.id AS course_id, c.title AS course_title
       FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id JOIN uni_courses c ON c.id = m.course_id WHERE l.video_id IN (?) ORDER BY c.sort_order, m.sort_order, l.sort_order`,
    [ids]
  );
  const map = new Map();
  for (const r of rows) {
    const k = String(r.video_id);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ id: String(r.id), title: r.title, status: r.status, moduleId: String(r.module_id), module: r.module_title, courseId: String(r.course_id), course: r.course_title });
  }
  return map;
}

async function list(req) {
  const pg = paging(req, { def: 25, max: 100 });
  const where = ["v.deleted_at IS NULL"];
  const p = {};
  const q = str(req.query.q, 100);
  if (q) (where.push("(v.title LIKE :q OR c.original_name LIKE :q)"), (p.q = `%${q}%`));
  if (STATUS_SQL[req.query.status]) where.push(`(${STATUS_SQL[req.query.status]})`);
  else where.push("v.status <> 'archived'");
  const course = idOf(req.query.course);
  const module_ = idOf(req.query.module);
  const lesson = idOf(req.query.lesson);
  if (course || module_ || lesson) {
    where.push(`EXISTS (SELECT 1 FROM uni_lessons l JOIN uni_modules m ON m.id = l.module_id WHERE l.video_id = v.id ${course ? "AND m.course_id = :c" : ""} ${module_ ? "AND m.id = :m" : ""} ${lesson ? "AND l.id = :l" : ""})`);
    Object.assign(p, course && { c: course }, module_ && { m: module_ }, lesson && { l: lesson });
  }
  if (req.query.unassigned === "1") where.push("NOT EXISTS (SELECT 1 FROM uni_lessons l WHERE l.video_id = v.id)");
  const w = where.join(" AND ");
  const rows = await query(`SELECT v.*, c.id AS c_id ${LIST_FROM} WHERE ${w} ORDER BY v.sort_order DESC, v.id DESC ${pg.sql}`, p);
  const total = await one(`SELECT COUNT(*) AS c ${LIST_FROM} WHERE ${w}`, p);
  const vers = rows.length ? await queryText("SELECT * FROM uni_video_versions WHERE id IN (?)", [rows.map((r) => r.c_id || 0)]) : [];
  const byId = new Map(vers.map((x) => [String(x.id), x]));
  const lessons = await lessonsFor(rows.map((r) => String(r.id)));
  return {
    total: Number(total.c), page: pg.page, limit: pg.limit,
    videos: rows.map((v) => {
      const c = byId.get(String(v.c_id)) || null;
      return { id: String(v.id), title: v.title, language: v.language, sortOrder: v.sort_order, ...states(v, c), file: c ? versionJson(c) : null, lessons: lessons.get(String(v.id)) || [], createdAt: v.created_at };
    }),
  };
}

async function detail(id) {
  const v = await row("video", id);
  const vers = await query("SELECT c.*, u.name AS uploaded_by_name FROM uni_video_versions c LEFT JOIN users u ON u.id = c.uploaded_by WHERE c.video_id = :id ORDER BY c.version_no DESC", { id: v.id });
  const cur = vers.find((c) => String(c.id) === String(v.current_version_id)) || null;
  const caps = await query("SELECT id, language, label, vtt, is_default, updated_at FROM uni_video_captions WHERE video_id = :id ORDER BY language", { id: v.id });
  const hist = await query("SELECT id, action, actor_email, after_json, reason, created_at FROM audit_logs WHERE entity_type = 'university_video' AND entity_id = :id ORDER BY id DESC LIMIT 200", { id: String(v.id) });
  const everPublished = (await query("SELECT DISTINCT JSON_UNQUOTE(JSON_EXTRACT(snapshot_json, '$.videoVersionId')) AS vid FROM uni_versions WHERE entity_type = 'video' AND entity_id = :id", { id: v.id })).map((r) => String(r.vid));
  return {
    id: String(v.id), title: v.title, description: v.description || "", language: v.language, sortOrder: v.sort_order, ...states(v, cur), hasChanges: v.published_version_id ? await publishing.hasChanges("video", v) : false,
    file: cur ? versionJson(cur) : null, currentVersionId: v.current_version_id ? String(v.current_version_id) : null, publishedVersionId: v.published_version_id ? String(v.published_version_id) : null, publishedAt: v.published_at,
    versions: vers.map((c) => ({ ...versionJson(c), current: String(c.id) === String(v.current_version_id), published: v.status === "published" && String(c.id) === String(v.published_version_id), keptForLearners: everPublished.includes(String(c.id)) })),
    captions: caps.map((c) => ({ id: String(c.id), language: c.language, label: c.label, isDefault: Boolean(c.is_default), cues: vtt.parse(c.vtt).length, vtt: c.vtt, updatedAt: c.updated_at })),
    lessons: (await lessonsFor([String(v.id)])).get(String(v.id)) || [],
    history: hist.map((h) => ({ id: String(h.id), action: h.action.replace("university.video.", ""), by: h.actor_email, details: json(h.after_json), reason: h.reason, at: h.created_at })),
    canDelete: everPublished.length === 0,
  };
}

async function update(id, body, ctx) {
  return tx(async (conn) => {
    const v = await row("video", id, conn, { lock: true });
    const title = body.title === undefined ? v.title : str(body.title, 200);
    if (!title) throw invalid("title", "Enter a video title.");
    const next = { title, description: body.description === undefined ? v.description || "" : str(body.description, 5000), language: body.language === undefined ? v.language : str(body.language, 20) || "en", sortOrder: body.sortOrder === undefined ? v.sort_order : Math.max(0, Math.floor(Number(body.sortOrder) || 0)) };
    await query("UPDATE uni_videos SET title = :t, description = :d, language = :l, sort_order = :o, updated_by = :u WHERE id = :id", { t: next.title, d: next.description || null, l: next.language, o: next.sortOrder, u: ctx.user.id, id: v.id }, conn);
    await log(ctx, "video.updated", "video", v.id, { before: { title: v.title, language: v.language, sortOrder: v.sort_order }, after: { title: next.title, language: next.language, sortOrder: next.sortOrder } }, conn);
  });
}

// ── Lesson assignment ──
/** mode "move": the video leaves its other lessons. "also": it stays there too. */
async function assignIn(conn, video, lessonId, ctx, { mode = "move" } = {}) {
  const l = await row("lesson", lessonId, conn, { lock: true });
  if (l.status === "archived") throw conflict("That lesson is archived.");
  if (video.status === "archived") throw conflict("This video is archived. Restore it first.");
  if (mode === "move") {
    for (const o of await query("SELECT id, title FROM uni_lessons WHERE video_id = :v AND id <> :l", { v: video.id, l: l.id }, conn)) {
      await query("UPDATE uni_lessons SET video_id = NULL, updated_by = :u WHERE id = :id", { u: ctx.user.id, id: o.id }, conn);
      await log(ctx, "video.unassigned", "video", video.id, { before: { lessonId: String(o.id), lesson: o.title } }, conn);
    }
  }
  if (String(l.video_id) === String(video.id)) return;
  await query("UPDATE uni_lessons SET video_id = :v, updated_by = :u WHERE id = :id", { v: video.id, u: ctx.user.id, id: l.id }, conn);
  await log(ctx, "video.assigned", "video", video.id, { before: { replacedVideoId: l.video_id ? String(l.video_id) : null }, after: { lessonId: String(l.id), lesson: l.title } }, conn);
}
async function assign(id, body, ctx) {
  return tx(async (conn) => {
    const v = await row("video", id, conn, { lock: true });
    const lessonId = idOf(body.lessonId);
    if (lessonId) return assignIn(conn, v, lessonId, ctx, { mode: body.mode === "also" ? "also" : "move" });
    for (const l of await query("SELECT id, title FROM uni_lessons WHERE video_id = :v", { v: v.id }, conn)) {
      await query("UPDATE uni_lessons SET video_id = NULL, updated_by = :u WHERE id = :id", { u: ctx.user.id, id: l.id }, conn);
      await log(ctx, "video.unassigned", "video", v.id, { before: { lessonId: String(l.id), lesson: l.title } }, conn);
    }
  });
}
async function bulkAssign(pairs, ctx) {
  const clean = (Array.isArray(pairs) ? pairs : []).map((p) => ({ videoId: idOf(p.videoId), lessonId: idOf(p.lessonId) })).filter((p) => p.videoId && p.lessonId);
  if (!clean.length || clean.length > 200) throw badRequest("Choose the videos and their lessons.");
  if (new Set(clean.map((p) => p.lessonId)).size !== clean.length) throw badRequest("Two videos are assigned to the same lesson. Each lesson has one video.");
  if (new Set(clean.map((p) => p.videoId)).size !== clean.length) throw badRequest("The same video is assigned to two lessons.");
  await tx(async (conn) => {
    for (const p of clean) await assignIn(conn, await row("video", p.videoId, conn, { lock: true }), p.lessonId, ctx);
  });
  return { assigned: clean.length };
}

// ── Processing ──
async function retry(id, ctx) {
  const v = await row("video", id);
  const c = v.current_version_id && (await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: v.current_version_id }));
  if (!c || c.upload_status !== "uploaded" || !c.source_key) throw conflict("There is no uploaded file to process. Upload the video again.");
  if (!["failed", "ready"].includes(c.processing_status)) throw conflict("This video is already being processed.");
  // Reprocessing a live file would interrupt learners; its files stay until the new ones are complete.
  await query("UPDATE uni_video_versions SET processing_status = 'queued', attempts = 0, progress_percent = 0, error_message = NULL WHERE id = :id", { id: c.id });
  await log(ctx, "video.processing_retried", "video", v.id, { after: { version: c.version_no } });
  require("./worker.js").kick();
}

/** Called by the worker after a successful run. */
async function afterProcessed(versionId) {
  const u = await one("SELECT u.publish_when_ready, u.created_by, u.video_id, us.email FROM uni_uploads u LEFT JOIN users us ON us.id = u.created_by WHERE u.video_version_id = :v", { v: versionId });
  if (!u || !u.publish_when_ready) return;
  const v = await one("SELECT current_version_id, published_version_id FROM uni_videos WHERE id = :id AND deleted_at IS NULL AND status <> 'archived'", { id: u.video_id });
  if (!v || String(v.current_version_id) !== String(versionId) || String(v.published_version_id) === String(versionId)) return;
  await query("UPDATE uni_uploads SET publish_when_ready = 0 WHERE video_version_id = :v", { v: versionId });
  await publishing.publishVideo(u.video_id, { user: u.created_by ? { id: u.created_by, email: u.email } : null, note: "Published automatically after processing" });
}

async function progress(ids) {
  const clean = ids.map(idOf).filter(Boolean).slice(0, 200);
  if (!clean.length) return [];
  const rows = await queryText("SELECT v.id AS vid, v.status, v.current_version_id, v.published_version_id, c.* FROM uni_videos v JOIN uni_video_versions c ON c.id = v.current_version_id WHERE v.id IN (?) AND v.deleted_at IS NULL", [clean]);
  return rows.map((r) => ({ id: String(r.vid), ...states({ status: r.status, current_version_id: r.current_version_id, published_version_id: r.published_version_id }, r), progress: r.progress_percent, error: r.error_message, durationMs: r.duration_ms === null ? null : Number(r.duration_ms) }));
}

// ── Captions ──
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
async function saveCaption(id, body, ctx) {
  const language = str(body.language, 20);
  if (!LANG.test(language)) throw invalid("language", "Use a language code such as en, hi or ta.");
  const label = str(body.label, 80) || language;
  const text = vtt.normalize(body.vtt);
  if (text.length > 4 * 1024 * 1024) throw invalid("captions", "This caption file is too large.");
  return tx(async (conn) => {
    const v = await row("video", id, conn, { lock: true });
    const had = await one("SELECT id FROM uni_video_captions WHERE video_id = :v AND language = :l", { v: v.id, l: language }, conn);
    const any = await one("SELECT COUNT(*) AS c FROM uni_video_captions WHERE video_id = :v", { v: v.id }, conn);
    const def = body.isDefault || !Number(any.c) ? 1 : 0;
    if (def) await query("UPDATE uni_video_captions SET is_default = 0 WHERE video_id = :v", { v: v.id }, conn);
    await query(
      `INSERT INTO uni_video_captions (video_id, language, label, vtt, is_default, created_by, updated_by) VALUES (:v, :l, :b, :t, :d, :u, :u)
       ON DUPLICATE KEY UPDATE label = VALUES(label), vtt = VALUES(vtt), is_default = GREATEST(is_default, VALUES(is_default)), updated_by = VALUES(updated_by)`,
      { v: v.id, l: language, b: label, t: text, d: def, u: ctx.user.id }, conn
    );
    await log(ctx, had ? "video.captions_updated" : "video.captions_added", "video", v.id, { after: { language, label } }, conn);
  });
}
async function removeCaption(id, language, ctx) {
  const v = await row("video", id);
  const r = await query("DELETE FROM uni_video_captions WHERE video_id = :v AND language = :l", { v: v.id, l: String(language) });
  if (!r.affectedRows) throw notFound("Captions not found.");
  await log(ctx, "video.captions_removed", "video", v.id, { before: { language: String(language) } });
}

// ── Thumbnails ──
async function setThumb(id, image, ctx) {
  const v = await row("video", id);
  const c = v.current_version_id && (await one("SELECT * FROM uni_video_versions WHERE id = :id", { id: v.current_version_id }));
  if (!c) throw conflict("Upload the video first.");
  let key = null;
  if (image) {
    key = storage.newKey("university/thumbs", image.ext);
    await storage.driver().put(key, image.buffer);
  }
  await query("UPDATE uni_video_versions SET custom_thumb_key = :k WHERE id = :id", { k: key, id: c.id });
  if (c.custom_thumb_key) await storage.driver().remove(c.custom_thumb_key).catch(() => {});
  await log(ctx, image ? "video.thumbnail_changed" : "video.thumbnail_reset", "video", v.id, {});
}
const thumbKey = (c) => c.custom_thumb_key || c.auto_thumb_key;

// ── Delete and cleanup ──
async function removeFiles(c) {
  const store = storage.driver();
  if (c.source_key) await store.remove(c.source_key).catch(() => {});
  if (c.custom_thumb_key) await store.remove(c.custom_thumb_key).catch(() => {});
  if (c.hls_prefix) await store.removePrefix(c.hls_prefix).catch(() => {});
}
async function remove(id, ctx) {
  const files = await tx(async (conn) => {
    const v = await row("video", id, conn, { lock: true });
    const pub = await one("SELECT id FROM uni_versions WHERE entity_type = 'video' AND entity_id = :id LIMIT 1", { id: v.id }, conn);
    if (pub) throw conflict("This video has been published, so learner records refer to it. Archive it instead: it disappears from the library and lessons, and the records stay correct.");
    const vers = await query("SELECT * FROM uni_video_versions WHERE video_id = :id", { id: v.id }, conn);
    await query("UPDATE uni_lessons SET video_id = NULL WHERE video_id = :id", { id: v.id }, conn);
    await query("UPDATE uni_uploads SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP(3) WHERE video_id = :id AND status = 'uploading'", { id: v.id }, conn);
    await query("UPDATE uni_video_versions SET files_removed_at = CURRENT_TIMESTAMP(3), processing_status = IF(processing_status IN ('queued','processing'), 'failed', processing_status), locked_by = NULL WHERE video_id = :id", { id: v.id }, conn);
    await query("UPDATE uni_videos SET deleted_at = CURRENT_TIMESTAMP(3), updated_by = :u WHERE id = :id", { u: ctx.user.id, id: v.id }, conn);
    await log(ctx, "video.deleted", "video", v.id, { before: { title: v.title, files: vers.map((x) => x.original_name) }, reason: ctx.note }, conn);
    return vers;
  });
  for (const c of files) await removeFiles(c);
}
/** Free the space of an older file that was never shown to learners. */
async function removeVersionFiles(id, versionId, ctx) {
  const v = await row("video", id);
  const c = idOf(versionId) && (await one("SELECT * FROM uni_video_versions WHERE id = :c AND video_id = :v", { c: versionId, v: v.id }));
  if (!c) throw notFound("That file was not found.");
  if (String(c.id) === String(v.current_version_id)) throw conflict("This is the current file of the video.");
  const used = await one("SELECT id FROM uni_versions WHERE entity_type = 'video' AND entity_id = :v AND JSON_UNQUOTE(JSON_EXTRACT(snapshot_json, '$.videoVersionId')) = :c LIMIT 1", { v: v.id, c: String(c.id) });
  if (used) throw conflict("This file was published before and is kept, so the earlier version can be restored.");
  await query("UPDATE uni_video_versions SET files_removed_at = CURRENT_TIMESTAMP(3) WHERE id = :c", { c: c.id });
  await removeFiles(c);
  await log(ctx, "video.old_file_removed", "video", v.id, { after: { version: c.version_no } });
}

/** Remove folders in private storage that no database row refers to (older than a day). */
async function sweepOrphans() {
  const store = storage.driver();
  const old = Date.now() - 24 * 3600 * 1000;
  const used = new Set((await query("SELECT hls_prefix FROM uni_video_versions WHERE hls_prefix IS NOT NULL AND files_removed_at IS NULL")).map((r) => path.posix.basename(r.hls_prefix)));
  const busy = new Set((await query("SELECT id FROM uni_video_versions WHERE processing_status = 'processing'")).map((r) => String(r.id)));
  let n = 0;
  for (const e of await store.list("university/hls")) if (e.dir && e.mtimeMs < old && !used.has(e.name) && !busy.has(e.name.split("-")[0])) (await store.removePrefix(`university/hls/${e.name}`), n++);
  const open = new Set((await query("SELECT id FROM uni_uploads WHERE status = 'uploading'")).map((r) => r.id));
  for (const e of await store.list("university/uploads")) if (e.dir && e.mtimeMs < old && !open.has(e.name)) (await store.removePrefix(`university/uploads/${e.name}`), n++);
  return n;
}

/** Are the files of every video really there? (Settings → Check storage) */
async function verifyStorage() {
  const store = storage.driver();
  const rows = await query("SELECT c.*, v.title FROM uni_video_versions c JOIN uni_videos v ON v.id = c.video_id AND v.deleted_at IS NULL WHERE c.upload_status = 'uploaded' AND c.files_removed_at IS NULL");
  const problems = [];
  let bytes = 0;
  for (const c of rows) {
    const size = c.source_key ? await store.size(c.source_key) : null;
    const source = size !== null && size === Number(c.bytes);
    bytes += (size || 0) + Number(c.hls_bytes);
    let stream = true;
    if (c.processing_status === "ready") {
      stream = await store.exists(`${c.hls_prefix}/master.m3u8`);
      for (const r of stream ? json(c.renditions_json, []) : []) {
        const files = await fs.promises.readdir(store.pathFor(`${c.hls_prefix}/${r.name}`)).catch(() => []);
        if (files.filter((f) => f.endsWith(".ts")).length !== r.segments) stream = false;
      }
    }
    if (!source || !stream) problems.push({ videoId: String(c.video_id), title: c.title, version: c.version_no, problem: !source && !stream ? "Original and stream are missing. Restore STORAGE_DIR from a backup, or upload the video again." : !source ? "The original file is missing. Playback still works." : "The stream is incomplete. Process the video again.", canReprocess: source });
  }
  return { checked: rows.length, bytes, freeBytes: await store.freeBytes(), problems };
}

module.exports = { list, detail, update, assign, assignIn, bulkAssign, retry, afterProcessed, progress, saveCaption, removeCaption, setThumb, thumbKey, remove, removeVersionFiles, sweepOrphans, verifyStorage, states, versionJson, lessonsFor };
