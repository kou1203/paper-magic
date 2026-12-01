import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { ReceiptMediaType } from "./file";
import { ReceiptExtraction } from "./schema";

export const RECEIPT_MODEL = "claude-opus-5-5";

/** The file could not be read as a receipt; retrying the same file will not help. */
export class ReceiptReadError extends Error {}

/** A temporary failure (rate limit, overload, network) that outlasted the SDK's retries. */
export class ReceiptReadUnavailableError extends Error {}

export type ReceiptFile = { bytes: Uint8Array; mediaType: ReceiptMediaType };
/** `model` is the one that answered: a refusal fallback can serve the request with another model. */
export type ReceiptReadResult = { extraction: ReceiptExtraction; model: string };
export type ReceiptReader = (file: ReceiptFile) => Promise<ReceiptReadResult>;

/**
 * Hard deadline for reading one file, retries included. Must stay below the
 * upload page's maxDuration (300 s) so the importer can still record a failure
 * before the platform stops the function.
 */
export const READ_DEADLINE_MS = 240_000;

const SYSTEM_PROMPT = `You read Japanese receipts (領収書・レシート) for a sole proprietor's expense records. Transcribe what is printed; the results are checked arithmetically afterwards and reviewed by a person.

How these receipts are laid out:
- Each line item is a label (item name) and an amount. On some receipts the amount column is shifted one row down from its labels: the first label has no amount beside it, and an extra amount sits below the last label (for example after お釣り). When the rows do not line up, pair each label with the amount on the row below it. Use the arithmetic to confirm the pairing: line items add up to 小計, 小計 equals 合計 when tax is included, and お預り − 合計 = お釣り.
- "3 x ¥98" under an item gives its quantity and unit price; the line amount is the product.
- "10%対象 ¥X (内消費税 ¥Y)" means prices include tax (内税): ¥X is the taxable amount and ¥Y the tax within it. Items marked with * (or 軽減) are taxed at the reduced 8% rate.
- Images may be slightly rotated; read along the receipt's own lines.

Rules:
- Copy every number exactly as printed. Never change or invent a number to make the arithmetic work; if the printed numbers really do not add up, report them as printed and lower your confidence.
- Use null for anything not printed or not legible. Dates are YYYY-MM-DD and times HH:MM. Convert Japanese era years (令和N年 = 2018+N, e.g. 令和6年 = 2024) and two-digit years (24/05/14 = 2024-05-14).
- line_items are the lines above 小計, including discounts printed among them (as negative amounts). total_jpy is the amount printed as 合計; discounts or points applied after 小計 are not line items.
- invoice_number is the 登録番号 (T followed by 13 digits), copied character for character.
- payment_method comes from lines such as お支払(現金) → cash, クレジット → credit_card, 電子マネー/交通系IC → electronic_money, QR決済/PayPay → qr_code.
- account_category: pick the closest code. travel (旅費交通費: taxi, train, hotel, fuel), meeting (会議費: cafe, light meals with a client), entertainment (接待交際費: drinks or dinner with clients), supplies (消耗品費: stationery, daily goods, small devices under ¥100,000), books (新聞図書費: books, magazines), communication (通信費), utilities (水道光熱費), insurance (損害保険料), rent (地代家賃), fees (支払手数料), outsourcing (外注費), misc (雑費) when nothing else fits. Groceries from a supermarket are usually misc unless they are clearly for business.
- confidence per field: high when clearly legible and consistent, medium when you had to infer (e.g. the shifted column), low when unsure.
- If the file contains no receipt, or it is too blurry to read the total and date, return an empty receipts list and explain why in unreadable_reason (in Japanese).`;

function fileBlock(file: ReceiptFile): Anthropic.Beta.BetaContentBlockParam {
  const data = Buffer.from(file.bytes).toString("base64");
  return file.mediaType === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
    : { type: "image", source: { type: "base64", media_type: file.mediaType, data } };
}

/**
 * Creates a reader that sends one receipt file (image or PDF) to Claude and
 * returns the structured result. The API key is read from ANTHROPIC_API_KEY on
 * the server only. Rate limits, overload and network errors are retried by the
 * SDK (with backoff) until READ_DEADLINE_MS; what still fails is reported as
 * ReceiptReadUnavailableError.
 */
export function createReceiptReader(client?: Anthropic, deadlineMs: number = READ_DEADLINE_MS): ReceiptReader {
  return async (file) => {
    // Per attempt 90 s × up to 3 attempts, all cut off by the overall deadline below.
    const anthropic = client ?? new Anthropic({ maxRetries: 2, timeout: 90_000 });
    let response;
    try {
      response = await anthropic.beta.messages.parse({
        model: RECEIPT_MODEL,
        max_tokens: 16000,
        // If a safety classifier declines, the API re-runs the request on a fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "high", format: zodOutputFormat(ReceiptExtraction) },
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [fileBlock(file), { type: "text", text: "このファイルのレシートを読み取ってください。" }],
          },
        ],
      }, { signal: AbortSignal.timeout(deadlineMs) });
    } catch (error) {
      if (
        error instanceof Anthropic.RateLimitError ||
        error instanceof Anthropic.InternalServerError ||
        error instanceof Anthropic.APIConnectionError || // includes APIConnectionTimeoutError
        error instanceof Anthropic.APIUserAbortError // the overall deadline
      ) {
        throw new ReceiptReadUnavailableError("読み取りサービスが混み合っています。時間をおいてもう一度アップロードしてください。", {
          cause: error,
        });
      }
      if (error instanceof Anthropic.BadRequestError || error instanceof Anthropic.UnprocessableEntityError) {
        // The API could not process this file (corrupt image, unsupported PDF, too many pages...).
        throw new ReceiptReadError("このファイルは読み取れませんでした。画像を撮り直すか、別の形式で保存してください。", {
          cause: error,
        });
      }
      if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
        // Raised by parse() when the output does not match the schema.
        throw new ReceiptReadError("読み取り結果を解釈できませんでした。もう一度アップロードしてください。", { cause: error });
      }
      throw error;
    }

    if (response.stop_reason === "refusal") {
      throw new ReceiptReadError("このファイルは読み取れませんでした。");
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      throw new ReceiptReadError("読み取り結果を解釈できませんでした。もう一度アップロードしてください。");
    }
    return { extraction: response.parsed_output, model: response.model };
  };
}
