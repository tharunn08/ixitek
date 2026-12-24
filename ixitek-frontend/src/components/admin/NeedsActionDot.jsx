// Small red dot that marks something waiting for staff. Renders nothing when
// there is nothing to do. The label is the tooltip and the screen-reader text.
export default function NeedsActionDot({ show, label, className = "" }) {
  if (!show) return null;
  return (
    <span title={label} className={`h-2.5 w-2.5 shrink-0 rounded-full bg-red-500 ring-2 ring-white ${className}`}>
      <span className="sr-only">{label}</span>
    </span>
  );
}
