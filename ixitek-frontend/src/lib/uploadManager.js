// uploadManager.js — video uploads that keep running while the admin moves
// between pages. Files are sent in parts, three at a time; a failed part is
// sent again, and an interrupted upload continues from the parts the server
// already has.
import { useSyncExternalStore } from "react";
import { apiFetch, apiSendBinary } from "./api.js";

const A = "/api/admin/university";
const PARALLEL = 3;
const RETRIES = 6;
const ACTIVE = ["queued", "uploading", "finishing"];
let items = [];
let n = 0;
let running = false;
let poller = null;
const listeners = new Set();
const emit = () => {
  items = [...items];
  listeners.forEach((l) => l());
};
const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
export const useUploads = () => useSyncExternalStore(subscribe, () => items);
/** Fired when something changed on the server (video created, processed, …). */
export const UPLOAD_EVENT = "ixitek:university-video";
const changed = () => window.dispatchEvent(new Event(UPLOAD_EVENT));

function patch(key, p) {
  items = items.map((i) => (i.key === key ? { ...i, ...p } : i));
  emit();
}
const get = (key) => items.find((i) => i.key === key);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const online = () => (navigator.onLine ? Promise.resolve() : new Promise((r) => window.addEventListener("online", r, { once: true })));

window.addEventListener("beforeunload", (e) => {
  if (items.some((i) => ACTIVE.includes(i.status))) e.preventDefault();
});

/** meta: { title, description, language, lessonId, videoId, sortOrder, publishWhenReady, captions: {language,label,vtt}, thumb: File } */
export function addUpload(file, meta = {}) {
  const key = `u${++n}`;
  items = [...items, { key, file, meta, name: file.name, title: meta.title || file.name, bytes: file.size, status: "queued", percent: 0, processing: 0, error: "", videoId: meta.videoId || null, uploadId: null }];
  emit();
  next();
  return key;
}
export function retryUpload(key) {
  patch(key, { status: "queued", error: "" });
  next();
}
export async function cancelUpload(key) {
  const i = get(key);
  if (!i) return;
  i.ctrl?.abort();
  if (i.uploadId && i.status !== "processing") await apiFetch(`${A}/uploads/${i.uploadId}`, { method: "DELETE" }).catch(() => {});
  items = items.filter((x) => x.key !== key);
  emit();
  changed();
}
export function dismissUpload(key) {
  items = items.filter((x) => x.key !== key);
  emit();
}

async function next() {
  if (running) return;
  const i = items.find((x) => x.status === "queued");
  if (!i) return;
  running = true;
  try {
    await run(i.key);
  } finally {
    running = false;
    next();
  }
}

async function run(key) {
  const ctrl = new AbortController();
  patch(key, { status: "uploading", ctrl, error: "" });
  const { file, meta } = get(key);
  try {
    const { upload: u } = await apiFetch(`${A}/uploads`, {
      method: "POST",
      body: { fileName: file.name, bytes: file.size, fingerprint: `${file.name}|${file.size}|${file.lastModified}`.slice(0, 190), title: meta.title, description: meta.description, language: meta.language, lessonId: meta.lessonId, videoId: meta.videoId, sortOrder: meta.sortOrder, publishWhenReady: Boolean(meta.publishWhenReady) },
    });
    patch(key, { uploadId: u.id, videoId: u.videoId, resumed: u.resumed });
    changed();
    if (meta.captions) await apiFetch(`${A}/videos/${u.videoId}/captions`, { method: "PUT", body: meta.captions });
    if (meta.thumb) {
      const form = new FormData();
      form.append("file", meta.thumb);
      await apiFetch(`${A}/videos/${u.videoId}/thumb`, { method: "POST", form });
    }
    const have = new Set(u.received);
    const todo = Array.from({ length: u.totalChunks }, (_, c) => c).filter((c) => !have.has(c));
    const sizeOf = (c) => Math.min(u.chunkBytes, file.size - c * u.chunkBytes);
    let sent = [...have].reduce((s, c) => s + sizeOf(c), 0);
    const inflight = new Map();
    let shown = 0;
    const show = () => {
      const p = Math.min(99, Math.floor(((sent + [...inflight.values()].reduce((a, b) => a + b, 0)) / file.size) * 100));
      if (p !== shown) patch(key, { percent: (shown = p) });
    };
    show();
    const lane = async () => {
      for (;;) {
        const c = todo.shift();
        if (c === undefined) return;
        for (let attempt = 1; ; attempt++) {
          if (ctrl.signal.aborted) throw new DOMException("Aborted", "AbortError");
          try {
            await apiSendBinary(`${A}/uploads/${u.id}/chunks/${c}`, file.slice(c * u.chunkBytes, c * u.chunkBytes + sizeOf(c)), { signal: ctrl.signal, onProgress: (b) => (inflight.set(c, Math.min(b, sizeOf(c))), show()) });
            inflight.delete(c);
            sent += sizeOf(c);
            show();
            break;
          } catch (err) {
            inflight.delete(c);
            if (err.name === "AbortError") throw err;
            const again = !err.status || err.status >= 500 || [408, 429].includes(err.status) || err.details?.retry;
            if (!again || attempt >= RETRIES) throw err;
            await online();
            await sleep(Math.min(30000, 1000 * 2 ** (attempt - 1)));
          }
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, lane));
    patch(key, { status: "finishing", percent: 100 });
    await apiFetch(`${A}/uploads/${u.id}/complete`, { method: "POST", body: {} });
    patch(key, { status: "processing", ctrl: null });
    changed();
    poll();
  } catch (err) {
    ctrl.abort(); // stop the other lanes
    if (!get(key)) return; // cancelled
    patch(key, { status: "error", ctrl: null, error: err.name === "AbortError" ? "Upload stopped." : err.message });
    changed();
  }
}

/** Follow processing of the videos uploaded from this window. */
function poll() {
  if (poller) return;
  poller = setInterval(async () => {
    const wait = items.filter((i) => i.status === "processing");
    if (!wait.length) {
      clearInterval(poller);
      poller = null;
      return;
    }
    try {
      const { videos } = await apiFetch(`${A}/videos/progress?ids=${wait.map((i) => i.videoId).join(",")}`);
      for (const i of wait) {
        const v = videos.find((x) => x.id === i.videoId);
        if (!v) continue;
        if (v.processingStatus === "ready") patch(i.key, { status: "done", processing: 100, live: v.live && !v.replacementWaiting });
        else if (v.processingStatus === "failed") patch(i.key, { status: "failed", error: v.error });
        else if (v.progress !== i.processing) patch(i.key, { processing: v.progress });
        if (["ready", "failed"].includes(v.processingStatus)) changed();
      }
    } catch {
      /* try again on the next round */
    }
  }, 2500);
}
export const isActive = (i) => ACTIVE.includes(i.status) || i.status === "processing";
