import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { CustomVideoEncoder, registerEncoder } from "mediabunny";
import { stubModule } from "@/lib/testing/stubModule";
import type { ExportDoc } from "./renderSnapshot";
import type { AudioClip, MediaAsset } from "./types";

// A connection that drops while the tab renders a cloud project: the render
// waits for it to come back, since giving up throws away everything drawn.

// A browser with a store that hands out no directory: every read is the network's.
await stubModule<typeof import("./backend/browser/opfs")>("./backend/browser/opfs", import.meta.url, {
  supportsBrowserStore: () => true,
  chunksDir: async () => null as never,
});

const { EXPORT_PRESETS, presetSettings } = await import("./exportClient");
const { ClipReader, renderProjectToMp4, renderStemsArchive } = await import("./exportRender");
const { planStems } = await import("./stems");

/** An encoder the support check accepts; no render here gets as far as it. */
class AnyEncoder extends CustomVideoEncoder {
  static override supports(): boolean {
    return true;
  }
  init(): void {}
  encode(): void {}
  flush(): void {}
  close(): void {}
}

const scratchDir = {
  getDirectoryHandle: async () => scratchDir,
  removeEntry: async () => {},
  getFileHandle: async () => ({ createWritable: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }) }),
  async *[Symbol.asyncIterator]() {},
};

const realFetch = globalThis.fetch;
let tries = 0;
let timers: { mockRestore: () => void };

beforeAll(() => {
  registerEncoder(AnyEncoder);
  Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => scratchDir } });
  (globalThis as Record<string, unknown>).OfflineAudioContext ??= class {};
});

beforeEach(() => {
  tries = 0;
  // Every pause runs at once.
  timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
    queueMicrotask(run);
    return 0;
  }) as unknown as typeof setTimeout);
});

afterEach(() => {
  timers.mockRestore();
  globalThis.fetch = realFetch;
});

/** A cut with one sound, stored in the cloud under a name of its own. */
const soundCut = (name: string): ExportDoc => ({
  aspect: "16:9",
  assets: [{ id: "a", fileName: name, name, type: "audio", duration: 1, url: `https://media.donkeycut.com/cut/u1/library/${name}?e=1&s=x` } as MediaAsset],
  clips: [],
  audioClips: [{ id: "s", assetId: "a", track: 0, start: 0, in: 0, out: 1, volume: 1 } as AudioClip],
  overlays: [],
  subtitles: { cues: [], showOnVideo: false, showOnTimeline: false },
});
const settings = { ...presetSettings(EXPORT_PRESETS.find((p) => p.id === "tiktok")!, "16:9"), width: 320, height: 180 };
const resolve = (a: MediaAsset) => a.url;

/** Fewer tries than this is the preview's patience, over in two seconds. */
const RENDER_TRIES = 5;

const offline = () => {
  globalThis.fetch = (async () => {
    tries++;
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
};

test("an export's media read waits out the longer outage", async () => {
  offline();
  await expect(renderProjectToMp4(soundCut("video.wav"), settings, { resolve })).rejects.toThrow("Failed to fetch");
  expect(tries).toBe(RENDER_TRIES);
});

test("a stems render's media read waits out the longer outage", async () => {
  offline();
  const doc = soundCut("stems.wav");
  await expect(renderStemsArchive(doc, settings, planStems(doc), { resolve })).rejects.toThrow("Failed to fetch");
  expect(tries).toBe(RENDER_TRIES);
});

test("a still whose fetch drops is asked for again", async () => {
  const scope = globalThis as Record<string, unknown>;
  const real = scope.createImageBitmap;
  scope.createImageBitmap = async () => ({ width: 8, height: 4, close() {} });
  globalThis.fetch = (async () => {
    if (++tries < 3) {
      throw new TypeError("Failed to fetch");
    }
    return new Response("png");
  }) as unknown as typeof fetch;

  const still = { id: "i", fileName: "i.png", name: "I", type: "image", duration: 0, url: "https://media.donkeycut.com/cut/u1/library/i.png" } as MediaAsset;
  const reader = new ClipReader(still, () => still.url);
  expect(await reader.frameAt(0)).toMatchObject({ kind: "ready", width: 8, height: 4 });
  expect(tries).toBe(3);

  reader.dispose();
  scope.createImageBitmap = real;
});
