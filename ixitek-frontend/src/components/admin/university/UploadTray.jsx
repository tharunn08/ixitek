// UploadTray — running video uploads, visible on every admin page.
import { useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { cancelUpload, dismissUpload, isActive, retryUpload, useUploads } from "../../../lib/uploadManager.js";

const TEXT = { queued: "Waiting", uploading: "Uploading", finishing: "Checking the file", processing: "Processing", done: "Ready", failed: "Processing failed", error: "Upload stopped" };

export function UploadRow({ item: i }) {
  const bad = ["failed", "error"].includes(i.status);
  const pct = i.status === "processing" ? i.processing : i.percent;
  return (
    <li className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-800" title={i.name}>{i.title}</span>
        {i.status === "error" && <button type="button" onClick={() => retryUpload(i.key)} className="focus-ring rounded text-xs font-semibold text-brand-700 hover:underline">Continue</button>}
        {["queued", "uploading", "error"].includes(i.status) ? (
          <button type="button" onClick={() => cancelUpload(i.key)} className="focus-ring rounded p-0.5 text-ink-400 hover:text-red-600" aria-label={`Cancel upload of ${i.title}`}><Icon name="X" className="h-4 w-4" /></button>
        ) : !isActive(i) && <button type="button" onClick={() => dismissUpload(i.key)} className="focus-ring rounded p-0.5 text-ink-400 hover:text-ink-700" aria-label={`Remove ${i.title} from this list`}><Icon name="X" className="h-4 w-4" /></button>}
      </div>
      {["uploading", "finishing", "processing"].includes(i.status) && (
        <div role="progressbar" aria-label={`${TEXT[i.status]} ${i.title}`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-ink-100"><div className={`h-full ${i.status === "processing" ? "bg-amber-500" : "bg-brand-600"}`} style={{ width: `${pct}%` }} /></div>
      )}
      <p className={`text-xs ${bad ? "text-red-700" : i.status === "done" ? "text-emerald-700" : "text-ink-500"}`}>
        {TEXT[i.status]}{["uploading", "processing"].includes(i.status) ? ` ${pct}%` : ""}{i.status === "done" && i.live ? " and published" : ""}{bad && i.error ? `: ${i.error}` : ""}
        {["done", "failed"].includes(i.status) && i.videoId && <> · <Link to={`/admin/university/videos?open=${i.videoId}`} className="font-semibold text-brand-700 hover:underline">Open</Link></>}
      </p>
    </li>
  );
}

export default function UploadTray() {
  const items = useUploads();
  const [open, setOpen] = useState(true);
  if (!items.length) return null;
  const busy = items.filter(isActive).length;
  return (
    <section aria-label="Video uploads" className="fixed bottom-4 right-4 z-[45] w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-ink-200 bg-white shadow-elevated">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="focus-ring flex w-full items-center justify-between bg-ink-900 px-4 py-2.5 text-left text-sm font-semibold text-white">
        {busy ? `${busy} video${busy === 1 ? "" : "s"} in progress` : "Uploads finished"}
        <Icon name="ChevronDown" className={`h-4 w-4 transition-transform ${open ? "" : "rotate-180"}`} />
      </button>
      {open && <ul className="max-h-72 divide-y divide-ink-100 overflow-y-auto" aria-live="polite">{items.map((i) => <UploadRow key={i.key} item={i} />)}</ul>}
      {open && items.some((i) => ["uploading", "queued"].includes(i.status)) && <p className="border-t border-ink-100 px-4 py-2 text-[11px] text-ink-500">Keep this tab open while uploading. Processing continues without it.</p>}
    </section>
  );
}
