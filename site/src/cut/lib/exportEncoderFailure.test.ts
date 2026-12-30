import { beforeAll, beforeEach, expect, test } from "bun:test";
import { CustomVideoEncoder, EncodedPacket, registerEncoder, type VideoCodec, type VideoSample } from "mediabunny";
import { claimAudioEncoder } from "@/lib/testing/claimAudioEncoder";
import { EXPORT_PRESETS, presetSettings } from "./exportClient";
import { canRenderInBrowser, renderProjectToMp4 } from "./exportRender";
import { installSkiaRaster } from "./headless/skiaRaster";
import { setRasterFactory } from "./raster";
import type { ExportDoc } from "./renderSnapshot";
import type { AudioClip, MediaAsset, Overlay } from "./types";

// A machine's hardware encoder that passes the support check and then gives
// out mid-render, saying only "Encoding error.": the tab renders the file
// again on the software encoder. A graphics process that dies takes the
// canvases with it, so the file is drawn again. An encoder whose top frame
// rate is below the export's never opens, and the support check says so up
// front. An AAC encoder the browser claims and then refuses to open is found
// by opening it.

const FPS = 30;
const SECONDS = 1;
const GOOD_FRAMES = 5;

/** A Baseline avcC with one SPS and one PPS, enough for the muxer. */
const AVCC = new Uint8Array([1, 0x42, 0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x1e, 1, 0, 2, 0x68, 0xce]);

/** What this test's machine does: which failure its encoder dies with and in
 * which of them, whether it has a software one, and the fastest rate its
 * encoders take. */
const machine = { failure: null as Error | null, failsIn: "hardware" as "hardware" | "both", software: true, maxFps: Infinity };
/** How many passes the graphics process dies in, counted from the first, and
 * what the encoder says when it does: Chrome's encoder either fails to read
 * the frame back or carries on over a blank canvas. */
const graphics = { deaths: 0, failure: null as Error | null };
/** What each live canvas runs when the graphics process dies. */
let onContextLost: (() => void)[] = [];
/** The acceleration each encoder was opened with, in order. */
let opened: string[] = [];

class MachineEncoder extends CustomVideoEncoder {
  private frames = 0;

  static override supports(codec: VideoCodec, config: VideoEncoderConfig): boolean {
    // Like Chrome, a config that names no frame rate is never refused for one.
    return (
      codec === "avc" &&
      (config.framerate ?? 0) <= machine.maxFps &&
      (machine.software || config.hardwareAcceleration !== "prefer-software")
    );
  }

  init(): void {
    opened.push(this.config.hardwareAcceleration ?? "no-preference");
  }

  encode(sample: VideoSample): void {
    if (this.frames === GOOD_FRAMES && graphics.deaths > 0) {
      graphics.deaths--;
      this.frames++;
      onContextLost.splice(0).forEach((lose) => lose());
      if (graphics.failure) {
        throw graphics.failure;
      }
      return;
    }

    const software = this.config.hardwareAcceleration === "prefer-software";
    if ((!software || machine.failsIn === "both") && machine.failure && this.frames >= GOOD_FRAMES) {
      throw machine.failure;
    }

    const type = this.frames++ === 0 ? "key" : "delta";
    const { width, height, codec } = this.config;
    this.onPacket(
      new EncodedPacket(new Uint8Array([0, 0, 0, 1, type === "key" ? 0x65 : 0x41]), type, sample.timestamp, sample.duration),
      { decoderConfig: { codec, codedWidth: width, codedHeight: height, description: AVCC } }
    );
  }

  flush(): void {}
  close(): void {}
}

/** Scratch storage in memory: the names it holds right now. */
const scratch = new Set<string>();
const scratchDir = {
  getDirectoryHandle: async () => scratchDir,
  removeEntry: async (name: string) => void scratch.delete(name),
  getFileHandle: async (name: string) => {
    scratch.add(name);
    let size = 0;
    return {
      createWritable: async () =>
        new WritableStream({
          write: (chunk: { data: Uint8Array; position: number }) => {
            size = Math.max(size, chunk.position + chunk.data.byteLength);
          },
        }),
      getFile: async () => new File([new Uint8Array(size)], name),
    };
  },
  async *[Symbol.asyncIterator]() {},
};

const title = { id: "t", kind: "text", text: "HELLO", start: 0, end: SECONDS, x: 0.5, y: 0.5, shadow: false } as Overlay;
const doc: ExportDoc = {
  aspect: "16:9",
  assets: [],
  clips: [],
  audioClips: [],
  overlays: [title],
  subtitles: { cues: [], showOnVideo: false, showOnTimeline: false },
};
const settings = {
  ...presetSettings(EXPORT_PRESETS.find((p) => p.id === "tiktok")!, "16:9"),
  width: 320,
  height: 180,
  fps: FPS,
};

const render = (size: { width: number; height: number } = settings) => {
  let frames = 0;
  return renderProjectToMp4(doc, { ...settings, ...size }, { resolve: (a) => a.url, onTiming: (t) => (frames = t.frames) })
    .then(({ file }) => ({ file, frames }));
};

beforeAll(async () => {
  expect(await installSkiaRaster()).toBe(true);
  // Skia has no graphics process to lose, so its canvases learn the event here.
  const skia = setRasterFactory({} as Parameters<typeof setRasterFactory>[0]);
  setRasterFactory({
    ...skia,
    createCanvas: (w, h) =>
      Object.assign(skia.createCanvas(w, h), {
        addEventListener: (type: string, listener: () => void) => {
          if (type === "contextlost") {
            onContextLost.push(listener);
          }
        },
      }),
  });
  Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => scratchDir } });
  // The cut is silent, so the mix opens a context and renders nothing in it.
  (globalThis as Record<string, unknown>).OfflineAudioContext ??= class {};
  // The renderability probe asks for scratch files the page can write.
  (globalThis as Record<string, unknown>).FileSystemFileHandle ??= class {
    createWritable() {}
  };
  registerEncoder(MachineEncoder);
});

