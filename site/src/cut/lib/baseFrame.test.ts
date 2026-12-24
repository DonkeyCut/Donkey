import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseFrameAt, baseFramesAt, rawFrameAt, toBaseRendering } from "./baseFrame";
import { registerBlobFile } from "./backend/browser/registry";
import { requestEdgeFrame } from "./media";
import { frameAt as readFrameAt, framesAt, setFrameSinkFactory, type FrameSinkOptions } from "./mediaRead";
import * as raster from "./raster";

// A plain H.264 clip from the starter project's own footage, the kind of file the
// reported decoder failures came from.
const CLIP = join(dirname(fileURLToPath(import.meta.url)), "../../../public/cut-starter/media/recap-01-6a6c904b.mp4");
const url = registerBlobFile("test/base-frames.mp4", new File([readFileSync(CLIP)], "clip.mp4", { type: "video/mp4" }));

const pixels = { getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
const frameAt = (t: number) => ({ canvas: { width: 1, height: 1, getContext: () => pixels }, timestamp: t, duration: 1 / 24 });

/** A decoder whose hardware session dies after `good` frames, the way a
 * machine's decoder says only "Decoding error."; software always decodes. */
function dyingHardware(good: number, error: () => Error, opened: FrameSinkOptions[]) {
  setFrameSinkFactory((_track, _size, opts) => {
    opened.push(opts ?? {});
    return {
      getCanvas: async (t: number) => {
        if (!opts?.software && good === 0) throw error();
        return frameAt(t);
      },
      canvases: async function* () {},
      canvasesAtTimestamps: async function* (times: Iterable<number> | AsyncIterable<number>) {
        let n = 0;
        for await (const t of times) {
          if (!opts?.software && n++ >= good) throw error();
          yield frameAt(t);
        }
      },
    } as never;
  });
}

afterAll(() => setFrameSinkFactory(null));

describe("baseFramesAt", () => {
  test("a decoder failure goes on in software from the frame it failed on", async () => {
    const opened: FrameSinkOptions[] = [];
    dyingHardware(1, () => new DOMException("Decoding error.", "EncodingError"), opened);

    const got: number[] = [];
    for await (const frame of baseFramesAt(url, [0, 1, 2])) got.push(frame!.timestamp);

    expect(got).toEqual([0, 1, 2]);
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
  });

  test("a decoder that refuses to open goes on in software from the first frame", async () => {
    const opened: FrameSinkOptions[] = [];
    // Chrome's decoder failing to initialize on a config isConfigSupported passed.
    dyingHardware(
      0,
      () =>
        new DOMException(
          "Unsupported configuration. Check isConfigSupported() prior to calling configure().",
          "OperationError"
        ),
      opened
    );

    const got: number[] = [];
    for await (const frame of baseFramesAt(url, [0, 1, 2])) got.push(frame!.timestamp);

    expect(got).toEqual([0, 1, 2]);
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
  });

  test("a decoded frame the canvas cannot draw goes on in software", async () => {
    const opened: FrameSinkOptions[] = [];
    // Firefox's readback of a hardware frame: Passed-in video frame is "broken".
    dyingHardware(2, () => new DOMException('Passed-in video frame is "broken"', "InvalidStateError"), opened);

    const got: number[] = [];
    for await (const frame of baseFramesAt(url, [0, 1, 2, 3])) got.push(frame!.timestamp);

    expect(got).toEqual([0, 1, 2, 3]);
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
  });

  test("a failure that is not the decoder's ends the read", async () => {
    const opened: FrameSinkOptions[] = [];
    dyingHardware(0, () => new Error("network gone"), opened);

    const read = async () => {
      const frames = baseFramesAt(url, [0, 1]);
      while (!(await frames.next()).done) {
        // drain
      }
    };

    await expect(read()).rejects.toThrow("network gone");
    expect(opened).toHaveLength(1);
  });
});

describe("the other frame reads", () => {
  const refused = () => new DOMException("Unsupported configuration.", "OperationError");
  const size = { width: 1, height: 1, fit: "fill" as const };

  // A freeze frame, a color read, and a chat tool's still.
  const single: [string, () => Promise<unknown>][] = [
    ["baseFrameAt", () => baseFrameAt(url, 1)],
    ["rawFrameAt", () => rawFrameAt(url, 1, size)],
    ["frameAt", () => readFrameAt(url, 1)],
  ];

  for (const [name, read] of single) {
    test(`${name} reads in software when the decoder will not open`, async () => {
      const opened: FrameSinkOptions[] = [];
      dyingHardware(0, refused, opened);

      expect(await read()).toBeTruthy();
      expect(opened.map((o) => !!o.software)).toEqual([false, true]);
    });

    test(`${name} ends on a failure that is not the decoder's`, async () => {
      const opened: FrameSinkOptions[] = [];
      dyingHardware(0, () => new Error("network gone"), opened);

      await expect(read()).rejects.toThrow("network gone");
      expect(opened).toHaveLength(1);
    });
  }

  test("framesAt goes on in software from the frame it failed on", async () => {
    const opened: FrameSinkOptions[] = [];
    dyingHardware(1, refused, opened);

    const got: number[] = [];
    for await (const frame of framesAt(url, [0, 1, 2])) got.push(frame!.timestamp);

    expect(got).toEqual([0, 1, 2]);
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
  });

  test("a trim edge reads in software when the decoder will not open", async () => {
    const opened: FrameSinkOptions[] = [];
    dyingHardware(0, refused, opened);
    const encode = spyOn(raster, "rasterCanvasToDataUrl").mockResolvedValue("data:image/jpeg;base64,");

    expect(await requestEdgeFrame("clip:head", url, 1)).toBe("data:image/jpeg;base64,");
    expect(opened.map((o) => !!o.software)).toEqual([false, true]);
    encode.mockRestore();
  });
});

test("a frame's own recipe converts it the way its drawn matrix alone does", () => {
  // A raw frame's recipe carries size 0, for the caller to choose the lattice.
  const drawn = { matrix: "bt2020nc", fullRange: false, drawnMatrix: "bt709", drawnFullRange: false } as const;
  const recipe = { ...drawn, profile: "hlg", output: "sdr", size: 0 } as const;
  const px = () => new Uint8ClampedArray([191, 131, 60, 255]);

  const converted = [...toBaseRendering(px(), "hlg", recipe)];

  expect(converted[0]).toBeGreaterThan(0);
  expect(converted).toEqual([...toBaseRendering(px(), "hlg", { ...drawn })]);
});
