import { afterEach, beforeEach, expect, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailPasswordDisabledPaths, emailPasswordGuard, emailPasswordOptions } from "@/lib/email-password-auth";
import { providerEmailProof } from "@/lib/provider-email-proof";

// A password account proves its address by connecting the Google account that
// holds it. These run the whole redirect: start the link, then come back
// through the callback with the ID token Google would have sent.
const ORIGIN = "http://localhost:3000";
const RETURN_PATH = "/s/token";
const credentials = { email: "friend@example.com", password: "test-only-account-password-12345" };
const db: Record<string, Record<string, unknown>[]> = {};
const auth = betterAuth({
  baseURL: ORIGIN,
  secret: "test-only-auth-secret-with-at-least-32-characters",
  database: memoryAdapter(db),
  databaseHooks: { account: providerEmailProof },
  emailAndPassword: emailPasswordOptions,
  disabledPaths: emailPasswordDisabledPaths,
  hooks: { before: emailPasswordGuard },
  rateLimit: { enabled: false },
  socialProviders: { google: { clientId: "client", clientSecret: "test-only" } },
});

const realFetch = globalThis.fetch;
let claims: Record<string, unknown> = {};

beforeEach(() => {
  Object.assign(db, { user: [], account: [], session: [], verification: [] });
  claims = { sub: "google-1", email: credentials.email, email_verified: true, name: "Friend" };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://oauth2.googleapis.com/token")) {
      throw new Error(`Unexpected request to ${url}`);
    }
    return Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600, id_token: idToken() });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function idToken() {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`;
}

const cookiesOf = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

function post(path: string, body: Record<string, unknown>, cookie = "") {
  return auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
    body: JSON.stringify(body),
  }));
}

/** Start a Google flow and return where its callback sends the browser. */
async function throughGoogle(path: string, cookie = "") {
  const start = await post(path, { provider: "google", callbackURL: RETURN_PATH, errorCallbackURL: RETURN_PATH }, cookie);
  expect(start.status).toBe(200);
  const state = new URL((await start.json()).url).searchParams.get("state")!;
  const back = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/google?code=code&state=${state}`, {
    headers: { Cookie: [cookie, cookiesOf(start)].filter(Boolean).join("; ") },
  }));
  return back.headers.get("location");
}

const signUp = async (extra: Record<string, unknown> = {}) => cookiesOf(await post("/sign-up/email", { ...credentials, name: "Friend", ...extra }));
const verified = () => db.user[0]?.emailVerified;

test("connecting the Google account that holds the address proves it", async () => {
  const cookie = await signUp();
  expect(verified()).toBe(false);
  expect(await throughGoogle("/link-social", cookie)).toBe(RETURN_PATH);
  expect(verified()).toBe(true);
  expect(db.user).toHaveLength(1);
});

test("connecting again proves an address the first connection left unproven", async () => {
  const cookie = await signUp();
  await throughGoogle("/link-social", cookie);
  db.user[0].emailVerified = false;
  expect(await throughGoogle("/link-social", cookie)).toBe(RETURN_PATH);
  expect(verified()).toBe(true);
});

test("another address, or one Google has not verified, proves nothing", async () => {
  const cookie = await signUp();
  claims = { ...claims, email: "someone-else@example.com" };
  expect(await throughGoogle("/link-social", cookie)).toContain(`${RETURN_PATH}?error=`);
  claims = { ...claims, email: credentials.email, email_verified: false };
  expect(await throughGoogle("/link-social", cookie)).toContain(`${RETURN_PATH}?error=`);
  expect(verified()).toBe(false);
  expect(db.account.map((account) => account.providerId)).toEqual(["credential"]);
});

test("a new Google account keeps the answer Google gave", async () => {
  claims = { ...claims, email_verified: false };
  await throughGoogle("/sign-in/social");
  expect(db.user).toHaveLength(1);
  expect(verified()).toBe(false);
});

test("nobody can declare their own address verified", async () => {
  await signUp({ emailVerified: true });
  expect(verified() ?? false).toBe(false);

  db.user = [];
  db.account = [];
  const cookie = await signUp();
  await post("/update-user", { name: "Friend", emailVerified: true }, cookie);
  expect(verified()).toBe(false);
});
