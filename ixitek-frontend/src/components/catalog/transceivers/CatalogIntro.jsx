// CatalogIntro — heading block of the Optical Transceivers catalog: what is
// listed, a search box that covers every range, and the quotation link.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";

export function CatalogSearch({ value, onSearch, className = "" }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <form role="search" onSubmit={(e) => (e.preventDefault(), onSearch(text.trim()))} className={`relative ${className}`}>
      <label htmlFor="transceiver-search" className="sr-only">Search transceivers</label>
      <input
        id="transceiver-search"
        value={text}
        onChange={(e) => (setText(e.target.value), e.target.value === "" && value && onSearch(""))}
        placeholder="Name, part number, data rate or form factor"
        autoComplete="off"
        className="w-full rounded-lg border border-ink-200 bg-white py-2.5 pl-3.5 pr-24 text-sm text-ink-800 outline-none placeholder:text-ink-400 focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
      />
      <button type="submit" className="focus-ring absolute inset-y-1 right-1 inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 text-xs font-semibold text-white hover:bg-brand-700">
        <Icon name="Search" className="h-3.5 w-3.5" /> Search
      </button>
    </form>
  );
}

export default function CatalogIntro({ category, ranges, q, onSearch }) {
  return (
    <div className="grid items-center gap-6 border-b border-ink-100 py-6 lg:grid-cols-[1.4fr_1fr] lg:gap-12">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink-900 sm:text-3xl">{category.name}</h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-600">
          {category.shortDescription} {category.totalProducts} {category.totalProducts === 1 ? "product" : "products"} in {ranges.length} {ranges.length === 1 ? "range" : "ranges"}. Pricing and availability are confirmed on request.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <CatalogSearch value={q} onSearch={onSearch} />
        <Link to="/rfq" className="focus-ring inline-flex items-center gap-1.5 self-start rounded text-sm font-semibold text-brand-700 hover:text-brand-800">
          <Icon name="FileText" className="h-4 w-4" /> Request a Quote for several products
        </Link>
      </div>
    </div>
  );
}
