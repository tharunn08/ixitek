// Admin → Ixitek University → Activity logs
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ErrorBanner, PageHeader, Pagination, SearchInput, Table, Tabs, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, StudentLink } from "../../../components/admin/university/shared.jsx";
import { DateRange } from "./Overview.jsx";

export const FLAGS = { link_of_another_learner: "Used another learner’s video link", faster_than_real_time: "Reported more playback than time passed", claimed_unplayed_video: "Reported parts that were never loaded", second_device: "Opened on a second device" };
const AREAS = [["course", "Courses"], ["module", "Modules"], ["lesson", "Lessons"], ["video", "Videos"], ["exam", "Exams"], ["question", "Questions"], ["student", "Students"], ["enrollment", "Enrolments"], ["retake", "Retakes"], ["certificate", "Certificates"], ["report", "Reports"], ["settings", "Settings"]];
const words = (a) => a.replace(/[._]/g, " ");

export default function Activity() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "admin";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="ScrollText" title="Activity logs" subtitle="Who changed what and when. Entries cannot be edited or deleted here." />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} tabs={[{ id: "admin", label: "Admin actions" }, { id: "playback", label: "Unusual playback" }]} />
      {tab === "admin" ? <Actions /> : <Playback />}
    </div>
  );
}

function Actions() {
  const [area, setArea] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [dates, setDates] = useState({ from: "", to: "" });
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [area, dq, dates]);
  const l = useApi(`${A}/activity?${new URLSearchParams({ area, q: dq, ...dates, page, limit: 50 })}`);
  return (
    <>
      <div className="flex flex-col gap-2 xl:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Person, action or text" className="xl:w-72" /><select className={`${inputCls} xl:w-44`} aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)}><option value="">All areas</option>{AREAS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select><DateRange value={dates} onChange={setDates} /></div>
      <ErrorBanner onRetry={l.reload}>{l.error}</ErrorBanner>
      <Table loading={l.loading} rows={l.data?.entries} empty="No activity here." columns={[
        { key: "at", label: "When", render: (e) => <span className="whitespace-nowrap text-xs">{dt(e.at)}</span> },
        { key: "by", label: "Who", render: (e) => <span className="text-xs">{e.by}</span> },
        { key: "action", label: "Action", render: (e) => <span className="text-sm font-semibold first-letter:uppercase">{words(e.action)}</span> },
        { key: "entity", label: "Record", render: (e) => <span className="text-xs text-ink-600">{words(e.entity)} {e.entityId}</span> },
        { key: "change", label: "Details", render: (e) => <div className="max-w-md text-xs">{(e.after?.title || e.after?.lesson || e.after?.file) && <p className="text-ink-700">{e.after.title || e.after.lesson || e.after.file}</p>}{e.reason && <p className="text-ink-700">{e.reason}</p>}{(e.before || e.after) && <details><summary className="cursor-pointer text-brand-700">All values</summary><pre className="mt-1 whitespace-pre-wrap break-all rounded bg-ink-50 p-2 text-[11px]">{JSON.stringify({ before: e.before, after: e.after }, null, 1)}</pre></details>}</div> },
      ]} />
      <Pagination page={page} limit={50} total={l.data?.total} onPage={setPage} />
    </>
  );
}
function Playback() {
  const [page, setPage] = useState(1);
  const l = useApi(`${A}/playback-flags?page=${page}&limit=25`);
  const info = (d) => Object.entries(d || {}).filter(([k]) => /seconds|ip/i.test(k)).map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${v}`).join(", ");
  return (
    <>
      <p className="text-sm text-ink-600">Recorded for review. Nothing is blocked automatically; suspicious time is simply not counted.</p>
      <ErrorBanner onRetry={l.reload}>{l.error}</ErrorBanner>
      <Table loading={l.loading} rows={l.data?.flags} empty="Nothing unusual was recorded." columns={[
        { key: "at", label: "When", render: (f) => <span className="whitespace-nowrap text-xs">{dt(f.at)}</span> },
        { key: "student", label: "Student", render: (f) => (f.student ? <div><StudentLink s={f.student} /><div className="text-xs text-ink-500">{f.student.email}</div></div> : "–") },
        { key: "kind", label: "What", render: (f) => <span className="font-semibold">{FLAGS[f.kind] || words(f.kind)}</span> },
        { key: "lesson", label: "Lesson", render: (f) => f.lesson || "–" },
        { key: "details", label: "Details", render: (f) => <span className="text-xs text-ink-600">{info(f.details)}</span> },
        { key: "ip", label: "IP", render: (f) => <span className="text-xs text-ink-500">{f.ip}</span> },
      ]} />
      <Pagination page={page} limit={25} total={l.data?.total} onPage={setPage} />
    </>
  );
}
