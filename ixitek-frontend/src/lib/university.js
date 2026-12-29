// university.js — formatting helpers and API calls shared by the University
// learner pages and the admin preview.
import { apiFetch } from "./api.js";

/** 754000 → "12:34", 3723000 → "1:02:03" */
export function clock(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "–:––";
  const s = Math.max(0, Math.round(ms / 1000));
  const p = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}
/** Minutes → "45 min", "1 h 30 min" */
export function minutes(n) {
  if (!n) return "";
  const m = Math.round(n);
  if (m < 1) return "under 1 min";
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
export const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString("en-IN")} ${n === 1 ? one : many}`;
export function fileSize(b) {
  if (!b) return "0 KB";
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}
export const DIFFICULTY = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
export const price = (c) => (c.accessType === "free" ? "Free" : c.priceAmount ? new Intl.NumberFormat("en-IN", { style: "currency", currency: c.priceCurrency || "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(Number(c.priceAmount)) : "Paid");
export const day = (v) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

const U = "/api/university";
const post = (path, body = {}) => apiFetch(path, { method: "POST", body });
const session = {
  heartbeat: (sid, body) => post(`${U}/playback/${sid}/heartbeat`, body),
  end: (sid, body) => post(`${U}/playback/${sid}/end`, body),
};
/** Calls behind the lesson page for a real learner. */
export const learnerApi = {
  ...session,
  open: (id) => post(`${U}/lessons/${id}/open`).then((r) => r.lesson),
  play: (id, body) => post(`${U}/lessons/${id}/playback`, body),
  resourcePath: (id, rid) => `${U}/lessons/${id}/resources/${rid}`,
  startExam: (id) => post(`${U}/lessons/${id}/exam`),
  saveAnswers: (attempt, answers) => apiFetch(`${U}/attempts/${attempt.id}/answers`, { method: "PUT", body: { answers } }),
  submitExam: (id, sheet, answers) => post(`${U}/attempts/${sheet.attempt.id}/submit`, { answers }),
  attempt: (id) => apiFetch(`${U}/attempts/${id}`),
  requestRetake: (id, note) => post(`${U}/lessons/${id}/retake`, { note }),
};
const A = "/api/admin/university";
/** The same page for staff previews: working copies, nothing recorded. */
export const previewApi = {
  ...session,
  preview: true,
  open: (id) => apiFetch(`${A}/lessons/${id}/preview`).then((r) => r.lesson),
  play: (id) => post(`${A}/lessons/${id}/preview/playback`),
  resourcePath: (id, rid) => `${A}/lessons/${id}/resources/${rid}/file`,
  startExam: (id) => post(`${A}/lessons/${id}/preview/exam`),
  saveAnswers: async () => ({}),
  submitExam: (id, sheet, answers) => post(`${A}/lessons/${id}/preview/exam`, { paper: sheet.paper, answers }),
};
