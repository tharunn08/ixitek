// One student: courses, lessons, scores, attempts, timeline and access.
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { clock, minutes } from "../../../lib/university.js";
import { Btn, Card, Drawer, ErrorBanner, Field, Modal, Pagination, Stat, Tabs, dt, inputCls, useApi } from "../../../components/admin/kit/index.jsx";
import { A, ConfirmDialog, Status, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import { FLAGS } from "./Activity.jsx";

export default function StudentDetail() {
  const { id } = useParams();
  const can = useCan();
  const s = useApi(`${A}/students/${id}`);
  const [tab, setTab] = useState("courses");
  const [dialog, setDialog] = useState("");
  const d = s.data?.student;
  if (s.error && !d) return <ErrorBanner onRetry={s.reload}>{s.error}</ErrorBanner>;
  if (!d) return <div className="h-64 animate-pulse rounded-xl bg-white" />;
  const attempts = d.enrollments.flatMap((e) => e.modules.flatMap((m) => m.lessons.flatMap((l) => l.attempts))).filter((a) => a.score !== null);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-ink-100 pb-5">
        <Link to="/admin/university/students" className="focus-ring flex w-fit items-center gap-1 rounded text-sm text-ink-500 hover:text-brand-700"><Icon name="ArrowLeft" className="h-4 w-4" /> Students</Link>
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div><h1 className="flex flex-wrap items-center gap-2 font-display text-xl font-bold text-ink-900 sm:text-2xl">{d.name} <Status s={d.status} /></h1><p className="mt-1 text-sm text-ink-600"><a href={`mailto:${d.email}`} className="hover:text-brand-700">{d.email}</a> · <a href={`tel:${d.mobile}`} className="hover:text-brand-700">{d.mobile}</a></p>{d.status === "suspended" && <p className="mt-1 text-sm text-red-700">Suspended: {d.suspendedReason}</p>}</div>
          {can.students && <div className="flex flex-wrap gap-2"><Btn icon="Pencil" onClick={() => setDialog("edit")}>Correct details</Btn><Btn icon="UserPlus" onClick={() => setDialog("enroll")}>Enrol in a course</Btn>{d.status === "active" ? <Btn variant="danger" icon="Ban" onClick={() => setDialog("suspended")}>Suspend</Btn> : <Btn variant="primary" onClick={() => setDialog("active")}>Reactivate</Btn>}</div>}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Learning time" value={minutes(d.learningMs / 60000) || "0 min"} hint="Validated playback only" />
        <Stat label="Courses" value={`${d.enrollments.filter((e) => e.status === "completed").length} of ${d.enrollments.length}`} hint="Completed" />
        <Stat label="Average exam score" value={attempts.length ? `${Math.round(attempts.reduce((n, a) => n + a.score, 0) / attempts.length)}%` : "–"} hint={`${attempts.length} ${attempts.length === 1 ? "attempt" : "attempts"}`} />
        <Stat label="Last active" value={d.lastActiveAt ? new Date(d.lastActiveAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "–"} hint={`Registered ${dt(d.registeredAt)}`} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "courses", label: "Courses and results", count: d.enrollments.length }, { id: "timeline", label: "Timeline" }, { id: "certificates", label: "Certificates", count: d.certificates.length }, { id: "playback", label: "Unusual playback", count: d.flags.length }]} />
      {tab === "courses" && (d.enrollments.length ? d.enrollments.map((e) => <Enrollment key={e.id} e={e} can={can} reload={s.reload} />) : <p className="text-sm text-ink-500">Not enrolled in any course.</p>)}
      {tab === "timeline" && <Timeline id={d.id} />}
      {tab === "certificates" && <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 bg-white">{d.certificates.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"><Link to={`/admin/university/certificates?q=${c.certificateNo}`} className="font-mono font-semibold text-brand-700 hover:underline">{c.certificateNo}</Link><span className="flex-1">{c.course}</span><Status s={c.status} /><span className="text-xs text-ink-500">{dt(c.issuedAt)}</span></li>)}{!d.certificates.length && <li className="px-4 py-6 text-center text-sm text-ink-500">No certificates yet.</li>}</ul>}
      {tab === "playback" && <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 bg-white">{d.flags.map((f, i) => <li key={i} className="flex flex-wrap gap-x-4 px-4 py-3 text-sm"><span className="font-semibold text-ink-900">{FLAGS[f.kind] || f.kind}</span><span className="flex-1 text-ink-600">{f.lesson}</span><span className="text-xs text-ink-500">{f.ip} · {dt(f.at)}</span></li>)}{!d.flags.length && <li className="px-4 py-6 text-center text-sm text-ink-500">Nothing unusual was recorded.</li>}</ul>}
      <EditDialog open={dialog === "edit"} s={d} onClose={() => setDialog("")} onDone={s.reload} />
      <EnrollDialog open={dialog === "enroll"} s={d} onClose={() => setDialog("")} onDone={s.reload} />
      <ConfirmDialog open={["suspended", "active"].includes(dialog)} onClose={() => setDialog("")} title={dialog === "suspended" ? `Suspend ${d.name}?` : `Reactivate ${d.name}?`} confirm={dialog === "suspended" ? "Suspend" : "Reactivate"} danger={dialog === "suspended"} reason={dialog === "suspended"} onConfirm={async (reason) => (await send(`/students/${d.id}/status`, { status: dialog, reason }), s.reload())}><p>{dialog === "suspended" ? "All University courses close at once, including a video that is playing. The Ixitek customer account keeps working, and all records are kept." : "All University courses open again where the learner stopped."}</p></ConfirmDialog>
    </div>
  );
}

