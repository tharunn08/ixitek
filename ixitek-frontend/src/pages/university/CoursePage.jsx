// Public course page. `CourseInfo` is also used by the admin preview.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Icon } from "../../lib/icons.jsx";
import { apiFetch, API_BASE } from "../../lib/api.js";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { DIFFICULTY, clock, minutes, plural, price } from "../../lib/university.js";
import { ErrorNote, InfoNote, Skeleton, btnPrimary } from "../../components/shop/ui.jsx";
import RichText from "../../components/university/RichText.jsx";

export default function CoursePage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ course: null, error: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => apiFetch(`/api/university/courses/${encodeURIComponent(slug)}`).then((d) => setState({ course: d.course, error: null })).catch((e) => setState({ course: null, error: e })), [slug]);
  useEffect(() => {
    load();
  }, [load]);
  useDocumentTitle(state.course?.title || "Ixitek University", state.course?.summary);

  const enroll = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch(`/api/university/courses/${encodeURIComponent(slug)}/enroll`, { method: "POST", body: {} });
      if (r.status === "active") return navigate(`/university/learn/${slug}`);
      await load();
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  if (state.error) {
    return (
      <div className="container-page py-16">
        <h1 className="font-display text-2xl font-bold text-ink-900">{state.error.status === 404 ? "This course is not available" : "The course could not be loaded"}</h1>
        <p className="mt-2 text-ink-600">{state.error.status === 404 ? "It may have been renamed or closed." : state.error.message}</p>
        <Link to="/university" className={`${btnPrimary} mt-5`}>All courses</Link>
      </div>
    );
  }
  const c = state.course;
  if (!c) return <div className="container-page py-10"><Skeleton className="h-96" /></div>;
  const e = c.enrollment;
  const missing = c.prerequisites.filter((p) => !p.done);

  let action;
  if (e?.status === "pending") action = <InfoNote icon="Clock">You are enrolled. The course opens when Ixitek has confirmed your payment. We will email you.</InfoNote>;
  else if (e?.status === "suspended") action = <ErrorNote>Your access to this course is suspended. Contact Ixitek support.</ErrorNote>;
  else if (e) action = <Link to={`/university/learn/${c.slug}`} className={`${btnPrimary} w-full`}>{e.status === "completed" ? "Review the course" : e.progress ? "Continue learning" : "Start learning"}</Link>;
  else if (!c.enrollmentOpen) action = <InfoNote>Enrolment is closed at the moment.</InfoNote>;
  else if (c.me?.registered) action = <button type="button" className={`${btnPrimary} w-full`} disabled={busy || missing.length > 0} onClick={enroll}>{c.accessType === "paid" ? "Request enrolment" : "Enrol for free"}</button>;
  else action = <Link to={`/university/register?course=${encodeURIComponent(c.slug)}`} className={`${btnPrimary} w-full`}>{c.accessType === "paid" ? "Register to enrol" : "Register and start"}</Link>;

  return (
    <CourseInfo course={c}>
      {action}
      <ErrorNote>{error}</ErrorNote>
      {!e && c.accessType === "paid" && <p className="text-xs text-ink-500">Ixitek contacts you about the payment and then opens the course.</p>}
      {!c.me && !e && <p className="text-sm text-ink-600">Already registered? <Link to="/login" state={{ from: `/university/courses/${c.slug}` }} className="font-semibold text-brand-700 hover:underline">Sign in</Link></p>}
    </CourseInfo>
  );
}

