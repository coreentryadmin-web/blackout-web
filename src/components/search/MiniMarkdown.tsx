import { Fragment } from "react";

/** Tiny safe markdown: paragraphs, **bold**, `- ` bullets and pipe tables. No HTML injection. */
function inline(text: string, key: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|\[\d{1,2}\])/g);
  return parts.map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? (
      <b key={`${key}-${i}`} className="text-white">{p.slice(2, -2)}</b>
    ) : /^\[\d{1,2}\]$/.test(p) ? (
      <sup
        key={`${key}-${i}`}
        className="mx-0.5 rounded bg-indigo-400/15 px-1 py-px font-mono text-[10px] font-semibold text-indigo-300"
      >
        {p.slice(1, -1)}
      </sup>
    ) : (
      <Fragment key={`${key}-${i}`}>{p}</Fragment>
    )
  );
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function MiniMarkdown({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim().startsWith("|")) {
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++]);
      const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      const [head, ...rest] = body;
      blocks.push(
        <div key={`t${i}`} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>{cells(head ?? "").map((c, j) => <th key={j} className="border-b border-white/10 px-2 py-1.5 text-left font-mono text-[10px] uppercase tracking-wider text-white/40">{inline(c, `h${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rest.map((r, k) => (
                <tr key={k}>{cells(r).map((c, j) => <td key={j} className={`border-b border-white/5 px-2 py-2 ${/^\+/.test(c) ? "text-emerald-400" : /^[-−]\d|^-\$/.test(c) ? "text-red-400" : ""}`}>{inline(c, `c${k}${j}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*•]\s+/, ""));
      blocks.push(<ul key={`u${i}`} className="my-2 list-disc space-y-1 pl-5">{items.map((it, j) => <li key={j}>{inline(it, `l${j}`)}</li>)}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !lines[i].trim().startsWith("|") && !/^\s*[-*•]\s+/.test(lines[i])) {
      para.push(lines[i++].replace(/^#+\s*/, ""));
    }
    blocks.push(<p key={`p${i}`} className="mb-2.5 leading-relaxed">{inline(para.join(" "), `p${i}`)}</p>);
  }
  return <div className="text-[15px] text-white/85">{blocks}</div>;
}
