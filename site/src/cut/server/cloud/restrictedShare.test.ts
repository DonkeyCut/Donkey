import { beforeEach, expect, mock, test } from "bun:test";
import { SHARE_EMAIL_UNVERIFIED } from "@/cut/lib/shareAccess";
import { stubModule } from "@/lib/testing/stubModule";

// A restricted share admits the people its owner invited by address. Anyone
// can sign up with a password under an address they do not hold, so an invite
// counts only for an account whose address is proven.
type Viewer = { id: string; email: string; emailVerified: boolean };
const share = { id: "tok", projectId: "p", userId: "owner", access: "restricted", emails: ["friend@example.com"], features: {} };
const project = { id: "p", userId: "owner", folderId: null, doc: { name: "Cut", assets: [], clips: [] } };
const job = { id: "j", kind: "share", shareId: "tok", projectId: null, userId: "friend", newProjectId: "n", state: "queued" };

// What the signed cookie says, and what the account row says.
let session: Viewer | null = null;
let row: Viewer | null = null;
let access = "restricted";
const jobUpdates: Record<string, unknown>[] = [];
let copies = 0;
let userReads = 0;

const tx = {
  cutProject: { create: async () => { copies++; return {}; } },
  cutMediaObject: { createMany: mock(async () => ({ count: 0 })) },
  cutChatThread: { createMany: mock(async () => ({ count: 0 })) },
  cutCopyJob: { update: mock(async () => ({})) },
};
const recordJob = mock(async ({ data }: { data: Record<string, unknown> }) => { jobUpdates.push(data); return { count: 1 }; });
const prisma = {
  cutProjectShare: { findUnique: mock(async () => ({ ...share, access })) },
  cutProject: { findFirst: mock(async () => project) },
  cutMediaObject: { findMany: mock(async () => []) },
  cutChatThread: { findMany: mock(async () => []) },
  cutCopyJob: { updateMany: recordJob, update: recordJob, findUnique: mock(async () => job) },
  user: { findUnique: async () => { userReads++; return row && { ...row, locale: "en" }; } },
  $transaction: mock(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
};
await stubModule<typeof import("@/lib/prisma")>("@/lib/prisma", import.meta.url, { prisma: prisma as never });
await stubModule<typeof import("@/lib/auth")>("@/lib/auth", import.meta.url, {
  auth: { api: { getSession: async () => (session ? { user: session } : null) } } as never,
});
await stubModule<typeof import("./usage")>("./usage", import.meta.url, {
  quotaCheck: (async () => null) as never,
  addUsage: (async () => {}) as never,
});
const { resolveShare } = await import("./sharedView");
const { executeCopyJob } = await import("./copyQueue");

const viewer = (id: string, emailVerified: boolean): Viewer => ({ id, email: `${id}@example.com`, emailVerified });
const signIn = (user: Viewer | null, stored = user) => { session = user; row = stored; };
const open = () => resolveShare("tok", new Request("https://donkeycut.com/api/cut-shared/tok"));

/** The status and code of a refusal, or "open" when the share opened. */
async function answer() {
  const view = await open();
  return view instanceof Response ? { status: view.status, code: (await view.json()).code } : "open";
}

beforeEach(() => {
  signIn(null);
  access = "restricted";
  jobUpdates.splice(0);
  copies = 0;
  userReads = 0;
});

test("an invited address nobody proved does not open the share", async () => {
  signIn(viewer("friend", false));
  expect(await answer()).toEqual({ status: 403, code: SHARE_EMAIL_UNVERIFIED });
});

test("an unproven account hears the same answer whether or not it is invited", async () => {
  signIn(viewer("stranger", false));
  expect(await answer()).toEqual({ status: 403, code: SHARE_EMAIL_UNVERIFIED });
});

test("a proven address opens the share only when it is invited", async () => {
  signIn({ ...viewer("friend", true), email: "Friend@Example.com" });
  expect(await answer()).toBe("open");
  signIn(viewer("stranger", true));
  expect(await answer()).toEqual({ status: 403, code: "share_access_denied" });
  // The cookie already answered, so a verified viewer costs no user read.
  expect(userReads).toBe(0);
});

test("the owner, and anyone on a public share, needs no proven address", async () => {
  signIn({ ...viewer("owner", false) });
  expect(await answer()).toBe("open");
  signIn(null);
  expect(await answer()).toEqual({ status: 401, code: "share_sign_in_required" });
  access = "public";
  expect(await answer()).toBe("open");
});

test("an address proven a moment ago counts before the session cookie catches up", async () => {
  signIn(viewer("friend", false), viewer("friend", true));
  expect(await answer()).toBe("open");
});

test("a copy job checks the address again when it runs", async () => {
  signIn(null, viewer("friend", false));
  expect((await executeCopyJob("j")).status).toBe(200);
  expect(jobUpdates.at(-1)).toMatchObject({ state: "error", error: "You no longer have access to this project." });
  expect(copies).toBe(0);

  signIn(null, viewer("friend", true));
  await executeCopyJob("j");
  expect(copies).toBe(1);
});