function Enrollment({ e, can, reload }) {
  const [paper, setPaper] = useState(null);
  const [reset, setReset] = useState(null);
  const [access, setAccess] = useState("");
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">{e.course} <Status s={e.status} /></span>} actions={can.students && (e.status === "suspended" ? <Btn size="sm" onClick={() => setAccess("active")}>Reactivate</Btn> : e.status === "pending" ? <Btn size="sm" variant="primary" onClick={() => setAccess("active")}>Activate</Btn> : <Btn size="sm" variant="ghost" onClick={() => setAccess("suspended")}>Suspend this course</Btn>)} pad={false}>
      <p className="px-4 py-3 text-sm text-ink-600">Enrolled {dt(e.enrolledAt)}{e.source === "admin" ? " by an admin" : ""} · {e.lessonsCompleted} of {e.lessonsTotal} lessons · {minutes(e.learningMs / 60000) || "0 min"} learning time · last opened {dt(e.lastAccessedAt)}{e.completedAt ? ` · completed ${dt(e.completedAt)}` : ""} · course version {e.courseVersion}{e.suspendedReason ? ` · suspended: ${e.suspendedReason}` : ""}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-ink-50 text-[11px] font-semibold text-ink-500"><tr><th className="px-4 py-2">Lesson</th><th className="px-3 py-2 text-right">Watched</th><th className="px-3 py-2 text-right">Time</th><th className="px-3 py-2">Exam attempts</th><th className="px-3 py-2">Retakes</th><th className="px-3 py-2">State</th></tr></thead>
          <tbody>
            {e.modules.map((m) => [
              <tr key={m.id} className="border-t border-ink-100 bg-ink-50/50"><th colSpan={6} scope="colgroup" className="px-4 py-1.5 text-xs font-bold text-ink-700">{m.title}{m.completed && <span className="ml-2 font-semibold text-emerald-700">Module completed</span>}</th></tr>,
              ...m.lessons.map((l) => (
                <tr key={l.id} className="border-t border-ink-100 align-top">
                  <td className="px-4 py-2 font-medium text-ink-900">{l.title}{can.settings && l.watchedPercent > 0 && !l.completed && e.status !== "completed" && <button type="button" onClick={() => setReset(l)} className="focus-ring mt-0.5 block rounded text-[11px] text-ink-500 hover:text-red-700">Reset video progress</button>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Math.floor(l.watchedPercent)}%</td>
                  <td className="px-3 py-2 text-right tabular-nums">{clock(l.learningMs)}</td>
                  <td className="px-3 py-2"><div className="flex flex-wrap gap-1">{l.attempts.map((a) => <button key={a.id} type="button" disabled={a.status === "in_progress" || !can.edit} onClick={() => setPaper(a.id)} title={dt(a.submittedAt || a.startedAt)} className={`focus-ring rounded px-1.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${a.passed ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : a.score === null ? "bg-ink-100 text-ink-600 ring-ink-200" : "bg-red-50 text-red-700 ring-red-200"}`}>{a.score === null ? "In progress" : `${a.score}%`}</button>)}{!l.attempts.length && <span className="text-ink-400">–</span>}</div></td>
                  <td className="px-3 py-2">{l.retakes.length ? l.retakes.map((r) => <div key={r.id} title={r.remarks || ""}><Status s={r.status} /></div>) : <span className="text-ink-400">–</span>}</td>
                  <td className="px-3 py-2 text-xs">{l.completed ? <span className="font-semibold text-emerald-700">Completed {dt(l.completedAt)}</span> : l.unlocked ? (l.firstOpenedAt ? `Opened ${dt(l.lastOpenedAt)}` : "Open") : <span className="text-ink-400">Locked</span>}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
      <Drawer open={Boolean(paper)} onClose={() => setPaper(null)} title="Exam attempt">{paper && <Attempt id={paper} />}</Drawer>
      <ConfirmDialog open={Boolean(reset)} onClose={() => setReset(null)} title={`Reset the video progress of “${reset?.title}”?`} confirm="Reset" danger reason onConfirm={async (reason) => (await send(`/enrollments/${e.id}/lessons/${reset.id}/reset`, { reason }), reload())}><p>The learner starts this video from the beginning. Exam attempts and completed lessons are not changed, and the old values stay in the timeline.</p></ConfirmDialog>
      <ConfirmDialog open={Boolean(access)} onClose={() => setAccess("")} title={access === "suspended" ? "Suspend this course?" : e.status === "pending" ? "Activate this enrolment?" : "Reactivate this course?"} confirm={access === "suspended" ? "Suspend" : "Activate"} danger={access === "suspended"} reason={access === "suspended"} onConfirm={async (reason) => (await send(`/enrollments/${e.id}/status`, { status: access, reason }), reload())}><p>{access === "suspended" ? "Only this course closes. Progress and results are kept." : "The learner can open the course."}</p></ConfirmDialog>
    </Card>
  );
}

function Attempt({ id }) {
  const a = useApi(`${A}/attempts/${id}`);
  const d = a.data;
  if (a.error) return <ErrorBanner onRetry={a.reload}>{a.error}</ErrorBanner>;
  if (!d) return <div className="h-40 animate-pulse rounded-xl bg-ink-100" />;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="text-ink-600">{d.student}, {d.lesson}, attempt {d.attempt.attemptNo}, exam version {d.examVersion}. <b className={d.attempt.passed ? "text-emerald-700" : "text-red-700"}>{d.attempt.score}%</b> ({d.attempt.correct} of {d.attempt.total}, pass mark {d.attempt.passPercent}%). Started {dt(d.attempt.startedAt)}, handed in {dt(d.attempt.submittedAt)}{d.attempt.status === "expired" ? ", time ran out" : ""}.</p>
      <ol className="flex flex-col gap-4">{d.review?.map((q) => <li key={q.no}><p className="font-semibold text-ink-900">{q.no}. {q.question}</p><ul className="mt-1">{q.options.map((o, i) => <li key={i} className={i === q.correct ? "font-semibold text-emerald-700" : i === q.chosen ? "text-red-700" : "text-ink-500"}>{i === q.correct ? "✓ " : i === q.chosen ? "✗ " : "– "}{o}{i === q.chosen ? " (chosen)" : ""}</li>)}</ul>{q.chosen === null && <p className="text-xs text-amber-800">Not answered</p>}</li>)}</ol>
    </div>
  );
}

const EVENTS = { registered: "Registered", enrolled: "Enrolled", enrollment_requested: "Requested a paid course", enrollment_activated: "Enrolment activated", enrollment_suspended: "Course suspended", enrollment_reactivated: "Course reactivated", lesson_opened: "Opened the lesson", video_watched: "Watched the video", video_completed: "Completed the video", lesson_completed: "Completed the lesson", exam_started: "Started the exam", exam_passed: "Passed the exam", exam_failed: "Did not pass the exam", exam_updated: "Moved to a new exam version", retake_requested: "Requested a retake", retake_approved: "Retake approved", retake_rejected: "Retake rejected", certificate_chosen: "Chose a certificate", course_updated: "Moved to a new course version", course_completed: "Completed the course", certificate_issued: "Certificate issued", certificate_reissued: "Certificate reissued", certificate_revoked: "Certificate revoked", suspended: "Suspended", reactivated: "Reactivated", details_changed: "Details corrected", video_progress_reset: "Video progress reset" };
function Timeline({ id }) {
  const [page, setPage] = useState(1);
  const t = useApi(`${A}/students/${id}/timeline?page=${page}&limit=50`);
  const info = (e) => [e.type === "video_watched" && `${clock(e.data.learningMs)} played`, e.data?.score !== undefined && `${e.data.score}%`, e.data?.attemptNo && `attempt ${e.data.attemptNo}`, e.data?.timeUp && "time ran out", e.data?.version && `version ${e.data.version}`, e.data?.certificateNo, e.data?.reason || e.data?.remarks, e.type === "video_progress_reset" && `was ${e.data.watchedPercent}%`].filter(Boolean).join(" · ");
  return (
    <Card pad={false}>
      <ErrorBanner onRetry={t.reload}>{t.error}</ErrorBanner>
      <ol className="divide-y divide-ink-100">{t.data?.events.map((e, i) => <li key={i} className="grid gap-x-4 gap-y-0.5 px-4 py-2.5 text-sm sm:grid-cols-[11rem_1fr]"><time className="text-xs leading-5 text-ink-500">{dt(e.at)}</time><div><span className="font-semibold text-ink-900">{EVENTS[e.type] || e.type}</span>{info(e) && <span className="text-ink-700">: {info(e)}</span>}{(e.lesson || e.course) && <div className="text-xs text-ink-500">{[e.course, e.lesson].filter(Boolean).join(" › ")}</div>}{e.actor && <div className="text-xs text-ink-500">by {e.actor}</div>}</div></li>)}</ol>
      <div className="p-3"><Pagination page={page} limit={50} total={t.data?.total} onPage={setPage} /></div>
    </Card>
  );
}

function EditDialog({ open, s, onClose, onDone }) {
  const [f, setF] = useState({ name: s.name, mobile: s.mobile });
  const { run, busy, error, fields } = useRun();
  const save = async (e) => (e.preventDefault(), (await run(() => send(`/students/${s.id}`, f, "PUT"))) && (onDone(), onClose()));
  return (
    <Modal open={open} onClose={onClose} title="Correct details" footer={<><Btn onClick={onClose}>Cancel</Btn><Btn type="submit" form="stu" variant="primary" disabled={busy}>Save</Btn></>}>
      <form id="stu" onSubmit={save} className="flex flex-col gap-3"><Field label="Name" error={fields.name}><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Mobile number" error={fields.mobile}><input className={inputCls} value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} /></Field><p className="text-xs text-ink-500">The email address is the sign-in of the Ixitek account and is changed there. A certificate that was already issued keeps the old name until you reissue it.</p>{!fields.name && !fields.mobile && <ErrorBanner>{error}</ErrorBanner>}</form>
    </Modal>
  );
}
function EnrollDialog({ open, s, onClose, onDone }) {
  const tree = useTree();
  const [course, setCourse] = useState("");
  const { run, busy, error } = useRun();
  const options = tree.courses.filter((c) => c.status === "published" && !s.enrollments.some((e) => e.courseId === c.id));
  return (
    <Modal open={open} onClose={onClose} title={`Enrol ${s.name}`} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy || !course} onClick={async () => (await run(() => send("/enrollments", { studentId: s.id, courseId: course }))) && (onDone(), onClose())}>Enrol</Btn></>}>
      <div className="flex flex-col gap-3">{options.length ? <Field label="Course"><select className={inputCls} value={course} onChange={(e) => setCourse(e.target.value)}><option value="">Choose a course</option>{options.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></Field> : <p>There is no other published course.</p>}<ErrorBanner>{error}</ErrorBanner></div>
    </Modal>
  );
}
