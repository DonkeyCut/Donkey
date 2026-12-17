import { afterEach, expect, spyOn, test } from "bun:test";

import { putSigned, putSignedResending } from "./media";
import { ConnectionLostError } from "./network";
import { UserError } from "./userError";

const restores: (() => void)[] = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

type Outcome = { status: number; body?: string } | "dropped";

/** A stand-in XHR whose send ends the way `outcome` says, after reporting
 * `sent` bytes of upload progress. A list plays one outcome per send, e.g.
 * a drop and then a stored file. */
function fakeXhr(outcome: Outcome | Outcome[], sent = 0) {
  const outcomes = Array.isArray(outcome) ? [...outcome] : [];
  const sends = { count: 0 };
  class FakeXhr {
    status = 0;
    responseText = "";
    upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    open() {}
    setRequestHeader() {}
    abort() {}
    send(body: Blob) {
      sends.count++;
      const now = Array.isArray(outcome) ? outcomes.shift()! : outcome;
      queueMicrotask(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: sent, total: body.size });
        if (now === "dropped") {
          this.onerror?.();
          return;
        }
        this.status = now.status;
        this.responseText = now.body ?? "";
        this.onload?.();
      });
    }
  }
  const had = "XMLHttpRequest" in globalThis;
  const before = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;
  restores.push(() => {
    if (had) (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = before;
    else delete (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
  });
  return sends;
}

/** Run every pause at once, so a resend's wait costs the test nothing. */
function skipPauses() {
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
    run();
    return 0;
  }) as unknown as typeof setTimeout);
  restores.push(() => timers.mockRestore());
}

const R2_REFUSAL = "<?xml version=\"1.0\"?><Error><Code>SignatureDoesNotMatch</Code><Message>no</Message></Error>";

test("a refused upload names the status and the storage's error code", async () => {
  fakeXhr({ status: 403, body: R2_REFUSAL });
  const err = await putSigned("https://r2.example/put", new Blob(["video"]), "video/mp4").catch((e) => e);

  expect(err instanceof UserError).toBe(true);
  expect(err.code).toBe("upload_failed");
  expect(String(err.cause?.message)).toContain("403");
  expect(String(err.cause?.message)).toContain("SignatureDoesNotMatch");
  // The status and the storage's code travel as fields too, for analytics.
  expect(err.params.status).toBe(403);
  expect(err.cause?.name).toBe("SignatureDoesNotMatch");
});

test("a dropped upload of a file the browser can no longer read carries the read failure", async () => {
  fakeXhr("dropped");
  const unreadable = new DOMException("The requested file could not be read.", "NotReadableError");
  const file = new Blob(["video"]);
  spyOn(file, "slice").mockReturnValue({ arrayBuffer: () => Promise.reject(unreadable) } as unknown as Blob);
  const err = await putSigned("https://r2.example/put", file, "video/mp4").catch((e) => e);

  expect(err instanceof ConnectionLostError).toBe(true);
  expect(err.cause).toBe(unreadable);
});

test("a dropped upload of a readable file says how far it got", async () => {
  fakeXhr("dropped", 3);
  const err = await putSigned("https://r2.example/put", new Blob(["video"]), "video/mp4").catch((e) => e);

  expect(err instanceof ConnectionLostError).toBe(true);
  expect(String(err.cause?.message)).toContain("3 of 5 bytes");
  expect(err.cause?.name).toBe("ConnectionDropped");
});

test("a refused upload without XHR names the status too", async () => {
  const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response(R2_REFUSAL, { status: 403 }));
  restores.push(() => fetched.mockRestore());
  const err = await putSigned("https://r2.example/put", new Blob(["video"]), "video/mp4").catch((e) => e);

  expect(err.code).toBe("upload_failed");
  expect(String(err.cause?.message)).toContain("403");
  expect(String(err.cause?.message)).toContain("SignatureDoesNotMatch");
});

test("a resending upload the connection dropped goes again and lands", async () => {
  skipPauses();
  const sends = fakeXhr(["dropped", "dropped", { status: 200 }], 3);

  await putSignedResending("https://r2.example/put", new Blob(["video"]), "video/mp4");

  expect(sends.count).toBe(3);
});

test("a resending upload gives up once every resend dropped", async () => {
  skipPauses();
  const sends = fakeXhr("dropped", 3);
  const err = await putSignedResending("https://r2.example/put", new Blob(["video"]), "video/mp4").catch((e) => e);

  expect(err instanceof ConnectionLostError).toBe(true);
  expect(err.cause?.name).toBe("ConnectionDropped");
  expect(sends.count).toBe(4);
});

test("a resending upload the storage refused is sent once", async () => {
  skipPauses();
  const sends = fakeXhr({ status: 403, body: R2_REFUSAL });
  const err = await putSignedResending("https://r2.example/put", new Blob(["video"]), "video/mp4").catch((e) => e);

  expect(err.code).toBe("upload_failed");
  expect(sends.count).toBe(1);
});

test("a resending upload of a file the browser can no longer read is sent once", async () => {
  skipPauses();
  const sends = fakeXhr("dropped");
  const file = new Blob(["video"]);
  const unreadable = new DOMException("The requested file could not be read.", "NotReadableError");
  spyOn(file, "slice").mockReturnValue({ arrayBuffer: () => Promise.reject(unreadable) } as unknown as Blob);
  const err = await putSignedResending("https://r2.example/put", file, "video/mp4").catch((e) => e);

  expect(err.cause).toBe(unreadable);
  expect(sends.count).toBe(1);
});

test("a resending upload stops when the export is cancelled", async () => {
  const sends = fakeXhr("dropped", 3);
  const stop = new AbortController();
  const put = putSignedResending("https://r2.example/put", new Blob(["video"]), "video/mp4", { signal: stop.signal });
  await new Promise((r) => setTimeout(r, 0));
  stop.abort();
  const err = await put.catch((e) => e);

  expect(err.name).toBe("AbortError");
  expect(sends.count).toBe(1);
});
