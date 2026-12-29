// uploads.js — resumable video uploads. The browser sends the file in small
// numbered chunks; each is written straight to its place in one private file,
// so nothing is assembled in memory and a dropped connection (or a closed
// tab) continues from the chunks that already arrived.
const crypto = require("crypto");
const path = require("path");
const { query, one, tx } = require("../../../core/db.js");
const storage = require("../../../core/storage.js");
const { badRequest, conflict, notFound, forbidden, AppError } = require("../../../core/errors.js");
const options = require("../options.js");
const { str, idOf, row, log, invalid, nextOrder } = require("../content/common.js");

const CHUNK_BYTES = 5 * 1024 * 1024;
const EXPIRE_HOURS = 72;
const TYPES = { ".mp4": "video/mp4", ".m4v": "video/x-m4v", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".wmv": "video/x-ms-wmv" };

/** Does the file really start like a video container? (The name and MIME type are only claims.) */
function looksLikeVideo(b) {
  const ascii = (a, z) => b.toString("latin1", a, z);
  return ["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot"].includes(ascii(4, 8)) || b.readUInt32BE(0) === 0x1a45dfa3 || (ascii(0, 4) === "RIFF" && ascii(8, 12) === "AVI ") || [0x000001ba, 0x000001b3].includes(b.readUInt32BE(0)) || b.readUInt32BE(0) === 0x3026b275;
}

async function validateFile({ fileName, bytes }) {
  const name = path.basename(str(fileName, 255).replace(/\\/g, "/"));
  const ext = path.extname(name).toLowerCase();
  if (!TYPES[ext]) throw invalid("file", `This file type is not supported. Use ${Object.keys(TYPES).map((e) => e.slice(1).toUpperCase()).join(", ")}.`);
  const size = Number(bytes);
  if (!Number.isSafeInteger(size) || size < 1024) throw invalid("file", "This file is empty.");
  const { max_upload_mb: maxMb } = await options.load();
  if (size > maxMb * 1024 * 1024) throw invalid("file", `This file is ${(size / 1024 ** 3).toFixed(2)} GB. The limit is ${maxMb >= 1024 ? `${+(maxMb / 1024).toFixed(1)} GB` : `${maxMb} MB`} (University Settings).`);
  const free = await storage.driver().freeBytes();
  // The original plus its processed copies need roughly twice the space.
  if (free !== null && free < size * 2.2 + 300 * 1024 * 1024) throw new AppError(507, "NO_SPACE", `The server has only ${(free / 1024 ** 3).toFixed(1)} GB free, which is not enough for this video and its processed copies.`);
  return { name, ext, mime: TYPES[ext], bytes: size };
}

const publicUpload = (u, received) => ({
  id: u.id, videoId: String(u.video_id), versionId: String(u.video_version_id), fileName: u.file_name, bytes: Number(u.bytes), chunkBytes: u.chunk_bytes, totalChunks: u.total_chunks,
  status: u.status, received, percent: Math.floor((received.length / u.total_chunks) * 100), createdAt: u.created_at,
});
const receivedChunks = async (id, conn = null) => (await query("SELECT chunk_no FROM uni_upload_chunks WHERE upload_id = :id ORDER BY chunk_no", { id }, conn)).map((r) => r.chunk_no);

async function find(id, ctx) {
  const u = /^[0-9a-f-]{36}$/.test(String(id)) ? await one("SELECT * FROM uni_uploads WHERE id = :id", { id }) : null;
  if (!u) throw notFound("Upload not found.");
  if (ctx && String(u.created_by) !== String(ctx.user.id)) throw forbidden("This upload was started by another team member.");
  return u;
}

/**
 * Start (or continue) an upload. body: { fileName, bytes, fingerprint, videoId? (replace), lessonId?, title, description,
 * language, sortOrder, publishWhenReady }.
 */
