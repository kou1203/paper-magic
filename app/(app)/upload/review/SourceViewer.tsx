"use client";

import { useState } from "react";
import type { ReviewSource } from "@/lib/review/queries";

const STEP = 0.25;
const MIN = 0.5;
const MAX = 3;
const BTN =
  "h-8 min-w-8 cursor-pointer border border-line bg-white px-2 text-[13px] hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary";

/** The original: an image with zoom and rotate buttons, or the PDF in the browser's own viewer. */
export function SourceViewer({
  source,
  label,
}: {
  source: ReviewSource;
  label: string;
}) {
  const [zoom, setZoom] = useState(1);
  const [turns, setTurns] = useState(0);
  const [ratio, setRatio] = useState<{ w: number; h: number } | null>(null);
  const sideways = turns % 2 === 1;

  if (!source.url) {
    return (
      <p className="py-16 text-center text-[13px] text-muted">
        原本を表示できませんでした。
      </p>
    );
  }
  if (source.kind === "pdf") {
    return (
      <iframe
        src={source.url}
        title={`${label}のプレビュー`}
        className="h-[640px] w-full border border-line bg-white"
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex items-center gap-2"
        role="group"
        aria-label="画像の操作"
      >
        <button
          type="button"
          className={BTN}
          onClick={() => setZoom((z) => Math.max(MIN, z - STEP))}
          aria-label="縮小"
        >
          −
        </button>
        <span className="num w-12 text-center text-xs text-muted">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className={BTN}
          onClick={() => setZoom((z) => Math.min(MAX, z + STEP))}
          aria-label="拡大"
        >
          ＋
        </button>
        <button
          type="button"
          className={BTN}
          onClick={() => setTurns((t) => (t + 1) % 4)}
          aria-label="90度回転"
        >
          ⟳ 回転
        </button>
      </div>
      <div className="h-[640px] overflow-auto border border-line bg-canvas p-4">
        {/*
          The wrapper takes the size of the picture as shown (zoomed, and with
          width and height swapped when turned sideways), so the scroll area
          covers all of it. The picture sits centred inside, then rotates.
        */}
        <div
          className="relative mx-auto"
          style={{
            width: `${zoom * 100}%`,
            aspectRatio: ratio
              ? sideways
                ? ratio.h / ratio.w
                : ratio.w / ratio.h
              : undefined,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL, not optimisable */}
          <img
            src={source.url}
            alt={`${label}の原本`}
            onLoad={(e) =>
              setRatio({
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              })
            }
            className={
              ratio ? "absolute top-1/2 left-1/2 max-w-none" : "w-full"
            }
            style={
              ratio
                ? {
                    width: sideways ? `${(ratio.w / ratio.h) * 100}%` : "100%",
                    transform: `translate(-50%, -50%) rotate(${turns * 90}deg)`,
                  }
                : undefined
            }
          />
        </div>
      </div>
    </div>
  );
}
