import { expect, test } from "bun:test";

// A project's first paint: the page reads "loaded" while the title's own face
// has not been asked for yet, so the measurement runs on a fallback. The face
// is asked for, and its arrival tells every title to lay itself out again.
test("a title's face that has not loaded yet is fetched, and its arrival re-lays the title", async () => {
  const done: (() => void)[] = [];
  const asked: string[] = [];
  let have = false;
  (globalThis as { document?: unknown }).document = {
    fonts: {
      status: "loaded",
      check: () => have,
      load: async (font: string) => {
        asked.push(font);
        return [];
      },
      addEventListener: (_: string, f: () => void) => done.push(f),
    },
  };
  const fit = await import("./textFit");
  let relaid = 0;
  const stop = fit.subscribeFaceLoads(() => (relaid += 1));
  fit.measureLine("WINTER", "400 270px Anton", 270);
  fit.measureLine("WINTER", "400 270px Anton", 270);
  expect(asked).toEqual(["400 270px Anton"]);
  const before = fit.faceLoadCount();
  have = true;
  for (const f of done) f();
  expect(relaid).toBe(1);
  expect(fit.faceLoadCount()).toBe(before + 1);
  stop();
  delete (globalThis as { document?: unknown }).document;
});
