import { isPaidPlan, type PaidPlan, type PlanTermsTable } from "@/lib/billing/plans";
import { getActiveSubscription } from "@/lib/billing/pro-subscription";
import { getGlobalSetting } from "@/lib/config/effective";
import { isDonkeySuperUser } from "@/lib/super-user";
import { prisma } from "@/lib/prisma";
import { EDITOR_BATCH, WORKER_BATCH } from "./batchKinds";
import { JOB_TIMED_OUT } from "../../worker/jobLimits";

// Cut web mode's cost ceilings by account tier. Storage bounds R2; the daily
// render cap bounds worker CPU (exports + URL imports — hover previews are
// cheap and ride along uncounted). null = unlimited.
export type CutLimits = {
  storageBytes: number | null;
  renderJobsPerDay: number | null;
  /** Renders the user asked for that may be queued or running at once: the
   * worker pool is shared, so one account queueing by the dozen would hold
   * every other account's export behind it. */
  liveJobs: number | null;
  /** Chat turns in flight across the account's projects. */
  liveTurns: number | null;
};

/** The kinds the daily cap counts: renders the user asked for. Hover proxies,
 * share cards, ladders and chat turns are bounded by the live cap instead. */
export const COUNTED_JOB_KINDS = ["export", "import_url", "convert"];

export const FREE_STORAGE_BYTES = 250 * 1024 ** 2;

/** Headroom an export may render into past the storage quota. A finished
 * export counts against storage like any other object, so a full account would
 * otherwise be unable to get its work out — the one thing it needs in order to
 * clear space. The margin keeps that door open without making exports free:
 * past it, and under the daily render cap either way, an export waits for space
 * or for Pro. */
export const EXPORT_QUOTA_MARGIN = 1.2;

/** The bytes an account may hold at most — the wall every stored artifact is
 * weighed against at the moment it is charged. Null when the account is
 * unquotaed. `margin` widens it the same way `quotaCheck` does. */
export function storageCeiling(limits: CutLimits, margin = 1): number | null {
  return limits.storageBytes === null ? null : Math.floor(limits.storageBytes * margin);
}

/** The headroom a kind is charged against: an export renders into the margin
 * because it takes work out of the account; everything else meets the quota. */
export function quotaMarginFor(kind: string): number {
  return kind === "export" ? EXPORT_QUOTA_MARGIN : 1;
}

const FREE: CutLimits = {
  storageBytes: FREE_STORAGE_BYTES,
  renderJobsPerDay: 10,
  liveJobs: 8,
  liveTurns: 4,
};
const GB = 1024 ** 3;

// Each plan's storage and render cap come from its terms (the planTerms
// setting); the live caps are engineering bounds.
const PLAN_CAPS: Record<PaidPlan, Pick<CutLimits, "liveJobs" | "liveTurns">> = {
  // Plus buys credits and storage; its other caps are the free ones.
  plus: { liveJobs: FREE.liveJobs, liveTurns: FREE.liveTurns },
  pro: { liveJobs: 32, liveTurns: 8 },
  max: { liveJobs: 48, liveTurns: 12 },
};

function planLimits(plan: PaidPlan, terms: PlanTermsTable): CutLimits {
  return {
    ...PLAN_CAPS[plan],
    storageBytes: terms[plan].storageGb * GB,
    renderJobsPerDay: terms[plan].rendersPerDay,
  };
}

const UNLIMITED: CutLimits = {
  storageBytes: null,
  renderJobsPerDay: null,
  liveJobs: null,
  liveTurns: null,
};

/** The limits an account's tier earns: its plan's, or free's without one.
 * Super users are unlimited. A row with a plan key this build doesn't know
 * reads as Pro, the plan every row was before the ladder. */
export function cutLimitsForTier(
  tier: { superUser: boolean; plan: string | null },
  terms: PlanTermsTable,
): CutLimits {
  if (tier.superUser) return UNLIMITED;
  if (tier.plan === null) return FREE;
  return planLimits(isPaidPlan(tier.plan) ? tier.plan : "pro", terms);
}

export async function cutLimitsFor(userId: string): Promise<CutLimits> {
  if (await isDonkeySuperUser(userId)) return UNLIMITED;

  // A free account's limits are constants; only a plan reads its terms.
  const subscription = await getActiveSubscription(userId);
  if (!subscription) {
    return FREE;
  }
  return cutLimitsForTier({ superUser: false, plan: subscription.planKey }, await getGlobalSetting("planTerms"));
}

/** 429 when the account already has as many asked-for jobs in flight as its
 * tier allows, else null. The editor's own renders (proxy, card, ladder) are
 * held to one running and one queued per project instead, so background work
 * the user cannot see never refuses the export they asked for. */
export async function liveJobCheck(userId: string): Promise<Response | null> {
  const limits = await cutLimitsFor(userId);
  if (limits.liveJobs === null) return null;
  const live = await prisma.cutRenderJob.count({
    where: {
      userId,
      kind: { in: [...COUNTED_JOB_KINDS, "agent_turn", EDITOR_BATCH, WORKER_BATCH] },
      state: { in: ["queued", "running"] },
    },
  });
  if (live < limits.liveJobs) return null;
  return Response.json(
    {
      error: "Too many jobs are running on this account. Wait for one to finish.",
      code: "live_job_limit",
      limit: limits.liveJobs,
    },
    { status: 429 }
  );
}

/** The rows the daily cap counts: every asked-for render of the last day that
 * did not fail. A dismissed or canceled job was still a render this account
 * asked for, so nothing the user does to the dock changes the count; a job
 * that failed brought back nothing, so it costs the user nothing. The worker
 * writes `error` only on a failure — a cancel and a dismissal leave it alone,
 * and a retry clears it — so a null error is a job that hasn't failed. A job
 * stopped at the runtime limit still counts: it held a worker the whole time. */
export function dailyRenderWhere(userId: string, now = Date.now()) {
  return {
    userId,
    kind: { in: COUNTED_JOB_KINDS },
    createdAt: { gte: new Date(now - 24 * 60 * 60 * 1000) },
    OR: [{ error: null }, { result: { path: ["errorCode"], equals: JOB_TIMED_OUT } }],
  };
}

/** 429 when another counted render job would break the daily cap or the live
 * cap, else null. */
export async function renderJobCheck(userId: string): Promise<Response | null> {
  const live = await liveJobCheck(userId);
  if (live) return live;
  const limits = await cutLimitsFor(userId);
  if (limits.renderJobsPerDay === null) return null;
  const used = await prisma.cutRenderJob.count({ where: dailyRenderWhere(userId) });
  if (used < limits.renderJobsPerDay) return null;
  // `error` is what the client's shared error paths render — keep it human.
  return Response.json(
    {
      error:
        "You've reached today's limit for exports, imports, and conversions. It resets over the next 24 hours — or Pro raises it.",
      code: "daily_render_limit",
      limit: limits.renderJobsPerDay,
    },
    { status: 429 }
  );
}
