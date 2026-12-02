import type { ReactNode } from "react";

/** Short muted message inside a card that has nothing to show yet (cf. EmptyState, which fills a whole page). */
export function EmptyPanelText({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-[13px] tracking-[0.06em] text-muted">{children}</p>;
}
