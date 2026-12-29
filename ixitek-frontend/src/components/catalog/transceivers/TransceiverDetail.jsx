// TransceiverDetail — product page for one transceiver or cable: confirmed
// specifications, host-platform compatibility, pricing on request and the
// product enquiry form. Rendered by ProductPage, which loads the product.
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Icon } from "../../../lib/icons.jsx";
import { listProducts } from "../../../lib/catalogApi.js";
import ProductImage from "../ProductImage.jsx";
import { Availability, CartButtons, Price, isPurchasable } from "../ProductCard.jsx";
import ProductEnquiryForm from "../../forms/ProductEnquiryForm.jsx";
import { PartNumber, PlatformWarning, PreviewBar } from "./parts.jsx";

const PLATFORM = { nvidia: "NVIDIA platforms", ethernet: "Ethernet platforms", multi_vendor: "Multi-vendor" };

export default function TransceiverDetail({ p, compared, onCompare }) {
  const t = p.transceiver;
  const c = t.compatibility;
  const { hash } = useLocation();
  const [img, setImg] = useState(0);
  const [others, setOthers] = useState([]);
  const published = !["draft", "review"].includes(p.status);
  const buyable = isPurchasable(p);

  useEffect(() => {
    if (hash === "#enquire") document.getElementById("enquire")?.scrollIntoView();
  }, [hash, p.slug]);
  useEffect(() => {
    const ctrl = new AbortController();
    setImg(0);
    listProducts(new URLSearchParams({ category: p.category.slug, limit: 96 }).toString(), { signal: ctrl.signal })
      .then((d) => setOthers(d.items.filter((x) => x.slug !== p.slug)))
      .catch(() => {});
    return () => ctrl.abort();
  }, [p.slug, p.category.slug]);

  const compatibility = [
    ["Platform", PLATFORM[c.platform]],
    ["Host platforms", c.hosts],
    ["Coding", c.platform === "nvidia" ? "Confirm coding and qualification for your host before ordering." : c.note],
    ["Host note", c.platform === "nvidia" ? c.hostNote : null],
    ["NVIDIA reference equivalent", c.reference],
  ].filter(([, v]) => v);

  return (
    <div className="bg-white">
      <PreviewBar />
      <div className="container-page py-5">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-xs text-ink-500">
          <Link to="/" className="hover:text-brand-700">Home</Link>
          <Icon name="ChevronRight" className="h-3 w-3" />
          <Link to="/catalog" className="hover:text-brand-700">Products</Link>
          {p.breadcrumbs.map((b) => (
            <span key={b.slug} className="flex items-center gap-1"><Icon name="ChevronRight" className="h-3 w-3" /><Link to={`/catalog/${b.slug}`} className="hover:text-brand-700">{b.name}</Link></span>
          ))}
          <Icon name="ChevronRight" className="h-3 w-3" />
          <span className="font-semibold text-ink-700">{t.subRange}</span>
        </nav>

        <div className="mt-6 grid gap-8 lg:grid-cols-[1.25fr_1fr] lg:gap-12">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold leading-tight text-ink-900 sm:text-[28px]">{p.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <PartNumber sku={p.sku} />
              <span className="text-ink-500">{p.brand}</span>
              {!published && <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">{p.status}, not published</span>}
            </div>
            {c.warning && <div className="mt-4"><PlatformWarning text={c.warning} /></div>}
            <a href="#enquire" className="focus-ring mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 lg:hidden"><Icon name="Send" className="h-4 w-4" /> Enquire Now</a>

            {p.images.length > 0 && (
              <div className="mt-6">
                <div className="rounded-xl border border-ink-100"><ProductImage key={p.images[img]?.url} image={p.images[img]} alt={p.images[img]?.alt || p.name} priority ratio="aspect-[16/9]" sizes="(min-width: 1024px) 55vw, 92vw" /></div>
                {p.images[img]?.representative && <p className="mt-2 text-xs text-ink-500">Representative image. The supplied product may look different.</p>}
                {p.images.length > 1 && (
                  <div className="mt-2 flex gap-2 overflow-x-auto">
                    {p.images.map((im, i) => (
                      <button key={im.url} type="button" onClick={() => setImg(i)} aria-label={`Image ${i + 1}`} className={`w-20 shrink-0 rounded-lg border-2 ${i === img ? "border-brand-600" : "border-ink-100"}`}><ProductImage image={im} alt="" /></button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <Table title="Specifications" rows={[["Part number", p.sku || "On request"], ...t.specs.map((s) => [s.label, s.value]), ...t.onRequest.map((s) => [s.label, "On request"]), ...p.specifications.map((s) => [s.label, s.value]), ["Country of origin", p.countryOfOrigin], ["HS code", p.hsCode], ["Weight", p.weightKg && `${Number(p.weightKg)} kg`], ["Warranty", p.warrantyMonths && `${p.warrantyMonths} months`]]} />
            {t.specs.some((s) => s.code === "heatsink") && (
              <p className="mt-2 text-xs leading-relaxed text-ink-500">IHS (finned) and RHS (flat-top) versions are not interchangeable. Check which heatsink your host accepts before ordering.</p>
            )}
            {t.specs.some((s) => s.code === "connector" && s.value.includes("MPO-12/APC")) && (
              <p className="mt-2 text-xs leading-relaxed text-ink-500">Requires MPO-12/APC trunk cables.</p>
            )}
            <Table title="Compatibility" rows={compatibility} />
            {c.reference && <p className="mt-2 text-xs leading-relaxed text-ink-500">The reference is given for cross-checking only. It does not mean the product is made or certified by NVIDIA.</p>}

            {t.pending?.length > 0 && (
              <section className="mt-8 rounded-xl border border-amber-200 bg-amber-50/60 p-4" data-testid="pending-values">
                <h2 className="font-display text-base font-bold text-ink-900">To be confirmed (staff only)</h2>
                <dl className="mt-2 text-sm">
                  {t.pending.map((x) => (
                    <div key={x.code} className="grid gap-x-4 border-t border-amber-200/70 py-2 sm:grid-cols-[13rem_1fr]">
                      <dt className="font-semibold text-ink-800">{x.label}{!x.blocksPublish && <span className="font-normal text-ink-500"> (optional)</span>}</dt>
                      <dd className="text-ink-600">{x.sourceValue || "Not supplied"}</dd>
                    </div>
                  ))}
                </dl>
                <Link to={`/admin/catalog/products/${p.id}`} className="focus-ring mt-2 inline-flex items-center gap-1 rounded text-sm font-semibold text-brand-700 hover:underline">Confirm in admin <Icon name="ArrowRight" className="h-3.5 w-3.5" /></Link>
              </section>
            )}
          </div>

          <aside className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-24 lg:self-start">
            <div className="rounded-xl border border-ink-200 p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                {p.price ? <Price price={p.price} size="lg" /> : <span className="font-display text-xl font-bold text-ink-900">Request Pricing</span>}
                <Availability a={p.availability} />
              </div>
              <p className="mt-1.5 text-sm text-ink-500">{p.price ? "Excl. freight, duties and taxes." : "Pricing, availability and lead time are confirmed by our team."}</p>
              {p.moq > 1 && <p className="mt-1 text-xs text-ink-500">Minimum order quantity: {p.moq}</p>}
              {buyable && <CartButtons p={p} size="md" className="mt-4" />}
              <div className="mt-4 flex flex-wrap gap-2">
                <a href="#enquire" className={`focus-ring inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 py-2.5 text-sm font-semibold ${buyable ? "border border-ink-200 text-ink-700 hover:border-brand-300 hover:text-brand-700" : "bg-brand-600 text-white hover:bg-brand-700"}`}><Icon name="Send" className="h-4 w-4" /> Enquire Now</a>
                {published && <Link to={`/rfq?product=${encodeURIComponent(p.slug)}`} className="focus-ring inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-ink-200 px-4 py-2.5 text-sm font-semibold text-ink-700 hover:border-brand-300 hover:text-brand-700"><Icon name="FileText" className="h-4 w-4" /> Request a Quote</Link>}
                <button type="button" onClick={onCompare} aria-pressed={compared} className={`focus-ring inline-flex items-center gap-1.5 rounded-lg border px-3 py-2.5 text-sm font-semibold ${compared ? "border-brand-500 bg-brand-50 text-brand-700" : "border-ink-200 text-ink-700 hover:border-brand-300"}`}><Icon name="Scale" className="h-4 w-4" /> {compared ? "Added" : "Compare"}</button>
              </div>
            </div>
            {p.documents.length > 0 && (
              <div className="rounded-xl border border-ink-100 p-5">
                <h2 className="font-display text-sm font-bold text-ink-900">Documents</h2>
                <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                  {p.documents.map((d) => <li key={d.title}><a href={d.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-brand-700 hover:underline"><Icon name="Download" className="h-4 w-4" />{d.title}</a></li>)}
                </ul>
              </div>
            )}
            {others.length > 0 && (
              <div className="rounded-xl border border-ink-100 p-5">
                <h2 className="font-display text-sm font-bold text-ink-900">More in {p.category.name}</h2>
                <ul className="mt-1 text-sm">
                  {others.map((o) => (
                    <li key={o.slug} className="border-b border-ink-100 last:border-0"><Link to={`/product/${o.slug}`} className="focus-ring block rounded py-2 leading-snug text-ink-700 hover:text-brand-700"><span className="font-semibold">{o.transceiver?.subRange}</span> <span className="text-ink-500">{o.name}</span></Link></li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>

        <section id="enquire" className="mt-12 scroll-mt-24 border-t border-ink-100 pb-10 pt-10">
          <div className="grid gap-8 lg:grid-cols-[1.25fr_1fr] lg:gap-12">
            <div>
              <h2 className="font-display text-xl font-bold text-ink-900">Request pricing and availability</h2>
              <p className="mb-5 mt-1 text-sm text-ink-500">Tell us the quantity, host platform and destination. The product details are attached for you.</p>
              <ProductEnquiryForm key={p.slug} product={p} />
            </div>
            <div className="self-start rounded-xl bg-ink-50 p-5 text-sm">
              <h3 className="font-display text-sm font-bold text-ink-900">Included in your enquiry</h3>
              <p className="mt-2 font-semibold text-ink-800">{p.name}</p>
              <dl className="mt-2">
                {(p.sku ? [{ code: "sku", label: "Part number", value: p.sku }, ...t.specs] : t.specs).map((s) => (
                  <div key={s.code} className="flex justify-between gap-4 border-t border-ink-200/70 py-1.5"><dt className="text-ink-500">{s.label}</dt><dd className="text-right font-medium text-ink-800">{s.value}</dd></div>
                ))}
              </dl>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function Table({ title, rows }) {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 font-display text-lg font-bold text-ink-900">{title}</h2>
      <div className="overflow-hidden rounded-xl border border-ink-100">
        <table className="w-full text-sm">
          <tbody>
            {shown.map(([label, value]) => (
              <tr key={label} className="border-b border-ink-100 last:border-0">
                <th scope="row" className="w-2/5 bg-ink-50/70 px-4 py-2.5 text-left align-top font-medium text-ink-500">{label}</th>
                <td className="px-4 py-2.5 font-medium text-ink-800">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
