// Ixitek University — public start page: continue learning, courses, and how a
// course works.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../lib/icons.jsx";
import { apiFetch, API_BASE } from "../../lib/api.js";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { DIFFICULTY, day, minutes, plural, price } from "../../lib/university.js";
import { ErrorNote, Skeleton, btnPrimary, btnSecondary } from "../../components/shop/ui.jsx";
import { ProgressBar } from "../../components/university/Classroom.jsx";

function CourseImage({ src, category, className = "" }) {
  if (src) return <img src={`${API_BASE}${src}`} alt="" loading="lazy" className={`object-cover ${className}`} />;
  return (
    <div aria-hidden="true" className={`flex items-end bg-brand-900 p-4 ${className}`}>
      <span className="font-display font-bold text-brand-200">{category || "Ixitek University"}</span>
    </div>
  );
}

export default function University() {
  useDocumentTitle("Ixitek University", "Online courses on fiber optics and network infrastructure with video lessons, lesson exams and a verifiable certificate.");
  const { session } = useAdminAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    apiFetch("/api/university/courses").then((d) => on && (setData(d), setError(""))).catch((e) => on && setError(e.message));
    return () => {
      on = false;
    };
  }, [session?.id]);
  const me = data?.me;
  const mine = me?.registered ? me.enrollments : [];
  const current = mine.find((e) => e.status === "active" && e.available);

  return (
    <>
      <section className="bg-brand-950 text-white">
        <div className="container-page grid gap-10 py-12 sm:py-16 lg:grid-cols-[1.2fr_1fr] lg:items-center">
          <div>
            <h1 className="font-display text-4xl font-extrabold tracking-tight text-white sm:text-5xl">Ixitek University</h1>
            <p className="mt-4 max-w-xl text-lg leading-relaxed text-brand-100 text-pretty">Video courses on fiber optics and network infrastructure from the Ixitek product team. Watch a lesson, pass its exam, and the next one opens.</p>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              {me?.registered ? null : <Link to="/university/register" className="focus-ring inline-flex items-center gap-2 rounded-lg bg-white px-5 py-3 text-sm font-semibold text-brand-900 hover:bg-brand-50">Register as a learner</Link>}
              {!session && <Link to="/login" state={{ from: "/university" }} className="focus-ring rounded text-sm font-semibold text-white underline underline-offset-4 hover:text-brand-200">Sign in to continue</Link>}
              {me?.registered && <span className="text-brand-100">Welcome back, {me.name.split(" ")[0]}.</span>}
            </div>
          </div>
          {!current && data && <Steps watch={data.watchPercent} pass={data.passPercent} />}
          {current && (
            <div className="rounded-xl bg-white p-5 text-ink-800">
              <p className="text-sm text-ink-500">Continue learning</p>
              <h2 className="mt-0.5 font-display text-lg font-bold text-ink-900">{current.title}</h2>
              <ProgressBar value={current.progress} className="mt-4" />
              <div className="mt-4 flex items-center justify-between gap-3">
                <span className="text-sm text-ink-600">{current.progress}% complete</span>
                <Link to={`/university/learn/${current.slug}`} className={btnPrimary}>Continue</Link>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="container-page flex flex-col gap-14 py-12">
        <ErrorNote>{error}</ErrorNote>
        {mine.length > 0 && <MyCourses rows={mine} />}
        <section aria-label="Courses">
          <h2 className="font-display text-2xl font-bold text-ink-900">Courses</h2>
          {!data && !error && <Skeleton className="mt-5 h-64" />}
          {data && !data.courses.length && (
            <p className="mt-4 max-w-prose text-ink-600">
              The first course is being prepared. <Link to="/university/register" className="font-semibold text-brand-700 hover:underline">Register now</Link> to have your account ready when it opens.
            </p>
          )}
          {data?.courses.length > 0 && (
            <ul className="mt-5 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {data.courses.map((c) => (
                <li key={c.id} className="group relative flex flex-col overflow-hidden rounded-xl border border-ink-100 bg-white transition-shadow hover:shadow-card-hover">
                  <CourseImage src={c.thumb} category={c.category} className="aspect-video w-full" />
                  <div className="flex flex-1 flex-col p-5">
                    <h3 className="font-display text-lg font-bold text-ink-900"><Link to={`/university/courses/${c.slug}`} className="focus-ring rounded after:absolute after:inset-0">{c.title}</Link></h3>
                    {c.summary && <p className="mt-2 line-clamp-3 text-sm text-ink-600">{c.summary}</p>}
                    <p className="mt-auto flex flex-wrap gap-x-3 pt-4 text-sm text-ink-500">
                      <span className="font-semibold text-ink-900">{price(c)}</span>
                      <span>{DIFFICULTY[c.difficulty]}</span>
                      <span>{plural(c.lessons, "lesson")}</span>
                      {c.estimatedMinutes && <span>{minutes(c.estimatedMinutes)}</span>}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <CheckCertificate />
      </div>
    </>
  );
}

function Steps({ watch, pass }) {
  const steps = [
    ["Watch the lesson", `Your place is saved on every device. The exam opens after ${watch}% of the video.`],
    ["Pass the exam", `Multiple-choice questions, pass mark ${pass}%. Passing opens the next lesson.`],
    ["Get your certificate", "Issued when every lesson is done. Anyone can check it by number or QR code."],
  ];
  return (
    <ol aria-label="How a course works" className="divide-y divide-white/15 border-y border-white/15">
      {steps.map(([t, d], i) => (
        <li key={t} className="flex gap-4 py-4">
          <span aria-hidden="true" className="w-4 shrink-0 font-display text-xl font-bold tabular-nums text-brand-300">{i + 1}</span>
          <span><span className="block font-semibold text-white">{t}</span><span className="mt-0.5 block text-sm leading-relaxed text-brand-100">{d}</span></span>
        </li>
      ))}
    </ol>
  );
}

function MyCourses({ rows }) {
  return (
    <section aria-label="My courses">
      <h2 className="font-display text-2xl font-bold text-ink-900">My courses</h2>
      <ul className="mt-5 divide-y divide-ink-100 rounded-xl border border-ink-100">
        {rows.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-semibold text-ink-900">{e.title}</p>
              {e.status === "pending" ? <p className="text-sm text-amber-800">Waiting for activation by Ixitek</p> : e.status === "suspended" ? <p className="text-sm text-red-700">Access suspended. Contact Ixitek support.</p> : !e.available ? <p className="text-sm text-ink-500">Being updated. Your progress is saved.</p> : <ProgressBar value={e.status === "completed" ? 100 : e.progress} className="mt-2 max-w-sm" />}
            </div>
            {e.status === "completed" && <span className="text-sm text-ink-500">Completed {day(e.completedAt)}</span>}
            {e.earned.map((x) => <Link key={x.certificateNo} to={`/university/verify/${x.certificateNo}`} className={btnSecondary}><Icon name="Award" className="h-4 w-4" /> {e.earned.length > 1 ? x.title : "Certificate"}</Link>)}
            {["active", "completed"].includes(e.status) && e.available && <Link to={`/university/learn/${e.slug}`} className={e.status === "active" ? btnPrimary : btnSecondary}>{e.status === "active" ? "Continue" : "Review"}</Link>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function CheckCertificate() {
  return (
    <p className="border-t border-ink-100 pt-6 text-sm text-ink-600">
      Received an Ixitek University certificate? <Link to="/university/verify" className="font-semibold text-brand-700 hover:underline">Check that it is genuine</Link>.
    </p>
  );
}