beforeEach(() => {
  machine.failure = null;
  machine.failsIn = "hardware";
  machine.software = true;
  machine.maxFps = Infinity;
  graphics.deaths = 0;
  graphics.failure = null;
  onContextLost = [];
  opened = [];
  scratch.clear();
});

test("a hardware encoder that gives out hands the render to the software one", async () => {
  machine.failure = new DOMException("Encoding error.", "OperationError");

  const { file, frames } = await render();

  expect(opened).toEqual(["no-preference", "prefer-software"]);
  expect(frames).toBe(FPS * SECONDS);
  expect(file.size).toBeGreaterThan(0);
  // The abandoned half file is gone; only the finished one is left.
  expect([...scratch]).toEqual([file.name]);
});

test("an encoder that holds renders once", async () => {
  await render();

  expect(opened).toEqual(["no-preference"]);
});

test("a browser with no software encoder reports the hardware's failure", async () => {
  machine.failure = new DOMException("Encoding error.", "OperationError");
  machine.software = false;

  // mediabunny keeps its support answers, so this asks about a size of its own.
  await expect(render({ width: 640, height: 360 })).rejects.toMatchObject({ cause: machine.failure });
  expect(opened).toEqual(["no-preference"]);
  expect(scratch.size).toBe(0);
});

test("a software encode that loses the graphics process draws the file again", async () => {
  // The first pass dies on the hardware encoder and the second reading a
  // frame back, both of which Chrome words the same way.
  graphics.deaths = 2;
  graphics.failure = new DOMException("Encoding error.", "OperationError");

  const { file, frames } = await render();

  expect(opened).toEqual(["no-preference", "prefer-software", "prefer-software"]);
  expect(frames).toBe(FPS * SECONDS);
  expect([...scratch]).toEqual([file.name]);
});

test("a pass whose canvas went blank under a working encoder is drawn again", async () => {
  graphics.deaths = 1;

  const { file, frames } = await render();

  expect(opened).toEqual(["no-preference", "prefer-software"]);
  expect(frames).toBe(FPS * SECONDS);
  expect([...scratch]).toEqual([file.name]);
});

test("a lost graphics process starts the hardware encoder again where there is no software one", async () => {
  graphics.deaths = 1;
  machine.software = false;

  const { frames } = await render({ width: 560, height: 316 });

  expect(opened).toEqual(["no-preference", "no-preference"]);
  expect(frames).toBe(FPS * SECONDS);
});

test("a graphics process that keeps dying ends the render", async () => {
  graphics.deaths = Infinity;
  graphics.failure = new DOMException("Encoding error.", "OperationError");

  await expect(render()).rejects.toMatchObject({ name: "GraphicsLostError" });
  expect(opened).toEqual(["no-preference", "prefer-software", "prefer-software"]);
  expect(scratch.size).toBe(0);
});

test("a software encoder that fails with the graphics up ends the render", async () => {
  machine.failure = new DOMException("Encoding error.", "OperationError");
  machine.failsIn = "both";

  await expect(render()).rejects.toMatchObject({ name: "EncoderFailedError", cause: machine.failure });
  expect(opened).toEqual(["no-preference", "prefer-software"]);
});

test("a failure that is not the encoder's ends the render", async () => {
  machine.failure = new DOMException("The disk is full.", "QuotaExceededError");

  await expect(render()).rejects.toBe(machine.failure);
  expect(opened).toEqual(["no-preference"]);
});

test("an export faster than the encoder's top rate is refused before it renders", async () => {
  machine.maxFps = FPS;
  // A size of its own, for the same reason as above.
  const size = { width: 480, height: 270 };
  const fast = { ...settings, ...size, fps: FPS * 2 };

  expect(await canRenderInBrowser(doc, { ...settings, ...size }, "sdr")).toBe(true);
  expect(await canRenderInBrowser(doc, fast, "sdr")).toBe(false);
  await expect(renderProjectToMp4(doc, fast, { resolve: (a) => a.url })).rejects.toMatchObject({
    code: "browser_codec_unsupported",
  });
  expect(opened).toEqual([]);
});

/** The same cut with a sound on it, so its file needs an AAC track. */
const soundDoc: ExportDoc = {
  ...doc,
  assets: [{ id: "a", fileName: "a.wav", name: "A", type: "audio", duration: SECONDS, url: "" } as MediaAsset],
  audioClips: [{ id: "s", assetId: "a", track: 0, start: 0, in: 0, out: SECONDS, volume: 1 } as AudioClip],
};

test("an AAC encoder the browser claims and refuses to open sends the export on before it renders", async () => {
  claimAudioEncoder(new DOMException("Unsupported codec type.", "NotSupportedError"));

  expect(await canRenderInBrowser(soundDoc, settings, "sdr")).toBe(false);
  // The picture alone still renders here, and so does uncompressed sound.
  expect(await canRenderInBrowser(doc, settings, "sdr")).toBe(true);
  expect(await canRenderInBrowser(soundDoc, { ...settings, container: "mov", audioCodec: "pcm" }, "sdr")).toBe(true);
});

test("an AAC encoder that opens keeps the export in the tab", async () => {
  claimAudioEncoder(null);

  expect(await canRenderInBrowser(soundDoc, settings, "sdr")).toBe(true);
});