async function start(body, ctx) {
  const file = await validateFile(body);
  const fingerprint = str(body.fingerprint, 190);
  const replaceId = idOf(body.videoId);
  const lessonId = idOf(body.lessonId);

  if (fingerprint) {
    // Same person, same file, not finished → carry on where it stopped.
    const open = await one(
      `SELECT * FROM uni_uploads WHERE created_by = :u AND status = 'uploading' AND fingerprint = :f AND bytes = :b ${replaceId ? "AND video_id = :v" : ""} ORDER BY created_at DESC LIMIT 1`,
      { u: ctx.user.id, f: fingerprint, b: file.bytes, ...(replaceId ? { v: replaceId } : {}) }
    );
    if (open) return { ...publicUpload(open, await receivedChunks(open.id)), resumed: true };
  }

  return tx(async (conn) => {
    let video;
    if (replaceId) {
      video = await row("video", replaceId, conn, { lock: true });
      if (video.status === "archived") throw conflict("This video is archived. Restore it before replacing the file.");
      const busy = await one("SELECT id FROM uni_uploads WHERE video_id = :v AND status = 'uploading' LIMIT 1", { v: video.id }, conn);
      if (busy) throw conflict("Another upload for this video is still open. Cancel it first.");
    } else {
      const title = str(body.title, 200) || file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 200) || "Untitled video";
      const order = Number(body.sortOrder) > 0 ? Math.floor(Number(body.sortOrder)) : await nextOrder("uni_videos", "deleted_at IS NULL", {}, conn);
      const r = await query("INSERT INTO uni_videos (title, description, language, sort_order, created_by, updated_by) VALUES (:t, :d, :l, :o, :u, :u)", { t: title, d: str(body.description, 5000) || null, l: str(body.language, 20) || "en", o: order, u: ctx.user.id }, conn);
      video = await row("video", r.insertId, conn, { lock: true });
    }
    if (lessonId) await require("./videos.js").assignIn(conn, video, lessonId, ctx, { mode: "move" });
    const last = await one("SELECT COALESCE(MAX(version_no), 0) AS n FROM uni_video_versions WHERE video_id = :v", { v: video.id }, conn);
    const no = Number(last.n) + 1;
    const ver = await query("INSERT INTO uni_video_versions (video_id, version_no, original_name, mime, bytes, uploaded_by) VALUES (:v, :n, :o, :m, :b, :u)", { v: video.id, n: no, o: file.name, m: file.mime, b: file.bytes, u: ctx.user.id }, conn);
    await query("UPDATE uni_videos SET current_version_id = :c, updated_by = :u WHERE id = :id", { c: ver.insertId, u: ctx.user.id, id: video.id }, conn);
    const id = crypto.randomUUID();
    await query(
      `INSERT INTO uni_uploads (id, video_id, video_version_id, part_key, file_name, fingerprint, bytes, chunk_bytes, total_chunks, publish_when_ready, created_by)
       VALUES (:id, :v, :ver, :k, :n, :f, :b, :cb, :tc, :p, :u)`,
      { id, v: video.id, ver: ver.insertId, k: `university/uploads/${id}/file.part`, n: file.name, f: fingerprint, b: file.bytes, cb: CHUNK_BYTES, tc: Math.ceil(file.bytes / CHUNK_BYTES), p: body.publishWhenReady ? 1 : 0, u: ctx.user.id },
      conn
    );
    await log(ctx, replaceId ? "video.replacement_started" : "video.upload_started", "video", video.id, { after: { version: no, file: file.name, bytes: file.bytes, lessonId: lessonId || undefined } }, conn);
    return { ...publicUpload(await one("SELECT * FROM uni_uploads WHERE id = :id", { id }, conn), []), resumed: false };
  });
}

