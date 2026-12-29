// VideoDetail — everything about one video: preview, states, details,
// lesson assignment, subtitles, file versions and history.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { API_BASE, apiFetch } from "../../../lib/api.js";
import { clock, fileSize, previewApi } from "../../../lib/university.js";
import { UPLOAD_EVENT } from "../../../lib/uploadManager.js";
import { Btn, ErrorBanner, Field, Notice, Pill, Tabs, dt, inputCls, useApi } from "../kit/index.jsx";
import { A, ConfirmDialog, LessonSelect, PublishDialog, SaveButton, Status, Versions, send, useCan, useForm, useRun } from "./shared.jsx";
import UploadPanel, { Languages, languageName } from "./UploadPanel.jsx";
import VideoPlayer from "../../university/VideoPlayer.jsx";

const STATE = { uploading: ["blue", "Uploading"], uploaded: ["green", "Uploaded"], failed: ["red", "Failed"], waiting: ["gray", "Waiting"], queued: ["amber", "Waiting for the processor"], processing: ["amber", "Processing"], ready: ["green", "Processed"], draft: ["gray", "Draft"], published: ["green", "Published"], archived: ["gray", "Archived"] };
const State = ({ label, s, extra }) => <div><div className="text-[11px] font-semibold text-ink-500">{label}</div><Pill tone={(STATE[s] || ["gray"])[0]}>{(STATE[s] || [0, s])[1]}{extra}</Pill></div>;
const HISTORY = { upload_started: "Upload started", uploaded: "Uploaded", replacement_started: "Replacement started", replacement_uploaded: "Replacement uploaded", upload_cancelled: "Upload cancelled", upload_expired: "Upload not finished", processed: "Processed", processing_failed: "Processing failed", processing_retried: "Processing repeated", published: "Published", unpublished: "Unpublished", archived: "Archived", unarchived: "Taken out of the archive", restored: "Earlier version restored", updated: "Details changed", assigned: "Assigned to a lesson", unassigned: "Removed from a lesson", captions_added: "Subtitles added", captions_updated: "Subtitles changed", captions_removed: "Subtitles removed", thumbnail_changed: "Thumbnail changed", thumbnail_reset: "Automatic thumbnail restored", old_file_removed: "Unused file removed" };

