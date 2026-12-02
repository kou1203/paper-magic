"use client";

import Link from "next/link";
import { useActionState, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { buttonClassName } from "@/components/ui/Button";
import { TAX_TYPE_LABELS } from "@/lib/expenses/csv";
import { TAX_TYPES } from "@/lib/expenses/validation";
import type { ReviewExpense } from "@/lib/review/queries";
import type { Category } from "@/lib/expenses/queries";
import { reviewHref } from "@/lib/review/queue";
import type { ReviewField } from "@/lib/review/validation";
import { confirmReceipt, discardReceipt, type ReviewFormState } from "./actions";

const INPUT =
  "w-full border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:border-primary focus-visible:outline-none aria-[invalid=true]:border-ink";

export function ReviewForm({
  expense,
  categories,
  nextId,
}: {
  expense: ReviewExpense;
  categories: Category[];
  nextId: string | null;
}) {
  const action = confirmReceipt.bind(null, expense.id, nextId);
  const [state, formAction, pending] = useActionState<ReviewFormState, FormData>(action, {});
  const [discardError, setDiscardError] = useState<string | null>(null);
  const [discarding, startDiscard] = useTransition();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const baseId = useId();
  const idFor = (f: ReviewField) => `${baseId}-${f}`;
  // After a failed save, show what was typed; otherwise what was read.
  const initial: Record<ReviewField, string> = state.values ?? {
    date: expense.date,
    vendor: expense.vendor ?? "",
    amountJpy: String(expense.amountJpy),
    categoryId: String(expense.categoryId),
    taxType: expense.taxType ?? "",
    invoiceNumber: expense.invoiceNumber ?? "",
  };

  const field = (name: ReviewField, label: string, input: ReactNode) => {
    const error = state.fieldErrors?.[name];
    const check = expense.statuses[name] === "check";
    return (
      <div className={["flex flex-col gap-1.5 border px-3.5 py-3", check ? "border-ink bg-canvas" : "border-line bg-paper"].join(" ")}>
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={idFor(name)} className="text-[12.5px] tracking-[0.1em] text-muted">
            {label}
          </label>
          <span className={["text-[11px]", check ? "font-semibold text-ink" : "text-success"].join(" ")}>
            {check ? "要確認 ── 推定です" : "✓ 確度 高"}
          </span>
        </div>
        {input}
        {error ? (
          <p id={`${idFor(name)}-error`} className="text-xs font-semibold text-ink">
            {error}
          </p>
        ) : null}
      </div>
    );
  };
  const aria = (name: ReviewField) => ({
    id: idFor(name),
    name,
    "aria-invalid": Boolean(state.fieldErrors?.[name]),
    "aria-describedby": state.fieldErrors?.[name] ? `${idFor(name)}-error` : undefined,
  });

  return (
    <div className="flex flex-col gap-4">
      {expense.failedChecks.length > 0 || expense.invoiceAsRead ? (
        <div role="note" className="border border-ink bg-canvas px-3.5 py-3 text-[12.5px]">
          <p className="mb-1 font-semibold">読み取り時の検算が合わない項目があります。原本と見比べてください。</p>
          <ul className="m-0 list-disc pl-5">
            {expense.failedChecks.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
            {expense.invoiceAsRead ? <li>登録番号は「{expense.invoiceAsRead}」と読み取りましたが、形式が正しくありません。</li> : null}
          </ul>
        </div>
      ) : null}
      {state.error || discardError ? (
        <p role="alert" className="border border-ink bg-canvas px-3 py-2.5 text-[12.5px]">
          {state.error ?? discardError}
        </p>
      ) : null}

      <form
        ref={formRef}
        action={formAction}
        noValidate
        className="flex flex-col gap-3"
      >
        {field("date", "日付", <input type="date" required defaultValue={initial.date} className={`${INPUT} num`} {...aria("date")} />)}
        {field("vendor", "店舗名", <input type="text" maxLength={200} defaultValue={initial.vendor} className={INPUT} {...aria("vendor")} />)}
        {field(
          "amountJpy",
          "金額（税込）",
          <input type="text" inputMode="numeric" required defaultValue={initial.amountJpy} className={`${INPUT} num text-right`} {...aria("amountJpy")} />,
        )}
        {field(
          "categoryId",
          "勘定科目",
          <select required defaultValue={initial.categoryId} className={INPUT} {...aria("categoryId")}>
            <option value="" disabled>
              選択してください
            </option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>,
        )}
        {field(
          "taxType",
          "税区分",
          <select defaultValue={initial.taxType} className={INPUT} {...aria("taxType")}>
            <option value="">未設定</option>
            {TAX_TYPES.map((t) => (
              <option key={t} value={t}>
                {TAX_TYPE_LABELS[t]}
              </option>
            ))}
          </select>,
        )}
        {field(
          "invoiceNumber",
          "登録番号",
          <input type="text" defaultValue={initial.invoiceNumber} placeholder="T1234567890123" className={`${INPUT} num`} {...aria("invoiceNumber")} />,
        )}

        <div className="mt-1 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending || discarding} className={buttonClassName("primary", "px-6")}>
            {pending ? "保存中…" : "この内容で確定して次へ"}
          </button>
          {nextId ? (
            <Link href={reviewHref(nextId)} className={buttonClassName("outline")}>
              スキップ
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => dialogRef.current?.showModal()}
            className="ml-auto cursor-pointer text-[12.5px] text-muted underline hover:text-ink"
          >
            このレシートを破棄
          </button>
        </div>
      </form>

      <dialog
        ref={dialogRef}
        aria-labelledby={`${baseId}-discard`}
        className="m-auto w-full max-w-sm border border-line bg-white p-0 text-ink backdrop:bg-navy/40"
      >
        <div className="flex flex-col gap-4 px-6 pt-5 pb-6">
          <h2 id={`${baseId}-discard`} className="font-serif text-base font-bold">
            このレシートを破棄しますか？
          </h2>
          <p className="text-[13px] text-muted">読み取った経費を削除します。元に戻せません。</p>
          <div className="flex gap-3">
            <button
              type="button"
              disabled={discarding}
              onClick={() =>
                startDiscard(async () => {
                  setDiscardError(null);
                  const result = await discardReceipt(expense.id, nextId);
                  // Only reached when it failed: success redirects.
                  dialogRef.current?.close();
                  if (result?.error) setDiscardError(result.error);
                })
              }
              className={buttonClassName("primary", "px-6")}
            >
              {discarding ? "破棄中…" : "破棄する"}
            </button>
            <button type="button" onClick={() => dialogRef.current?.close()} className={buttonClassName("outline")}>
              キャンセル
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
