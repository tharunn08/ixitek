// The mailbox the site sends from: status, setup, test message, removal.
// The password is sent once, checked with the mail server, and never read back.
import { useState } from "react";
import { apiFetch } from "../../lib/api.js";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { Btn, Card, ErrorBanner, Field, Modal, Notice, Pill, inputCls, useApi } from "./kit/index.jsx";

const URL = "/api/admin/finance/email-account";
const EMPTY = { address: "", password: "", host: "smtp.hostinger.com", secure: true, port: "465" };

export function EmailAccountCard({ onChange }) {
  const { session } = useAdminAuth();
  const api = useApi(URL);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [removing, setRemoving] = useState(false);
  const [to, setTo] = useState(null);
  const d = api.data;
  if (api.error) return <ErrorBanner onRetry={api.reload}>{api.error}</ErrorBanner>;
  if (!d) return <div className="h-24 animate-pulse rounded-xl bg-ink-100" />;

  const act = async (kind, path, opts, done) => {
    setBusy(kind);
    setError("");
    setErrors({});
    setNote("");
    try {
      const r = await apiFetch(path, opts);
      done(r);
    } catch (e) {
      if (e.details && typeof e.details === "object" && !Array.isArray(e.details)) setErrors(e.details);
      setError(e.message);
    } finally {
      setBusy("");
    }
  };
  const save = (e) => {
    e.preventDefault();
    act("save", URL, { method: "PUT", body: { ...form, port: Number(form.port) } }, (r) => {
      setForm(null);
      setNote(`The mail server accepted ${r.account.address}. Emails are now sent from this address.`);
      api.reload();
      onChange?.();
    });
  };
  const test = (e) => {
    e.preventDefault();
    act("test", `${URL}/test`, { method: "POST", body: { to: to.trim() } }, (r) => {
      setTo(null);
      setNote(`Test message sent to ${r.to}. Look in the spam folder too.`);
    });
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const cancel = () => (setForm(null), setErrors({}), setError(""));
  const a = d.account;
  const works = d.status.delivers;

  return (
    <Card title="Email sending" actions={<Pill tone={works ? "green" : "amber"}>{works ? "On" : "Off"}</Pill>}>
      <div className="flex flex-col gap-4">
        {!form && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-sm text-ink-700">
              {d.source === "environment" && (works ? <>Emails are sent from <b>{d.status.from}</b>. This is set by variables on the server and can only be changed there.</> : <>EMAIL_PROVIDER is set on the server, but nothing is delivered{d.status.missing.length ? ` (missing: ${d.status.missing.join(", ")})` : ""}.</>)}
              {d.source === "admin" && (works ? <>Emails are sent from <b>{a.address}</b> through {a.host}.</> : <>The saved password of <b>{a.address}</b> cannot be read any more. Enter it again.</>)}
              {d.source === "none" && <>Customers, learners and staff get no emails until a mailbox is set up here.{!d.canEdit && " Only the owner can do this."}</>}
            </p>
            {d.canEdit && (
              <div className="flex flex-wrap gap-2">
                {works && to === null && <Btn icon="Send" onClick={() => (setTo(session?.email || ""), setNote(""), setError(""))}>Send a test message</Btn>}
                {d.source !== "environment" && <Btn variant={a ? "secondary" : "primary"} icon="Mail" onClick={() => (setForm(a ? { address: a.address, password: "", host: a.host, secure: a.secure, port: String(a.port) } : EMPTY), setTo(null), setNote(""), setError(""))}>{a ? "Change mailbox" : "Set up a mailbox"}</Btn>}
                {a && <Btn icon="Trash2" onClick={() => setRemoving(true)}>Remove</Btn>}
              </div>
            )}
          </div>
        )}
        {to !== null && !form && (
          <form onSubmit={test} className="flex flex-col gap-2 rounded-lg border border-ink-100 bg-ink-50 p-3 sm:flex-row sm:items-end">
            <Field label="Send the test message to" className="flex-1"><input type="email" required className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <Btn type="submit" variant="primary" icon="Send" disabled={Boolean(busy) || !to.trim()}>{busy === "test" ? "Sending…" : "Send"}</Btn>
            <Btn onClick={() => (setTo(null), setError(""))}>Cancel</Btn>
          </form>
        )}
        {form && (
          <form onSubmit={save} noValidate className="flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Mailbox address" hint="Emails are sent from this address" error={errors.address}><input type="email" className={inputCls} value={form.address} onChange={set("address")} autoComplete="off" /></Field>
              <Field label="Mailbox password" hint={a ? "Leave empty to keep the saved password" : "The password of the mailbox, not of the hosting account"} error={errors.password}><input type="password" className={inputCls} value={form.password} onChange={set("password")} autoComplete="new-password" /></Field>
              <Field label="Mail server" error={errors.host}><input className={inputCls} value={form.host} onChange={set("host")} autoComplete="off" spellCheck={false} /></Field>
              <div className="grid grid-cols-[1fr_6rem] gap-3">
                <Field label="Encryption">
                  <select className={inputCls} value={form.secure ? "ssl" : "starttls"} onChange={(e) => setForm({ ...form, secure: e.target.value === "ssl", port: e.target.value === "ssl" ? "465" : "587" })}>
                    <option value="ssl">SSL/TLS</option>
                    <option value="starttls">STARTTLS</option>
                  </select>
                </Field>
                <Field label="Port" error={errors.port}><input inputMode="numeric" className={inputCls} value={form.port} onChange={set("port")} /></Field>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Btn type="submit" variant="primary" icon="ShieldCheck" disabled={Boolean(busy)}>{busy === "save" ? "Checking with the mail server…" : "Check and save"}</Btn>
              <Btn onClick={cancel} disabled={Boolean(busy)}>Cancel</Btn>
              <span className="text-xs text-ink-500">The password is stored encrypted and is never shown again.</span>
            </div>
          </form>
        )}
        <ErrorBanner>{error}</ErrorBanner>
        {note && <Notice tone="green" icon="CheckCircle2">{note}</Notice>}
      </div>
      <Modal open={removing} onClose={() => setRemoving(false)} title="Remove this mailbox?" footer={<><Btn onClick={() => setRemoving(false)}>Cancel</Btn><Btn variant="danger" disabled={Boolean(busy)} onClick={() => act("remove", URL, { method: "DELETE" }, () => (setRemoving(false), setNote("Mailbox removed. No emails are sent."), api.reload(), onChange?.()))}>Remove</Btn></>}>
        The site stops sending emails to customers, learners and staff. The mailbox itself is not changed.
      </Modal>
    </Card>
  );
}
