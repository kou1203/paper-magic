import type { Metadata } from "next";
import { Suspense } from "react";
import { LogoMark } from "@/components/layout/Logo";
import { buttonClassName } from "@/components/ui/Button";

export const metadata: Metadata = { title: "メールアドレスの確認" };

function first(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/**
 * The page the email link opens. It only shows a button: the token is used up
 * when the button posts it to ./verify, not when the page loads, so mail
 * scanners that open links in advance cannot spend it. The verify route only
 * accepts a POST from this site, so another site cannot sign a visitor in to
 * the sender's account by posting a token of its own.
 */
async function ConfirmContent({ searchParams }: { searchParams: PageProps<"/auth/confirm">["searchParams"] }) {
  const params = await searchParams;
  const tokenHash = first(params.token_hash);
  const type = first(params.type);
  const next = first(params.next);

  return tokenHash ? (
    <form method="post" action="/auth/confirm/verify" className="flex flex-col gap-4">
      <p className="text-[13px] text-muted">下のボタンを押すと登録が完了します。</p>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="next" value={next} />
      <button type="submit" className={buttonClassName("primary")}>
        登録を完了する
      </button>
    </form>
  ) : (
    <p className="text-[13px] text-muted">リンクが正しくありません。メールのリンクをもう一度開いてください。</p>
  );
}

export default function ConfirmPage({ searchParams }: PageProps<"/auth/confirm">) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-6 py-12">
      <div className="w-full max-w-sm border border-line bg-white px-8 pt-8 pb-8 text-center">
        <LogoMark size={44} className="mx-auto mb-4 text-primary" />
        <h1 className="mb-2 font-serif text-xl font-bold">メールアドレスの確認</h1>
        <Suspense fallback={<div aria-hidden className="h-24" />}>
          <ConfirmContent searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
