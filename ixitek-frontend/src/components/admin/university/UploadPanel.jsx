// UploadPanel — choose one or many video files, fill in the details, and
// assign them to lessons. The upload itself continues in the tray.
import { useRef, useState } from "react";
import { Icon } from "../../../lib/icons.jsx";
import { fileSize } from "../../../lib/university.js";
import { addUpload } from "../../../lib/uploadManager.js";
import { Btn, ErrorBanner, Field, Notice, inputCls, useApi } from "../kit/index.jsx";
import { A, Check, LessonSelect, Scope, useCan } from "./shared.jsx";

const TYPES = ["mp4", "m4v", "mov", "webm", "mkv", "avi", "mpg", "mpeg", "wmv"];
const LANGS = [["en", "English"], ["hi", "Hindi"], ["kn", "Kannada"], ["ta", "Tamil"], ["te", "Telugu"], ["ml", "Malayalam"], ["mr", "Marathi"], ["bn", "Bengali"], ["gu", "Gujarati"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["ar", "Arabic"]];
export const Languages = ({ value, onChange, className = "" }) => (
  <select className={`${inputCls} ${className}`} aria-label="Language" value={value} onChange={(e) => onChange(e.target.value)}>
    {!LANGS.some(([c]) => c === value) && <option value={value}>{value}</option>}
    {LANGS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
  </select>
);
export const languageName = (c) => (LANGS.find(([k]) => k === c) || [c, c])[1];
const fileCls = "w-full text-xs text-ink-600 file:mr-3 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-ink-200 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-ink-700";
const niceTitle = (n) => n.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
let key = 0;

/** replaceId: upload a new file for an existing video. lessonId: fixed lesson. */
export default function UploadPanel({ tree, lessonId = "", lessonTitle = "", replaceId = null, onStarted, onCancel }) {
  const settings = useApi(`${A}/settings`);
  const can = useCan();
  const input = useRef(null);
  const [rows, setRows] = useState([]);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState({ course: "", module: "" });
  const maxMb = settings.data?.settings.max_upload_mb || 2048;
  const many = !replaceId && !lessonId;

  const choose = (files) => {
    const bad = [];
    const good = [];
    for (const f of files) {
      const ext = f.name.split(".").pop().toLowerCase();
      if (!TYPES.includes(ext)) bad.push(`${f.name}: this file type is not supported (${TYPES.map((t) => t.toUpperCase()).join(", ")})`);
      else if (f.size > maxMb * 1024 * 1024) bad.push(`${f.name}: ${fileSize(f.size)} is above the limit of ${fileSize(maxMb * 1024 * 1024)}`);
      else if (f.size < 1024) bad.push(`${f.name}: the file is empty`);
      else good.push({ key: ++key, file: f, title: lessonTitle || niceTitle(f.name), description: "", language: "en", lessonId, sortOrder: "", publish: false, thumb: null, captions: null });
    }
    setError(bad.join("\n"));
    if (good.length) setRows((r) => (many ? [...r, ...good] : [good[0]]));
    if (input.current) input.current.value = "";
  };
  const set = (k, p) => setRows((r) => r.map((x) => (x.key === k ? { ...x, ...p } : x)));
  /** Fill the lessons of a module that have no video yet, in order. */
  const matchInOrder = () => {
    const mods = tree.courses.find((c) => c.id === scope.course)?.modules || [];
    const free = mods.filter((m) => !scope.module || m.id === scope.module).flatMap((m) => m.lessons).filter((l) => !l.hasVideo);
    setRows((r) => r.map((x, i) => ({ ...x, lessonId: free[i]?.id || x.lessonId })));
  };
  const chosen = rows.map((r) => r.lessonId).filter(Boolean);
  const twice = new Set(chosen).size !== chosen.length;
  const start = () => {
    if (twice) return setError("Two videos are assigned to the same lesson. Each lesson has one video.");
    for (const r of rows) addUpload(r.file, { title: r.title, description: r.description, language: r.language, lessonId: r.lessonId || undefined, videoId: replaceId || undefined, sortOrder: r.sortOrder || undefined, publishWhenReady: r.publish, captions: r.captions, thumb: r.thumb });
    setRows([]);
    onStarted?.();
  };

  return (
    <div className="flex flex-col gap-4">
      <div onDragOver={(e) => (e.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDrop={(e) => (e.preventDefault(), setOver(false), choose([...e.dataTransfer.files]))} className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors ${over ? "border-brand-500 bg-brand-50" : "border-ink-200 bg-white"}`}>
        <Icon name="CloudUpload" className="h-8 w-8 text-brand-600" />
        <p className="text-sm font-semibold text-ink-900">{many ? "Drop video files here" : "Drop the video file here"}</p>
        <input ref={input} type="file" accept={`video/*,${TYPES.map((t) => `.${t}`).join(",")}`} multiple={many} className="hidden" aria-label="Video files" onChange={(e) => choose([...e.target.files])} />
        <Btn size="sm" onClick={() => input.current.click()}>Browse files</Btn>
        <p className="text-xs text-ink-500">{TYPES.slice(0, 5).map((t) => t.toUpperCase()).join(", ")} and more, up to {fileSize(maxMb * 1024 * 1024)} each. An interrupted upload continues when you choose the same file again.</p>
      </div>
      {error && <ErrorBanner><span className="whitespace-pre-line">{error}</span></ErrorBanner>}
      {settings.data && !settings.data.system.processor.available && <ErrorBanner>The video processor is not available on the server, so videos can be uploaded but not played. See University settings.</ErrorBanner>}
      {many && rows.length > 1 && (
        <div className="flex flex-col gap-2 rounded-xl border border-ink-100 bg-ink-50 p-3 lg:flex-row lg:items-center">
          <span className="text-sm font-semibold text-ink-700">Assign in this order to</span>
          <Scope tree={tree} levels={2} value={scope} all={false} onChange={setScope} />
          <Btn size="sm" disabled={!scope.course} onClick={matchInOrder}>Assign to lessons without a video</Btn>
        </div>
      )}
      {rows.map((r) => (
        <div key={r.key} className="rounded-xl border border-ink-100 bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3"><span className="flex min-w-0 items-center gap-2 text-sm"><Icon name="Film" className="h-4 w-4 shrink-0 text-ink-400" /><span className="truncate font-semibold text-ink-800">{r.file.name}</span><span className="shrink-0 text-ink-500">{fileSize(r.file.size)}</span></span><Btn size="sm" variant="ghost" icon="X" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((x) => x.filter((y) => y.key !== r.key))} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            {!replaceId && <Field label="Video title"><input className={inputCls} maxLength={200} value={r.title} onChange={(e) => set(r.key, { title: e.target.value })} /></Field>}
            {many && <Field label="Course › module › lesson"><LessonSelect tree={tree} value={r.lessonId} onChange={(v) => set(r.key, { lessonId: v })} empty="Assign later" /></Field>}
            {!replaceId && <Field label="Video language"><Languages value={r.language} onChange={(v) => set(r.key, { language: v })} /></Field>}
            {!replaceId && many && <Field label="Display order in the library" hint="Optional. Higher numbers are listed first."><input type="number" min="1" className={inputCls} value={r.sortOrder} onChange={(e) => set(r.key, { sortOrder: e.target.value })} /></Field>}
            {!replaceId && <Field label="Description" className="sm:col-span-2"><textarea className={inputCls} rows={2} maxLength={5000} value={r.description} onChange={(e) => set(r.key, { description: e.target.value })} /></Field>}
            <Field label="Thumbnail (optional)" hint="Without one, a picture is taken from the video"><input type="file" accept="image/jpeg,image/png,image/webp" className={fileCls} onChange={(e) => set(r.key, { thumb: e.target.files[0] || null })} /></Field>
            <Field label="Subtitles (optional)" hint=".vtt or .srt, in the video language"><input type="file" accept=".vtt,.srt" className={fileCls} onChange={async (e) => { const f = e.target.files[0]; set(r.key, { captions: f ? { language: r.language, label: languageName(r.language), vtt: await f.text(), isDefault: true } : null }); }} /></Field>
          </div>
          {can.publish && <div className="mt-3"><Check checked={r.publish} onChange={(v) => set(r.key, { publish: v })} label={replaceId ? "Publish the new file as soon as it is processed" : "Publish the video as soon as it is processed"} hint={replaceId ? "Otherwise learners keep the current file until you publish it." : "The lesson itself stays a draft until you publish it."} /></div>}
        </div>
      ))}
      {rows.length > 0 && replaceId && <Notice>The lesson, its exam and all learner progress stay as they are. The current file is kept as an earlier version.</Notice>}
      {(rows.length > 0 || onCancel) && <div className="flex gap-2">{rows.length > 0 && <Btn variant="primary" icon="Upload" disabled={!replaceId && rows.some((r) => !r.title.trim())} onClick={start}>{rows.length === 1 ? "Start upload" : `Upload ${rows.length} videos`}</Btn>}{onCancel && <Btn onClick={onCancel}>Cancel</Btn>}</div>}
    </div>
  );
}
