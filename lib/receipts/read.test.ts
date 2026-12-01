import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { cafe } from "./__fixtures__/receipts";

vi.mock("server-only", () => ({}));

const { READ_DEADLINE_MS, RECEIPT_MODEL, ReceiptReadError, ReceiptReadUnavailableError, createReceiptReader } = await import(
  "./read"
);

type Params = Record<string, unknown> & { messages: { content: { type: string; source?: Record<string, unknown> }[] }[] };

/** A stand-in Anthropic client whose beta.messages.parse is scripted. */
function fakeClient(answer: (params: Params) => unknown) {
  const calls: Params[] = [];
  const client = {
    beta: {
      messages: {
        parse: async (params: Params) => {
          calls.push(params);
          return answer(params);
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const pdf = new TextEncoder().encode("%PDF-1.7 ...");

describe("createReceiptReader", () => {
  it("sends the image with the receipt model, structured output and refusal fallback", async () => {
    const extraction = { receipts: [cafe()], unreadable_reason: null };
    // A refusal fallback can answer with another model: the result reports the model that did.
    const { client, calls } = fakeClient(() => ({ stop_reason: "end_turn", parsed_output: extraction, model: "claude-opus-4-8" }));

    await expect(createReceiptReader(client)({ bytes: jpeg, mediaType: "image/jpeg" })).resolves.toEqual({
      extraction,
      model: "claude-opus-4-8",
    });

    const params = calls[0];
    expect(params).toMatchObject({
      model: RECEIPT_MODEL,
      fallbacks: "default",
      betas: ["server-side-fallback-2026-07-01"],
      output_config: { effort: "high", format: expect.objectContaining({ type: "json_schema" }) },
    });
    expect(RECEIPT_MODEL).toBe("claude-opus-5-5");
    expect(params).not.toHaveProperty("thinking"); // adaptive by default; disabling is a 400 on this model
    const [file, text] = params.messages[0].content;
    expect(file).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(jpeg).toString("base64") },
    });
    expect(text.type).toBe("text");
    expect(String(params.system)).toContain("shifted one row down");
  });

  it("sends a PDF as a document block", async () => {
    const { client, calls } = fakeClient(() => ({ stop_reason: "end_turn", parsed_output: { receipts: [], unreadable_reason: "x" } }));
    await createReceiptReader(client)({ bytes: pdf, mediaType: "application/pdf" });
    expect(calls[0].messages[0].content[0]).toMatchObject({ type: "document", source: { media_type: "application/pdf" } });
  });

  it("reports refusals, truncated output and unparsable results as unreadable", async () => {
    for (const response of [
      { stop_reason: "refusal", parsed_output: null },
      { stop_reason: "max_tokens", parsed_output: null },
      { stop_reason: "end_turn", parsed_output: null },
    ]) {
      const { client } = fakeClient(() => response);
      await expect(createReceiptReader(client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(ReceiptReadError);
    }
  });

  it("separates temporary API failures (retry later) from files the API cannot process", async () => {
    const headers = new Headers();
    const rateLimited = fakeClient(() => {
      throw new Anthropic.RateLimitError(429, {}, "rate limited", headers);
    });
    await expect(createReceiptReader(rateLimited.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadUnavailableError,
    );

    const overloaded = fakeClient(() => {
      throw new Anthropic.InternalServerError(529, {}, "overloaded", headers);
    });
    await expect(createReceiptReader(overloaded.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadUnavailableError,
    );

    const offline = fakeClient(() => {
      throw new Anthropic.APIConnectionError({ message: "offline" });
    });
    await expect(createReceiptReader(offline.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadUnavailableError,
    );

    const badImage = fakeClient(() => {
      throw new Anthropic.BadRequestError(400, {}, "Could not process image", headers);
    });
    await expect(createReceiptReader(badImage.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadError,
    );
  });

  it("lets other errors (e.g. a missing API key) surface to the caller", async () => {
    const unauthorized = fakeClient(() => {
      throw new Anthropic.AuthenticationError(401, {}, "invalid x-api-key", new Headers());
    });
    await expect(createReceiptReader(unauthorized.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      Anthropic.AuthenticationError,
    );
  });

  it("treats output that fails schema validation as unreadable", async () => {
    const invalid = fakeClient(() => {
      throw new Anthropic.AnthropicError("Failed to parse structured output");
    });
    await expect(createReceiptReader(invalid.client)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadError,
    );
  });

  it("gives up at the overall deadline, so the upload can still be marked failed in time", async () => {
    // The SDK turns an aborted signal into APIUserAbortError; emulate a request that never answers.
    let signal: AbortSignal | undefined;
    const hanging = {
      beta: {
        messages: {
          parse: (_params: unknown, options: { signal: AbortSignal }) => {
            signal = options.signal;
            return new Promise((_, reject) =>
              options.signal.addEventListener("abort", () => reject(new Anthropic.APIUserAbortError())),
            );
          },
        },
      },
    } as unknown as Anthropic;

    const started = Date.now();
    await expect(createReceiptReader(hanging, 50)({ bytes: jpeg, mediaType: "image/jpeg" })).rejects.toBeInstanceOf(
      ReceiptReadUnavailableError,
    );
    expect(signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(READ_DEADLINE_MS).toBeLessThan(300_000); // the upload page's maxDuration
  });
});
