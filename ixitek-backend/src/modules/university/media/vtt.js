// vtt.js — caption files. Accepts WebVTT and SubRip (.srt), checks every cue
// and always stores clean WebVTT (cue text only: no styles, no scripts).
const { validation } = require("../../../core/errors.js");

const TIME = /^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)[.,](\d{1,3})$/;
function toMs(t) {
  const m = TIME.exec(String(t).trim());
  if (!m) return null;
  return (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + Number(m[4].padEnd(3, "0"));
}
function fmt(ms) {
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3.6e6))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
}
const bad = (message) => validation({ captions: message }, message);

/** Text of a .vtt/.srt file → [{ startMs, endMs, text }]. Throws a clear 422 for a broken file. */
function parse(input) {
  const src = String(input || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!src) throw bad("The caption file is empty.");
  const cues = [];
  for (const block of src.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) {
      if (/^(WEBVTT|NOTE|STYLE|REGION)/.test(lines[0]) || !cues.length) continue;
      throw bad(`Caption ${cues.length + 1} has no time line (00:00:01.000 --> 00:00:04.000).`);
    }
    const [a, rest] = lines[i].split("-->");
    const startMs = toMs(a);
    const endMs = toMs((rest || "").trim().split(/\s+/)[0]);
    const n = cues.length + 1;
    if (startMs === null || endMs === null) throw bad(`Caption ${n} has an unreadable time: “${lines[i].trim().slice(0, 60)}”.`);
    if (endMs <= startMs) throw bad(`Caption ${n} ends before it starts.`);
    const text = lines.slice(i + 1).join("\n").replace(/<[^>]*>/g, "").replace(/-->/g, "→").trim();
    if (text) cues.push({ startMs, endMs, text });
    if (cues.length > 20000) throw bad("The caption file has too many captions.");
  }
  if (!cues.length) throw bad("No captions were found in this file. Use a .vtt or .srt file.");
  return cues.sort((x, y) => x.startMs - y.startMs);
}

const build = (cues) => `WEBVTT\n\n${cues.map((c) => `${fmt(c.startMs)} --> ${fmt(c.endMs)}\n${c.text}`).join("\n\n")}\n`;
const normalize = (input) => build(parse(input));

module.exports = { parse, build, normalize };
