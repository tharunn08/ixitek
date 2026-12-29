// Admin → Ixitek University → Overview
import { useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { Btn, Card, ErrorBanner, PageHeader, Stat, Table, inputCls, num, useApi } from "../../../components/admin/kit/index.jsx";
import { A, Scope, Status, useTree } from "../../../components/admin/university/shared.jsx";

export const pct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
export const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();

export function DateRange({ value, onChange }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-40"><input type="date" aria-label="From date" className={inputCls} value={value.from || ""} max={value.to || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} /></span>
      <span className="text-sm text-ink-500">to</span>
      <span className="w-40"><input type="date" aria-label="To date" className={inputCls} value={value.to || ""} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} /></span>
    </div>
  );
}

export default function Overview() {
  const tree = useTree();
  const [f, setF] = useState({ course: "", module: "", lesson: "", from: "", to: "" });
  const o = useApi(`${A}/overview?${query(f)}`);
  const d = o.data;
  const filtered = Object.values(f).some(Boolean);
  const todo = d && [
    [d.retakesPending, "retake request to decide", "retake requests to decide", "/admin/university/retakes", "RotateCcw"],
    [d.enrollments.pending, "paid enrolment to activate", "paid enrolments to activate", "/admin/university/enrollments?status=pending", "UserPlus"],
    [d.videos.failed, "video failed", "videos failed", "/admin/university/videos?status=failed", "AlertTriangle"],
    [d.videos.waiting + d.videos.uploading, "video uploading or processing", "videos uploading or processing", "/admin/university/videos?status=processing", "Film"],
    [d.playbackFlags7d, "unusual playback event in 7 days", "unusual playback events in 7 days", "/admin/university/activity?tab=playback", "ShieldAlert"],
  ].filter((t) => t[0] > 0);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="GraduationCap" title="Ixitek University" subtitle="Courses, learners and results. All figures are calculated from the recorded data." actions={<><Btn size="sm" icon="RefreshCw" onClick={o.reload}>Refresh</Btn><Link to="/university" className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-ink-700 hover:text-brand-700"><Icon name="ExternalLink" className="h-3.5 w-3.5" /> Learner site</Link></>} />
      <div className="flex flex-col gap-2 xl:flex-row">
        <Scope tree={tree} value={f} onChange={(v) => setF({ ...f, ...v })} />
        <DateRange value={f} onChange={(v) => setF({ ...f, ...v })} />
        {filtered && <Btn size="sm" variant="ghost" onClick={() => setF({ course: "", module: "", lesson: "", from: "", to: "" })}>Clear filters</Btn>}
      </div>
      <ErrorBanner onRetry={o.reload}>{o.error}</ErrorBanner>
      {!d && !o.error && <div className="h-64 animate-pulse rounded-xl bg-white" />}
      {d && (
        <>
          {todo.length > 0 && (
            <Card title="Needs attention" pad={false}>
              <ul className="divide-y divide-ink-100">
                {todo.map(([n, one, many, to, icon]) => <li key={to}><Link to={to} className="focus-ring flex items-center gap-3 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50"><Icon name={icon} className="h-4 w-4 text-amber-600" /><span className="flex-1"><b className="text-ink-900">{num(n)}</b> {n === 1 ? one : many}</span><Icon name="ChevronRight" className="h-4 w-4 text-ink-300" /></Link></li>)}
              </ul>
            </Card>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Enrolled students" value={num(d.students.enrolled)} hint={`${num(d.students.registered)} registered`} />
            <Stat label="Active learners" value={num(d.students.active)} hint={d.students.activeDays ? `Last ${d.students.activeDays} days` : "In the chosen dates"} />
            <Stat label="Course completion" value={pct(d.enrollments.completionRate)} hint={`${num(d.enrollments.completed)} of ${num(d.enrollments.total)} enrolments`} />
            <Stat label="Certificates issued" value={num(d.certificates.valid)} hint={d.certificates.revoked ? `${num(d.certificates.revoked)} revoked` : "None revoked"} />
            <Stat label="Courses" value={num(d.courses.total)} hint={`${num(d.courses.published)} published`} />
            <Stat label="Published lessons" value={num(d.lessons.published)} hint={`of ${num(d.lessons.total)}, in ${num(d.modules.published)} published modules`} />
            <Stat label="Videos" value={num(d.videos.total)} hint={`${num(d.videos.published)} published, ${num(d.videos.waiting)} waiting, ${num(d.videos.failed)} failed`} tone={d.videos.failed ? "red" : "ink"} />
            <Stat label="Exam pass rate" value={pct(d.exams.passRate)} hint={`${num(d.exams.passed)} passed, ${num(d.exams.failed)} failed attempts`} />
          </div>
          <Card title="Learning time per day (minutes)"><Bars rows={d.daily} /></Card>
          <CourseTable rows={d.courseStats} />
          <LessonTable rows={d.lessonStats} />
        </>
      )}
    </div>
  );
}

const shortDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
function Bars({ rows }) {
  const [hover, setHover] = useState(null);
  const top = Math.max(...rows.map((r) => r.minutes), 1);
  const total = rows.reduce((n, r) => n + r.minutes, 0);
  if (!total) return <p className="py-6 text-center text-sm text-ink-500">No learning time was recorded in this period.</p>;
  const show = hover === null ? null : rows[hover];
  return (
    <div>
      <p className="mb-2 h-5 text-sm text-ink-600" aria-live="polite">{show ? <><b className="text-ink-900">{shortDay(show.day)}</b>: {num(show.minutes)} minutes, {num(show.learners)} {show.learners === 1 ? "learner" : "learners"}</> : `${num(total)} ${total === 1 ? "minute" : "minutes"} in total`}</p>
      <div className="flex h-36 items-end gap-px border-b border-ink-200" role="img" aria-label={`Learning minutes per day, ${num(total)} in total, highest day ${num(top)}`} onMouseLeave={() => setHover(null)}>
        {rows.map((r, i) => <div key={r.day} onMouseEnter={() => setHover(i)} className="flex h-full min-w-0 flex-1 items-end"><div className={`w-full rounded-t-sm ${hover === i ? "bg-brand-800" : "bg-brand-500"}`} style={{ height: r.minutes ? `max(2px, ${(r.minutes / top) * 100}%)` : 0 }} /></div>)}
      </div>
      <div className="mt-1 flex justify-between text-xs text-ink-500"><span>{shortDay(rows[0].day)}</span><span>Highest day: {num(top)} min</span><span>{shortDay(rows[rows.length - 1].day)}</span></div>
    </div>
  );
}

export function CourseTable({ rows }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-bold text-ink-900">Courses</h2>
      <Table rows={rows} empty="No courses yet." columns={[
        { key: "course", label: "Course", render: (r) => <span className="flex flex-wrap items-center gap-2"><Link to={`/admin/university/courses/${r.id}`} className="font-semibold text-brand-700 hover:underline">{r.course}</Link><Status s={r.status} /></span> },
        { key: "enrolled", label: "Enrolled", align: "right", render: (r) => num(r.enrolled) },
        { key: "notStarted", label: "Not started", align: "right", render: (r) => num(r.notStarted) },
        { key: "completed", label: "Completed", align: "right", render: (r) => num(r.completed) },
        { key: "completionRate", label: "Completion rate", align: "right", render: (r) => pct(r.completionRate) },
        { key: "averageProgress", label: "Average progress", align: "right", render: (r) => (r.enrolled ? `${r.averageProgress}%` : "–") },
        { key: "learningMinutes", label: "Learning time", align: "right", render: (r) => `${num(r.learningMinutes)} min` },
      ]} />
    </section>
  );
}
export function LessonTable({ rows }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-bold text-ink-900">Pass and failure per lesson</h2>
      <Table rows={rows} empty="No lessons yet." columns={[
        { key: "lesson", label: "Lesson", render: (r) => <div><Link to={`/admin/university/lessons/${r.id}`} className="font-semibold text-brand-700 hover:underline">{r.lesson}</Link><div className="text-[11px] text-ink-500">{r.course} › {r.module}</div></div> },
        { key: "opened", label: "Opened", align: "right", render: (r) => num(r.opened) },
        { key: "videoCompleted", label: "Video done", align: "right", render: (r) => num(r.videoCompleted) },
        { key: "sat", label: "Sat exam", align: "right", render: (r) => num(r.sat) },
        { key: "passed", label: "Passed", align: "right", render: (r) => <span className="text-emerald-700">{num(r.passed)} <span className="text-ink-400">{r.passRate !== null && `(${r.passRate}%)`}</span></span> },
        { key: "failed", label: "Not passed", align: "right", render: (r) => <span className={r.failed ? "text-red-700" : ""}>{num(r.failed)} <span className="text-ink-400">{r.failRate !== null && `(${r.failRate}%)`}</span></span> },
        { key: "firstTimePassRate", label: "First-time pass", align: "right", render: (r) => pct(r.firstTimePassRate) },
        { key: "averageScore", label: "Average score", align: "right", render: (r) => pct(r.averageScore) },
      ]} />
    </section>
  );
}
