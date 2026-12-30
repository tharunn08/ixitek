// Admin → Ixitek University → Exam & question bank
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { Btn, Card, ErrorBanner, Field, Notice, PageHeader, inputCls, useApi } from "../../../components/admin/kit/index.jsx";
import { A, Check, ConfirmDialog, LessonSelect, PublishDialog, SaveButton, Sortable, Status, Versions, send, useCan, useForm, useRun, useTree } from "../../../components/admin/university/shared.jsx";

export default function Exams() {
  const { lessonId } = useParams();
  const navigate = useNavigate();
  const tree = useTree();
  const e = useApi(lessonId ? `${A}/exams/${lessonId}` : null);
  const exam = lessonId && e.data?.exam?.lessonId === lessonId ? e.data.exam : null;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="ListChecks" title="Exam & question bank" subtitle="Each lesson has its own questions. Learners never receive the correct answers before they hand in." />
      <LessonSelect tree={tree} value={lessonId} onChange={(id) => navigate(id ? `/admin/university/exams/${id}` : "/admin/university/exams")} empty="Choose a lesson" className="max-w-xl" />
      <ErrorBanner onRetry={e.reload}>{e.error}</ErrorBanner>
      {lessonId && !exam && !e.error && <div className="h-64 animate-pulse rounded-xl bg-white" />}
      {!lessonId && <LessonList />}
      {exam && <Editor key={exam.id} exam={exam} reload={e.reload} />}
    </div>
  );
}

function LessonList() {
  const l = useApi(`${A}/lessons`);
  const rows = l.data?.lessons;
  if (!rows) return <ErrorBanner onRetry={l.reload}>{l.error}</ErrorBanner>;
  if (!rows.length) return <p className="text-sm text-ink-500">Create a lesson first.</p>;
  return (
    <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 bg-white">
      {rows.map((x) => <li key={x.id}><Link to={`/admin/university/exams/${x.id}`} className="focus-ring flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-ink-50"><span className="min-w-0 flex-1 basis-52"><span className="font-semibold text-ink-900">{x.title}</span><span className="block text-xs text-ink-500">{x.course} › {x.module}</span></span><span className={`text-xs ${x.exam.questions || x.completionRule === "video_only" ? "text-ink-600" : "font-semibold text-amber-800"}`}>{x.completionRule === "video_only" ? "No exam needed" : x.exam.questions ? `${x.exam.questions} questions, pass ${x.exam.passPercent}%` : "No questions yet"}</span><Status s={x.status} changes={x.hasChanges} /></Link></li>)}
    </ul>
  );
}

function Editor({ exam, reload }) {
  const can = useCan();
  const [edit, setEdit] = useState(null); // question id | "new"
  const [drop, setDrop] = useState(null);
  const [pub, setPub] = useState(false);
  const live = exam.lessonStatus === "published";
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold text-ink-900">{exam.lessonTitle} <span className="font-normal text-ink-500">({exam.questions.length} questions)</span></h2><div className="flex gap-2">{can.publish && live && exam.hasChanges && <Btn variant="primary" icon="Send" onClick={() => setPub(true)}>Publish exam changes</Btn>}<Btn icon="Plus" variant={live && exam.hasChanges ? "secondary" : "primary"} onClick={() => setEdit("new")}>Add question</Btn></div></div>
        {exam.completionRule === "video_only" && <Notice tone="amber">This lesson is set to “video only”, so the exam is not used. <Link to={`/admin/university/lessons/${exam.lessonId}`} className="font-semibold underline">Change it on the lesson</Link></Notice>}
        {exam.hasChanges && exam.learnersWithAttempts > 0 && <Notice>{exam.learnersWithAttempts} {exam.learnersWithAttempts === 1 ? "learner has" : "learners have"} already sat this exam. Their results refer to the version they sat and do not change.</Notice>}
        {edit === "new" && <QuestionForm lessonId={exam.lessonId} onDone={(again) => (setEdit(again ? "again" : null), reload())} onCancel={() => setEdit(null)} />}
        {edit === "again" && <QuestionForm key={exam.questions.length} lessonId={exam.lessonId} onDone={(again) => (setEdit(again ? "again" : null), reload())} onCancel={() => setEdit(null)} />}
        {!exam.questions.length && !edit && <p className="rounded-xl border border-dashed border-ink-200 bg-white px-6 py-10 text-center text-sm text-ink-500">No questions yet.</p>}
        <Sortable items={exam.questions} onSave={async (ids) => (await send(`/exams/${exam.lessonId}/questions/order`, { ids }, "PUT"), reload())}>
          {(q, i) => edit === q.id ? <div className="p-4"><QuestionForm lessonId={exam.lessonId} question={q} onDone={() => (setEdit(null), reload())} onCancel={() => setEdit(null)} bare /></div> : (
            <div className="p-4 text-sm">
              <div className="flex items-start gap-3"><p className="min-w-0 flex-1 whitespace-pre-line font-semibold text-ink-900">{i + 1}. {q.question}</p><Btn size="sm" variant="ghost" icon="Pencil" aria-label={`Edit question ${i + 1}`} onClick={() => setEdit(q.id)} /><Btn size="sm" variant="ghost" icon="Trash2" aria-label={`Delete question ${i + 1}`} onClick={() => setDrop(q)} /></div>
              <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">{q.options.map((o, k) => <li key={k} className={`flex items-start gap-2 ${k === q.correct ? "font-semibold text-emerald-700" : "text-ink-600"}`}><Icon name={k === q.correct ? "Check" : "Minus"} className="mt-0.5 h-4 w-4 shrink-0" />{o}</li>)}</ul>
              {q.explanation && <p className="mt-2 text-xs text-ink-500">{q.explanation}</p>}
            </div>
          )}
        </Sortable>
      </div>
      <div className="flex flex-col gap-5">
        <Rules exam={exam} reload={reload} />
        <Card title="Published versions"><Versions key={exam.publishedVersion} type="exam" id={exam.lessonId} onRestored={reload} /></Card>
      </div>
      <PublishDialog open={pub} onClose={() => setPub(false)} title="Publish exam changes" live learners={exam.learnersWithAttempts} exam onPublish={async (body) => (await send(`/exams/${exam.lessonId}/publish`, body), reload())} />
      <ConfirmDialog open={Boolean(drop)} onClose={() => setDrop(null)} title="Delete this question?" confirm="Delete" danger onConfirm={async () => (await send(`/exams/${exam.lessonId}/questions/${drop.id}`, {}, "DELETE"), reload())}><p className="font-semibold">{drop?.question}</p><p>{live ? "It leaves the exam when you publish the changes. Earlier results keep it." : "It leaves the question bank of this lesson."}</p></ConfirmDialog>
    </div>
  );
}

