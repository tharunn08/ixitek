// Building blocks shared by the University admin pages.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Reorder, useDragControls } from "framer-motion";
import { Icon } from "../../../lib/icons.jsx";
import { apiFetch } from "../../../lib/api.js";
import { clock } from "../../../lib/university.js";
import { Btn, Drawer, ErrorBanner, Field, Modal, Notice, Pill, dt, inputCls, useApi } from "../kit/index.jsx";
import { useAdminAuth } from "../../../context/AdminAuthContext.jsx";

export const A = "/api/admin/university";
export const useCan = () => {
  const { can } = useAdminAuth();
  return { edit: can("university.content"), publish: can("university.publish"), students: can("university.students"), certificates: can("university.certificates"), reports: can("university.reports"), settings: can("university.settings") };
};

const STATUS = { draft: ["gray", "Draft"], published: ["green", "Published"], archived: ["gray", "Archived"], uploading: ["blue", "Uploading"], processing: ["amber", "Processing"], ready: ["blue", "Ready"], failed: ["red", "Failed"], active: ["green", "Active"], pending: ["amber", "Pending"], suspended: ["red", "Suspended"], completed: ["blue", "Completed"], approved: ["green", "Approved"], rejected: ["red", "Rejected"], valid: ["green", "Valid"], revoked: ["red", "Revoked"], replaced: ["gray", "Replaced"] };
export function Status({ s, changes, at }) {
  const [tone, text] = STATUS[s] || ["gray", s];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Pill tone={tone}>{text}</Pill>
      {changes && <Pill tone="amber" title="Learners still see the last published version">Unpublished changes</Pill>}
      {at && <Pill tone="blue" title={dt(at)}>Scheduled {dt(at)}</Pill>}
    </span>
  );
}

