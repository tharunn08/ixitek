// ffmpeg.js — thin wrapper around the ffmpeg binary: probe, poster frame and
// AES-128 encrypted HLS renditions. The binary is FFMPEG_PATH, the bundled
// ffmpeg-static package, or `ffmpeg` on PATH (in that order).
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

let resolved; // { path, version } | null
function binary() {
  if (resolved !== undefined) return resolved;
  const candidates = [process.env.FFMPEG_PATH];
  try {
    candidates.push(require("ffmpeg-static"));
  } catch {
    /* optional dependency not installed */
  }
  candidates.push("ffmpeg");
  resolved = null;
  for (const p of candidates.filter(Boolean)) {
    const r = spawnSync(p, ["-version"], { encoding: "utf8", timeout: 15000 });
    if (r.status === 0) {
      resolved = { path: p, version: (/ffmpeg version (\S+)/.exec(r.stdout) || [])[1] || "unknown" };
      break;
    }
  }
  return resolved;
}

/** An error the administrator can act on; retrying the same file will not help. */
class MediaError extends Error {
  constructor(message) {
    super(message);
    this.permanent = true;
  }
}

const active = new Set();
/** Run ffmpeg. onTime(ms) receives the output position. Rejects on a non-zero exit. */
function run(args, { onTime, stallMs = 10 * 60 * 1000, allowFailure = false } = {}) {
  const bin = binary();
  if (!bin) return Promise.reject(new MediaError("The video processor (ffmpeg) is not available on this server. Set FFMPEG_PATH or reinstall the ffmpeg-static package, then retry."));
  return new Promise((resolve, reject) => {
    const child = spawn(bin.path, ["-hide_banner", "-nostdin", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    active.add(child);
    // Transcoding must never slow the website down.
    try {
      os.setPriority(child.pid, 15);
    } catch {
      /* not permitted on some hosts */
    }
    let err = "";
    let last = Date.now();
    let stalled = false;
    const watchdog = setInterval(() => {
      if (Date.now() - last > stallMs) {
        stalled = true;
        child.kill("SIGKILL");
      }
    }, 5000);
    watchdog.unref();
    child.stdout.on("data", (b) => {
      last = Date.now();
      const all = [...String(b).matchAll(/out_time_(?:us|ms)=(\d+)/g)];
      if (all.length && onTime) onTime(Number(all[all.length - 1][1]) / 1000);
    });
    child.stderr.on("data", (b) => {
      last = Date.now();
      err = (err + b).slice(-16000);
    });
    const done = () => {
      clearInterval(watchdog);
      active.delete(child);
    };
    child.on("error", (e) => (done(), reject(e)));
    child.on("close", (code, signal) => {
      done();
      if (code === 0 || allowFailure) return resolve({ code, stderr: err });
      const e = new Error(stalled ? "Video processing stopped responding." : signal ? `Video processing was interrupted (${signal}).` : lastErrorLine(err));
      e.stderr = err;
      e.interrupted = Boolean(signal) || stalled;
      reject(e);
    });
  });
}
const killAll = () => active.forEach((c) => c.kill("SIGKILL"));

function lastErrorLine(stderr) {
  const lines = String(stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.reverse().find((l) => /error|invalid|not found|no such|no space|denied|unknown/i.test(l)) || lines[0] || "Unknown processing error.";
  return hit.replace(/(?:\/[\w.@+-]+){2,}/g, "the file").slice(0, 300);
}

const hms = (t) => {
  const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(t || "");
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : null;
};

/** { durationMs, width, height, hasAudio } — width/height as displayed (rotation applied). */
async function probe(file) {
  const { stderr } = await run(["-i", file], { allowFailure: true, stallMs: 60000 });
  const video = /Stream #\d+:\d+.*?: Video: .*?[ ,](\d{2,5})x(\d{2,5})/.exec(stderr);
  if (!video) throw new MediaError(/Invalid data|moov atom not found|could not find codec/i.test(stderr) ? "This file is damaged or is not a video that can be read. Export it again and upload the new file." : "This file has no video track.");
  let [width, height] = [Number(video[1]), Number(video[2])];
  const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(stderr);
  if (rot && Math.abs(Math.round(Number(rot[1]) / 90)) % 2 === 1) [width, height] = [height, width];
  let durationMs = hms((/Duration: (\d+:\d+:[\d.]+)/.exec(stderr) || [])[1]);
  if (!durationMs) {
    // Browser recordings (WebM) often have no duration in the header: read through once.
    let at = 0;
    await run(["-i", file, "-map", "0:v:0", "-c", "copy", "-f", "null", "-progress", "pipe:1", "-"], { onTime: (ms) => (at = ms) });
    durationMs = Math.round(at);
  }
  if (!durationMs || durationMs < 1000) throw new MediaError("This video is shorter than one second or has no readable length.");
  return { durationMs, width, height, hasAudio: /Stream #\d+:\d+.*?: Audio:/.test(stderr) };
}

const LADDER = [
  { height: 360, maxrate: 800, audio: 64 },
  { height: 720, maxrate: 2500, audio: 96 },
  { height: 1080, maxrate: 4500, audio: 128 },
];
const even = (n) => Math.max(2, 2 * Math.round(n / 2));

/** Renditions for a source: never upscaled, always at least one. */
function renditionsFor({ width, height }, maxHeight = 1080) {
  const short = Math.min(width, height);
  const top = Math.min(short, maxHeight);
  const steps = LADDER.filter((l) => l.height <= top);
  if (!steps.length || top > steps[steps.length - 1].height * 1.15) {
    const next = LADDER.find((l) => l.height >= top) || LADDER[LADDER.length - 1];
    steps.push({ ...next, height: even(top) });
  }
  return steps.map((s, i) => {
    const k = s.height / short;
    return { name: `v${i}`, shortSide: s.height, width: even(width * k), height: even(height * k), maxrateKbps: s.maxrate, audioKbps: s.audio };
  });
}

async function poster(file, out, atMs) {
  // Without a limit ffmpeg starts one thread per processor core, and the JPEG
  // encoder refuses more than 64. Shared hosting servers have that many cores.
  await run(["-y", "-filter_threads", "1", "-threads", "2", "-ss", (atMs / 1000).toFixed(3), "-i", file, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-threads", "1", "-q:v", "3", "-update", "1", out], { stallMs: 120000 });
  if (!fs.existsSync(out)) throw new Error("No poster frame was produced.");
}

/** One encrypted HLS rendition. `key` is 16 random bytes; the playlist refers to it as "key". */
async function hlsRendition({ file, dir, rendition: r, key, iv, segmentSeconds, hasAudio, onTime }) {
  await fs.promises.rm(dir, { recursive: true, force: true });
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ixu-"));
  try {
    const keyFile = path.join(tmp, "k");
    const info = path.join(tmp, "info");
    await fs.promises.writeFile(keyFile, key, { mode: 0o600 });
    await fs.promises.writeFile(info, `key\n${keyFile}\n${iv.toString("hex")}\n`, { mode: 0o600 });
    const threads = Math.max(1, Math.min(4, Number(process.env.FFMPEG_THREADS) || Math.ceil(os.cpus().length / 2)));
    await run(
      [
        "-y", "-filter_threads", String(threads), "-threads", String(threads), "-i", file,
        "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []), "-sn", "-dn",
        "-vf", `scale=${r.width}:${r.height}`,
        "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-pix_fmt", "yuv420p",
        "-crf", "23", "-maxrate", `${r.maxrateKbps}k`, "-bufsize", `${r.maxrateKbps * 2}k`,
        "-force_key_frames", `expr:gte(t,n_forced*${segmentSeconds})`, "-sc_threshold", "0",
        ...(hasAudio ? ["-c:a", "aac", "-b:a", `${r.audioKbps}k`, "-ac", "2", "-ar", "48000"] : []),
        "-threads", String(threads),
        "-max_muxing_queue_size", "1024",
        "-f", "hls", "-hls_time", String(segmentSeconds), "-hls_playlist_type", "vod", "-hls_flags", "independent_segments",
        "-hls_key_info_file", info, "-hls_segment_filename", path.join(dir, "seg_%05d.ts"),
        "-progress", "pipe:1", path.join(dir, "index.m3u8"),
      ],
      { onTime }
    );
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true });
  }
  const playlist = await fs.promises.readFile(path.join(dir, "index.m3u8"), "utf8");
  const lengths = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
  if (!lengths.length || !/#EXT-X-KEY:METHOD=AES-128/.test(playlist)) throw new Error("The encrypted stream was not created.");
  let bytes = 0;
  for (const f of await fs.promises.readdir(dir)) bytes += (await fs.promises.stat(path.join(dir, f))).size;
  return { durationMs: Math.round(lengths.reduce((a, b) => a + b, 0) * 1000), segments: lengths.length, bytes };
}

module.exports = { binary, probe, poster, hlsRendition, renditionsFor, killAll, MediaError };
