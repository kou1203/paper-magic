"use client";

import { Button } from "@/components/ui/Button";

/** 「PDF出力」: opens the browser's print dialog, where "PDFに保存" is available. */
export function PrintButton() {
  return (
    <Button variant="outline" onClick={() => window.print()}>
      PDF出力
    </Button>
  );
}
