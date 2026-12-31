// One lesson: text, video, downloads, exam, publishing and versions.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { apiDownload, apiFetch } from "../../../lib/api.js";
import { clock, fileSize } from "../../../lib/university.js";
import { UPLOAD_EVENT } from "../../../lib/uploadManager.js";
import { Btn, Card, Drawer, ErrorBanner, Field, dt, inputCls, useApi } from "../../../components/admin/kit/index.jsx";
import { A, ConfirmDialog, PublishDialog, SaveButton, ScheduleDialog, Status, Todo, Versions, send, useCan, useForm, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import UploadPanel from "../../../components/admin/university/UploadPanel.jsx";
import VideoDetail from "../../../components/admin/university/VideoDetail.jsx";

export default function LessonEdit() {
  const { id } = useParams();
  const l = useApi(`${A}/lessons/${id}`);
  const can = useCan();
  const [dialog, setDialog] = useState("");
  const lesson = l.data?.lesson;
  const { reload } = l;
  const working = lesson?.video && ["uploading", "processing"].includes(lesson.video.status);
  useEffect(() => {
    window.addEventListener(UPLOAD_EVENT, reload);
    const t = working ? setInterval(reload, 3000) : null;
    return () => (window.removeEventListener(UPLOAD_EVENT, reload), clearInterval(t));
  }, [reload, working]);
  if (l.error && !lesson) return <ErrorBanner onRetry={reload}>{l.error}</ErrorBanner>;
  if (!lesson) return <div className="h-64 animate-pulse rounded-xl bg-white" />;
  const live = lesson.status === "published";
  const waiting = live && (lesson.moduleStatus !== "published" ? "module" : lesson.courseStatus !== "published" ? "course" : "");
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-ink-100 pb-5">
        <p className="text-sm text-ink-500"><Link to={`/admin/university/courses/${lesson.courseId}`} className="hover:text-brand-700">{lesson.course}</Link> › {lesson.module}</p>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div><h1 className="font-display text-xl font-bold text-ink-900 sm:text-2xl">{lesson.title}</h1><div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-ink-500"><Status s={lesson.status} changes={lesson.hasChanges} at={lesson.publishAt} />{lesson.version && <span>Version {lesson.version}</span>}<span>{lesson.learnersOpened} opened, {lesson.learnersCompleted} completed</span></div></div>
          <div className="flex flex-wrap gap-2">
            <Link to={`/university/preview/${lesson.courseId}/${lesson.id}`} className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink-700 hover:border-brand-300 hover:text-brand-700"><Icon name="Eye" className="h-4 w-4" /> Preview as learner</Link>
            {can.publish && live && <Btn onClick={() => setDialog("draft")}>Unpublish</Btn>}
            {can.publish && lesson.status !== "archived" && <Btn icon="Archive" onClick={() => setDialog("archived")}>Remove</Btn>}
            {can.publish && lesson.status === "archived" && <Btn icon="Undo2" onClick={() => setDialog("back")}>Bring back as draft</Btn>}
            {can.publish && lesson.status !== "archived" && <Btn icon="CalendarClock" onClick={() => setDialog("schedule")}>Schedule</Btn>}
            {can.publish && lesson.status !== "archived" && (!live || lesson.hasChanges) && <Btn variant="primary" icon="Send" disabled={lesson.problems.length > 0} onClick={() => setDialog("publish")}>{live ? "Publish changes" : "Publish"}</Btn>}
          </div>
        </div>
        {lesson.problems.length > 0 && lesson.status !== "archived" && <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5"><p className="mb-1 text-xs font-semibold text-amber-900">Before this lesson can be published</p><Todo problems={lesson.problems} /></div>}
        {waiting && <p className="text-sm text-amber-800">This lesson is published, but learners see it only after its {waiting} is published. <Link className="font-semibold underline" to={`/admin/university/courses/${lesson.courseId}`}>Open the course</Link></p>}
        {lesson.publishError && <ErrorBanner>Scheduled publication on {dt(lesson.publishAt)} failed: {lesson.publishError}</ErrorBanner>}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Text key={lesson.id} lesson={lesson} reload={reload} can={can} />
        <div className="flex flex-col gap-5">
          <VideoCard lesson={lesson} reload={reload} can={can} />
          <ExamCard lesson={lesson} />
          <Downloads lesson={lesson} reload={reload} can={can} />
          <Card title="Published versions"><Versions key={lesson.version} type="lesson" id={lesson.id} onRestored={reload} /></Card>
        </div>
      </div>
      <PublishDialog open={dialog === "publish"} onClose={() => setDialog("")} title={`Publish “${lesson.title}”`} live={live} learners={live ? lesson.learnersOpened : 0} exam={lesson.completionRule === "video_and_exam"} onPublish={async (body) => (await send(`/lessons/${lesson.id}/publish`, body), reload())} />
      <ScheduleDialog open={dialog === "schedule"} onClose={() => setDialog("")} value={lesson.publishAt} title="Schedule publication" onSave={async (publishAt) => (await send(`/lessons/${lesson.id}/schedule`, { publishAt }, "PUT"), reload())} />
      <ConfirmDialog open={["draft", "archived", "back"].includes(dialog)} onClose={() => setDialog("")} title={{ draft: "Unpublish this lesson?", archived: "Remove this lesson from the course?", back: "Bring this lesson back?" }[dialog] || ""} confirm={{ draft: "Unpublish", archived: "Remove", back: "Bring back" }[dialog]} danger={dialog !== "back"} onConfirm={async () => (await send(`/lessons/${lesson.id}/status`, { status: dialog === "archived" ? "archived" : "draft" }), reload())}>
        <p>{{ draft: "Learners no longer see it, and it is not needed for the certificate while it is hidden. Progress and exam results are kept.", archived: "Learners no longer see it. Progress and exam results are kept, and you can bring it back.", back: "It returns as a draft in its module." }[dialog]}</p>
      </ConfirmDialog>
    </div>
  );
}

function Text({ lesson, reload, can }) {
  const tree = useTree();
  const { f, setF, bind, dirty } = useForm({ title: lesson.title, description: lesson.description, completionRule: lesson.completionRule, watchPercent: lesson.watchPercent, tracks: lesson.tracks }, `${lesson.id}-${lesson.title}-${lesson.description}-${lesson.completionRule}-${lesson.watchPercent}-${lesson.tracks.join()}`);
  const { run, busy, error, fields } = useRun();
  const modules = tree.courses.find((c) => c.id === lesson.courseId)?.modules || [];
  return (
    <Card title="Lesson">
      <form onSubmit={async (e) => (e.preventDefault(), (await run(() => send(`/lessons/${lesson.id}`, f, "PUT"))) && reload())}><fieldset disabled={!can.edit} className="flex flex-col gap-4">
        <Field label="Title" error={fields.title}><input className={inputCls} maxLength={200} {...bind("title")} /></Field>
        <Field label="Description and lesson notes" hint="You can use ## for headings, - for bullets, **bold**, and | columns | for tables"><textarea className={inputCls} rows={16} {...bind("description")} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="The lesson is complete when"><select className={inputCls} {...bind("completionRule")}><option value="video_and_exam">The video is watched and the exam is passed</option><option value="video_only">The video is watched</option></select></Field>
          <Field label="Watch requirement (% of the video)" error={fields.watchPercent}><input type="number" min="1" max="100" className={inputCls} {...bind("watchPercent")} /></Field>
        </div>
        {lesson.certificates.length > 0 && (
          <div role="group" aria-labelledby="uni-tracks" className="flex flex-col gap-1.5">
            <span id="uni-tracks" className="text-xs font-semibold text-ink-700">Who takes this lesson</span>
            <div className="flex flex-col gap-1.5 rounded-lg border border-ink-200 p-3">
              {lesson.certificates.map((c) => <label key={c.key} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={f.tracks.includes(c.key)} onChange={(e) => setF({ ...f, tracks: e.target.checked ? [...f.tracks, c.key] : f.tracks.filter((x) => x !== c.key) })} /> Only for {c.title}</label>)}
            </div>
            <p className="text-xs text-ink-500">Choose none for everyone</p>
          </div>
        )}
        <ErrorBanner>{error}</ErrorBanner>
        {can.edit && <div className="flex flex-wrap items-center gap-3"><SaveButton busy={busy} dirty={dirty} error={error} />
          {modules.length > 1 && <label className="flex items-center gap-2 text-xs text-ink-500">Module <select className={`${inputCls} w-auto py-1 text-xs`} value={lesson.moduleId} onChange={async (e) => (await run(() => send(`/lessons/${lesson.id}/move`, { moduleId: e.target.value }))) && reload()}>{modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>}
        </div>}
      </fieldset></form>
    </Card>
  );
}

function VideoCard({ lesson, reload, can }) {
  const tree = useTree();
  const [mode, setMode] = useState("");
  const [open, setOpen] = useState(false);
  const v = lesson.video;
  const changed = useCallback(() => reload(), [reload]);
  return (
    <Card title="Video">
      {v ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1 basis-52"><button type="button" onClick={() => setOpen(true)} className="focus-ring rounded text-left font-semibold text-ink-900 hover:text-brand-700">{v.title}</button><p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-500"><Status s={v.status} />{clock(v.durationMs)}{v.status === "processing" && <span>{v.progress}%</span>}</p></div>
          <Btn size="sm" onClick={() => setOpen(true)}>{can.edit ? "Open, replace or edit" : "Open"}</Btn>
        </div>
      ) : <p className="text-sm text-ink-500">This lesson has no video yet.</p>}
      {can.edit && !mode && <div className="mt-4 flex flex-wrap gap-2"><Btn icon="Upload" variant={v ? "secondary" : "primary"} onClick={() => setMode("upload")}>{v ? "Upload a different video" : "Upload video"}</Btn><Btn icon="Film" onClick={() => setMode("pick")}>Choose from library</Btn></div>}
      {mode === "upload" && <div className="mt-4"><UploadPanel tree={tree} lessonId={lesson.id} lessonTitle={lesson.title} onStarted={() => setMode("")} onCancel={() => setMode("")} /></div>}
      {mode === "pick" && <Picker lesson={lesson} onDone={() => (setMode(""), reload())} onCancel={() => setMode("")} />}
      <Drawer open={open && Boolean(v)} onClose={() => setOpen(false)} title={v?.title || "Video"} width="max-w-3xl">{open && v && <VideoDetail key={v.id} id={v.id} tree={tree} onChanged={changed} onDeleted={() => (setOpen(false), reload())} />}</Drawer>
    </Card>
  );
}
function Picker({ lesson, onDone, onCancel }) {
  const [free, setFree] = useState(true);
  const list = useApi(`${A}/videos?limit=100${free ? "&unassigned=1" : ""}`);
  const { run, busy, error } = useRun();
  const pick = async (id, mode) => (await run(() => send(`/videos/${id}/assign`, { lessonId: lesson.id, mode }))) && onDone();
  return (
    <div className="mt-4 flex flex-col gap-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={free} onChange={(e) => setFree(e.target.checked)} /> Only videos without a lesson</label>
      <ul className="max-h-72 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-100">
        {list.data?.videos.filter((v) => v.id !== lesson.video?.id).map((v) => <li key={v.id} className="flex items-center gap-3 px-3 py-2 text-sm"><span className="min-w-0 flex-1"><span className="block truncate font-semibold">{v.title}</span><span className="text-xs text-ink-500">{clock(v.file?.durationMs)}{v.lessons.length ? ` · used in ${v.lessons[0].title}` : ""}</span></span><Status s={v.status} />{v.lessons.length > 0 && <Btn size="sm" disabled={busy} onClick={() => pick(v.id, "also")}>Use here too</Btn>}<Btn size="sm" variant="primary" disabled={busy} onClick={() => pick(v.id, "move")}>{v.lessons.length ? "Move here" : "Choose"}</Btn></li>)}
        {list.data && !list.data.videos.length && <li className="px-3 py-6 text-center text-sm text-ink-500">No videos.</li>}
      </ul>
      <ErrorBanner>{error || list.error}</ErrorBanner>
      <div><Btn onClick={onCancel}>Cancel</Btn></div>
    </div>
  );
}

function ExamCard({ lesson }) {
  const e = lesson.exam;
  const can = useCan();
  return (
    <Card title="Exam">
      {lesson.completionRule === "video_only" ? <p className="text-sm text-ink-500">This lesson is completed by watching the video. Its exam is not used.</p> : <p className="text-sm text-ink-700">{e.questions ? `${e.questions} questions in the bank, ${e.questionCount ? `${e.questionCount} per exam` : "all in every exam"}, pass mark ${e.passPercent}%, ${e.durationMinutes ? `${e.durationMinutes} minutes` : "no time limit"}.` : "No questions yet."}</p>}
      {can.edit && <Link to={`/admin/university/exams/${lesson.id}`} className="focus-ring mt-3 inline-flex items-center gap-1.5 rounded-lg border border-ink-200 px-3.5 py-2 text-sm font-semibold text-ink-700 hover:border-brand-300 hover:text-brand-700"><Icon name="ListChecks" className="h-4 w-4" /> {e.questions ? "Edit exam and questions" : "Add questions"}</Link>}
    </Card>
  );
}

function Downloads({ lesson, reload, can }) {
  const input = useRef(null);
  const [rename, setRename] = useState(null);
  const { run, busy, error } = useRun();
  const add = async (files) => {
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      if (!(await run(() => apiFetch(`${A}/lessons/${lesson.id}/resources`, { method: "POST", form })))) break;
    }
    if (input.current) input.current.value = "";
    reload();
  };
  return (
    <Card title="Downloads for learners">
      <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), can.edit && add([...e.dataTransfer.files]))}>
        {lesson.resourceList.length ? <ul className="divide-y divide-ink-100">{lesson.resourceList.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            {rename?.id === r.id ? <form className="flex flex-1 gap-2" onSubmit={async (e) => (e.preventDefault(), (await run(() => send(`/lessons/${lesson.id}/resources/${r.id}`, { title: rename.title }, "PUT"))) && (setRename(null), reload()))}><input autoFocus aria-label="Name" className={inputCls} value={rename.title} onChange={(e) => setRename({ ...rename, title: e.target.value })} /><Btn size="sm" type="submit" variant="primary">Save</Btn></form>
              : <><button type="button" className="focus-ring min-w-0 flex-1 rounded text-left" onClick={() => run(() => apiDownload(`${A}/lessons/${lesson.id}/resources/${r.id}/file`, r.name))}><span className="block truncate font-semibold text-ink-900 hover:text-brand-700">{r.title}</span><span className="block truncate text-xs text-ink-500">{r.name} · {fileSize(r.bytes)}</span></button>
                {can.edit && <><Btn size="sm" variant="ghost" onClick={() => setRename(r)}>Rename</Btn><Btn size="sm" variant="ghost" disabled={busy} onClick={async () => (await run(() => send(`/lessons/${lesson.id}/resources/${r.id}`, {}, "DELETE"))) && reload()}>Remove</Btn></>}</>}
          </li>))}</ul> : <p className="text-sm text-ink-500">No downloads. Add slides, tables or handouts that go with the video.</p>}
        <div className="mt-3 flex flex-col gap-3"><ErrorBanner>{error}</ErrorBanner>
          {can.edit && <div className="flex flex-wrap items-center gap-3"><input ref={input} type="file" multiple accept=".pdf,.docx,.xlsx,.pptx,.zip,.csv,.txt,.png,.jpg,.jpeg,.webp" className="hidden" aria-label="Files for download" onChange={(e) => add([...e.target.files])} /><Btn icon="Upload" disabled={busy} onClick={() => input.current.click()}>Add files</Btn><span className="text-xs text-ink-500">PDF, Office files, ZIP, CSV, TXT or images, up to 50 MB</span></div>}
        </div>
      </div>
    </Card>
  );
}
