// Small pieces shared by the transceiver landing page, cards and product page.
import { Icon } from "../../../lib/icons.jsx";
import { usePreview, setPreview } from "../../../lib/previewMode.js";
import { useAdminAuth } from "../../../context/AdminAuthContext.jsx";

/** Qualification warning. The wording comes from the server and is shown exactly as supplied. */
export function PlatformWarning({ text, size = "md" }) {
  if (!text) return null;
  const sm = size === "sm";
  return (
    <p className={`flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 font-semibold text-amber-900 ${sm ? "px-2.5 py-2 text-[11px] leading-snug" : "px-3 py-2.5 text-sm"}`}>
      <Icon name="AlertTriangle" className={`mt-px shrink-0 text-amber-600 ${sm ? "h-3.5 w-3.5" : "h-4 w-4"}`} />
      <span>{text}</span>
    </p>
  );
}

export function PartNumber({ sku, className = "" }) {
  return sku ? <span className={`font-mono text-ink-500 ${className}`}>#{sku}</span> : <span className={`text-ink-500 ${className}`}>Part number to be confirmed</span>;
}

/** Shown to staff who may see drafts: switches the preview on and off for this tab. */
export function PreviewBar() {
  const preview = usePreview();
  const { isAdmin, can } = useAdminAuth();
  if (!isAdmin || !can("catalog.read")) return null;
  return (
    <div className={`border-b ${preview ? "border-amber-200 bg-amber-50 text-amber-900" : "border-ink-100 bg-ink-50 text-ink-600"}`} data-testid="preview-bar">
      <div className="container-page flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-xs">
        <span className="flex items-center gap-2">
          <Icon name={preview ? "Eye" : "EyeOff"} className="h-4 w-4 shrink-0" />
          {preview ? <span><b>Draft preview.</b> Unpublished products are shown to signed-in staff only.</span> : <span>You see the catalog as customers do. Unpublished products are hidden.</span>}
        </span>
        <button type="button" onClick={() => setPreview(!preview)} className="focus-ring rounded font-semibold underline">
          {preview ? "Exit preview" : "Preview drafts"}
        </button>
      </div>
    </div>
  );
}
