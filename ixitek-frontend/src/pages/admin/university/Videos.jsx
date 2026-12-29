// Admin → Ixitek University → Video library
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { API_BASE } from "../../../lib/api.js";
import { clock, fileSize } from "../../../lib/university.js";
import { UPLOAD_EVENT } from "../../../lib/uploadManager.js";
import { Btn, Card, Drawer, ErrorBanner, PageHeader, Pagination, SearchInput, Table, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, LessonSelect, Scope, Status, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import UploadPanel from "../../../components/admin/university/UploadPanel.jsx";
import VideoDetail from "../../../components/admin/university/VideoDetail.jsx";

const PAGE = 25;
export default function Videos() {
  const can = useCan();
  const tree = useTree();
  const [params, setParams] = useSearchParams();
  const open = params.get("open");
  const [status, setStatus] = useState(params.get("status") || "");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [scope, setScope] = useState({ course: "", module: "", lesson: "" });
  const [free, setFree] = useState(false);
  const [page, setPage] = useState(1);
  const [uploading, setUploading] = useState(false);
  const [picked, setPicked] = useState({}); // videoId → lessonId ("" = selected, no lesson yet)
  useEffect(() => setPage(1), [status, dq, scope, free]);
  const list = useApi(`${A}/videos?${new URLSearchParams({ page, limit: PAGE, status, q: dq, ...scope, ...(free && { unassigned: 1 }) })}`);
  const { run, busy, error } = useRun();
  const rows = list.data?.videos;
  const working = rows?.some((v) => ["uploading", "processing"].includes(v.status));
  const { reload } = list;
  const refresh = useCallback(() => (reload(), tree.reload()), [reload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    window.addEventListener(UPLOAD_EVENT, refresh);
    const t = working ? setInterval(reload, 4000) : null;
    return () => (window.removeEventListener(UPLOAD_EVENT, refresh), clearInterval(t));
  }, [refresh, reload, working]);
  const show = (id) => setParams((p) => (id ? p.set("open", id) : p.delete("open"), p), { replace: true });
  const ids = Object.keys(picked);
  const bulk = async () => {
    const assignments = ids.filter((id) => picked[id]).map((videoId) => ({ videoId, lessonId: picked[videoId] }));
    if (await run(() => send("/videos/bulk-assign", { assignments }))) (setPicked({}), refresh());
  };
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="Film" title="Video library" subtitle="Videos are stored privately and streamed encrypted to signed-in learners only." actions={can.edit && <Btn variant="primary" icon="Upload" onClick={() => setUploading((v) => !v)}>Upload videos</Btn>} />
      {uploading && <Card title="Upload videos" actions={<Btn size="sm" variant="ghost" icon="X" aria-label="Close upload form" onClick={() => setUploading(false)} />}><UploadPanel tree={tree} onStarted={() => setUploading(false)} /></Card>}
      <div className="flex flex-col gap-2 xl:flex-row xl:flex-wrap">
        <SearchInput value={q} onChange={setQ} placeholder="Search title or file name" className="xl:w-72" />
        <select className={`${inputCls} xl:w-44`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All but archived</option>{["uploading", "processing", "ready", "failed", "published", "archived"].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select>
        <Scope tree={tree} value={scope} onChange={setScope} />
        <label className="flex items-center gap-2 text-sm text-ink-700"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={free} onChange={(e) => setFree(e.target.checked)} /> Not assigned</label>
      </div>
      <ErrorBanner onRetry={list.reload}>{list.error}</ErrorBanner>
      {can.edit && ids.length > 0 && (
        <Card title={`Assign ${ids.length} ${ids.length === 1 ? "video" : "videos"} to lessons`} actions={<Btn size="sm" variant="ghost" onClick={() => setPicked({})}>Clear</Btn>}>
          <ul className="flex flex-col gap-2">{ids.map((id) => <li key={id} className="grid items-center gap-2 text-sm sm:grid-cols-2"><span className="truncate font-semibold">{rows?.find((v) => v.id === id)?.title || `Video ${id}`}</span><LessonSelect tree={tree} value={picked[id]} onChange={(l) => setPicked({ ...picked, [id]: l })} empty="Choose a lesson" /></li>)}</ul>
          <div className="mt-3 flex flex-col gap-3"><ErrorBanner>{error}</ErrorBanner><div><Btn variant="primary" disabled={busy || !ids.some((id) => picked[id])} onClick={bulk}>Assign</Btn></div></div>
        </Card>
      )}
      <Table loading={list.loading} rows={rows} onRowClick={(v) => show(v.id)} empty={status || dq || scope.course || free ? "No video matches." : "No videos yet. Upload the first one."} columns={[
        ...(can.edit ? [{ key: "pick", label: "", render: (v) => <input type="checkbox" aria-label={`Select ${v.title}`} className="h-4 w-4 accent-brand-600" disabled={v.status === "archived"} checked={v.id in picked} onClick={(e) => e.stopPropagation()} onChange={(e) => setPicked((p) => { const n = { ...p }; if (e.target.checked) n[v.id] = v.lessons[0]?.id || ""; else delete n[v.id]; return n; })} /> }] : []),
        { key: "title", label: "Video", render: (v) => <div className="flex items-center gap-3">{v.file?.hasThumb ? <img src={`${API_BASE}${A}/videos/${v.id}/thumb?v=${v.file.id}${v.file.customThumb ? "c" : ""}`} alt="" loading="lazy" className="h-10 w-[4.5rem] shrink-0 rounded object-cover" /> : <span className="flex h-10 w-[4.5rem] shrink-0 items-center justify-center rounded bg-ink-100 text-ink-300"><Icon name="Film" className="h-4 w-4" /></span>}<div className="min-w-0"><button type="button" onClick={(e) => (e.stopPropagation(), show(v.id))} className="focus-ring line-clamp-1 rounded text-left font-semibold text-ink-900 hover:text-brand-700">{v.title}</button><div className="line-clamp-1 text-[11px] text-ink-500">{v.file?.fileName}</div></div></div> },
        { key: "status", label: "Status", render: (v) => <div className="flex flex-col items-start gap-1"><Status s={v.status} />{v.status === "processing" && <span className="text-[11px] tabular-nums text-ink-500">{v.file.progress}%</span>}{v.replacementWaiting && v.status === "ready" && <span className="text-[11px] text-amber-800">Replacement to publish</span>}{v.status === "failed" && <span className="line-clamp-2 max-w-56 text-[11px] text-red-700">{v.file?.error}</span>}</div> },
        { key: "lessons", label: "Lesson", render: (v) => (v.lessons.length ? <div className="text-xs">{v.lessons.slice(0, 2).map((l) => <div key={l.id}><span className="font-semibold text-ink-800">{l.title}</span> <span className="text-ink-500">{l.course}</span></div>)}{v.lessons.length > 2 && <span className="text-ink-500">and {v.lessons.length - 2} more</span>}</div> : <span className="text-xs text-ink-400">Not assigned</span>) },
        { key: "duration", label: "Length", align: "right", render: (v) => clock(v.file?.durationMs) },
        { key: "bytes", label: "Size", align: "right", render: (v) => <span className="whitespace-nowrap">{v.file ? fileSize(v.file.bytes) : "–"}</span> },
        { key: "createdAt", label: "Uploaded", render: (v) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(v.file?.uploadedAt || v.createdAt)}</span> },
      ]} />
      <Pagination page={page} limit={PAGE} total={list.data?.total} onPage={setPage} />
      <Drawer open={Boolean(open)} onClose={() => show(null)} title={rows?.find((v) => v.id === open)?.title || "Video"} width="max-w-3xl">{open && <VideoDetail key={open} id={open} tree={tree} onChanged={refresh} onDeleted={() => (show(null), refresh())} />}</Drawer>
    </div>
  );
}
