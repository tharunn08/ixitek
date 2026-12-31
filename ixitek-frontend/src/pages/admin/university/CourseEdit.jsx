// One course: details, contents, version history and publishing.
import { useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { API_BASE, apiDownload, apiFetch } from "../../../lib/api.js";
import { Btn, Card, ErrorBanner, Field, Notice, Tabs, dt, inputCls, useApi } from "../../../components/admin/kit/index.jsx";
import { A, ConfirmDialog, PublishDialog, SaveButton, ScheduleDialog, Status, Versions, send, useCan, useForm, useRun } from "../../../components/admin/university/shared.jsx";
import ModuleList from "./ModuleList.jsx";

export default function CourseEdit() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "contents";
  const c = useApi(`${A}/courses/${id}`);
  const course = c.data?.course;
  if (c.error && !course) return <ErrorBanner onRetry={c.reload}>{c.error}</ErrorBanner>;
  if (!course) return <div className="h-64 animate-pulse rounded-xl bg-white" />;
  return (
    <div className="flex flex-col gap-5">
      <Head course={course} reload={c.reload} />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} tabs={[{ id: "contents", label: "Contents" }, { id: "details", label: "Details" }, { id: "versions", label: "Version history" }]} />
      {tab === "contents" && <ModuleList course={course} reload={c.reload} />}
      {tab === "details" && <Details key={course.id} course={course} reload={c.reload} />}
      {tab === "versions" && <Card title="Published versions"><Versions key={course.version} type="course" id={course.id} onRestored={c.reload} /></Card>}
    </div>
  );
}