/** Store one chunk (0-based). Sending the same chunk again is harmless. */
async function chunk(id, n, buffer, ctx) {
  const u = await find(id, ctx);
  if (u.status !== "uploading") throw conflict(u.status === "completed" ? "This upload is already complete." : "This upload was cancelled or has expired. Start it again.", { status: u.status });
  const no = Number(n);
  if (!Number.isInteger(no) || no < 0 || no >= u.total_chunks) throw badRequest("Unknown chunk number.");
  const expected = no === u.total_chunks - 1 ? Number(u.bytes) - u.chunk_bytes * no : u.chunk_bytes;
  if (!Buffer.isBuffer(buffer) || buffer.length !== expected) throw badRequest("This part of the file arrived incomplete. It will be sent again.", { retry: true });
  if (no === 0 && !looksLikeVideo(buffer)) {
    await cancel(id, ctx, { reason: "The file is not a video." });
    throw invalid("file", "This file is not a video, even though its name says so. Choose another file.");
  }
  await storage.driver().writeAt(u.part_key, buffer, no * u.chunk_bytes);
  await query("INSERT IGNORE INTO uni_upload_chunks (upload_id, chunk_no, bytes) VALUES (:id, :n, :b)", { id: u.id, n: no, b: buffer.length });
  await query("UPDATE uni_uploads SET last_chunk_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { id: u.id });
  const c = await one("SELECT COUNT(*) AS c FROM uni_upload_chunks WHERE upload_id = :id", { id: u.id });
  return { received: Number(c.c), totalChunks: u.total_chunks, percent: Math.floor((Number(c.c) / u.total_chunks) * 100) };
}

/** All chunks are in: move the file to its final private place and queue processing. */
async function complete(id, ctx) {
  const store = storage.driver();
  const u = await find(id, ctx);
  if (u.status === "completed") return { videoId: String(u.video_id), alreadyComplete: true };
  if (u.status !== "uploading") throw conflict("This upload was cancelled or has expired. Start it again.");
  const received = await receivedChunks(u.id);
  if (received.length !== u.total_chunks) {
    const have = new Set(received);
    throw conflict("Some parts of the file are missing.", { missing: Array.from({ length: u.total_chunks }, (_, i) => i).filter((i) => !have.has(i)).slice(0, 500) });
  }
  if ((await store.size(u.part_key)) !== Number(u.bytes)) throw conflict("The uploaded file is incomplete. Start the upload again.");
  const key = storage.newKey("university/source", u.file_name);
  await store.move(u.part_key, key);
  try {
    await tx(async (conn) => {
      const done = await query("UPDATE uni_uploads SET status = 'completed', finished_at = CURRENT_TIMESTAMP(3) WHERE id = :id AND status = 'uploading'", { id: u.id }, conn);
      if (!done.affectedRows) throw conflict("This upload was already finished.");
      await query("UPDATE uni_video_versions SET source_key = :k, upload_status = 'uploaded', uploaded_at = CURRENT_TIMESTAMP(3), processing_status = 'queued' WHERE id = :v", { k: key, v: u.video_version_id }, conn);
      const v = await one("SELECT version_no FROM uni_video_versions WHERE id = :v", { v: u.video_version_id }, conn);
      await log(ctx, v.version_no > 1 ? "video.replacement_uploaded" : "video.uploaded", "video", u.video_id, { after: { version: v.version_no, file: u.file_name, bytes: Number(u.bytes) } }, conn);
    });
  } catch (err) {
    await store.move(key, u.part_key).catch(() => {});
    throw err;
  }
  await store.removePrefix(`university/uploads/${u.id}`).catch(() => {});
  require("./worker.js").kick();
  return { videoId: String(u.video_id) };
}

async function finishAs(u, status, ctx, reason) {
  await tx(async (conn) => {
    const r = await query("UPDATE uni_uploads SET status = :s, finished_at = CURRENT_TIMESTAMP(3) WHERE id = :id AND status = 'uploading'", { s: status, id: u.id }, conn);
    if (!r.affectedRows) return;
    await query("UPDATE uni_video_versions SET upload_status = 'failed', processing_status = 'waiting', error_message = :e WHERE id = :v", { e: reason, v: u.video_version_id }, conn);
    // A cancelled replacement leaves the previous file in place.
    const prev = await one("SELECT id FROM uni_video_versions WHERE video_id = :v AND upload_status = 'uploaded' AND files_removed_at IS NULL ORDER BY version_no DESC LIMIT 1", { v: u.video_id }, conn);
    if (prev) await query("UPDATE uni_videos SET current_version_id = :c WHERE id = :v", { c: prev.id, v: u.video_id }, conn);
    await log(ctx, `video.upload_${status}`, "video", u.video_id, { after: { file: u.file_name }, reason }, conn);
  });
  await storage.driver().removePrefix(`university/uploads/${u.id}`).catch(() => {});
}
async function cancel(id, ctx, { reason = "Upload cancelled." } = {}) {
  const u = await find(id, ctx);
  if (u.status === "uploading") await finishAs(u, "cancelled", ctx, reason);
  return { ok: true };
}

async function status(id, ctx) {
  const u = await find(id, ctx);
  return publicUpload(u, await receivedChunks(u.id));
}
async function mine(ctx) {
  const rows = await query("SELECT u.*, v.title FROM uni_uploads u JOIN uni_videos v ON v.id = u.video_id WHERE u.created_by = :u AND u.status = 'uploading' ORDER BY u.created_at DESC LIMIT 50", { u: ctx.user.id });
  return Promise.all(rows.map(async (u) => ({ ...publicUpload(u, await receivedChunks(u.id)), title: u.title })));
}

/** Uploads nobody continued for three days are closed and their files removed. */
async function expireOld() {
  const rows = await query(`SELECT * FROM uni_uploads WHERE status = 'uploading' AND last_chunk_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${EXPIRE_HOURS} HOUR)`);
  for (const u of rows) await finishAs(u, "expired", { user: null }, "The upload was not finished within 3 days.");
  return rows.length;
}

module.exports = { start, chunk, complete, cancel, status, mine, expireOld, CHUNK_BYTES, TYPES };
