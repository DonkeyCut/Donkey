import { expect, test } from "bun:test";
import type { TextOverlay } from "./types";

// A cycling title settled on a project's first paint was measured in the
// fallback face. Once the page finishes loading faces, the title settles again
// in the real one.
test("a cycling title settled before its face loaded settles again once it arrives", async () => {
  const done: (() => void)[] = [];
  (globalThis as { document?: unknown }).document = {
    fonts: {
      status: "loaded",
      check: () => false,
      load: async () => [],
      addEventListener: (_: string, f: () => void) => done.push(f),
    },
  };
  const fit = await import("./textFit");
  const title = {
    id: "t",
    kind: "text",
    text: "WINTER",
    start: 0,
    end: 2,
    x: 0.5,
    y: 0.5,
    size: 60,
    font: "montserrat",
    weight: 700,
    color: "#ffffff",
    shadow: false,
    plate: false,
    anim: { fonts: { faces: [{ font: "anton" }], at: 0, seconds: 2, rate: 10 } },
  } as TextOverlay;
  const early = fit.cycleFaceAt(title, 0.01, 1080);
  expect(fit.cycleFaceAt(title, 0.01, 1080)).toBe(early);
  for (const f of done) f();
  expect(fit.cycleFaceAt(title, 0.01, 1080)).not.toBe(early);
  delete (globalThis as { document?: unknown }).document;
});