function Head({ course, reload }) {
  const can = useCan();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState("");
  const { run, busy, error } = useRun();
  const drafts = course.modules.some((m) => m.status === "draft" || (m.status === "published" && m.lessons.some((l) => l.status === "draft" && !l.problems.length)));
  const active = course.learners - course.completed;
  return (
    <div className="flex flex-col gap-3 border-b border-ink-100 pb-5">
      <Link to="/admin/university/courses" className="focus-ring flex w-fit items-center gap-1 rounded text-sm text-ink-500 hover:text-brand-700"><Icon name="ArrowLeft" className="h-4 w-4" /> Courses</Link>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h1 className="font-display text-xl font-bold text-ink-900 sm:text-2xl">{course.title}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-ink-500">
            <Status s={course.status} changes={course.hasChanges} at={course.publishAt} />
            {course.version && <span>Version {course.version}</span>}
            <span>{course.learners} {course.learners === 1 ? "learner" : "learners"}</span>
            {course.status === "published" && <Link to={`/university/courses/${course.slug}`} className="font-semibold text-brand-700 hover:underline">Open public page</Link>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to={`/university/preview/${course.id}`} className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink-700 hover:border-brand-300 hover:text-brand-700"><Icon name="Eye" className="h-4 w-4" /> Preview</Link>
          {can.edit && <Btn icon="Copy" disabled={busy} onClick={async () => { const r = await run(() => send(`/courses/${course.id}/duplicate`)); if (r) navigate(`/admin/university/courses/${r.id}`); }}>Duplicate</Btn>}
          {can.edit && <Btn icon="Download" onClick={() => run(() => apiDownload(`${A}/courses/${course.id}/file`, `${course.slug}.json`))}>Course file</Btn>}
          {can.publish && course.status === "published" && <Btn onClick={() => setDialog("draft")}>Unpublish</Btn>}
          {can.publish && course.status !== "archived" && <Btn icon="Archive" onClick={() => setDialog("archived")}>Archive</Btn>}
          {can.publish && course.status === "archived" && <Btn icon="Undo2" onClick={() => setDialog("back")}>Take out of archive</Btn>}
          {can.publish && course.status !== "archived" && <Btn icon="CalendarClock" onClick={() => setDialog("schedule")}>Schedule</Btn>}
          {can.publish && course.status !== "archived" && (course.status === "draft" || course.hasChanges || drafts) && <Btn variant="primary" icon="Send" onClick={() => setDialog("publish")}>{course.status === "draft" ? "Publish" : "Publish changes"}</Btn>}
        </div>
      </div>
      <ErrorBanner>{error}</ErrorBanner>
      {course.publishError && <ErrorBanner>Scheduled publication on {dt(course.publishAt)} failed: {course.publishError}</ErrorBanner>}
      <PublishDialog open={dialog === "publish"} onClose={() => setDialog("")} title={`Publish “${course.title}”`} live={course.status === "published"} learners={active} ready onPublish={async (body) => (await send(`/courses/${course.id}/publish`, body), reload())} />
      <ScheduleDialog open={dialog === "schedule"} onClose={() => setDialog("")} value={course.publishAt} title="Schedule publication" onSave={async (publishAt) => (await send(`/courses/${course.id}/schedule`, { publishAt }, "PUT"), reload())} />
      <ConfirmDialog open={["draft", "archived", "back"].includes(dialog)} onClose={() => setDialog("")} title={{ draft: "Unpublish this course?", archived: "Archive this course?", back: "Take this course out of the archive?" }[dialog] || ""} confirm={{ draft: "Unpublish", archived: "Archive", back: "Make it a draft" }[dialog]} danger={dialog !== "back"} onConfirm={async () => (await send(`/courses/${course.id}/status`, { status: dialog === "archived" ? "archived" : "draft" }), reload())}>
        <p>{{ draft: `The course disappears from the website${active ? ` and ${active} active learner${active === 1 ? "" : "s"} cannot continue until you publish it again` : ""}. All records are kept.`, archived: `The course disappears from the website and takes no new learners.${active ? " Learners who already started can finish it." : ""} All records and certificates are kept.`, back: "It returns as a draft. Publish it to show it again." }[dialog]}</p>
      </ConfirmDialog>
    </div>
  );
}

function Details({ course, reload }) {
  const can = useCan();
  const all = useApi(`${A}/courses?status=all`);
  const { f, setF, bind, dirty } = useForm({
    title: course.title, slug: course.slug, summary: course.summary, description: course.description, objectives: course.objectives.join("\n"), category: course.category, difficulty: course.difficulty, accessType: course.accessType, priceAmount: course.priceAmount || "", priceCurrency: course.priceCurrency || "INR", estimatedMinutes: course.estimatedMinutes || "", prerequisites: course.prerequisites.map((p) => p.id), moreComing: course.moreComing, certificates: course.certificates,
  }, `${course.id}-${course.updatedAt}`);
  const { run, busy, error, fields } = useRun();
  const save = async (e) => {
    e.preventDefault();
    const body = { ...f };
    if (course.version || f.slug === course.slug) delete body.slug;
    if (await run(() => send(`/courses/${course.id}`, body, "PUT"))) reload();
  };
  const others = (all.data?.courses || []).filter((c) => c.id !== course.id && (c.status !== "archived" || f.prerequisites.includes(c.id)));
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <Card title="Course details">
        <form onSubmit={save}><fieldset disabled={!can.edit} className="flex flex-col gap-4">
          <Field label="Course name" error={fields.title}><input className={inputCls} maxLength={200} {...bind("title")} /></Field>
          <Field label="Web address" hint={course.version ? "Fixed since the first publication, so links keep working" : "Follows the course name until the first publication"}><div className="flex items-center gap-1 text-sm text-ink-500"><span className="hidden whitespace-nowrap sm:inline">…/university/courses/</span><input className={inputCls} disabled={Boolean(course.version)} {...bind("slug")} /></div></Field>
          <Field label="Short summary" hint="Shown on the course card and in search results"><textarea className={inputCls} rows={2} maxLength={500} {...bind("summary")} /></Field>
          <Field label="Description" hint="You can use ## for headings, - for bullets, **bold**, and | columns | for tables"><textarea className={inputCls} rows={8} {...bind("description")} /></Field>
          <Field label="Learning objectives" hint="One per line"><textarea className={inputCls} rows={6} {...bind("objectives")} /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Category"><input className={inputCls} maxLength={100} list="uni-cat" {...bind("category")} /><datalist id="uni-cat">{[...new Set((all.data?.courses || []).map((c) => c.category).filter(Boolean))].map((c) => <option key={c} value={c} />)}</datalist></Field>
            <Field label="Difficulty"><select className={inputCls} {...bind("difficulty")}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></Field>
            <Field label="Estimated duration (minutes)" error={fields.estimatedMinutes}><input type="number" min="1" className={inputCls} {...bind("estimatedMinutes")} /></Field>
            <Field label="Access"><select className={inputCls} {...bind("accessType")}><option value="free">Free</option><option value="paid">Paid</option></select></Field>
            {f.accessType === "paid" && <>
              <Field label="Price" error={fields.priceAmount}><input inputMode="decimal" className={inputCls} {...bind("priceAmount")} /></Field>
              <Field label="Currency" error={fields.priceCurrency}><input className={`${inputCls} uppercase`} maxLength={3} {...bind("priceCurrency")} /></Field>
            </>}
          </div>
          {f.accessType === "paid" && <Notice>Learners request enrolment. You receive an email, arrange the payment, and activate them under Enrollment management.</Notice>}
          <div role="group" aria-labelledby="uni-certs" className="flex flex-col gap-1.5">
            <span id="uni-certs" className="text-xs font-semibold text-ink-700">Certificates</span>
            <div className="flex flex-col gap-2">
              {f.certificates.map((c, i) => (
                <div key={c.key || `new-${i}`} className="flex gap-2">
                  <input className={inputCls} maxLength={200} aria-label={`Certificate ${i + 1}`} placeholder="Certificate name" value={c.title} onChange={(e) => setF({ ...f, certificates: f.certificates.map((x, n) => (n === i ? { ...x, title: e.target.value } : x)) })} />
                  <Btn variant="ghost" icon="X" aria-label={`Remove certificate ${i + 1}`} onClick={() => setF({ ...f, certificates: f.certificates.filter((_, n) => n !== i) })} />
                </div>
              ))}
              {f.certificates.length < 6 && <div><Btn size="sm" icon="Plus" onClick={() => setF({ ...f, certificates: [...f.certificates, { key: "", title: "" }] })}>Add certificate</Btn></div>}
            </div>
            {fields.certificates ? <p role="alert" className="text-xs font-semibold text-red-700">{fields.certificates}</p> : <p className="text-xs text-ink-500">Name the certificates of this course, for example by role. The learner chooses one and takes the lessons for it. With no name here, everyone gets one certificate with the course name.</p>}
          </div>
          <div className="rounded-lg border border-ink-200 p-3">
            <label className="flex items-start gap-2.5 text-sm font-semibold text-ink-900"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={f.moreComing} onChange={(e) => setF({ ...f, moreComing: e.target.checked })} /> More lessons are coming</label>
            <p className="mt-1 pl-6.5 text-xs text-ink-500">Learners can take the published lessons, but nobody finishes the course or gets a certificate yet. Clear this and publish when the last lesson is live.</p>
          </div>
          <Field label="Prerequisites" error={fields.prerequisites} hint="Learners must complete these courses first">
            <div className="flex flex-col gap-1.5 rounded-lg border border-ink-200 p-3">
              {!others.length && <span className="text-sm text-ink-500">There is no other course yet.</span>}
              {others.map((c) => <label key={c.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={f.prerequisites.includes(c.id)} onChange={(e) => setF({ ...f, prerequisites: e.target.checked ? [...f.prerequisites, c.id] : f.prerequisites.filter((x) => x !== c.id) })} /> {c.title}</label>)}
            </div>
          </Field>
          <ErrorBanner>{error}</ErrorBanner>
          {can.edit && <div className="flex items-center gap-3"><SaveButton busy={busy} dirty={dirty} error={error} />{course.status === "published" && <span className="text-xs text-ink-500">Learners see it after “Publish changes”.</span>}</div>}
        </fieldset></form>
      </Card>
      <div className="flex flex-col gap-5">
        <ImageCard course={course} kind="thumb" title="Thumbnail" hint="16:9, at least 1280 × 720" reload={reload} canEdit={can.edit} />
        <ImageCard course={course} kind="banner" title="Banner" hint="Wide, at least 1920 × 600. Shown darkened behind the course name." reload={reload} canEdit={can.edit} />
      </div>
    </div>
  );
}

function ImageCard({ course, kind, title, hint, reload, canEdit }) {
  const input = useRef(null);
  const { run, busy, error } = useRun();
  const src = course[kind] && `${API_BASE}${A}/files/${course[kind]}`;
  const upload = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    if (await run(() => apiFetch(`${A}/courses/${course.id}/images/${kind}`, { method: "POST", form }))) reload();
    if (input.current) input.current.value = "";
  };
  return (
    <Card title={title}>
      <div className="flex flex-col gap-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), canEdit && upload(e.dataTransfer.files[0]))}>
        {src ? <img src={src} alt={`${title} of ${course.title}`} className={`w-full rounded-lg object-cover ${kind === "thumb" ? "aspect-video" : "aspect-[3/1]"}`} /> : <div className={`flex items-center justify-center rounded-lg border border-dashed border-ink-200 text-sm text-ink-400 ${kind === "thumb" ? "aspect-video" : "aspect-[3/1]"}`}>No image</div>}
        <p className="text-xs text-ink-500">{hint}. JPG, PNG or WebP.</p>
        <ErrorBanner>{error}</ErrorBanner>
        {canEdit && <div className="flex gap-2">
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" aria-label={`${title} image`} onChange={(e) => upload(e.target.files[0])} />
          <Btn size="sm" icon="Upload" disabled={busy} onClick={() => input.current.click()}>{src ? "Replace" : "Upload"}</Btn>
          {src && <Btn size="sm" variant="ghost" disabled={busy} onClick={async () => (await run(() => send(`/courses/${course.id}/images/${kind}`, {}, "DELETE"))) && reload()}>Remove</Btn>}
        </div>}
      </div>
    </Card>
  );
}
