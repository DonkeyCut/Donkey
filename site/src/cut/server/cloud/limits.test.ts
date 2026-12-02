import { describe, expect, test } from "bun:test";

import { SETTINGS } from "@/lib/config/registry";

import { cutLimitsForTier as limitsForTier, dailyRenderWhere, FREE_STORAGE_BYTES } from "./limits";

const cutLimitsForTier = (tier: { superUser: boolean; plan: string | null }) =>
  limitsForTier(tier, SETTINGS.planTerms.default);

const GB = 1024 ** 3;

describe("cutLimitsForTier", () => {
  test("each plan holds its own storage", () => {
    expect(cutLimitsForTier({ superUser: false, plan: null }).storageBytes).toBe(FREE_STORAGE_BYTES);
    expect(cutLimitsForTier({ superUser: false, plan: "plus" }).storageBytes).toBe(10 * GB);
    expect(cutLimitsForTier({ superUser: false, plan: "pro" }).storageBytes).toBe(100 * GB);
    expect(cutLimitsForTier({ superUser: false, plan: "max" }).storageBytes).toBe(500 * GB);
  });

  test("Plus keeps the free render cap; Max raises Pro's", () => {
    const free = cutLimitsForTier({ superUser: false, plan: null });
    expect(cutLimitsForTier({ superUser: false, plan: "plus" }).renderJobsPerDay).toBe(free.renderJobsPerDay);
    expect(cutLimitsForTier({ superUser: false, plan: "max" }).renderJobsPerDay).toBeGreaterThan(
      cutLimitsForTier({ superUser: false, plan: "pro" }).renderJobsPerDay ?? 0,
    );
  });

  test("an unknown plan key reads as Pro", () => {
    expect(cutLimitsForTier({ superUser: false, plan: "legacy" })).toEqual(
      cutLimitsForTier({ superUser: false, plan: "pro" }),
    );
  });

  test("a plan's storage and render cap follow its terms", () => {
    const terms = { ...SETTINGS.planTerms.default, plus: { ...SETTINGS.planTerms.default.plus, storageGb: 25, rendersPerDay: 40 } };
    expect(limitsForTier({ superUser: false, plan: "plus" }, terms)).toMatchObject({ storageBytes: 25 * GB, renderJobsPerDay: 40 });
  });

  test("super users are unlimited", () => {
    expect(cutLimitsForTier({ superUser: true, plan: null }).storageBytes).toBeNull();
  });
});

describe("dailyRenderWhere", () => {
  // ChatGPT's image links failed to import seven times for one free user and
  // the failures used up the day's exports; a job that failed costs nothing.
  // A job stopped at the runtime limit held a worker the whole time, so it
  // counts: otherwise a free account could queue timeouts all day.
  test("counts the last day's asked-for renders that did not fail or ran too long", () => {
    const now = Date.parse("2026-12-01T05:17:27Z");
    expect(dailyRenderWhere("u1", now)).toEqual({
      userId: "u1",
      kind: { in: ["export", "import_url", "convert"] },
      createdAt: { gte: new Date("2026-11-30T05:17:27Z") },
      OR: [{ error: null }, { result: { path: ["errorCode"], equals: "job_timed_out" } }],
    });
  });
});