export default function VideoDetail({ id, tree, onChanged, onDeleted }) {
  const can = useCan();
  const v = useApi(`${A}/videos/${id}`);
  const [tab, setTab] = useState("details");
  const [dialog, setDialog] = useState("");
  const [play, setPlay] = useState(null); // version id being previewed
  const { run, busy, error } = useRun();
  const d = v.data?.video;
  const reload = useCallback(() => (v.reload(), onChanged?.()), [v.reload, onChanged]); // eslint-disable-line react-hooks/exhaustive-deps
  const working = d && ["uploading", "processing"].includes(d.status);
  useEffect(() => {
    window.addEventListener(UPLOAD_EVENT, v.reload);
    const t = working ? setInterval(v.reload, 3000) : null;
    return () => (window.removeEventListener(UPLOAD_EVENT, v.reload), clearInterval(t));
  }, [v.reload, working]);
  const start = useCallback(() => send(`/videos/${id}/preview`, { versionId: play || undefined }), [id, play]);
  if (v.error && !d) return <ErrorBanner onRetry={v.reload}>{v.error}</ErrorBanner>;
  if (!d) return <div className="h-64 animate-pulse rounded-xl bg-ink-100" />;
  const f = d.file;
  const playable = f?.processingStatus === "ready" || d.publishedVersionId;
  const act = (fn) => run(fn).then((ok) => ok && reload());
  return (
    <div className="flex flex-col gap-5">
      {playable ? <VideoPlayer key={`${play}-${f.id}-${f.processedAt}`} title={d.title} start={start} api={previewApi} preview poster={`${API_BASE}${A}/videos/${d.id}/thumb?${new URLSearchParams({ version: f.processingStatus === "ready" ? f.id : d.publishedVersionId, t: f.customThumb ? 1 : 0 })}`} />
        : <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-xl bg-ink-100 px-6 text-center text-sm text-ink-600">
            {d.status === "failed" ? <><Icon name="AlertTriangle" className="h-8 w-8 text-red-600" /><p className="max-w-md">{f?.error || "The upload failed."}</p></> : <><Icon name="Loader2" className="h-8 w-8 animate-spin text-brand-600" /><p>{d.uploadStatus === "uploading" ? "The file is being uploaded." : `Processing: ${f?.progress ?? 0}%`}</p></>}
          </div>}
      {f && <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <State label="Upload" s={d.uploadStatus} />
        <State label="Processing" s={d.processingStatus} extra={d.processingStatus === "processing" ? ` ${f.progress}%` : ""} />
        <State label="Publishing" s={d.publishingStatus} />
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">{[["Length", clock(f.durationMs)], ["File size", fileSize(f.bytes)], ["Picture", f.width ? `${f.width} × ${f.height}` : "–"], ["Uploaded", dt(f.uploadedAt || f.createdAt)], ["Qualities", f.renditions.map((r) => `${r.height}p`).join(", ") || "–"]].map(([k, val]) => <div key={k}><dt className="text-[11px] font-semibold text-ink-500">{k}</dt><dd className="text-ink-800">{val}</dd></div>)}</dl>
      </div>}
      {d.replacementWaiting && f?.processingStatus === "ready" && <Notice tone="amber" icon="Info">A newer file is ready. Learners still see version {d.versions.find((x) => x.published)?.version} until you publish it.</Notice>}
      {d.status === "failed" && f?.processingStatus === "failed" && d.live && <Notice tone="amber">Learners still see the last published file.</Notice>}
      <ErrorBanner>{error}</ErrorBanner>
      <div className="flex flex-wrap gap-2">
        {can.publish && d.publishingStatus !== "archived" && f?.processingStatus === "ready" && (!d.live || d.hasChanges) && <Btn variant="primary" icon="Send" onClick={() => setDialog("publish")}>{d.live ? "Publish changes" : "Publish"}</Btn>}
        {can.edit && d.publishingStatus !== "archived" && <Btn icon="Upload" onClick={() => setTab("replace")}>Replace file</Btn>}
        {can.edit && ["failed", "ready"].includes(d.processingStatus) && f?.uploadStatus === "uploaded" && <Btn icon="RefreshCw" disabled={busy} onClick={() => act(() => send(`/videos/${d.id}/retry`))}>{d.processingStatus === "failed" ? "Retry processing" : "Process again"}</Btn>}
        {can.publish && d.publishingStatus !== "archived" && <Btn icon="Archive" onClick={() => setDialog("archive")}>Archive</Btn>}
        {can.publish && d.publishingStatus === "archived" && <Btn icon="Undo2" disabled={busy} onClick={() => act(() => send(`/videos/${d.id}/status`, { status: "draft" }))}>Take out of archive</Btn>}
        {can.edit && d.canDelete && <Btn variant="danger" icon="Trash2" onClick={() => setDialog("delete")}>Delete</Btn>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "details", label: "Details" }, { id: "lessons", label: "Lessons", count: d.lessons.length }, { id: "captions", label: "Subtitles", count: d.captions.length }, { id: "files", label: "File versions", count: d.versions.length }, { id: "published", label: "Publications" }, { id: "history", label: "History" }, ...(tab === "replace" ? [{ id: "replace", label: "Replace file" }] : [])]} />
      {tab === "details" && <DetailsTab key={d.id} d={d} can={can} reload={reload} />}
      {tab === "lessons" && <LessonsTab d={d} tree={tree} can={can} reload={reload} />}
      {tab === "captions" && <CaptionsTab d={d} can={can} reload={reload} />}
      {tab === "files" && (
        <ul className="divide-y divide-ink-100">
          {d.versions.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
              <span className="font-semibold text-ink-900">Version {x.version}</span>
              {x.published && <Pill tone="green">Learners see this</Pill>}
              {x.current && !x.published && <Pill tone="blue">Newest</Pill>}
              <span className="min-w-0 flex-1 basis-48 truncate text-ink-600" title={x.fileName}>{x.fileName} · {clock(x.durationMs)} · {fileSize(x.bytes)}{x.uploadedBy ? ` · ${x.uploadedBy}` : ""} · {dt(x.createdAt)}</span>
              {x.filesRemovedAt ? <span className="text-xs text-ink-500">Files removed</span> : <span className="flex gap-1">
                {x.processingStatus === "ready" && <Btn size="sm" variant="ghost" onClick={() => setPlay(x.id)}>Play above</Btn>}
                {can.edit && !x.current && !x.keptForLearners && <Btn size="sm" variant="ghost" disabled={busy} onClick={() => act(() => send(`/videos/${d.id}/versions/${x.id}/files`, {}, "DELETE"))}>Free space</Btn>}
              </span>}
            </li>
          ))}
        </ul>
      )}
      {tab === "published" && <Versions key={d.publishedAt} type="video" id={d.id} onRestored={reload} />}
      {tab === "history" && <ol className="divide-y divide-ink-100">{d.history.map((h) => <li key={h.id} className="flex flex-wrap gap-x-4 py-2 text-sm"><span className="font-semibold text-ink-900">{HISTORY[h.action] || h.action.replace(/_/g, " ")}</span><span className="min-w-0 flex-1 basis-40 text-ink-600">{[h.details?.version && `version ${h.details.version}`, h.details?.file && typeof h.details.file === "string" && h.details.file, h.details?.lesson, h.details?.error, h.details?.label, h.reason].filter(Boolean).join(" · ")}</span><span className="text-xs text-ink-500">{h.by} · {dt(h.at)}</span></li>)}</ol>}
      {tab === "replace" && <UploadPanel tree={tree} replaceId={d.id} onStarted={() => setTab("files")} onCancel={() => setTab("details")} />}
      <PublishDialog open={dialog === "publish"} onClose={() => setDialog("")} title={`Publish “${d.title}”`} live={d.live && d.lessons.some((l) => l.status === "published")} learners={d.live && d.lessons.some((l) => l.status === "published") ? 1 : 0} reset onPublish={async (body) => (await send(`/videos/${d.id}/publish`, body), reload())} />
      <ConfirmDialog open={dialog === "archive"} onClose={() => setDialog("")} title="Archive this video?" confirm="Archive" onConfirm={async () => (await send(`/videos/${d.id}/status`, { status: "archived" }), reload())}><p>It leaves the library. Its files and history are kept, and you can take it out of the archive.</p></ConfirmDialog>
      <ConfirmDialog open={dialog === "delete"} onClose={() => setDialog("")} title="Delete this video?" confirm="Delete permanently" danger onConfirm={async () => (await send(`/videos/${d.id}`, {}, "DELETE"), onDeleted?.())}><p>The uploaded file and its processed copies are deleted from the server. This cannot be undone.</p>{d.lessons.length > 0 && <p>It is removed from: {d.lessons.map((l) => l.title).join(", ")}.</p>}</ConfirmDialog>
    </div>
  );
}

