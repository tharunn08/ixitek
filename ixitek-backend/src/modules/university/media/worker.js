// worker.js — background video processing. It has its own lane (not the shared
// job queue), so a long video never delays emails, invoices or imports.
// Work is claimed in MySQL with SKIP LOCKED and kept alive by a heartbeat: if
// the server restarts mid-way, the video is picked up again automatically.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { query, one, tx } = require("../../../core/db.js");
const { config } = require("../../../core/config.js");
const storage = require("../../../core/storage.js");
const audit = require("../../../core/audit.js");
const monitor = require("../../../core/monitor.js");
const log = require("../../../core/logger.js");
const options = require("../options.js");
const keys = require("./keys.js");
const ffmpeg = require("./ffmpeg.js");
const keepAwake = require("../../../core/keepAwake.js");

const WORKER_ID = `${os.hostname()}:${process.pid}`.slice(0, 80);
const MAX_ATTEMPTS = 3;
const STALE_SECONDS = 120;
const SEGMENT_SECONDS = 6;
const MAX_DURATION_MS = 6 * 3600 * 1000;
let timer = null;
let busy = false;
let stopping = false;

async function claim() {
  return tx(async (conn) => {
    const [row] = await query(
      `SELECT v.* FROM uni_video_versions v
        WHERE v.processing_status = 'queued'
           OR (v.processing_status = 'processing' AND v.heartbeat_at < DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL ${STALE_SECONDS} SECOND))
        ORDER BY v.processing_status DESC, v.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      {},
      conn
    );
    if (!row) return null;
    await query("UPDATE uni_video_versions SET processing_status = 'processing', attempts = attempts + 1, progress_percent = 0, error_message = NULL, locked_by = :w, heartbeat_at = CURRENT_TIMESTAMP(3) WHERE id = :id", { w: WORKER_ID, id: row.id }, conn);
    return { ...row, attempts: row.attempts + 1 };
  });
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}

async function process1(v) {
  const store = storage.driver();
  const id = String(v.id);
  let pct = 0;
  const beat = (p = pct) => {
    pct = Math.max(pct, Math.min(99, Math.floor(p)));
    return query("UPDATE uni_video_versions SET heartbeat_at = CURRENT_TIMESTAMP(3), progress_percent = :p WHERE id = :id AND locked_by = :w", { p: pct, id, w: WORKER_ID }).catch((err) => log.warn("[university] heartbeat failed", { err: err.message }));
  };
  const pulse = setInterval(() => beat(), 5000);
  pulse.unref();
  try {
    if ((await store.size(v.source_key)) === null) throw new ffmpeg.MediaError("The uploaded file is no longer in storage. Upload the video again.");
    const src = store.pathFor(v.source_key);
    const info = await ffmpeg.probe(src);
    if (info.durationMs > MAX_DURATION_MS) throw new ffmpeg.MediaError("Videos can be up to 6 hours long. Split this one into shorter lessons.");
    await beat(1);
    const hash = await sha256(src);
    await beat(3);

    const { max_video_height: maxHeight } = await options.load();
    const renditions = ffmpeg.renditionsFor(info, maxHeight);
    // A new folder for every run, so a retry never mixes files with an earlier run.
    const prefix = `university/hls/${id}-${crypto.randomBytes(8).toString("hex")}`;
    const root = store.pathFor(prefix);
    await fs.promises.mkdir(root, { recursive: true });
    try {
      const thumb = path.join(root, "poster.jpg");
      await ffmpeg.poster(src, thumb, Math.min(info.durationMs * 0.1, 10000));
      await beat(5);

      const weight = (r) => r.width * r.height + 200000;
      const total = renditions.reduce((a, r) => a + weight(r), 0);
      const sealed = {};
      const out = [];
      let done = 0;
      let bytes = 0;
      for (const r of renditions) {
        const key = crypto.randomBytes(16);
        const res = await ffmpeg.hlsRendition({
          file: src, dir: path.join(root, r.name), rendition: r, key, iv: crypto.randomBytes(16), segmentSeconds: SEGMENT_SECONDS, hasAudio: info.hasAudio,
          onTime: (ms) => {
            pct = Math.max(pct, Math.min(99, Math.floor(5 + (94 * (done + weight(r) * Math.min(1, ms / info.durationMs))) / total)));
          },
        });
        sealed[r.name] = keys.seal(key);
        done += weight(r);
        bytes += res.bytes;
        out.push({ name: r.name, width: r.width, height: r.height, bandwidth: Math.max(100000, Math.round(((res.bytes * 8000) / res.durationMs) * 1.3)), segments: res.segments, durationMs: res.durationMs });
        await beat();
      }
      const master = ["#EXTM3U", "#EXT-X-VERSION:3", ...out.flatMap((r) => [`#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height}`, `${r.name}/index.m3u8`]), ""].join("\n");
      await fs.promises.writeFile(path.join(root, "master.m3u8"), master);

      const saved = await query(
        `UPDATE uni_video_versions SET processing_status = 'ready', progress_percent = 100, processed_at = CURRENT_TIMESTAMP(3), error_message = NULL, locked_by = NULL,
                sha256 = :h, duration_ms = :d, width = :vw, height = :vh, hls_prefix = :p, segment_ms = :sm, renditions_json = :r, keys_json = :k, auto_thumb_key = :t, hls_bytes = :b
          WHERE id = :id AND locked_by = :w`,
        { h: hash, d: Math.min(...out.map((r) => r.durationMs)), vw: info.width, vh: info.height, p: prefix, sm: SEGMENT_SECONDS * 1000, r: JSON.stringify(out), k: JSON.stringify(sealed), t: `${prefix}/poster.jpg`, b: bytes, id, w: WORKER_ID }
      );
      if (!saved.affectedRows) throw new Error("Another server took over this video.");
      if (v.hls_prefix) {
        // Reprocessed: the keys changed, so open players reconnect to the new stream.
        await query("UPDATE uni_playback_sessions SET ended_at = CURRENT_TIMESTAMP(3), end_reason = 'video_updated' WHERE video_version_id = :id AND ended_at IS NULL", { id });
        await store.removePrefix(v.hls_prefix).catch(() => {});
      }
    } catch (err) {
      await store.removePrefix(prefix).catch(() => {});
      throw err;
    }
  } finally {
    clearInterval(pulse);
  }
}

async function fail(v, err) {
  const again = !err.permanent && v.attempts < MAX_ATTEMPTS;
  const noSpace = /ENOSPC|no space left/i.test(`${err.message} ${err.stderr || ""}`);
  const message = noSpace ? "The server ran out of disk space while processing this video. Free some space, then retry." : String(err.message || err).slice(0, 900);
  const status = again && !noSpace ? "queued" : "failed";
  await query("UPDATE uni_video_versions SET processing_status = :s, error_message = :e, locked_by = NULL WHERE id = :id AND locked_by = :w", { s: status, e: message, id: v.id, w: WORKER_ID });
  log.warn("[university] video processing failed", { versionId: String(v.id), attempt: v.attempts, willRetry: status === "queued", err: message });
  if (status === "failed") {
    await audit.record({ actorEmail: "system", action: "university.video.processing_failed", entityType: "university_video", entityId: v.video_id, after: { version: v.version_no, error: message } });
    monitor.event("video_processing_failed", `Video ${v.video_id} version ${v.version_no}: ${message}`, {});
  }
}

/** Process one waiting video. Returns false when there is nothing to do. */
async function runOne() {
  const v = await claim();
  if (!v) return false;
  const release = keepAwake.hold();
  try {
    await process1(v);
    await audit.record({ actorEmail: "system", action: "university.video.processed", entityType: "university_video", entityId: v.video_id, after: { version: v.version_no } });
    await require("./videos.js").afterProcessed(v.id);
  } catch (err) {
    // A restart of the app is not the video's fault: put it back without using up a try.
    if (stopping) await query("UPDATE uni_video_versions SET processing_status = 'queued', attempts = GREATEST(attempts - 1, 0), progress_percent = 0, locked_by = NULL WHERE id = :id AND locked_by = :w", { id: v.id, w: WORKER_ID });
    else await fail(v, err);
  } finally {
    release();
  }
  return !stopping;
}

async function drain(max = 50) {
  stopping = false;
  let n = 0;
  while (n < max && (await runOne())) n++;
  return n;
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    await drain();
  } catch (err) {
    log.error("[university] video worker error", { err });
  } finally {
    busy = false;
  }
}

/** Start at once after an upload instead of waiting for the next poll. */
function kick() {
  if (timer) setImmediate(tick);
}
function start() {
  if (!config.jobs.enabled || timer) return;
  const bin = ffmpeg.binary();
  if (bin) log.info(`[university] video processor ready (ffmpeg ${bin.version})`);
  else log.warn("[university] ffmpeg not found: videos can be uploaded but not processed until FFMPEG_PATH is set or ffmpeg-static is installed");
  timer = setInterval(tick, 5000);
  timer.unref();
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  stopping = true;
  ffmpeg.killAll();
}

const pending = async () => Number((await one("SELECT COUNT(*) AS c FROM uni_video_versions WHERE processing_status IN ('queued','processing')")).c);

module.exports = { start, stop, kick, drain, runOne, pending, WORKER_ID, SEGMENT_SECONDS };
