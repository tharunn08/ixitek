// Admin → Ixitek University → Reports & analytics
import { useState } from "react";
import { Icon } from "../../../lib/icons.jsx";
import { apiDownload } from "../../../lib/api.js";
import { Btn, Card, ErrorBanner, PageHeader, useApi } from "../../../components/admin/kit/index.jsx";
import { A, Scope, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import { CourseTable, DateRange, LessonTable, query } from "./Overview.jsx";

const FILES = [
  ["progress", "Student progress", "One row per enrolment, one per lesson and one per exam attempt: progress, learning time, scores, retakes, certificate."],
  ["students", "Students", "Contact details, registration date, courses, certificates and learning time."],
  ["courses", "Courses and lessons", "Completion rates, pass and failure rates, average scores."],
];
export default function Reports() {
  const can = useCan();
  const tree = useTree();
  const [f, setF] = useState({ course: "", module: "", lesson: "", from: "", to: "" });
  const r = useApi(`${A}/reports?${query(f)}`);
  const { run, busy, error } = useRun();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="BarChart3" title="Reports & analytics" subtitle="Learning time counts validated playback only, not the time a page was open." />
      <div className="flex flex-col gap-2 xl:flex-row"><Scope tree={tree} value={f} onChange={(v) => setF({ ...f, ...v })} /><DateRange value={f} onChange={(v) => setF({ ...f, ...v })} /></div>
      {can.reports && (
        <Card title="Excel files" pad={false}>
          <ul className="divide-y divide-ink-100">{FILES.map(([id, name, text]) => <li key={id} className="flex flex-wrap items-center gap-3 px-4 py-3"><Icon name="FileSpreadsheet" className="h-5 w-5 text-emerald-700" /><span className="min-w-0 flex-1 basis-60 text-sm"><b className="text-ink-900">{name}</b><span className="block text-xs text-ink-500">{text}</span></span><Btn size="sm" icon="Download" disabled={busy} onClick={() => run(() => apiDownload(`${A}/reports/${id}.xlsx?${query({ course: f.course, module: f.module, lesson: f.lesson, from: f.from, to: f.to })}`, `${id}.xlsx`))}>Download</Btn></li>)}</ul>
          <p className="border-t border-ink-100 px-4 py-2 text-xs text-ink-500">The course and dates chosen above apply to the files too.</p>
        </Card>
      )}
      <ErrorBanner>{error}</ErrorBanner>
      <ErrorBanner onRetry={r.reload}>{r.error}</ErrorBanner>
      {!r.data && !r.error && <div className="h-64 animate-pulse rounded-xl bg-white" />}
      {r.data && <><CourseTable rows={r.data.courses} /><LessonTable rows={r.data.lessons} /></>}
    </div>
  );
}