function DetailsTab({ d, can, reload }) {
  const { f, setF, bind, dirty } = useForm({ title: d.title, description: d.description, language: d.language, sortOrder: d.sortOrder }, `${d.id}-${d.title}-${d.language}-${d.sortOrder}-${d.description}`);
  const { run, busy, error } = useRun();
  const thumb = useRef(null);
  const upload = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    if (await run(() => apiFetch(`${A}/videos/${d.id}/thumb`, { method: "POST", form }))) reload();
  };
  return (
    <form onSubmit={async (e) => (e.preventDefault(), (await run(() => send(`/videos/${d.id}`, f, "PUT"))) && reload())}>
      <fieldset disabled={!can.edit} className="flex flex-col gap-4">
        <Field label="Title"><input className={inputCls} maxLength={200} {...bind("title")} /></Field>
        <Field label="Description"><textarea className={inputCls} rows={3} maxLength={5000} {...bind("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Language"><Languages value={f.language} onChange={(language) => setF({ ...f, language })} /></Field>
          <Field label="Display order in the library" hint="Higher numbers are listed first"><input type="number" min="0" className={inputCls} {...bind("sortOrder")} /></Field>
        </div>
        <ErrorBanner>{error}</ErrorBanner>
        {can.edit && <div className="flex flex-wrap items-center gap-2">
          <SaveButton busy={busy} dirty={dirty} error={error} />
          <input ref={thumb} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" aria-label="Thumbnail image" onChange={(e) => upload(e.target.files[0])} />
          <Btn icon="Upload" disabled={busy || !d.file} onClick={() => thumb.current.click()}>Own thumbnail</Btn>
          {d.file?.customThumb && <Btn variant="ghost" disabled={busy} onClick={async () => (await run(() => send(`/videos/${d.id}/thumb`, {}, "DELETE"))) && reload()}>Use automatic thumbnail</Btn>}
        </div>}
      </fieldset>
    </form>
  );
}

function LessonsTab({ d, tree, can, reload }) {
  const [lesson, setLesson] = useState("");
  const { run, busy, error } = useRun();
  const go = async (body) => (await run(() => send(`/videos/${d.id}/assign`, body))) && (setLesson(""), reload(), tree.reload());
  return (
    <div className="flex flex-col gap-4">
      {d.lessons.length ? <ul className="divide-y divide-ink-100">{d.lessons.map((l) => <li key={l.id} className="flex items-center justify-between gap-3 py-2 text-sm"><span><Link to={`/admin/university/lessons/${l.id}`} className="font-semibold text-brand-700 hover:underline">{l.title}</Link><span className="block text-xs text-ink-500">{l.course} › {l.module}</span></span><Status s={l.status} /></li>)}</ul> : <p className="text-sm text-ink-500">Not assigned to a lesson yet.</p>}
      {can.edit && <>
        <div className="flex flex-col gap-2 sm:flex-row"><LessonSelect tree={tree} value={lesson} onChange={setLesson} empty="Choose a lesson" /><Btn variant="primary" disabled={!lesson || busy} onClick={() => go({ lessonId: lesson })}>{d.lessons.length ? "Move here" : "Assign"}</Btn>{d.lessons.length > 0 && <Btn disabled={!lesson || busy} onClick={() => go({ lessonId: lesson, mode: "also" })}>Use in both</Btn>}</div>
        <p className="text-xs text-ink-500">In a published lesson the change becomes visible after you publish that lesson again.</p>
        {d.lessons.length > 0 && <div><Btn size="sm" variant="ghost" disabled={busy} onClick={() => go({ lessonId: null })}>Remove from {d.lessons.length === 1 ? "its lesson" : "all lessons"}</Btn></div>}
      </>}
      <ErrorBanner>{error}</ErrorBanner>
    </div>
  );
}

// ── Subtitles ──
const fmt = (ms) => {
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
};
function CaptionsTab({ d, can, reload }) {
  const [edit, setEdit] = useState(null); // caption row | "new"
  const [lang, setLang] = useState("en");
  const file = useRef(null);
  const { run, busy, error } = useRun();
  const add = async (f) => {
    if (!f) return;
    if (await run(async () => send(`/videos/${d.id}/captions`, { language: lang, label: languageName(lang), vtt: await f.text() }, "PUT"))) reload();
    file.current.value = "";
  };
  if (edit) return <CaptionEditor d={d} caption={edit === "new" ? { language: lang, label: languageName(lang), vtt: "" } : edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), reload())} />;
  return (
    <div className="flex flex-col gap-4">
      {d.captions.length ? <ul className="divide-y divide-ink-100">{d.captions.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-3 py-2 text-sm"><span className="flex-1 font-semibold text-ink-900">{c.label} <span className="font-normal text-ink-500">({c.language}, {c.cues} captions)</span> {c.isDefault && <Pill>Default</Pill>}</span>
          {can.edit && <span className="flex gap-1"><Btn size="sm" icon="Pencil" onClick={() => setEdit(c)}>Edit</Btn>{!c.isDefault && <Btn size="sm" variant="ghost" disabled={busy} onClick={async () => (await run(() => send(`/videos/${d.id}/captions`, { ...c, isDefault: true }, "PUT"))) && reload()}>Make default</Btn>}<Btn size="sm" variant="ghost" disabled={busy} onClick={async () => (await run(() => send(`/videos/${d.id}/captions/${c.language}`, {}, "DELETE"))) && reload()}>Remove</Btn></span>}
        </li>))}</ul> : <p className="text-sm text-ink-500">No subtitles yet.</p>}
      {can.edit && <div className="flex flex-col gap-2 sm:flex-row sm:items-center"><Languages value={lang} onChange={setLang} className="sm:w-44" /><input ref={file} type="file" accept=".vtt,.srt" className="hidden" aria-label="Subtitle file" onChange={(e) => add(e.target.files[0])} /><Btn icon="Upload" disabled={busy} onClick={() => file.current.click()}>Upload .vtt or .srt</Btn><Btn icon="Pencil" disabled={d.captions.some((c) => c.language === lang)} onClick={() => setEdit("new")}>Write by hand</Btn></div>}
      <ErrorBanner>{error}</ErrorBanner>
      {d.live && <p className="text-xs text-ink-500">Learners get changed subtitles after “Publish changes”.</p>}
    </div>
  );
}
function parseLocal(vtt) {
  return vtt.split(/\n{2,}/).filter((b) => b.includes("-->")).map((b, i) => {
    const lines = b.trim().split("\n");
    const k = lines.findIndex((l) => l.includes("-->"));
    const [a, z] = lines[k].split("-->").map((x) => x.trim());
    return { id: i, start: a, end: z, text: lines.slice(k + 1).join("\n") };
  });
}
function CaptionEditor({ d, caption, onClose, onSaved }) {
  const first = useMemo(() => {
    const c = parseLocal(caption.vtt);
    return c.length ? c : [{ id: 0, start: "00:00:00.000", end: "00:00:04.000", text: "" }];
  }, [caption]);
  const [cues, setCues] = useState(first);
  const [n, setN] = useState(1000);
  const { run, busy, error } = useRun();
  const set = (id, p) => setCues((c) => c.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const ms = (t) => (/^(\d+):(\d+):(\d+)\.(\d{3})$/.exec(t) || []).slice(1).reduce((s, x, i) => s + Number(x) * [3600000, 60000, 1000, 1][i], 0);
  const add = (after) => {
    const from = ms(cues[after]?.end || "00:00:00.000");
    setCues((c) => [...c.slice(0, after + 1), { id: n, start: fmt(from), end: fmt(from + 3000), text: "" }, ...c.slice(after + 1)]);
    setN(n + 1);
  };
  const save = async () => {
    const vtt = `WEBVTT\n\n${cues.filter((c) => c.text.trim()).map((c) => `${c.start} --> ${c.end}\n${c.text.trim()}`).join("\n\n")}`;
    if (await run(() => send(`/videos/${d.id}/captions`, { language: caption.language, label: caption.label, vtt, isDefault: caption.isDefault }, "PUT"))) onSaved();
  };
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-bold text-ink-900">{caption.label} subtitles</h3>
      <ol className="flex max-h-[55vh] flex-col gap-2 overflow-y-auto pr-1">
        {cues.map((c, i) => (
          <li key={c.id} className="grid grid-cols-[7.5rem_1fr_auto] gap-2 rounded-lg border border-ink-100 p-2">
            <div className="flex flex-col gap-1"><input aria-label={`Caption ${i + 1} start`} className={`${inputCls} px-2 py-1 font-mono text-xs`} value={c.start} onChange={(e) => set(c.id, { start: e.target.value })} /><input aria-label={`Caption ${i + 1} end`} className={`${inputCls} px-2 py-1 font-mono text-xs`} value={c.end} onChange={(e) => set(c.id, { end: e.target.value })} /></div>
            <textarea aria-label={`Caption ${i + 1} text`} rows={2} className={inputCls} value={c.text} onChange={(e) => set(c.id, { text: e.target.value })} />
            <div className="flex flex-col"><Btn size="sm" variant="ghost" icon="Plus" aria-label="Add a caption after this one" onClick={() => add(i)} /><Btn size="sm" variant="ghost" icon="Trash2" aria-label={`Remove caption ${i + 1}`} disabled={cues.length === 1} onClick={() => setCues((x) => x.filter((y) => y.id !== c.id))} /></div>
          </li>
        ))}
      </ol>
      <ErrorBanner>{error}</ErrorBanner>
      <div className="flex gap-2"><Btn variant="primary" icon="Save" disabled={busy || !cues.some((c) => c.text.trim())} onClick={save}>Save subtitles</Btn><Btn onClick={onClose}>Cancel</Btn></div>
    </div>
  );
}
