// ProductEnquiryForm — pricing/availability enquiry about one catalog product.
// It posts to the same endpoint as the contact form, so enquiries appear in
// Admin → Enquiries. Only the product's slug is sent: the server reads the
// name, part number and specifications from the catalog itself.
import { useState } from "react";
import { Icon } from "../../lib/icons.jsx";
import { Field, TextInput, TextArea } from "../ui/FormField.jsx";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { addEnquiry } from "../../lib/enquiryStore.js";
import { sendEmailNotification } from "../../lib/notifications.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[+()\d][\d\s().-]{6,24}$/;

function validate(f) {
  const e = {};
  if (!f.name.trim()) e.name = "Enter your name.";
  if (!f.company.trim()) e.company = "Enter your business name.";
  if (!f.email.trim()) e.email = "Enter your email address.";
  else if (!EMAIL.test(f.email.trim())) e.email = "Enter a valid email address, e.g. name@company.com.";
  if (f.phone.trim() && !PHONE.test(f.phone.trim())) e.phone = "Enter a valid phone number, or leave it empty.";
  if (!f.message.trim()) e.message = "Tell us what you need, e.g. quantity and host platform.";
  return e;
}

export default function ProductEnquiryForm({ product }) {
  const { session } = useAdminAuth();
  const blank = { name: session?.name || "", company: session?.company || "", email: session?.email || "", phone: session?.phone || "", message: "Please send pricing and availability for this product." };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("idle"); // idle | sending | sent
  const [failure, setFailure] = useState("");

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    if (errors[key]) setErrors((x) => ({ ...x, [key]: undefined }));
  };

  async function submit(e) {
    e.preventDefault();
    if (status === "sending") return;
    const found = validate(form);
    setErrors(found);
    setFailure("");
    const first = Object.keys(found)[0];
    if (first) return document.getElementById(`enquiry-${first}`)?.focus();
    setStatus("sending");
    try {
      const record = await addEnquiry({
        type: "enquiry",
        name: form.name.trim(), company: form.company.trim(), email: form.email.trim(), phone: form.phone.trim(), message: form.message.trim(),
        productSlug: product.slug,
        page: window.location.pathname,
      });
      sendEmailNotification(record);
      setStatus("sent");
    } catch (err) {
      setFailure(err?.message || "Your enquiry could not be sent. Please try again.");
      setStatus("idle");
    }
  }

  if (status === "sent") {
    return (
      <div role="status" className="flex flex-col items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-6">
        <span className="flex items-center gap-2 font-display text-lg font-bold text-ink-900"><Icon name="CheckCircle2" className="h-6 w-6 text-emerald-600" /> Enquiry sent</span>
        <p className="text-sm leading-relaxed text-ink-700">Thank you, {form.name.trim()}. Our team will reply to <b>{form.email.trim()}</b> about {product.name}.</p>
        <button type="button" onClick={() => (setForm(blank), setStatus("idle"))} className="focus-ring rounded text-sm font-semibold text-brand-700 hover:underline">Send another enquiry</button>
      </div>
    );
  }

  const input = (key, props = {}) => ({ id: `enquiry-${key}`, value: form[key], onChange: set(key), "aria-invalid": Boolean(errors[key]), "aria-describedby": errors[key] ? `enquiry-${key}-error` : undefined, ...props });
  const error = (key) => errors[key] && <span id={`enquiry-${key}-error`} className="text-xs font-medium text-red-700">{errors[key]}</span>;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" aria-label={`Enquire about ${product.name}`}>
      {failure && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700"><Icon name="AlertCircle" className="mt-0.5 h-4 w-4 shrink-0" /> {failure}</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name" htmlFor="enquiry-name" required><TextInput {...input("name", { autoComplete: "name", maxLength: 150 })} />{error("name")}</Field>
        <Field label="Business name" htmlFor="enquiry-company" required><TextInput {...input("company", { autoComplete: "organization", maxLength: 200 })} />{error("company")}</Field>
        <Field label="Email" htmlFor="enquiry-email" required><TextInput {...input("email", { type: "email", autoComplete: "email", maxLength: 254 })} />{error("email")}</Field>
        <Field label="Phone" htmlFor="enquiry-phone"><TextInput {...input("phone", { type: "tel", autoComplete: "tel", maxLength: 40 })} />{error("phone")}</Field>
      </div>
      <Field label="Message" htmlFor="enquiry-message" required><TextArea {...input("message", { rows: 4, maxLength: 5000 })} />{error("message")}</Field>
      <button type="submit" disabled={status === "sending"} className="focus-ring inline-flex items-center justify-center gap-2 self-start rounded-lg bg-brand-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:bg-brand-300">
        <Icon name={status === "sending" ? "Loader2" : "Send"} className={`h-4 w-4 ${status === "sending" ? "animate-spin" : ""}`} /> {status === "sending" ? "Sending…" : "Send enquiry"}
      </button>
    </form>
  );
}
