// RichText — lesson notes and course descriptions written as plain text with
// a few simple marks: "## Heading", "- bullet", "| table | row |", **bold**.
// Everything is rendered as React text, so pasted HTML is shown, never run.
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (/^\*\*[^*]+\*\*$/.test(part) ? <strong key={i} className="font-semibold text-ink-900">{part.slice(2, -2)}</strong> : part));
}
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export default function RichText({ text, className = "" }) {
  if (!text) return null;
  const lines = text.replace(/\r/g, "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (/^#{2,3}\s/.test(line)) {
      out.push(<h3 key={i} className="mt-6 font-display text-lg font-bold text-ink-900 first:mt-0">{line.replace(/^#+\s*/, "")}</h3>);
      i++;
    } else if (/^\s*[-•]\s/.test(line)) {
      const items = [];
      const start = i;
      while (i < lines.length && /^\s*[-•]\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-•]\s*/, ""));
      out.push(<ul key={start} className="my-3 list-disc space-y-1.5 pl-5 marker:text-brand-400">{items.map((t, k) => <li key={k}>{inline(t)}</li>)}</ul>);
    } else if (/^\s*\|/.test(line)) {
      const rows = [];
      const start = i;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const body = rows.filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r)).map(cells);
      out.push(
        <div key={start} className="my-4 overflow-x-auto rounded-lg border border-ink-100">
          <table className="w-full min-w-[420px] border-collapse text-left text-sm">
            <thead className="bg-ink-50 text-ink-700"><tr>{body[0].map((c, k) => <th key={k} scope="col" className="px-3 py-2 font-semibold">{inline(c)}</th>)}</tr></thead>
            <tbody>{body.slice(1).map((r, k) => <tr key={k} className="border-t border-ink-100">{r.map((c, n) => <td key={n} className="px-3 py-2 align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    } else {
      const para = [];
      const start = i;
      while (i < lines.length && lines[i].trim() && !/^(#{2,3}\s|\s*[-•]\s|\s*\|)/.test(lines[i])) para.push(lines[i++]);
      out.push(<p key={start} className="my-3 first:mt-0">{para.map((t, k) => <span key={k}>{k > 0 && <br />}{inline(t)}</span>)}</p>);
    }
  }
  return <div className={`text-[15px] leading-relaxed text-ink-700 ${className}`}>{out}</div>;
}
