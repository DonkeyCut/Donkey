import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { stubModule } from "@/lib/testing/stubModule";

// A cloud read whose connection drops partway through the body: the store asks
// again for what is missing, so a render minutes in keeps going.

// A browser with a store that hands out no directory: every read is the network's.
await stubModule<typeof import("./backend/browser/opfs")>("./backend/browser/opfs", import.meta.url, {
  supportsBrowserStore: () => true,
  chunksDir: async () => null as never,
});

const { CHUNK_SIZE, chunkSourceOptions, withRenderReads } = await import("./chunkCache");

const SIZE = 4 * CHUNK_SIZE + 1000;
const PIECE = 512 * 1024;

const pattern = (from: number, to: number) => {
  const out = new Uint8Array(to - from);
  for (let i = 0; i < out.length; i++) {
    out[i] = (from + i) % 251;
  }
  return out;
};

/** Byte counts after which each coming body drops, in order; a body past the
 * end of the list arrives whole. */
let cuts: number[] = [];
/** Every range asked for, as `[start, end]`. */
let asked: [number, number][] = [];
const realFetch = globalThis.fetch;

/** The media origin: a 206 per range, its body dropped where `cuts` says. */
const origin = async (_url: unknown, init?: RequestInit): Promise<Response> => {
  init?.signal?.throwIfAborted();
  const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range")!)!;
  const start = Number(from);
  const end = Math.min(Number(to), SIZE - 1);
  asked.push([start, end]);

  const cut = cuts.shift() ?? Infinity;
  let at = start;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at - start >= cut) {
        return controller.error(new TypeError("network error"));
      }
      const next = Math.min(at + PIECE, start + cut, end + 1);
      controller.enqueue(pattern(at, next));
      at = next;
      if (at > end) {
        controller.close();
      }
    },
  });
  return new Response(body, { status: 206, headers: { "content-range": `bytes ${start}-${end}/${SIZE}` } });
};

// Each test reads an object of its own, since the module holds what it read.
let objects = 0;
const openSource = () => chunkSourceOptions(`https://media.donkeycut.com/cut/u1/library/${objects++}.mp4?e=1&s=x`)!;

beforeEach(() => {
  cuts = [];
  asked = [];
  globalThis.fetch = origin as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a body dropped mid-run resumes at the first chunk still missing", async () => {
  const source = openSource();
  await source.getSize();
  asked = [];
  // The first chunk of the run lands whole, the second halfway.
  cuts = [1.5 * CHUNK_SIZE];

  const bytes = await source.read(CHUNK_SIZE, SIZE);

  expect(Buffer.compare(bytes, pattern(CHUNK_SIZE, SIZE))).toBe(0);
  expect(asked).toEqual([
    [CHUNK_SIZE, SIZE - 1],
    [2 * CHUNK_SIZE, SIZE - 1],
  ]);
  source.dispose();
});

test("a file whose first read drops still opens", async () => {
  const source = openSource();
  cuts = [1000];

  expect(await source.getSize()).toBe(SIZE);
  expect(Buffer.compare(await source.read(0, 5000), pattern(0, 5000))).toBe(0);
  source.dispose();
});

test("a connection that keeps dropping fails the read with its own error", async () => {
  const source = openSource();
  await source.getSize();
  asked = [];
  cuts = [1000, 1000, 1000, 1000];

  const err = await source.read(CHUNK_SIZE, 2 * CHUNK_SIZE).catch((e) => e);

  expect(String(err)).toBe("TypeError: network error");
  expect(asked.length).toBe(3);
  source.dispose();
});

test("a reader let go while its read waits to resume asks for nothing more", async () => {
  const source = openSource();
  await source.getSize();
  asked = [];
  cuts = [1000];

  const read = source.read(CHUNK_SIZE, 2 * CHUNK_SIZE).catch((e) => e);
  await new Promise((r) => setTimeout(r, 50));
  source.dispose();

  expect((await read).name).toBe("AbortError");
  expect(asked.length).toBe(1);
});

/** An outage: the next `count` requests get no answer at all. */
const dropNext = (count: number) => {
  let left = count;
  const tries = { count: 0 };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    tries.count++;
    if (left-- > 0) {
      throw new TypeError("Failed to fetch");
    }
    return origin(url, init);
  }) as typeof fetch;
  return tries;
};

/** Run every pause at once and keep how long each would have been. */
const skipPauses = () => {
  const pauses: number[] = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms: number) => {
    pauses.push(ms);
    queueMicrotask(run);
    return 0;
  }) as unknown as typeof setTimeout);
  return { pauses, restore: () => timers.mockRestore() };
};

test("a render's read rides out an outage that fails the preview's", async () => {
  const timers = skipPauses();
  const source = openSource();
  await source.getSize();
  const read = () => source.read(CHUNK_SIZE, 2 * CHUNK_SIZE);

  // The preview hears of the outage early and recovers on its own.
  const preview = dropNext(4);
  expect(String(await read().catch((e) => e))).toBe("TypeError: Failed to fetch");
  expect(preview.count).toBe(3);

  timers.pauses.length = 0;
  const render = dropNext(4);
  const bytes = await withRenderReads(read);
  expect(Buffer.compare(bytes, pattern(CHUNK_SIZE, 2 * CHUNK_SIZE))).toBe(0);
  expect(render.count).toBe(5);
  expect(timers.pauses).toEqual([400, 1200, 3600, 10_800]);

  // The render is over, failed or not, and reads fail early again.
  await withRenderReads(() => Promise.reject(new Error("stopped"))).catch(() => {});
  const after = dropNext(4);
  await source.read(3 * CHUNK_SIZE, 4 * CHUNK_SIZE).catch(() => {});
  expect(after.count).toBe(3);

  source.dispose();
  timers.restore();
});
