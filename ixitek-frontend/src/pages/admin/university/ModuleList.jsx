// The course structure: modules with their lessons. Used on the course page
// (Contents) and on Module management.
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { clock } from "../../../lib/university.js";
import { Btn, Drawer, ErrorBanner, Field, inputCls } from "../../../components/admin/kit/index.jsx";
import { ConfirmDialog, PublishDialog, Sortable, Status, Todo, Versions, send, useCan, useForm, useRun } from "../../../components/admin/university/shared.jsx";

export default function ModuleList({ course, reload }) {
  const can = useCan();
  const [edit, setEdit] = useState(null); // module | "new"
  const [pub, setPub] = useState(null);
  const [hide, setHide] = useState(null); // { m, status }
  const [showArchived, setShowArchived] = useState(false);
  const modules = course.modules.filter((m) => m.status !== "archived");
  const archived = course.modules.filter((m) => m.status === "archived");
  return (
    <div className="flex flex-col gap-4">
      {!modules.length && <p className="rounded-xl border border-dashed border-ink-200 bg-white px-6 py-10 text-center text-sm text-ink-500">No modules yet. A module groups the lessons of one topic.</p>}
      <Sortable items={modules} disabled={!can.edit} onSave={async (ids) => (await send(`/courses/${course.id}/modules/order`, { ids }, "PUT"), reload())}>
        {(m, i) => (
          <div className="p-4">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-ink-900">{i + 1}. {m.title}</h3><Status s={m.status} changes={m.hasChanges} /></div>
                {m.description && <p className="mt-1 line-clamp-2 max-w-prose text-sm text-ink-600">{m.description}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {can.edit && <Btn size="sm" icon="Pencil" onClick={() => setEdit(m)}>Edit</Btn>}
                {can.publish && (m.status === "draft" || m.hasChanges) && <Btn size="sm" variant="primary" onClick={() => setPub(m)}>{m.status === "draft" ? "Publish" : "Publish changes"}</Btn>}
                {can.publish && m.status === "published" && <Btn size="sm" variant="ghost" onClick={() => setHide({ m, status: "draft" })}>Unpublish</Btn>}
                {can.publish && m.status !== "published" && <Btn size="sm" variant="ghost" icon="Archive" onClick={() => setHide({ m, status: "archived" })}>Remove</Btn>}
              </div>
            </div>
            <Lessons module={m} reload={reload} can={can} />
          </div>
        )}
      </Sortable>
      {can.edit && <div><Btn icon="Plus" variant={modules.length ? "secondary" : "primary"} onClick={() => setEdit("new")}>Add module</Btn></div>}
      {archived.length > 0 && (
        <div className="text-sm">
          <button type="button" className="focus-ring rounded font-semibold text-ink-600 hover:text-brand-700" onClick={() => setShowArchived((v) => !v)}>{showArchived ? "Hide" : "Show"} removed modules ({archived.length})</button>
          {showArchived && <ul className="mt-2 flex flex-col gap-2">{archived.map((m) => <li key={m.id} className="flex items-center justify-between gap-3 rounded-lg border border-ink-100 bg-white px-4 py-2">{m.title}{can.publish && <Btn size="sm" onClick={() => setHide({ m, status: "draft", back: true })}>Bring back as draft</Btn>}</li>)}</ul>}
        </div>
      )}
      <Drawer open={Boolean(edit)} onClose={() => setEdit(null)} title={edit === "new" ? "New module" : "Edit module"}>
        {edit && <ModuleForm key={edit.id || "new"} module={edit === "new" ? null : edit} courseId={course.id} onDone={() => (setEdit(null), reload())} onRestored={reload} />}
      </Drawer>
      <PublishDialog open={Boolean(pub)} onClose={() => setPub(null)} title={`Publish “${pub?.title}”`} live={course.status === "published"} learners={course.learners - course.completed} ready onPublish={async (body) => (await send(`/modules/${pub.id}/publish`, body), reload())} />
      <ConfirmDialog open={Boolean(hide)} onClose={() => setHide(null)} title={hide?.back ? `Bring back “${hide?.m.title}”?` : hide?.status === "archived" ? `Remove “${hide?.m.title}”?` : `Unpublish “${hide?.m.title}”?`} confirm={hide?.back ? "Bring back" : hide?.status === "archived" ? "Remove" : "Unpublish"} danger={!hide?.back} onConfirm={async () => (await send(`/modules/${hide.m.id}/status`, { status: hide.status }), reload())}>
        <p>{hide?.back ? "It returns as a draft, with its lessons." : hide?.status === "archived" ? "The module and its lessons leave the course. Learner records are kept, and you can bring it back." : "Learners no longer see this module and its lessons. Their progress and exam results are kept."}</p>
      </ConfirmDialog>
    </div>
  );
}

function Lessons({ module: m, reload, can }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const { run, busy, error } = useRun();
  const rows = m.lessons.filter((l) => l.status !== "archived");
  const add = async (e) => {
    e.preventDefault();
    const r = await run(() => send(`/modules/${m.id}/lessons`, { title }));
    if (r) navigate(`/admin/university/lessons/${r.id}`);
  };
  return (
    <div className="mt-4">
      {rows.length > 0 && (
        <Sortable items={rows} disabled={!can.edit} onSave={async (ids) => (await send(`/modules/${m.id}/lessons/order`, { ids }, "PUT"), reload())}>
          {(l) => (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1 basis-52">
                <Link to={`/admin/university/lessons/${l.id}`} className="text-sm font-semibold text-ink-900 hover:text-brand-700">{l.title}</Link>
                <LessonFacts l={l} />
              </div>
              <Status s={l.status} changes={l.hasChanges} at={l.publishAt} />
            </div>
          )}
        </Sortable>
      )}
      <ErrorBanner>{error}</ErrorBanner>
      {can.edit && (adding ? (
        <form onSubmit={add} className="mt-2 flex gap-2"><input autoFocus aria-label="Lesson title" placeholder="Lesson title" className={inputCls} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /><Btn type="submit" variant="primary" disabled={busy || !title.trim()}>Add</Btn><Btn variant="ghost" onClick={() => setAdding(false)}>Cancel</Btn></form>
      ) : <Btn size="sm" variant="ghost" icon="Plus" className="mt-2" onClick={() => setAdding(true)}>Add lesson</Btn>)}
    </div>
  );
}
export function LessonFacts({ l }) {
  return (
    <>
      <p className="flex flex-wrap gap-x-3 text-xs text-ink-500">
        <span className="inline-flex items-center gap-1"><Icon name="Film" className="h-3 w-3" /> {l.video ? (l.video.durationMs ? clock(l.video.durationMs) : `Video ${l.video.status}`) : "No video"}</span>
        <span className="inline-flex items-center gap-1"><Icon name="ListChecks" className="h-3 w-3" /> {l.completionRule === "video_only" ? "No exam" : `${l.exam.questions} questions, pass ${l.exam.passPercent}%`}</span>
        {l.resources > 0 && <span>{l.resources} downloads</span>}
      </p>
      {l.status === "draft" && <Todo problems={l.problems} />}
      {l.publishError && <p className="text-xs text-red-700">Scheduled publication failed: {l.publishError}</p>}
    </>
  );
}

function ModuleForm({ module: m, courseId, onDone, onRestored }) {
  const { f, bind } = useForm({ title: m?.title || "", description: m?.description || "", objectives: (m?.objectives || []).join("\n") }, `${m?.id}-${m?.updatedAt}`);
  const { run, busy, error } = useRun();
  const save = async (e) => {
    e.preventDefault();
    if (await run(() => (m ? send(`/modules/${m.id}`, f, "PUT") : send(`/courses/${courseId}/modules`, f)))) onDone();
  };
  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={save} className="flex flex-col gap-4">
        <Field label="Title"><input autoFocus className={inputCls} maxLength={200} {...bind("title")} /></Field>
        <Field label="Description"><textarea className={inputCls} rows={4} {...bind("description")} /></Field>
        <Field label="Learning objectives" hint="One per line"><textarea className={inputCls} rows={5} {...bind("objectives")} /></Field>
        <ErrorBanner>{error}</ErrorBanner>
        <div><Btn type="submit" variant="primary" icon="Save" disabled={busy || !f.title.trim()}>{m ? "Save draft" : "Add module"}</Btn></div>
      </form>
      {m && <section><h3 className="mb-2 text-sm font-bold text-ink-900">Version history</h3><Versions type="module" id={m.id} onRestored={onRestored} /></section>}
    </div>
  );
}
