// Admin → Ixitek University → Student management
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiDownload } from "../../../lib/api.js";
import { minutes } from "../../../lib/university.js";
import { Btn, ErrorBanner, PageHeader, Pagination, SearchInput, Table, dt, inputCls, num, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, Scope, Status, StudentLink, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";

const PAGE = 25;
export default function Students() {
  const can = useCan();
  const navigate = useNavigate();
  const tree = useTree();
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [status, setStatus] = useState("");
  const [course, setCourse] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [dq, status, course]);
  const filter = new URLSearchParams({ q: dq, status, course });
  const list = useApi(`${A}/students?${filter}&page=${page}&limit=${PAGE}`);
  const { run, busy, error } = useRun();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="Users" title="Student management" subtitle="Everyone registered for Ixitek University." actions={can.reports && <Btn icon="FileSpreadsheet" disabled={busy} onClick={() => run(() => apiDownload(`${A}/reports/students.xlsx?${filter}`, "students.xlsx"))}>Export to Excel</Btn>} />
      <div className="flex flex-col gap-2 md:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Name, mobile or email" className="md:w-80" /><select className={`${inputCls} md:w-40`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All students</option><option value="active">Active</option><option value="suspended">Suspended</option></select><Scope tree={tree} levels={1} value={{ course }} onChange={(v) => setCourse(v.course)} /></div>
      <ErrorBanner onRetry={list.reload}>{list.error || error}</ErrorBanner>
      <Table loading={list.loading} rows={list.data?.students} onRowClick={(s) => navigate(`/admin/university/students/${s.id}`)} empty={dq || status || course ? "No student matches." : "Nobody has registered yet."} columns={[
        { key: "name", label: "Student", render: (s) => <div><StudentLink s={s} /><div className="text-xs text-ink-500">{s.email} · {s.mobile}</div></div> },
        { key: "status", label: "Status", render: (s) => <Status s={s.status} /> },
        { key: "enrollments", label: "Courses", align: "right", render: (s) => num(s.enrollments) },
        { key: "completed", label: "Completed", align: "right", render: (s) => num(s.completed) },
        { key: "certificates", label: "Certificates", align: "right", render: (s) => num(s.certificates) },
        { key: "learningMs", label: "Learning time", align: "right", render: (s) => minutes(s.learningMs / 60000) || "–" },
        { key: "registeredAt", label: "Registered", render: (s) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(s.registeredAt)}</span> },
        { key: "lastActiveAt", label: "Last active", render: (s) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(s.lastActiveAt)}</span> },
      ]} />
      <Pagination page={page} limit={PAGE} total={list.data?.total} onPage={setPage} />
    </div>
  );
}
