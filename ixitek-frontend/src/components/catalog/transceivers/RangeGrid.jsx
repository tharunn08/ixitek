// RangeGrid — one card per transceiver range with its products as short links.
import { Link } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import ProductImage from "../ProductImage.jsx";

export default function RangeGrid({ ranges }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="range-grid">
      {ranges.map((r) => (
        <article key={r.slug} className="flex flex-col rounded-xl border border-ink-100 bg-white transition-shadow hover:shadow-[0_12px_32px_-16px_rgba(15,37,84,0.35)]">
          {r.image && <Link to={`/catalog/${r.slug}`} tabIndex={-1} aria-hidden="true" className="block overflow-hidden rounded-t-xl border-b border-ink-100"><ProductImage image={r.image} alt="" ratio="aspect-[2/1]" sizes="(min-width: 1280px) 25vw, (min-width: 640px) 45vw, 92vw" /></Link>}
          <div className="flex flex-1 flex-col p-4">
            <Link to={`/catalog/${r.slug}`} className="focus-ring flex items-baseline justify-between gap-3 rounded">
              <h2 className="font-display text-base font-bold text-ink-900 hover:text-brand-700">{r.name}</h2>
              <span className="shrink-0 text-xs text-ink-500">{r.totalProducts} {r.totalProducts === 1 ? "item" : "items"}</span>
            </Link>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {r.products.map((p) => (
                <li key={p.slug}>
                  <Link to={`/product/${p.slug}`} title={p.name} className="focus-ring block rounded-md border border-ink-200 px-2 py-1 text-xs text-ink-700 hover:border-brand-400 hover:text-brand-700">{p.label}</Link>
                </li>
              ))}
            </ul>
            <Link to={`/catalog/${r.slug}`} className="focus-ring mt-auto inline-flex items-center gap-1 self-start rounded pt-4 text-sm font-semibold text-brand-700 hover:text-brand-800">
              Shop {r.name} <Icon name="ArrowRight" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}
