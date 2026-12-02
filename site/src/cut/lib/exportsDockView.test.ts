import { expect, test } from "bun:test";
import { exportsDockOpen } from "./exportsDockView";

test("the dock opens while work is in flight and rests closed once it settles", () => {
  // A dock full of finished files sits over the chat composer, so it opens
  // only while something renders or waits, unless the person chose otherwise.
  expect(exportsDockOpen(["done", "done"], null)).toBe(false);
  expect(exportsDockOpen(["done", "rendering"], null)).toBe(true);
  expect(exportsDockOpen(["queued"], null)).toBe(true);
  expect(exportsDockOpen(["done"], "open")).toBe(true);
  expect(exportsDockOpen(["running"], "closed")).toBe(false);
});

test("a failed export keeps the dock open until it is dismissed", () => {
  // A refused export collapsed straight onto a header reading "1 done", so the
  // person never saw that the day's limit had stopped it.
  expect(exportsDockOpen(["done", "error"], null)).toBe(true);
  expect(exportsDockOpen(["error"], "closed")).toBe(false);
});
