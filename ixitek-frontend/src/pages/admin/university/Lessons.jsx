// Admin → Ixitek University → Lesson management
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Btn, ErrorBanner, Field, Modal, PageHeader, SearchInput, Table, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, Scope, Sortable, Status, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import { LessonFacts } from "./ModuleList.jsx";

export default function Lessons() {
  const can = useCan();
  const navigate = useNavigate();
  const tree = useTree();
  const [scope, setScope] = useState({ course: "", module: "" });
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const list = useApi(`${A}/lessons?${new URLSearchParams({ course: scope.course, module: scope.module, status, q: dq })}`);
  const [creating, setCreating] = useState(false);
  const [into, setInto] = useState({ course: "", module: "" });
  const [title, setTitle] = useState("");
  const { run, busy, error } = useRun();
  const rows = list.data?.lessons;
  const sorting = scope.module && !status && !dq;
  const create = async (e) => {
    e.preventDefault();
    const r = await run(() => send(`/modules/${into.module}/lessons`, { title }));
    if (r) navigate(`/admin/university/lessons/${r.id}`);
  };
  const line = (l) => (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60"><Link to={`/admin/university/lessons/${l.id}`} className="font-semibold text-ink-900 hover:text-brand-700">{l.title}</Link><LessonFacts l={l} /></div>
      <Status s={l.status} changes={l.hasChanges} at={l.publishAt} />
    </div>
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="PlayCircle" title="Lesson management" subtitle="Every lesson has its own video and exam. Choose a module to change the lesson order." actions={can.edit && <Btn variant="primary" icon="Plus" onClick={() => (setInto(scope), setTitle(""), setCreating(true))}>New lesson</Btn>} />
      <div className="flex flex-col gap-2 xl:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Search lessons" className="xl:w-64" /><Scope tree={tree} levels={2} value={scope} onChange={setScope} /><select className={`${inputCls} xl:w-44`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Draft and published</option><option value="published">Published</option><option value="draft">Draft</option><option value="archived">Archived</option></select></div>
      <ErrorBanner onRetry={list.reload}>{list.error}</ErrorBanner>
      {sorting && rows?.length > 0 ? <Sortable items={rows} disabled={!can.edit} onSave={async (ids) => (await send(`/modules/${scope.module}/lessons/order`, { ids }, "PUT"), list.reload())}>{line}</Sortable> : (
        <Table loading={list.loading} rows={rows} onRowClick={(l) => navigate(`/admin/university/lessons/${l.id}`)} empty="No lessons here yet." columns={[
          { key: "title", label: "Lesson", render: (l) => <div><Link to={`/admin/university/lessons/${l.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-ink-900 hover:text-brand-700">{l.title}</Link><LessonFacts l={l} /></div> },
          { key: "course", label: "Course", render: (l) => <div className="text-xs"><div className="font-semibold text-ink-800">{l.course}</div><div className="text-ink-500">{l.module}</div></div> },
          { key: "status", label: "Status", render: (l) => <Status s={l.status} changes={l.hasChanges} at={l.publishAt} /> },
          { key: "updatedAt", label: "Changed", render: (l) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(l.updatedAt)}</span> },
        ]} />
      )}
      <Modal open={creating} onClose={() => setCreating(false)} title="New lesson" footer={<><Btn onClick={() => setCreating(false)}>Cancel</Btn><Btn variant="primary" type="submit" form="new-lesson" disabled={busy || !into.module || !title.trim()}>Create draft</Btn></>}>
        <form id="new-lesson" onSubmit={create} className="flex flex-col gap-3">
          <Field label="Course and module"><Scope tree={tree} levels={2} all={false} value={into} onChange={setInto} /></Field>
          <Field label="Lesson title"><input className={inputCls} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <ErrorBanner>{error}</ErrorBanner>
        </form>
      </Modal>
    </div>
  );
}
