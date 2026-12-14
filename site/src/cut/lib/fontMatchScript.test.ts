import { afterAll, beforeAll, expect, test } from "bun:test";
import { Canvas } from "skia-canvas";
import { inkMaskOf, inkOffset, rankFaces } from "./fontMatch";
import { setRasterFactory, type RasterFactory, type RasterSurface } from "./raster";
import { fontStack } from "./types";

// A title in Korean, Japanese or Chinese draws in its script family behind
// its font, so the probes suggest_font measures it with ask for that stack.

let restore: RasterFactory | undefined;
beforeAll(() => {
  restore = setRasterFactory({
    createCanvas: (w, h) => new Canvas(Math.max(1, w), Math.max(1, h)) as unknown as RasterSurface,
    decodeImage: async () => null,
    canvasToBlob: async () => new Blob([]),
    snapshot: async (c) => c as unknown as ImageBitmap,
  });
});
afterAll(() => {
  if (restore) setRasterFactory(restore);
});

test("font probes ask for the stack of the words they set", async () => {
  const asked: (string | undefined)[] = [];
  const spy = (font: string, text?: string) => {
    asked.push(text);
    return fontStack(font, text);
  };

  // One line of ink on a plain ground, for the one line of words.
  const c = new Canvas(600, 160);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, 600, 160);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(40, 50, 400, 60);
  const data = ctx.getImageData(0, 0, 600, 160);

  await rankFaces(inkMaskOf(data.data, 600, 160), "구원하소서", [{ font: "inter", weight: 700 }], spy);
  await inkOffset({ font: "inter", weight: 700 }, 64, 0, "구원하소서", spy);
  expect(asked).toEqual(["구원하소서", "구원하소서"]);
});
