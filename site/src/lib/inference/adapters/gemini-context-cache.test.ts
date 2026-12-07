import { createHash } from "node:crypto";

import { describe, expect, test } from "bun:test";

import type { GenerateContentParameters } from "@google/genai";

import { applyContextCacheToRequest, isLapsedCacheError } from "./gemini-context-cache";
import type { GeminiClient } from "./gemini-client";

const longInstruction = "doctrine ".repeat(600);
const toolBlock = [
  {
    functionDeclarations: Array.from({ length: 20 }, (_, i) => ({
      name: `tool_${i}`,
      description: "an editing command ".repeat(20),
      parameters: { type: "object", properties: {} },
    })),
  },
];

function stubClient(): { client: GeminiClient; created: Record<string, unknown>[] } {
  const created: Record<string, unknown>[] = [];
  const live: { displayName?: string; name?: string; expireTime?: string }[] = [];
  const client = {
    models: {} as GeminiClient["models"],
    caches: {
      list: async () => ({
        async *[Symbol.asyncIterator]() {
          for (const c of live) yield c;
        },
      }),
      create: async (params: { model: string; config: Record<string, unknown> }) => {
        created.push(params.config);
        const name = `caches/${created.length}`;
        live.push({ displayName: String(params.config.displayName), name });
        return { name };
      },
    } as unknown as GeminiClient["caches"],
  };
  return { client, created };
}

function request(config: Record<string, unknown>): GenerateContentParameters {
  // A fresh model id per request keeps the process-wide memo from answering across tests.
  return { model: `gemini-test-${Math.random()}`, contents: [], config } as GenerateContentParameters;
}

