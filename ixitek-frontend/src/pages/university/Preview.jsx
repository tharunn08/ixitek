// Staff preview: the public course page and the classroom, built from the
// unpublished working copy. Nothing done here is recorded for learners.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiFetch } from "../../lib/api.js";
import { previewApi } from "../../lib/university.js";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { Icon } from "../../lib/icons.jsx";
import { ErrorNote, Skeleton } from "../../components/shop/ui.jsx";
import Classroom from "../../components/university/Classroom.jsx";
import { CourseInfo } from "./CoursePage.jsx";

export default function Preview() {
  const { courseId, lessonId } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ data: null, error: "" });
  useEffect(() => {
    apiFetch(`/api/admin/university/courses/${courseId}/preview`).then((data) => setState({ data, error: "" })).catch((e) => setState({ data: null, error: e.message }));
  }, [courseId]);
  useDocumentTitle(state.data ? `Preview: ${state.data.page.title}` : "Preview");
  const base = `/university/preview/${courseId}`;
  const linkTo = useCallback((id) => `${base}/${id}`, [base]);
  const first = state.data?.learn.modules.flatMap((m) => m.lessons)[0]?.id;
  const tab = (active) => `focus-ring rounded-md px-3 py-1.5 text-sm font-semibold ${active ? "bg-white text-amber-950" : "text-amber-950 hover:bg-white/50"}`;
  return (
    <>
      <div className="sticky top-16 z-40 bg-amber-300 text-amber-950">
        <div className="container-page flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
          <span className="flex items-center gap-2 text-sm font-semibold"><Icon name="Eye" className="h-4 w-4" /> Staff preview, including drafts</span>
          <nav aria-label="Preview" className="flex gap-1">
            <Link to={base} className={tab(!lessonId)}>Course page</Link>
            {first && <Link to={linkTo(lessonId || first)} className={tab(Boolean(lessonId))}>Lessons</Link>}
          </nav>
          <Link to={lessonId ? `/admin/university/lessons/${lessonId}` : `/admin/university/courses/${courseId}`} className="focus-ring ml-auto rounded text-sm font-semibold underline underline-offset-2">Back to editing</Link>
        </div>
      </div>
      {state.error && <div className="container-page py-10"><ErrorNote>{state.error}</ErrorNote></div>}
      {!state.data && !state.error && <div className="container-page py-10"><Skeleton className="h-96" /></div>}
      {state.data && !lessonId && (
        <CourseInfo course={state.data.page}>
          <button type="button" disabled className="w-full rounded-lg bg-brand-300 px-4 py-2.5 text-sm font-semibold text-white">{state.data.page.accessType === "paid" ? "Request enrolment" : "Enrol for free"}</button>
          <p className="text-xs text-ink-500">The button works on the published page.</p>
        </CourseInfo>
      )}
      {state.data && lessonId && (
        <div className="container-page py-6 sm:py-8">
          <Classroom course={state.data.learn} lessonId={lessonId} api={previewApi} linkTo={linkTo} onGo={(id) => (navigate(linkTo(id)), window.scrollTo({ top: 0 }))} />
        </div>
      )}
    </>
  );
}
