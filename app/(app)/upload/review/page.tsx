import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageBody, PageHeader } from "@/components/layout/PageHeader";
import { ButtonLink } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatJPY } from "@/lib/format";
import { loadReview } from "@/lib/review/queries";
import { circledNumber, parseReviewParams, reviewHref } from "@/lib/review/queue";
import { ReviewForm } from "./ReviewForm";
import { SourceViewer } from "./SourceViewer";

export const metadata: Metadata = { title: "読み取り結果の確認" };

type SearchParams = PageProps<"/upload/review">["searchParams"];

async function Remaining({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { expenseId, uploadId } = parseReviewParams(await searchParams);
  const view = await loadReview(expenseId, uploadId);
  if (view.kind === "empty") return null;
  return (
    <span className="num text-[13px] text-muted">
      残り {view.queue.length} 件（{view.index + 1} / {view.queue.length}）
    </span>
  );
}

async function ReviewContent({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { expenseId, uploadId } = parseReviewParams(await searchParams);
  const view = await loadReview(expenseId, uploadId);

  if (view.kind === "empty") {
    return (
      <>
        <EmptyState glyph="票">確認待ちのレシートはありません</EmptyState>
        <div>
          <ButtonLink href="/expenses">経費明細へ</ButtonLink>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.1fr_1fr]">
        <section className="border border-line bg-white px-5 py-4" aria-label="原本">
          <p className="mb-3 text-[12.5px] text-muted">
            {view.fileLabel}
            {view.uploadedAt ? `（${view.uploadedAt} アップロード）` : ""}
          </p>
          {/* Keyed so zoom and rotation reset for the next receipt. */}
          <SourceViewer key={view.expense.id} source={view.source} label={view.fileLabel} />
        </section>
        <section className="border border-line bg-white px-5 py-4" aria-label="読み取り結果">
          <ReviewForm key={view.expense.id} expense={view.expense} categories={view.categories} nextId={view.nextId} />
        </section>
      </div>

      <section className="border border-line bg-white px-5 py-4" aria-label="確認待ちのキュー">
        <h2 className="mb-3 font-serif text-[15px] font-bold tracking-[0.08em]">確認待ち</h2>
        <ol className="m-0 flex list-none flex-col p-0">
          {view.queue.map((row, i) => (
            <li key={row.id} className="border-b border-dashed border-line last:border-b-0">
              <Link
                href={reviewHref(row.id)}
                aria-current={i === view.index ? "true" : undefined}
                className={[
                  "flex items-center gap-3 px-2 py-2.5 text-[13px] hover:bg-canvas",
                  i === view.index ? "bg-primary-soft font-semibold" : "",
                ].join(" ")}
              >
                <span aria-hidden className="w-6 text-muted">
                  {circledNumber(i + 1)}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                <span className="num shrink-0 text-muted">{formatJPY(row.amountJpy)}</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

export default function ReviewPage({ searchParams }: PageProps<"/upload/review">) {
  return (
    <>
      <PageHeader
        title="読み取り結果の確認"
        leading={
          <Link href="/upload" className="text-[13px] text-muted hover:text-ink">
            ← 戻る
          </Link>
        }
        actions={
          <Suspense fallback={null}>
            <Remaining searchParams={searchParams} />
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<div aria-hidden className="h-96 border border-line bg-white" />}>
          <ReviewContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}
