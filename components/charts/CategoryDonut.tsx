import { formatShare, type CategoryShare } from "@/lib/analytics/summary";
import { formatJPY } from "@/lib/format";

/**
 * Slice colours by rank, as in the design: blue, deep blue, navy, sky, slate,
 * then light grey (where "その他" lands). Colour is never the only carrier: the
 * legend beside the ring names every slice and gives its share.
 */
const SLICE_COLORS = [
  { swatch: "bg-primary", css: "var(--color-primary)" },
  { swatch: "bg-primary-hover", css: "var(--color-primary-hover)" },
  { swatch: "bg-navy", css: "var(--color-navy)" },
  { swatch: "bg-sky", css: "var(--color-sky)" },
  { swatch: "bg-slate", css: "var(--color-slate)" },
  { swatch: "bg-line", css: "var(--color-line)" },
] as const;

const colorAt = (index: number) => SLICE_COLORS[index % SLICE_COLORS.length];

/** Hard-edged `conic-gradient` stops, one slice after the other, from 12 o'clock. */
function ringBackground(items: readonly CategoryShare[]): string {
  const stops: string[] = [];
  let from = 0;
  items.forEach((item, index) => {
    // Categories that net to a refund have no share and no slice.
    if (item.share === null) return;
    const to = from + item.share * 100;
    stops.push(`${colorAt(index).css} ${from.toFixed(3)}% ${to.toFixed(3)}%`);
    from = to;
  });
  // Nothing to draw (no positive category): an empty ring.
  return stops.length > 0 ? `conic-gradient(${stops.join(", ")})` : "var(--color-line)";
}

/**
 * Category shares as a ring with the grand total in the middle, plus a legend
 * (name and share per row). The ring is decorative and hidden from assistive
 * tech; the legend carries the same numbers as text.
 */
export function CategoryDonut({ items, total }: { items: CategoryShare[]; total: number }) {
  const totalText = formatJPY(total);

  return (
    <div className="flex items-center gap-7">
      <div
        aria-hidden
        className="print-exact relative size-[180px] shrink-0 rounded-full"
        style={{ background: ringBackground(items) }}
      >
        <div className="absolute inset-[34px] flex flex-col items-center justify-center rounded-full bg-white">
          <span className="text-[10px] tracking-[0.16em] text-muted">累計</span>
          {/* A long total (eight digits and more) must still fit inside the ring. */}
          <span className={["num font-serif font-bold", totalText.length > 11 ? "text-sm" : "text-[17px]"].join(" ")}>
            {totalText}
          </span>
        </div>
      </div>
      <ul className="print-exact m-0 flex min-w-0 flex-1 list-none flex-col gap-[9px] p-0 text-[12.5px]">
        {items.map((item, index) => (
          <li key={item.key} className="flex items-center gap-2">
            <span
              aria-hidden
              className={["size-2.5 shrink-0", item.share === null ? "border border-line" : colorAt(index).swatch].join(" ")}
            />
            <span className="truncate">{item.name}</span>
            <span className="num ml-auto text-muted">{formatShare(item.share)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