export function CourseInfo({ course: c, children }) {
  return (
    <>
      <section className="relative overflow-hidden bg-brand-950 text-white">
        {c.banner && <img src={`${API_BASE}${c.banner}`} alt="" className="absolute inset-0 h-full w-full object-cover opacity-30" />}
        <div className="container-page relative py-10 sm:py-14">
          <nav aria-label="Breadcrumb" className="text-sm text-brand-200"><Link to="/university" className="hover:text-white">Ixitek University</Link>{c.category && <> / {c.category}</>}</nav>
          <h1 className="mt-3 max-w-3xl font-display text-3xl font-extrabold tracking-tight text-white text-balance sm:text-4xl">{c.title}</h1>
          {c.summary && <p className="mt-4 max-w-2xl text-lg leading-relaxed text-brand-100">{c.summary}</p>}
        </div>
      </section>
      <div className="container-page grid gap-10 py-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-10">
          {c.objectives.length > 0 && (
            <section aria-label="What you will learn">
              <h2 className="font-display text-xl font-bold text-ink-900">What you will learn</h2>
              <ul className="mt-4 grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
                {c.objectives.map((o) => <li key={o} className="flex items-start gap-2 text-[15px] text-ink-700"><Icon name="Check" className="mt-1 h-4 w-4 shrink-0 text-brand-600" /> {o}</li>)}
              </ul>
            </section>
          )}
          {c.description && <section aria-label="About this course" className="max-w-prose"><h2 className="mb-3 font-display text-xl font-bold text-ink-900">About this course</h2><RichText text={c.description} /></section>}
          {c.certificates.length > 0 && (
            <section aria-label="Certificates">
              <h2 className="font-display text-xl font-bold text-ink-900">{c.certificates.length === 1 ? "Your certificate" : "Your certificates"}</h2>
              <p className="mt-1 text-sm text-ink-600">You receive {c.certificates.length === 1 ? "it" : c.certificates.length === 2 ? "both" : "all of them"} after you complete the whole course.</p>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">{c.certificates.map((x) => <li key={x.key} className="flex items-center gap-3 rounded-xl border border-ink-100 px-4 py-3.5 font-semibold text-ink-900"><Icon name="Award" className="h-5 w-5 shrink-0 text-brand-600" /> {x.title}</li>)}</ul>
            </section>
          )}
          <section aria-label="Course contents">
            <h2 className="font-display text-xl font-bold text-ink-900">Course contents</h2>
            <p className="mt-1 text-sm text-ink-500">{plural(c.modules, "module")}, {plural(c.lessons, "lesson")}{c.videoSeconds ? `, ${minutes(Math.max(1, c.videoSeconds / 60))} of video` : ""}</p>
            {c.moreComing && <p className="mt-1 text-sm font-semibold text-ink-700">More lessons are coming. We add them module by module.</p>}
            <div className="mt-4 divide-y divide-ink-100 rounded-xl border border-ink-100">
              {c.outline.map((m, i) => (
                <details key={m.id} open={i === 0} className="group">
                  <summary className="focus-ring flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 font-semibold text-ink-900 [&::-webkit-details-marker]:hidden">
                    <span>{m.title}</span>
                    <span className="flex shrink-0 items-center gap-2 text-sm font-normal text-ink-500">{plural(m.lessons.length, "lesson")} <Icon name="ChevronDown" className="h-4 w-4 transition-transform group-open:rotate-180" /></span>
                  </summary>
                  <div className="px-5 pb-4">
                    {m.description && <p className="mb-3 max-w-prose text-sm text-ink-600">{m.description}</p>}
                    <ol className="flex flex-col">
                      {m.lessons.map((l) => (
                        <li key={l.id} className="flex items-center gap-3 border-t border-ink-100 py-2.5 text-sm text-ink-700">
                          <Icon name="PlayCircle" className="h-4 w-4 shrink-0 text-ink-400" />
                          <span className="min-w-0 flex-1">{l.title}</span>
                          <span className="shrink-0 text-xs tabular-nums text-ink-500">{l.durationMs ? clock(l.durationMs) : ""}{l.hasExam ? " + exam" : ""}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                </details>
              ))}
            </div>
          </section>
        </div>
        <aside className="order-first lg:order-none">
          <div className="flex flex-col gap-4 rounded-xl border border-ink-100 bg-white p-5 shadow-card lg:sticky lg:top-24">
            <p className="font-display text-2xl font-bold text-ink-900">{price(c)}</p>
            {children}
            <dl className="divide-y divide-ink-100 border-t border-ink-100 text-sm">
              {[["Level", DIFFICULTY[c.difficulty]], ["Duration", minutes(c.estimatedMinutes)], ["Lessons", c.moreComing ? `${c.lessons}, more coming` : c.lessons], c.certificates.length > 1 ? ["Certificates", `${c.certificates.length}, on completion`] : ["Certificate", "Yes, on completion"]].filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-2.5"><dt className="text-ink-500">{k}</dt><dd className="font-semibold text-ink-900">{v}</dd></div>)}
            </dl>
            {c.prerequisites.length > 0 && (
              <div className="text-sm">
                <p className="font-semibold text-ink-900">Complete first</p>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {c.prerequisites.map((p) => <li key={p.slug} className="flex items-start gap-2"><Icon name={p.done ? "CheckCircle2" : "CircleDot"} className={`mt-0.5 h-4 w-4 shrink-0 ${p.done ? "text-emerald-600" : "text-ink-400"}`} />{p.available ? <Link to={`/university/courses/${p.slug}`} className="text-brand-700 hover:underline">{p.title}</Link> : p.title}</li>)}
                </ul>
              </div>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}
