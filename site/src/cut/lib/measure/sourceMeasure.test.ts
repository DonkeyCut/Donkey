import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerBlobFile } from "../backend/browser/registry";
import { setFrameSinkFactory, type FrameSinkOptions } from "../mediaRead";
import { sampleColors, scanCuts } from "./sourceMeasure";

const CLIP = join(dirname(fileURLToPath(import.meta.url)), "../../../../public/cut-starter/media/recap-01-6a6c904b.mp4");
const url = registerBlobFile("test/source-measure.mp4", new File([readFileSync(CLIP)], "clip.mp4", { type: "video/mp4" }));

const FPS = 10;
const context = {
  getImageData: (_x: number, _y: number, width: number, height: number) => ({
    data: new Uint8ClampedArray(width * height * 4).fill(128),
    width,
    height,
  }),
};
const frameAt = (t: number) => ({ canvas: { width: 64, height: 64, getContext: () => context }, timestamp: t, duration: 1 / FPS });

/** A hardware decoder that dies with `error` after `good` frames of a pass;
 * software reads them all. */
function dyingHardware(good: number, error: () => Error, opened: FrameSinkOptions[]) {
  setFrameSinkFactory((_track, _size, opts) => {
    opened.push(opts ?? {});
    let read = 0;
    const next = (t: number) => {
      if (!opts?.software && read++ >= good) throw error();
      return frameAt(t);
    };
    return {
      getCanvas: async (t: number) => next(t),
      // From the frame showing at `from`, as mediabunny's sink starts a span.
      canvases: async function* (from = 0, to = 0) {
        for (let f = Math.floor(from * FPS + 1e-6); f / FPS < to; f++) yield next(f / FPS);
      },
      canvasesAtTimestamps: async function* (times: Iterable<number> | AsyncIterable<number>) {
        for await (const t of times) yield next(t);
      },
    } as never;
  });
}

const dead = () => new DOMException("Decoding error.", "EncodingError");
const scan = { from: 0, to: 1, maxCuts: 10, maxChanges: 10, budgetMs: 10_000 };

afterAll(() => setFrameSinkFactory(null));

for (const good of [0, 4]) {
  test(`a cut scan whose decoder dies after ${good} frames reads each frame once`, async () => {
    const opened: FrameSinkOptions[] = [];
    dyingHardware(good, dead, opened);

    const { frames, cuts } = await scanCuts(url, scan);

    expect(frames).toBe(10);
    expect(cuts).toEqual([]);
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
  });
}

test("a cut scan ends on a failure that is not the decoder's", async () => {
  const opened: FrameSinkOptions[] = [];
  dyingHardware(4, () => new Error("network gone"), opened);

  await expect(scanCuts(url, scan)).rejects.toThrow("network gone");
  expect(opened).toHaveLength(1);
});

test("a color sample goes on in software when the decoder dies", async () => {
  const opened: FrameSinkOptions[] = [];
  dyingHardware(1, dead, opened);

  const box = { x: 0.5, y: 0.5, w: 0.5, h: 0.5 };
  const colors = await sampleColors(url, "video", [{ t: 0, box }, { t: 1, box }], 0);

  expect(colors).toHaveLength(2);
  expect(opened.map((o) => !!o.software)).toEqual([false, true]);
});
