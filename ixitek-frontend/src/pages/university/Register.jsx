// Learner registration: name, mobile, email. Signed-in visitors add it to
// their Ixitek account; others create the account in the same step.
import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch, setCsrfToken } from "../../lib/api.js";
import { refreshSession } from "../../lib/adminAuth.js";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { ErrorNote, Skeleton, btnPrimary, inputCls } from "../../components/shop/ui.jsx";

export default function Register() {
  useDocumentTitle("Register for Ixitek University");
  const [params] = useSearchParams();
  const course = params.get("course") || "";
  const navigate = useNavigate();
  const { session } = useAdminAuth();
  const [me, setMe] = useState(undefined);
  const [f, setF] = useState({ name: "", mobile: "", email: "", password: "" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let on = true;
    if (!session) {
      setMe(null);
      return;
    }
    apiFetch("/api/university/me")
      .then(({ me: m }) => {
        if (!on) return;
        setMe(m);
        if (m && !m.registered) setF((x) => ({ ...x, name: x.name || m.name, mobile: x.mobile || m.mobile, email: m.email }));
      })
      .catch(() => on && setMe(null));
    return () => {
      on = false;
    };
  }, [session]);

  const after = async () => {
    if (!course) return navigate("/university", { replace: true });
    try {
      const r = await apiFetch(`/api/university/courses/${encodeURIComponent(course)}/enroll`, { method: "POST", body: {} });
      navigate(r.status === "active" ? `/university/learn/${course}` : `/university/courses/${course}`, { replace: true });
    } catch {
      navigate(`/university/courses/${course}`, { replace: true });
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const r = await apiFetch("/api/university/register", { method: "POST", body: f });
      if (r.csrfToken) setCsrfToken(r.csrfToken);
      if (!session) await refreshSession();
      await after();
    } catch (err) {
      setErrors(err.details || {});
      setError(err);
      setBusy(false);
    }
  };
  if (me === undefined) return <div className="container-page py-12"><Skeleton className="h-96" /></div>;
  if (me?.registered && !busy) return <Navigate to={course ? `/university/courses/${course}` : "/university"} replace />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  return (
    <div className="container-page grid gap-10 py-10 sm:py-14 lg:grid-cols-[minmax(0,26rem)_1fr] lg:gap-20">
      <div>
        <h1 className="font-display text-3xl font-bold text-ink-900">Register as a learner</h1>
        <p className="mt-2 text-ink-600">{session ? "This adds Ixitek University to the account you are signed in with." : "One account for Ixitek University and the Ixitek website."}</p>
        <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-4">
          <Input label="Full name" hint="In English letters, exactly as it should appear on your certificate" name="name" autoComplete="name" value={f.name} onChange={set("name")} error={errors.name} />
          <Input label="Mobile number" hint="10-digit Indian number, or + and the country code" name="mobile" type="tel" autoComplete="tel" inputMode="tel" value={f.mobile} onChange={set("mobile")} error={errors.mobile} />
          <Input label="Email address" name="email" type="email" autoComplete="email" value={f.email} onChange={set("email")} error={errors.email} disabled={Boolean(session)} />
          {!session && <Input label="Password" hint="At least 8 characters, with a letter and a number" name="password" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} error={errors.password} />}
          {error && !["name", "mobile", "email", "password"].some((k) => errors[k]) && <ErrorNote>{error.message}</ErrorNote>}
          {errors.signIn && <p className="text-sm"><Link to="/login" state={{ from: course ? `/university/courses/${course}` : "/university" }} className="font-semibold text-brand-700 hover:underline">Sign in with this email</Link></p>}
          <button className={btnPrimary} disabled={busy}>{busy ? "Registering…" : "Register"}</button>
        </form>
        {!session && <p className="mt-5 text-sm text-ink-600">Already have an Ixitek account? <Link to="/login" state={{ from: course ? `/university/register?course=${course}` : "/university/register" }} className="font-semibold text-brand-700 hover:underline">Sign in</Link></p>}
      </div>
      <div className="max-w-prose text-sm leading-relaxed text-ink-600 lg:pt-16">
        <h2 className="font-semibold text-ink-900">What we use your details for</h2>
        <p className="mt-2">Your name is printed on your certificate. Your mobile number and email identify you as one learner, so your progress and exams stay together, and Ixitek can reach you about your course.</p>
        <p className="mt-3">Your name and email also appear faintly over the lesson videos while you watch.</p>
      </div>
    </div>
  );
}

function Input({ label, hint, error, ...props }) {
  const id = `reg-${props.name}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink-700">{label}</label>
      <input id={id} className={`${inputCls} py-2.5 disabled:bg-ink-50 disabled:text-ink-500 ${error ? "border-red-400" : ""}`} aria-invalid={Boolean(error)} aria-describedby={`${id}-help`} {...props} />
      <span id={`${id}-help`} role={error ? "alert" : undefined} className={`text-xs ${error ? "font-medium text-red-700" : "text-ink-500"}`}>{error || hint}</span>
    </div>
  );
}