/** Course → module → lesson selectors. `levels` = how many to show. */
export function useTree() {
  const t = useApi(`${A}/tree`);
  return { courses: t.data?.courses || [], reload: t.reload, loading: t.loading };
}
export function Scope({ tree, value, onChange, levels = 3, all = true, className = "" }) {
  const course = tree.courses.find((c) => c.id === value.course);
  const modules = course ? course.modules : [];
  const module_ = modules.find((m) => m.id === value.module);
  const sel = `${inputCls} sm:w-56`;
  return (
    <div className={`flex flex-col gap-2 sm:flex-row sm:flex-wrap ${className}`}>
      <select aria-label="Course" className={sel} value={value.course || ""} onChange={(e) => onChange({ course: e.target.value, module: "", lesson: "" })}>
        <option value="">{all ? "All courses" : "Choose a course"}</option>
        {tree.courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
      {levels > 1 && <select aria-label="Module" className={sel} disabled={!course} value={value.module || ""} onChange={(e) => onChange({ ...value, module: e.target.value, lesson: "" })}>
        <option value="">{all ? "All modules" : "Choose a module"}</option>
        {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
      </select>}
      {levels > 2 && <select aria-label="Lesson" className={sel} disabled={!module_} value={value.lesson || ""} onChange={(e) => onChange({ ...value, lesson: e.target.value })}>
        <option value="">{all ? "All lessons" : "Choose a lesson"}</option>
        {(module_?.lessons || []).map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
      </select>}
    </div>
  );
}
/** One select with every lesson, grouped by course and module. */
export function LessonSelect({ tree, value, onChange, label = "Lesson", empty = "Not assigned", className = "" }) {
  return (
    <select aria-label={label} className={`${inputCls} ${className}`} value={value || ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {tree.courses.flatMap((c) => c.modules.map((m) => (
        <optgroup key={m.id} label={`${c.title} › ${m.title}`}>
          {m.lessons.map((l) => <option key={l.id} value={l.id}>{l.title}{l.hasVideo ? " (has a video)" : ""}</option>)}
        </optgroup>
      )))}
    </select>
  );
}

/** Drag to reorder (mouse or touch), or use the arrow buttons. Saves once, on drop. */
export function Sortable({ items, onSave, disabled, children, className = "" }) {
  const serverOrder = items.map((i) => i.id).join();
  const [order, setOrder] = useState(() => items.map((i) => i.id));
  const [error, setError] = useState("");
  // The list reloads after every save. While something is being dragged or
  // saved, that older order must not replace what the person sees.
  const hold = useRef({ dragging: false, saving: 0, queue: Promise.resolve() });
  const server = useRef(serverOrder);
  const sync = () => setOrder(server.current ? server.current.split(",") : []);
  useEffect(() => {
    server.current = serverOrder;
    if (!hold.current.dragging && !hold.current.saving) sync();
  }, [serverOrder]);
  const save = (next) => {
    const h = hold.current;
    if (!h.saving && next.join() === server.current) return;
    setError("");
    h.saving += 1;
    h.queue = h.queue.then(() => onSave(next)).then(() => {
      server.current = next.join();
      h.saving -= 1;
    }, (e) => {
      h.saving -= 1;
      setError(e.message);
      if (!h.saving) sync();
    });
  };
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const rows = [...order.map(String).filter((id) => byId.has(id)), ...[...byId.keys()].filter((id) => !order.map(String).includes(id))];
  const move = (i, d) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setOrder(next);
    save(next);
  };
  const drag = (on) => {
    hold.current.dragging = on;
    if (!on) save(rows);
  };
  return (
    <>
      <ErrorBanner>{error}</ErrorBanner>
      <Reorder.Group axis="y" as="ol" values={rows} onReorder={setOrder} className={`flex flex-col gap-2 ${className}`}>
        {rows.map((id, i) => <SortItem key={id} id={id} item={byId.get(id)} disabled={disabled} onDrag={drag} up={i > 0 ? () => move(i, -1) : null} down={i < rows.length - 1 ? () => move(i, 1) : null}>{children(byId.get(id), i)}</SortItem>)}
      </Reorder.Group>
    </>
  );
}
function SortItem({ id, item, children, onDrag, up, down, disabled }) {
  const controls = useDragControls();
  const name = item.title || item.question || "item";
  const arrow = "focus-ring rounded p-0.5 text-ink-400 hover:text-brand-700 disabled:opacity-30";
  return (
    <Reorder.Item value={id} as="li" dragListener={false} dragControls={controls} onDragStart={() => onDrag(true)} onDragEnd={() => onDrag(false)} className="relative flex items-stretch gap-2 rounded-xl border border-ink-100 bg-white shadow-sm">
      {!disabled && (
        <div className="flex shrink-0 flex-col items-center justify-center gap-0.5 border-r border-ink-100 px-1.5">
          <button type="button" className={arrow} disabled={!up} onClick={up} aria-label={`Move ${name} up`}><Icon name="ChevronUp" className="h-4 w-4" /></button>
          <span role="presentation" title="Drag to reorder" className="cursor-grab touch-none text-ink-300 hover:text-ink-600 active:cursor-grabbing" onPointerDown={(e) => controls.start(e)}><Icon name="GripVertical" className="h-5 w-5" /></span>
          <button type="button" className={arrow} disabled={!down} onClick={down} aria-label={`Move ${name} down`}><Icon name="ChevronDown" className="h-4 w-4" /></button>
        </div>
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </Reorder.Item>
  );
}

/** Run an action with busy/error state; resolves to true on success. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState({});
  const run = async (fn) => {
    setBusy(true);
    setError("");
    setFields({});
    try {
      const r = await fn();
      setBusy(false);
      return r === undefined ? true : r;
    } catch (e) {
      setError(e.message);
      if (e.status === 422 && e.details) setFields(e.details);
      setBusy(false);
      return false;
    }
  };
  return { run, busy, error, setError, fields };
}
export const send = (path, body = {}, method = "POST") => apiFetch(`${A}${path}`, { method, body });

/** Asks how a publication should affect learners who already started. */
export function PublishDialog({ open, onClose, title, onPublish, live, learners = 0, exam = false, ready = false, reset = false }) {
  const settings = useApi(open ? `${A}/settings` : null);
  const [note, setNote] = useState("");
  const [transition, setTransition] = useState("");
  const [refreshExams, setRefresh] = useState(false);
  const [includeReady, setReady] = useState(true);
  const [resetProgress, setReset] = useState(false);
  const { run, busy, error, setError } = useRun();
  const { settings: canReset } = useCan();
  useEffect(() => {
    if (open) (setNote(""), setTransition(""), setRefresh(false), setReady(true), setReset(false), setError(""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const mode = transition || settings.data?.settings.transition || "move";
  const go = async () => {
    if (await run(() => onPublish({ note, transition: mode, refreshExams, includeReady: ready && includeReady, resetProgress }))) onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy} onClick={go}>{busy ? "Publishing…" : "Publish"}</Btn></>}>
      <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
        <Field label="What changed? (kept in the version history)"><input className={inputCls} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={live ? "For example: corrected table on slide 4" : "First publication"} /></Field>
        {ready && <Check checked={includeReady} onChange={setReady} label="Also publish every draft lesson that is complete" hint="Lessons without a processed video or without exam questions stay drafts." />}
        {live && learners > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-semibold text-ink-600">{learners} learner{learners === 1 ? " has" : "s have"} already started</legend>
            <Radio name="tr" checked={mode === "move"} onChange={() => setTransition("move")} label="Move them to the new version" hint="Completed lessons, scores and watched time are kept." />
            <Radio name="tr" checked={mode === "keep"} onChange={() => setTransition("keep")} label="Only for new enrolments" hint="Current learners finish the version they started." />
          </fieldset>
        )}
        {exam && learners > 0 && <Check checked={refreshExams} onChange={setRefresh} label="Use the new exam for approved retakes too" hint="Without this, learners who already sat the exam keep the version they sat." />}
        {reset && canReset && learners > 0 && <Check checked={resetProgress} onChange={setReset} label="Reset the watched progress of this video" hint="Only for lessons that are not completed. Needs a reason above. Exam results are never reset." />}
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}
export function Check({ checked, onChange, label, hint, disabled }) {
  return (
    <label className={`flex items-start gap-2.5 text-sm ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-semibold text-ink-800">{label}</span>{hint && <span className="block text-xs text-ink-500">{hint}</span>}</span>
    </label>
  );
}
function Radio({ name, checked, onChange, label, hint }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="radio" name={name} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" checked={checked} onChange={onChange} />
      <span><span className="font-semibold text-ink-800">{label}</span>{hint && <span className="block text-xs text-ink-500">{hint}</span>}</span>
    </label>
  );
}

export function ConfirmDialog({ open, onClose, title, children, confirm = "Confirm", danger, reason, onConfirm }) {
  const [text, setText] = useState("");
  const { run, busy, error, setError } = useRun();
  useEffect(() => {
    if (open) (setText(""), setError(""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const go = async () => (await run(() => onConfirm(text.trim()))) && onClose();
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant={danger ? "danger" : "primary"} disabled={busy || (reason === true && text.trim().length < 3)} onClick={go}>{confirm}</Btn></>}>
      <div className="flex flex-col gap-3">
        {children}
        {reason && <Field label={reason === true ? "Reason (kept in the records)" : reason}><textarea className={inputCls} rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}

/** Choose a date and time (local) for automatic publication. */
export function ScheduleDialog({ open, onClose, value, title, onSave }) {
  const [at, setAt] = useState("");
  const { run, busy, error } = useRun();
  useEffect(() => {
    if (!open) return;
    const d = value ? new Date(value) : new Date(Math.ceil((Date.now() + 3600e3) / 1800e3) * 1800e3);
    setAt(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  }, [open, value]);
  const save = async (v) => (await run(() => onSave(v))) && onClose();
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<>{value && <Btn className="mr-auto" disabled={busy} onClick={() => save(null)}>Remove schedule</Btn>}<Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy || !at} onClick={() => save(new Date(at).toISOString())}>Schedule</Btn></>}>
      <div className="flex flex-col gap-3">
        <Field label="Publish on" hint={`Your time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}><input type="datetime-local" className={inputCls} value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        <Notice>If something is still missing at that time, nothing is published and the reason is shown here.</Notice>
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}

/** Earlier published versions: look at them, and bring one back. */
export function Versions({ type, id, onRestored }) {
  const list = useApi(`${A}/versions/${type}/${id}`);
  const [view, setView] = useState(null);
  const [back, setBack] = useState(null);
  const { publish, edit } = useCan();
  const rows = list.data?.versions;
  if (list.error) return <ErrorBanner onRetry={list.reload}>{list.error}</ErrorBanner>;
  if (rows && !rows.length) return <p className="text-sm text-ink-500">Nothing has been published yet. Every publication is kept here as a version.</p>;
  return (
    <>
      <ol className="divide-y divide-ink-100">
        {(rows || []).map((v, i) => (
          <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
            <span className="font-semibold text-ink-900">Version {v.version}</span>
            {i === 0 && <Pill tone="green">Current</Pill>}
            <span className="min-w-0 flex-1 basis-48 text-ink-600">{v.note}{v.restoredFrom ? ` (restored from version ${v.restoredFrom})` : ""}</span>
            <span className="text-xs text-ink-500">{v.by} · {dt(v.at)}</span>
            <span className="flex gap-1">
              {edit && <Btn size="sm" variant="ghost" onClick={() => setView(v.id)}>View</Btn>}
              {publish && i > 0 && <Btn size="sm" onClick={() => setBack(v)}>Restore</Btn>}
            </span>
          </li>
        ))}
      </ol>
      <Drawer open={Boolean(view)} onClose={() => setView(null)} title="Published version">{view && <VersionView id={view} />}</Drawer>
      <ConfirmDialog open={Boolean(back)} onClose={() => setBack(null)} title={`Restore version ${back?.version}?`} confirm="Restore and publish" reason="Why is it restored?" onConfirm={async (note) => (await send(`/versions/${back.id}/restore`, { note }), list.reload(), onRestored?.())}>
        <p>{type === "course" ? "The course, its modules, lessons, exams and their order go back to this version and are published as a new version. Lessons added since then become drafts." : "It is published as a new version. The versions in between stay in the history."}</p>
        <p>Learner progress, scores and certificates are not changed.</p>
      </ConfirmDialog>
    </>
  );
}
function VersionView({ id }) {
  const v = useApi(`${A}/versions/${id}`);
  const d = v.data?.version;
  if (v.error) return <ErrorBanner onRetry={v.reload}>{v.error}</ErrorBanner>;
  if (!d) return <div className="h-40 animate-pulse rounded-xl bg-ink-100" />;
  const s = d.snapshot;
  const row = (k, val) => val !== null && val !== undefined && val !== "" && <div key={k} className="grid grid-cols-[9rem_1fr] gap-3 py-2 text-sm"><dt className="text-ink-500">{k}</dt><dd className="whitespace-pre-line text-ink-900">{val}</dd></div>;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-ink-600">Version {d.version}, published {dt(d.at)} by {d.by}. {d.note}</p>
      <dl className="divide-y divide-ink-100">
        {row("Title", s.title)}
        {row("Summary", s.summary)}
        {row("Description", s.description)}
        {row("Objectives", s.objectives?.join("\n"))}
        {row("Category", s.category)}
        {row("Level", s.difficulty)}
        {row("Access", s.accessType)}
        {row("Video length", s.durationMs && clock(s.durationMs))}
        {row("Captions", s.captions?.map((c) => c.label).join(", "))}
        {row("Watch requirement", s.watchPercent && `${s.watchPercent}%`)}
        {row("Downloads", s.resources?.map((r) => r.title).join("\n"))}
        {row("Video", d.linked?.video && `${d.linked.video.title} (version ${d.linked.video.version}, ${clock(d.linked.video.durationMs)})`)}
        {row("Exam", d.linked?.exam && `Version ${d.linked.exam.version}, ${d.linked.exam.questions} questions`)}
        {row("Pass mark", s.passPercent && `${s.passPercent}%`)}
        {row("Questions per exam", s.questions && (s.questionCount || "All"))}
        {row("Time limit", s.questions && (s.durationMinutes ? `${s.durationMinutes} minutes` : "None"))}
      </dl>
      {d.outline && <ol className="flex flex-col gap-3 text-sm">{d.outline.map((m, i) => <li key={i}><p className="font-semibold text-ink-900">{m.title}</p><ul className="mt-1 list-disc pl-5 text-ink-600">{m.lessons.map((l, k) => <li key={k}>{l.title} (version {l.version})</li>)}</ul></li>)}</ol>}
      {s.questions && <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm">{s.questions.map((q) => <li key={q.id}><p className="font-semibold text-ink-900">{q.question}</p><ul className="mt-1 text-ink-600">{q.options.map((o, i) => <li key={i} className={i === q.correct ? "font-semibold text-emerald-700" : ""}>{i === q.correct ? "✓ " : "– "}{o}</li>)}</ul></li>)}</ol>}
    </div>
  );
}

/** Submit button of a form that says when the values were saved. */
export function SaveButton({ busy, dirty, error, children = "Save draft" }) {
  const [saved, setSaved] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !busy && !error) setSaved(true);
    was.current = busy;
  }, [busy, error]);
  // After a save the form is "dirty" until the new values arrive; only a new edit clears the note.
  const clean = useRef(true);
  useEffect(() => {
    if (dirty && clean.current) setSaved(false);
    clean.current = !dirty;
  }, [dirty]);
  return (
    <span className="inline-flex items-center gap-3">
      <Btn type="submit" variant="primary" icon="Save" disabled={busy || !dirty}>{busy ? "Saving…" : children}</Btn>
      <span role="status" className="text-xs font-semibold text-emerald-700">{saved && !dirty ? "Saved" : ""}</span>
    </span>
  );
}

/** What still has to be done before a lesson can be published. */
export function Todo({ problems }) {
  if (!problems?.length) return null;
  return <ul className="flex flex-col gap-0.5 text-xs text-amber-800">{problems.map((p) => <li key={p} className="flex items-start gap-1"><Icon name="CircleDot" className="mt-0.5 h-3 w-3 shrink-0" /> {p}</li>)}</ul>;
}
export const StudentLink = ({ s }) => <Link to={`/admin/university/students/${s.id}`} className="font-semibold text-brand-700 hover:underline">{s.name}</Link>;

/** Keep edited values until they are saved; warns nobody, loses nothing on reload of the list. */
export function useForm(source, key) {
  const base = useMemo(() => source, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState(base);
  useEffect(() => setF(base), [base]);
  const dirty = JSON.stringify(f) !== JSON.stringify(base);
  const bind = (k) => ({ value: f?.[k] ?? "", onChange: (e) => setF((x) => ({ ...x, [k]: e.target.value })) });
  return { f, setF, dirty, bind };
}
