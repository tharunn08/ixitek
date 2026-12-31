// The learner's course: /university/learn/:slug/:lessonId
import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { apiFetch } from "../../lib/api.js";
import { learnerApi } from "../../lib/university.js";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { Icon } from "../../lib/icons.jsx";
import { Skeleton, btnPrimary } from "../../components/shop/ui.jsx";
import Classroom from "../../components/university/Classroom.jsx";

export default function Learn() {
  const { slug, lessonId } = useParams();
  const { isAuthenticated, ready } = useAdminAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState({ course: null, error: null });
  const load = useCallback(() => apiFetch(`/api/university/learn/${encodeURIComponent(slug)}`).then((d) => setState({ course: d.course, error: null })).catch((error) => setState((s) => ({ course: s.course, error }))), [slug]);
  useEffect(() => {
    if (isAuthenticated) load();
  }, [isAuthenticated, load]);
  useDocumentTitle(state.course?.title || "Ixitek University");
  const linkTo = useCallback((id) => `/university/learn/${slug}/${id}`, [slug]);
  const go = useCallback((id) => {
    navigate(linkTo(id));
    window.scrollTo({ top: 0 });
  }, [navigate, linkTo]);

  if (!isAuthenticated) return ready ? <Navigate to="/login" replace state={{ from: location.pathname }} /> : <div className="container-page py-10"><Skeleton className="h-96" /></div>;
  const c = state.course;
  if (!c && state.error) {
    const e = state.error;
    const to = e.code === "NOT_REGISTERED" ? [`/university/register?course=${slug}`, "Register"] : e.code === "NOT_ENROLLED" ? [`/university/courses/${slug}`, "See the course"] : ["/university", "All courses"];
    return (
      <div className="container-page py-16">
        <h1 className="font-display text-2xl font-bold text-ink-900">You cannot open this course yet</h1>
        <p className="mt-2 text-ink-600">{e.message}</p>
        <Link to={to[0]} className={`${btnPrimary} mt-5`}>{to[1]}</Link>
      </div>
    );
  }
  if (!c) return <div className="container-page py-10"><Skeleton className="h-96" /></div>;
  if (!lessonId) {
    const ids = c.modules.flatMap((m) => m.lessons);
    const last = ids.find((l) => l.id === c.lastLessonId && l.unlocked && !l.completed);
    const target = last?.id || c.nextLessonId || ids[0]?.id;
    return target ? <Navigate to={linkTo(target)} replace /> : <div className="container-page py-16 text-ink-600">This course has no lessons at the moment.</div>;
  }
  return (
    <div className="container-page py-6 sm:py-8">
      {c.status === "completed" && (
        <div className="mb-6 flex flex-wrap items-center gap-4 rounded-xl bg-emerald-50 px-5 py-4 text-emerald-900">
          <Icon name="Award" className="h-6 w-6 shrink-0 text-emerald-700" />
          <p className="min-w-0 flex-1 basis-56 font-semibold">You completed this course.</p>
          {c.earned.map((x) => <Link key={x.certificateNo} to={`/university/verify/${x.certificateNo}`} className={btnPrimary}><Icon name="Award" className="h-4 w-4" /> {c.earned.length > 1 ? x.title : "View certificate"}</Link>)}
        </div>
      )}
      {c.status === "active" && c.moreComing && c.lessonsTotal > 0 && c.lessonsCompleted === c.lessonsTotal && (
        <div className="mb-6 flex items-center gap-4 rounded-xl bg-brand-50 px-5 py-4 text-brand-950">
          <Icon name="CheckCircle2" className="h-6 w-6 shrink-0 text-brand-700" />
          <p className="min-w-0 flex-1"><span className="font-semibold">You are up to date.</span> You completed every lesson that is open. More lessons are coming, and you get your {c.certificates.length > 1 ? "certificates" : "certificate"} after the last one.</p>
        </div>
      )}
      <Classroom course={c} lessonId={lessonId} api={learnerApi} linkTo={linkTo} onGo={go} onCourseChanged={load} />
    </div>
  );
}
