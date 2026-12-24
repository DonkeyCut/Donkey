import { expect, test } from "bun:test";
import {
  hardwareLanded,
  hardwareLost,
  HARDWARE_ONLY_MS,
  LOSS_WINDOW_MS,
  readsInSoftware,
  SOFTWARE_SPELL_MAX_MS,
  SOFTWARE_SPELL_MS,
} from "./decoderLoss";

test("one loss is tried again on hardware", () => {
  hardwareLost("one", "software", 1_000);
  expect(readsInSoftware("one", 1_001)).toBe(false);
});

test("losses far apart are each a passing one", () => {
  hardwareLost("apart", "software", 1_000);
  hardwareLost("apart", "software", 1_000 + LOSS_WINDOW_MS);
  expect(readsInSoftware("apart", 1_001 + LOSS_WINDOW_MS)).toBe(false);
});

test("a second loss close behind moves the file to software for a spell", () => {
  hardwareLost("two", "software", 1_000);
  hardwareLost("two", "software", 1_100);
  expect(readsInSoftware("two", 1_100)).toBe(true);
  expect(readsInSoftware("two", 1_099 + SOFTWARE_SPELL_MS)).toBe(true);
  expect(readsInSoftware("two", 1_100 + SOFTWARE_SPELL_MS)).toBe(false);
  expect(readsInSoftware("another file", 1_100)).toBe(false);
});

test("the decoders of one crash count as one", () => {
  // A GPU process going down takes every open walk with it at once.
  for (let i = 0; i < 12; i++) hardwareLost("crash", "software", 1_000 + i);
  expect(readsInSoftware("crash", 1_001 + SOFTWARE_SPELL_MS)).toBe(false);
});

test("a stream hardware never plays is asked about less and less", () => {
  let now = 1_000;
  hardwareLost("never", "software", now);
  let spell = SOFTWARE_SPELL_MS;
  for (let i = 0; i < 8; i++) {
    hardwareLost("never", "software", now);
    expect(readsInSoftware("never", now + spell - 1)).toBe(true);
    expect(readsInSoftware("never", now + spell)).toBe(false);
    now += spell;
    spell = Math.min(spell * 2, SOFTWARE_SPELL_MAX_MS);
  }
  expect(spell).toBe(SOFTWARE_SPELL_MAX_MS);
});

test("a frame landed after the spell clears the record", () => {
  hardwareLost("back", "software", 1_000);
  hardwareLost("back", "software", 1_100);
  const later = 1_100 + SOFTWARE_SPELL_MS;
  // A walk left over from before the spell says nothing about it.
  hardwareLanded("back", 2_000);
  expect(readsInSoftware("back", 2_000)).toBe(true);

  hardwareLanded("back", later);
  hardwareLost("back", "software", later + 1);
  expect(readsInSoftware("back", later + 2)).toBe(false);
});

test("a file only hardware reads stays on it, and is refused once it keeps failing", () => {
  let now = 1_000;
  for (; now < 1_000 + HARDWARE_ONLY_MS; now += 1_000) {
    expect(hardwareLost("hevc", "none", now)).toBe("retry");
    expect(readsInSoftware("hevc", now)).toBe(false);
  }
  expect(hardwareLost("hevc", "none", now)).toBe("refused");
  expect(readsInSoftware("hevc", now)).toBe(false);
});

test("a frame landed, or a quiet stretch, starts a hardware-only file's count over", () => {
  hardwareLost("hevc-lands", "none", 1_000);
  hardwareLost("hevc-lands", "none", 9_000);
  hardwareLanded("hevc-lands", 9_500);
  expect(hardwareLost("hevc-lands", "none", 12_000)).toBe("retry");

  hardwareLost("hevc-quiet", "none", 1_000);
  expect(hardwareLost("hevc-quiet", "none", 1_000 + LOSS_WINDOW_MS)).toBe("retry");
});
