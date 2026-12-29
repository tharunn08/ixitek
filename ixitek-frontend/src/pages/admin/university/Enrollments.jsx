// Admin → Ixitek University → Enrollment management
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { apiDownload } from "../../../lib/api.js";
import { minutes } from "../../../lib/university.js";
import { Btn, ErrorBanner, PageHeader, Pagination, SearchInput, Table, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, ConfirmDialog, Scope, Status, StudentLink, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";
import { DateRange } from "./Overview.jsx";

const PAGE = 25;
export default function Enrollments() {
  const can = useCan();
  const tree = useTree();
  const [params] = useSearchParams();
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [status, setStatus] = useState(params.get("status") || "");
  const [course, setCourse] = useState("");
  const [dates, setDates] = useState({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [act, setAct] = useState(null);
  useEffect(() => setPage(1), [dq, status, course, dates]);
  const filter = new URLSearchParams({ q: dq, status, course, ...dates });
  const list = useApi(`${A}/enrollments?${filter}&page=${page}&limit=${PAGE}`);
  const { run, busy, error } = useRun();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="UserPlus" title="Enrollment management" subtitle="Who takes which course, and how far they are. To enrol someone yourself, open the student." actions={can.reports && <Btn icon="FileSpreadsheet" disabled={busy} onClick={() => run(() => apiDownload(`${A}/reports/progress.xlsx?${filter}`, "progress.xlsx"))}>Export progress to Excel</Btn>} />
      <div className="flex flex-col gap-2 xl:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Name, mobile or email" className="xl:w-64" /><select className={`${inputCls} xl:w-44`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All enrolments</option><option value="pending">Waiting for activation</option><option value="active">Active</option><option value="completed">Completed</option><option value="suspended">Suspended</option></select><Scope tree={tree} levels={1} value={{ course }} onChange={(v) => setCourse(v.course)} /><DateRange value={dates} onChange={setDates} /></div>
      <ErrorBanner onRetry={list.reload}>{list.error || error}</ErrorBanner>
      <Table loading={list.loading} rows={list.data?.enrollments} empty="No enrolments here." columns={[
        { key: "student", label: "Student", render: (e) => <div><StudentLink s={e.student} /><div className="text-xs text-ink-500">{e.student.email} · {e.student.mobile}</div></div> },
        { key: "course", label: "Course", render: (e) => <div className="text-sm">{e.course}<div className="text-xs text-ink-500">Version {e.courseVersion}</div></div> },
        { key: "status", label: "Status", render: (e) => <Status s={e.status} /> },
        { key: "progress", label: "Progress", align: "right", render: (e) => `${e.completedAt ? 100 : e.progress}%` },
        { key: "learningMs", label: "Learning time", align: "right", render: (e) => minutes(e.learningMs / 60000) || "–" },
        { key: "last", label: "Last lesson", render: (e) => <div className="text-xs">{e.lastLesson || "–"}<div className="text-ink-500">{dt(e.lastAccessedAt)}</div></div> },
        { key: "enrolledAt", label: "Enrolled", render: (e) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(e.enrolledAt)}</span> },
        ...(can.students ? [{ key: "act", label: "", render: (e) => (e.status === "pending" ? <Btn size="sm" variant="primary" onClick={() => setAct({ e, status: "active" })}>Activate</Btn> : e.status === "suspended" ? <Btn size="sm" onClick={() => setAct({ e, status: "active" })}>Reactivate</Btn> : <Btn size="sm" variant="ghost" onClick={() => setAct({ e, status: "suspended" })}>Suspend</Btn>) }] : []),
      ]} />
      <Pagination page={page} limit={PAGE} total={list.data?.total} onPage={setPage} />
      <ConfirmDialog open={Boolean(act)} onClose={() => setAct(null)} title={act?.status === "suspended" ? "Suspend this enrolment?" : act?.e.status === "pending" ? "Activate this enrolment?" : "Reactivate this enrolment?"} confirm={act?.status === "suspended" ? "Suspend" : "Activate"} danger={act?.status === "suspended"} reason={act?.status === "suspended" ? true : act?.e.status === "pending" ? "Payment note (optional)" : undefined} onConfirm={async (reason) => (await send(`/enrollments/${act.e.id}/status`, { status: act.status, reason }), list.reload())}>
        <p>{act?.e.student.name}, {act?.e.course}. {act?.status === "suspended" ? "The course closes for this learner. Progress and results are kept." : "The learner gets an email and can start."}</p>
      </ConfirmDialog>
    </div>
  );
}
