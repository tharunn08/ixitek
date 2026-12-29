// Admin → Ixitek University → Course management
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { API_BASE } from "../../../lib/api.js";
import { DIFFICULTY, plural, price } from "../../../lib/university.js";
import { Btn, ErrorBanner, Field, Modal, PageHeader, SearchInput, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, Sortable, Status, send, useCan, useRun } from "../../../components/admin/university/shared.jsx";

export default function Courses() {
  const navigate = useNavigate();
  const can = useCan();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const list = useApi(`${A}/courses?${new URLSearchParams({ status, q: dq })}`);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const { run, busy, error, setError } = useRun();
  const file = useRef(null);
  const rows = list.data?.courses;
  const create = async (e) => {
    e.preventDefault();
    const r = await run(() => send("/courses", { title }));
    if (r) navigate(`/admin/university/courses/${r.id}`);
  };
  const importFile = async (f) => {
    if (!f) return;
    const r = await run(async () => {
      let data;
      try {
        data = JSON.parse(await f.text());
      } catch {
        throw new Error("This file is not a course file (.json).");
      }
      return send("/courses/import", data);
    });
    file.current.value = "";
    if (r) navigate(`/admin/university/courses/${r.id}`);
  };
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="BookOpen" title="Course management" subtitle="Drag courses into the order learners see. Edits stay private until you publish them." actions={can.edit && <>
        <input ref={file} type="file" accept=".json,application/json" className="hidden" onChange={(e) => importFile(e.target.files[0])} aria-label="Course file" />
        <Btn icon="Upload" disabled={busy} onClick={() => file.current.click()}>Import course file</Btn>
        <Btn variant="primary" icon="Plus" onClick={() => (setTitle(""), setError(""), setCreating(true))}>New course</Btn>
      </>} />
      <div className="flex flex-col gap-2 md:flex-row">
        <SearchInput value={q} onChange={setQ} placeholder="Search courses" className="md:w-80" />
        <select className={`${inputCls} md:w-48`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Draft and published</option><option value="published">Published</option><option value="draft">Draft</option><option value="archived">Archived</option>
        </select>
      </div>
      <ErrorBanner onRetry={list.reload}>{list.error}</ErrorBanner>
      {!creating && <ErrorBanner>{error}</ErrorBanner>}
      {!rows && !list.error && <div className="h-48 animate-pulse rounded-xl bg-white" />}
      {rows && !rows.length && <p className="rounded-xl border border-dashed border-ink-200 bg-white px-6 py-12 text-center text-sm text-ink-500">{status || dq ? "No course matches." : "No courses yet. Create the first one, or import a course file."}</p>}
      {rows?.length > 0 && (
        <Sortable items={rows} disabled={!can.edit || Boolean(status || dq)} onSave={async (ids) => (await send("/courses/order", { ids }, "PUT"), list.reload())}>
          {(c) => (
            <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
              {c.thumb ? <img src={`${API_BASE}${A}/files/${c.thumb}`} alt="" className="hidden h-16 w-28 shrink-0 rounded-lg object-cover sm:block" /> : <span className="hidden h-16 w-28 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-300 sm:flex"><Icon name="BookOpen" className="h-6 w-6" /></span>}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><Link to={`/admin/university/courses/${c.id}`} className="font-semibold text-ink-900 hover:text-brand-700">{c.title}</Link><Status s={c.status} changes={c.hasChanges} at={c.publishAt} /></div>
                <p className="mt-0.5 text-xs text-ink-500">{[c.category, DIFFICULTY[c.difficulty], price(c), plural(c.modules, "module"), `${plural(c.lessons, "lesson")} (${c.liveLessons} live)`, plural(c.enrollments, "learner")].filter(Boolean).join(" · ")}</p>
                {c.publishError && <p className="mt-1 text-xs text-red-700">Scheduled publication failed: {c.publishError}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <Link to={`/university/preview/${c.id}`} className="focus-ring inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-ink-600 hover:bg-ink-100"><Icon name="Eye" className="h-3.5 w-3.5" /> Preview</Link>
                {can.edit && <Btn size="sm" icon="Copy" disabled={busy} onClick={async () => { const r = await run(() => send(`/courses/${c.id}/duplicate`)); if (r) navigate(`/admin/university/courses/${r.id}`); }}>Duplicate</Btn>}
                <Btn size="sm" icon={can.edit ? "Pencil" : "Eye"} onClick={() => navigate(`/admin/university/courses/${c.id}`)}>{can.edit ? "Edit" : "Open"}</Btn>
              </div>
            </div>
          )}
        </Sortable>
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New course" footer={<><Btn onClick={() => setCreating(false)}>Cancel</Btn><Btn variant="primary" type="submit" form="new-course" disabled={busy || !title.trim()}>Create draft</Btn></>}>
        <form id="new-course" onSubmit={create} className="flex flex-col gap-3">
          <Field label="Course name"><input autoFocus className={inputCls} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <ErrorBanner>{error}</ErrorBanner>
        </form>
      </Modal>
    </div>
  );
}
