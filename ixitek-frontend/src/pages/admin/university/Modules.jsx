// Admin → Ixitek University → Module management
import { Link, useSearchParams } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { ErrorBanner, PageHeader, useApi } from "../../../components/admin/kit/index.jsx";
import { A, Scope, Status, useTree } from "../../../components/admin/university/shared.jsx";
import ModuleList from "./ModuleList.jsx";

export default function Modules() {
  const tree = useTree();
  const [params, setParams] = useSearchParams();
  const id = params.get("course") || tree.courses[0]?.id || "";
  const c = useApi(id ? `${A}/courses/${id}` : null);
  const course = c.data?.course?.id === id ? c.data.course : null;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="Layers" title="Module management" subtitle="Modules and lessons of one course. Drag them into the order learners follow." actions={course && <Link to={`/university/preview/${course.id}`} className="focus-ring inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink-700 hover:text-brand-700"><Icon name="Eye" className="h-4 w-4" /> Preview</Link>} />
      <Scope tree={tree} levels={1} all={false} value={{ course: id }} onChange={(v) => setParams(v.course ? { course: v.course } : {})} />
      <ErrorBanner onRetry={c.reload}>{c.error}</ErrorBanner>
      {!tree.loading && !tree.courses.length && <p className="text-sm text-ink-600">Create a course first. <Link to="/admin/university/courses" className="font-semibold text-brand-700 hover:underline">Course management</Link></p>}
      {id && !course && !c.error && <div className="h-48 animate-pulse rounded-xl bg-white" />}
      {course && <>
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-600"><Link to={`/admin/university/courses/${course.id}`} className="font-semibold text-brand-700 hover:underline">{course.title}</Link> <Status s={course.status} changes={course.hasChanges} /></p>
        <ModuleList course={course} reload={c.reload} />
      </>}
    </div>
  );
}