describe("gemini context cache", () => {
  test("caches the instruction and the tools together, and sends neither inline", async () => {
    const { client, created } = stubClient();
    const params = request({ systemInstruction: longInstruction, tools: toolBlock });

    await applyContextCacheToRequest(params, client);

    expect(created).toHaveLength(1);
    expect(created[0].systemInstruction).toBe(longInstruction);
    expect(created[0].tools).toEqual(toolBlock);
    expect(params.config?.cachedContent).toBe("caches/1");
    expect(params.config?.systemInstruction).toBeUndefined();
    expect(params.config?.tools).toBeUndefined();
  });

  test("a turn routed to different tools gets its own cache", async () => {
    const { client, created } = stubClient();
    const model = "gemini-test-routing";
    const wide = { model, contents: [], config: { systemInstruction: longInstruction, tools: toolBlock } } as GenerateContentParameters;
    const narrow = {
      model,
      contents: [],
      config: { systemInstruction: longInstruction, tools: [{ functionDeclarations: toolBlock[0].functionDeclarations.slice(0, 5) }] },
    } as GenerateContentParameters;

    await applyContextCacheToRequest(wide, client);
    await applyContextCacheToRequest(narrow, client);

    expect(created).toHaveLength(2);
    expect(wide.config?.cachedContent).not.toBe(narrow.config?.cachedContent);
  });

  test("the same head sent by two models gets a cache per model", async () => {
    const { client, created } = stubClient();
    const head = { systemInstruction: longInstruction, tools: toolBlock };
    const simple = { model: "gemini-test-lite", contents: [], config: { ...head } } as GenerateContentParameters;
    const complex = { model: "gemini-test-flash", contents: [], config: { ...head } } as GenerateContentParameters;

    await applyContextCacheToRequest(simple, client);
    await applyContextCacheToRequest(complex, client);

    expect(created).toHaveLength(2);
    expect(simple.config?.cachedContent).toBe("caches/1");
    expect(complex.config?.cachedContent).toBe("caches/2");
  });

  test("a tool block alone is large enough to cache", async () => {
    const { client, created } = stubClient();
    const params = request({ tools: toolBlock });

    await applyContextCacheToRequest(params, client);

    expect(created).toHaveLength(1);
    expect(created[0].systemInstruction).toBeUndefined();
    expect(params.config?.tools).toBeUndefined();
    expect(params.config?.cachedContent).toBe("caches/1");
  });

  test("a short head is left inline", async () => {
    const { client, created } = stubClient();
    const params = request({ systemInstruction: "be brief" });

    await applyContextCacheToRequest(params, client);

    expect(created).toHaveLength(0);
    expect(params.config?.systemInstruction).toBe("be brief");
    expect(params.config?.cachedContent).toBeUndefined();
  });

  test("a tool config keeps the call inline", async () => {
    const { client, created } = stubClient();
    const params = request({
      systemInstruction: longInstruction,
      tools: toolBlock,
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
    });

    await applyContextCacheToRequest(params, client);

    expect(created).toHaveLength(0);
    expect(params.config?.tools).toEqual(toolBlock);
    expect(params.config?.cachedContent).toBeUndefined();
  });

  test("a caching failure leaves the request valid", async () => {
    const client = {
      models: {} as GeminiClient["models"],
      caches: {
        list: async () => {
          throw new Error("caching disabled");
        },
        create: async () => {
          throw new Error("caching disabled");
        },
      } as unknown as GeminiClient["caches"],
    };
    const params = request({ systemInstruction: longInstruction, tools: toolBlock });

    await applyContextCacheToRequest(params, client);

    expect(params.config?.systemInstruction).toBe(longInstruction);
    expect(params.config?.tools).toEqual(toolBlock);
    expect(params.config?.cachedContent).toBeUndefined();
  });

  test("remembers a listed cache only until it lapses, not for the full memo window", async () => {
    // A cache another call made, with 3 minutes left: the list carries its expiry.
    const model = `gemini-test-${Math.random()}`;
    const hash = createHash("sha256").update(JSON.stringify([model, longInstruction, []])).digest("hex").slice(0, 40);
    const expireTime = new Date(Date.now() + 3 * 60_000).toISOString();
    let listed = 0;
    const client = {
      models: {} as GeminiClient["models"],
      caches: {
        list: async () => ({
          async *[Symbol.asyncIterator]() {
            listed++;
            yield { displayName: `donkey-ctx-${hash}`, name: "caches/someone-elses", expireTime };
          },
        }),
        create: async () => ({ name: "caches/new" }),
      } as unknown as GeminiClient["caches"],
    };
    const params = () => ({ model, contents: [], config: { systemInstruction: longInstruction } }) as GenerateContentParameters;

    const first = params();
    await applyContextCacheToRequest(first, client);
    expect(first.config?.cachedContent).toBe("caches/someone-elses");

    // Its memo ends 2 minutes before the cache does, so 90 s later the next call looks it up again.
    const realNow = Date.now;
    Date.now = () => realNow() + 90_000;
    try {
      await applyContextCacheToRequest(params(), client);
    } finally {
      Date.now = realNow;
    }
    expect(listed).toBe(2);
  });

  test("undo puts the head back inline and forgets the cache, for a lapsed-cache retry", async () => {
    const { client, created } = stubClient();
    const params = request({ systemInstruction: longInstruction, tools: toolBlock });
    const undo = await applyContextCacheToRequest(params, client);
    expect(params.config?.cachedContent).toBe("caches/1");
    undo?.();
    expect(params.config?.cachedContent).toBeUndefined();
    expect(params.config?.systemInstruction).toBe(longInstruction);
    expect(params.config?.tools).toEqual(toolBlock);
    expect(created).toHaveLength(1);
  });

  test("recognizes Gemini's expired-cache error", () => {
    expect(
      isLapsedCacheError(new Error('{"error":{"code":400,"message":"Cache content 5124777547640340480 is expired.","status":"INVALID_ARGUMENT"}}')),
    ).toBe(true);
    expect(isLapsedCacheError(new Error("Request contains an invalid argument."))).toBe(false);
  });
});