function Rules({ exam, reload }) {
  const { f, setF, bind, dirty } = useForm({ questionCount: exam.questionCount ?? "", durationMinutes: exam.durationMinutes ?? "", passPercent: exam.passPercent, randomQuestions: exam.randomQuestions, shuffleOptions: exam.shuffleOptions }, JSON.stringify([exam.id, exam.questionCount, exam.durationMinutes, exam.passPercent, exam.randomQuestions, exam.shuffleOptions]));
  const { run, busy, error, fields } = useRun();
  return (
    <Card title="Exam rules">
      <form className="flex flex-col gap-4" onSubmit={async (e) => (e.preventDefault(), (await run(() => send(`/exams/${exam.lessonId}`, f, "PUT"))) && reload())}>
        <Field label="Pass mark (%)" error={fields.passPercent}><input type="number" min="1" max="100" className={inputCls} {...bind("passPercent")} /></Field>
        <Field label="Questions per exam" hint={`Empty = all ${exam.questions.length} questions`} error={fields.questionCount}><input type="number" min="1" max="200" className={inputCls} {...bind("questionCount")} /></Field>
        <Field label="Exam time (minutes)" hint="Empty = no time limit" error={fields.durationMinutes}><input type="number" min="1" max="600" className={inputCls} {...bind("durationMinutes")} /></Field>
        <Check checked={f.randomQuestions} onChange={(v) => setF({ ...f, randomQuestions: v })} label="Choose questions at random" hint="Every attempt gets a new selection and order" />
        <Check checked={f.shuffleOptions} onChange={(v) => setF({ ...f, shuffleOptions: v })} label="Mix the answer options" />
        {Number(f.questionCount) > exam.questions.length && <Notice tone="amber">The bank has only {exam.questions.length} questions. Add more, or lower the number, before publishing.</Notice>}
        <ErrorBanner>{error}</ErrorBanner>
        <div><SaveButton busy={busy} dirty={dirty} error={error} /></div>
      </form>
    </Card>
  );
}

function QuestionForm({ lessonId, question: q, onDone, onCancel, bare }) {
  const [f, setF] = useState({ question: q?.question || "", options: q?.options || ["", "", "", ""], correct: q ? q.correct : null, explanation: q?.explanation || "" });
  const { run, busy, error, fields } = useRun();
  const save = async (again) => {
    const ok = await run(() => send(q ? `/exams/${lessonId}/questions/${q.id}` : `/exams/${lessonId}/questions`, f, q ? "PUT" : "POST"));
    if (ok) onDone(again);
  };
  const body = (
    <form onSubmit={(e) => (e.preventDefault(), save(false))} className="flex flex-col gap-4">
      <Field label="Question" error={fields.question}><textarea autoFocus className={inputCls} rows={2} value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} /></Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-semibold text-ink-600">Answer options. Select the correct one.</legend>
        {f.options.map((o, i) => (
          <div key={i} className={`flex items-center gap-2 rounded-lg border px-2 ${f.correct === i ? "border-emerald-400 bg-emerald-50" : "border-ink-200"}`}>
            <input type="radio" name={`correct-${q?.id || "new"}`} aria-label={`Option ${i + 1} is correct`} className="h-4 w-4 shrink-0 accent-emerald-600" checked={f.correct === i} onChange={() => setF({ ...f, correct: i })} />
            <input aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} className="w-full bg-transparent py-2 text-sm outline-none placeholder:text-ink-300" maxLength={1000} value={o} onChange={(e) => setF({ ...f, options: f.options.map((x, k) => (k === i ? e.target.value : x)) })} />
          </div>
        ))}
        {(fields.options || fields.correct) && <span className="text-[11px] font-medium text-red-600">{fields.options || fields.correct}</span>}
      </fieldset>
      <Field label="Explanation" hint="Shown to the learner after passing"><textarea className={inputCls} rows={2} value={f.explanation} onChange={(e) => setF({ ...f, explanation: e.target.value })} /></Field>
      {error && !Object.keys(fields).length && <ErrorBanner>{error}</ErrorBanner>}
      <div className="flex flex-wrap gap-2"><Btn type="submit" variant="primary" icon="Save" disabled={busy}>Save question</Btn>{!q && <Btn disabled={busy} onClick={() => save(true)}>Save and add another</Btn>}<Btn variant="ghost" onClick={onCancel}>Cancel</Btn></div>
    </form>
  );
  return bare ? body : <Card title={q ? "Edit question" : "New question"}>{body}</Card>;
}
