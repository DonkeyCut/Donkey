import { beforeAll, expect, test } from "bun:test";
import { fontStack } from "../types";
import { installHeadlessFonts } from "./nodeFonts";
import { installSkiaRaster } from "./skiaRaster";

// A headless render draws a CJK title in the bundled family of its script,
// whatever font the title is set in, so an export on a machine with no CJK
// fonts of its own still shows the characters.

let Canvas: typeof import("skia-canvas").Canvas;

beforeAll(async () => {
  expect(await installSkiaRaster()).toBe(true);
  expect(await installHeadlessFonts()).toBeGreaterThan(0);
  ({ Canvas } = await import("skia-canvas"));
});

/** How wide `text` measures in `css` on a skia canvas. */
function widthOf(css: string, text: string): number {
  const ctx = new Canvas(10, 10).getContext("2d");
  ctx.font = css;
  return ctx.measureText(text).width;
}

const TITLES: [font: string, text: string, family: string][] = [
  ["inter", "구원하소서", "Noto Sans KR"],
  ["cinzel", "今日は晴れ", "Noto Sans JP"],
  ["libre-baskerville", "我们走吧", "Noto Sans SC"],
];

for (const [font, text, family] of TITLES) {
  test(`a ${font} title in ${text} draws in ${family}`, () => {
    const stack = fontStack(font, text);
    expect(stack.endsWith(`"${family}"`)).toBe(true);
    expect(widthOf(`700 80px ${stack}`, text)).toBeCloseTo(widthOf(`700 80px "${family}"`, text), 1);
  });
}

test("a script font names its family once", () => {
  expect(fontStack("noto-sans-kr", "안녕")).toBe('"Noto Sans KR"');
});
