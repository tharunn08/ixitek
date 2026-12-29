// TransceiverCard — listing card for optical transceivers: key specifications,
// qualification warning and an enquiry action. Cart buttons appear only when
// the product is published with a price (the normal purchasing flow).
import { Link } from "react-router-dom";
import ProductImage from "../ProductImage.jsx";
import { Icon } from "../../../lib/icons.jsx";
import { Availability, CartButtons, Price, isPurchasable } from "../ProductCard.jsx";
import { PartNumber, PlatformWarning } from "./parts.jsx";

// On cards only a missing cable length is called out; the product page lists every value available on request.
const CARD_SPECS = ["form_factor", "data_rate", "reach_distance", "length_label", "fiber_mode", "connector"];

export default function TransceiverCard({ p, view = "grid", onCompare, compared }) {
  const href = `/product/${p.slug}`;
  const t = p.transceiver;
  const open = t.pending?.length || 0;
  const list = view === "list";
  const buyable = isPurchasable(p);
  return (
    <article data-testid="transceiver-card" className={`group flex min-w-0 bg-white ${list ? "flex-col gap-4 border-b border-ink-100 p-4 last:border-0 md:flex-row" : "flex-col overflow-hidden rounded-xl border border-ink-100 transition-shadow hover:shadow-[var(--shadow-card-hover)]"}`}>
      {p.image && (
        <Link to={href} className={`focus-ring block ${list ? "w-28 shrink-0 rounded-lg border border-ink-100" : "border-b border-ink-100"}`}>
          <ProductImage image={p.image} alt={p.name} ratio={list ? "aspect-square" : "aspect-[16/9]"} sizes={list ? "112px" : "(min-width: 1280px) 25vw, (min-width: 640px) 45vw, 92vw"} />
        </Link>
      )}
      <div className={`flex min-w-0 flex-1 flex-col gap-3 ${list ? "" : "p-4"}`}>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="rounded-md bg-brand-50 px-2 py-1 font-semibold text-brand-700">{t.subRange}</span>
          {open > 0 && <span className="font-semibold text-amber-800">Draft, {open} to confirm</span>}
        </div>
        <div>
          <Link to={href} className="focus-ring rounded text-[15px] font-semibold leading-snug text-ink-900 hover:text-brand-700">{p.name}</Link>
          <div className="mt-1"><PartNumber sku={p.sku} className="text-xs" /></div>
        </div>
        <dl className={`grid gap-x-6 text-[13px] ${list ? "sm:grid-cols-2" : ""}`}>
          {CARD_SPECS.map((code) => t.specs.find((s) => s.code === code) || (code === "length_label" && t.onRequest.find((s) => s.code === code))).filter(Boolean).map((s) => (
            <div key={s.code} className="flex justify-between gap-3 border-b border-ink-100 py-1.5">
              <dt className="shrink-0 text-ink-500">{s.label}</dt>
              <dd className={`text-right font-medium ${s.value ? "text-ink-800" : "text-ink-500"}`}>{s.value || "On request"}</dd>
            </div>
          ))}
        </dl>
        <PlatformWarning text={t.compatibility.warning} size="sm" />
      </div>
      <div className={`flex flex-col gap-3 ${list ? "md:w-52 md:shrink-0" : "mt-auto px-4 pb-4"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {p.price ? <Price price={p.price} /> : <span className="text-sm font-semibold text-ink-900">Request Pricing</span>}
          <Availability a={p.availability} />
        </div>
        {buyable && <CartButtons p={p} />}
        <div className="flex items-center gap-2">
          <Link to={`${href}#enquire`} className={`focus-ring flex-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-center text-xs font-semibold ${buyable ? "border border-ink-200 text-ink-700 hover:border-brand-300 hover:text-brand-700" : "bg-brand-600 text-white hover:bg-brand-700"}`}>Enquire Now</Link>
          <Link to={href} className="focus-ring flex-1 whitespace-nowrap rounded-lg border border-ink-200 px-2.5 py-2 text-center text-xs font-semibold text-ink-700 hover:border-brand-300 hover:text-brand-700">View details</Link>
          {onCompare && (
            <button type="button" onClick={() => onCompare(p)} aria-pressed={compared} aria-label={`Compare ${p.name}`} title="Compare" className={`focus-ring rounded-lg border px-2.5 py-2 ${compared ? "border-brand-500 bg-brand-50 text-brand-700" : "border-ink-200 text-ink-500 hover:text-brand-700"}`}>
              <Icon name="Scale" className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
