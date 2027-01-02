import posthog from "posthog-js";

import { fetchDropped } from "./cut/lib/network";
import { bindFailureSink } from "./cut/lib/report";
import { reloadOnChunkError } from "./lib/chunkReload";

// Surfaces that composite video onto a canvas every frame never record session
// replay (see app/_components/NoSessionReplay.tsx): the Cut app, the shared
// player and the phone upload page, at their public paths and at the /cut/… routes the proxy serves them
// from. Disabling at init keeps the recorder script from loading at all on a
// direct load; NoSessionReplay stops a recorder carried in by a client-side
// navigation.
const REPLAY_FREE = /^\/(?:cut\/)?(?:app|s|up)(?:\/|$)/;

const replayFree = () => REPLAY_FREE.test(window.location.pathname);

// Signed media URLs carry user-id paths and signatures; error messages that
// embed one get it masked before the event leaves the browser.
const scrubUrls = (s: string) => s.replace(/https?:\/\/\S+/g, "<url>");

// Where a script this page runs can come from: its own origin, posthog-js's
// asset host, or a blob it made.
const WEB_ADDRESS = /^(https?:|blob:|\/)/;

/**
 * Whether this exception was thrown by script the page never served.
 *
 * An in-app browser — the web view inside a social or messaging app — injects
 * its own bridge into every page it opens, and that bridge throws when its
 * host tears the native side down mid-page ("Java object is gone"). The frames
 * come from no file, because there is no file: the code was evaluated into the
 * document, or from the web view's own scheme ("iabjs://…"). Anything this
 * page shipped, minified or not, names a web address on every frame, and an
 * exception carrying no stack at all (a DOMException, say) is ours to keep —
 * so the test is a stack that exists and names no web address.
 */
const fromInjectedScript = (item: { stacktrace?: { frames?: { filename?: string }[] } }) => {
  const frames = item?.stacktrace?.frames;
  return Array.isArray(frames) && frames.length > 0 && frames.every((f) => !WEB_ADDRESS.test(f?.filename ?? ""));
};

/**
 * Whether this exception is a media read that never reached the file.
 *
 * A media source reads ahead of what anyone asked for, and mediabunny rethrows
 * a failed readahead so it isn't swallowed — with nothing awaiting those bytes
 * it reaches the page as an unhandled rejection with no failure behind it: the
 * next read of that range fetches it again, and reads someone is waiting on
 * reject into callers that retry. The read layer (cut/lib/mediaRead.ts) names
 * these, including the ones it refuses outright because the Donkey app is
 * closed, which the connect gate is already saying on screen.
 */
const recoveredMediaRead = (item: { type?: string }) => item?.type === "MediaFetchError";

// The message a browser substitutes for an error thrown by a script from
// another origin loaded without CORS.
const OPAQUE_SCRIPT_ERROR = "Script error.";

/**
 * Whether this exception is an error the browser hid from the page.
 *
 * Every script this page ships is same-origin, and posthog-js loads its own
 * with crossorigin set, so their errors arrive with a message and a stack. A
 * script with neither — "Script error.", no frames — comes from somewhere
 * else, in practice a Safari extension's click listener, which fires one on
 * every click of a session and names nothing we could fix.
 */
const opaqueScriptError = (item: { value?: string; stacktrace?: { frames?: unknown[] } }) =>
  item?.value === OPAQUE_SCRIPT_ERROR && !item.stacktrace?.frames?.length;

// Notices a browser raises when a ResizeObserver callback resizes what it
// observes; the observers get the change on the next frame.
const RESIZE_OBSERVER_NOTICES = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);

/** Whether this exception is the browser's ResizeObserver loop notice. */
const browserNoise = (item: { value?: string }) =>
  typeof item?.value === "string" && RESIZE_OBSERVER_NOTICES.has(item.value);

// A frame in a script file: what this site ships is all .js files, from its
// own chunks or posthog-js's asset host.
const SCRIPT_FILE = /\.js(\?|#|$)/;

/**
 * Whether this exception was thrown by code evaluated into the page itself.
 *
 * Every script this page runs is a file, and the only inline scripts it
 * serves are data. A stack whose located frames all name the document ("/",
 * or the page's address) comes from code a browser feature or an extension
 * put there: Chrome's translator on iOS, a crypto wallet's provider. Native
 * frames ("[native code]", "<anonymous>") locate nothing either way.
 */
const fromDocumentScript = (item: { stacktrace?: { frames?: { filename?: string }[] } }) => {
  const located = (item?.stacktrace?.frames ?? []).filter((f) => /^(\/|https?:)/.test(f?.filename ?? ""));
  return located.length > 0 && located.every((f) => !SCRIPT_FILE.test(f.filename!));
};

// The language this page was served in, read before any translator can
// rewrite it, and the classes Chrome's and Edge's translators put on <html>
// once they rewrite a page.
const SERVED_LANG = typeof document === "undefined" ? "" : document.documentElement.lang;
const TRANSLATED_CLASSES = ["translated-ltr", "translated-rtl"];

// React's hydration mismatch errors (#418, #423, #425) and the DOM error a
// commit throws when a node it moves is no longer where React left it.
const RECONCILE_ERROR = /Minified React error #(418|423|425)\b|NotFoundError: Failed to execute '(insertBefore|removeChild)'/;

/**
 * Whether this exception is the browser's translator rewriting text React
 * owns on a page that leaves translation on (the marketing pages). React
 * recovers by rendering the page again, and the translator translates it
 * again; the error names nothing in our render.
 */
const translatorArtifact = (item: { value?: string }) => {
  const html = typeof document === "undefined" ? null : document.documentElement;
  const translated =
    !!html &&
    ((SERVED_LANG !== "" && html.lang !== SERVED_LANG) || TRANSLATED_CLASSES.some((c) => html.classList.contains(c)));
  return translated && typeof item?.value === "string" && RECONCILE_ERROR.test(item.value);
};

/**
 * Whether this exception is a fetch the network dropped, reported bare: the
 * router logging its own failed page fetch before it navigates the browser
 * there instead, or a library logging a read it retries. A failure that
 * outlived its retries reaches here worded by report.ts, with the dropped
 * fetch only as its cause.
 */
const droppedFetch = (item: { type?: string; value?: string }) =>
  item?.type === "TypeError" && typeof item.value === "string" && fetchDropped(new TypeError(item.value));

/**
 * Whether this exception is a cancellation, reported bare. Cut stops work it
 * no longer wants by aborting it — a discarded chat round, a superseded read
 * — and an abort whose rejection nothing awaited reaches the page carrying
 * only the abort() call, or no stack at all. report.ts holds back the same
 * shape; a failure worded around an abort keeps it as its cause and stays.
 */
const cancellation = (item: { type?: string; value?: string }) =>
  item?.type === "DOMException" && typeof item.value === "string" && item.value.startsWith("AbortError:");

/**
 * Whether this exception is a compile error in code no file holds. A shipped
 * chunk that failed to parse names its file, so a syntax error with no frame
 * at all came from source something evaluated into the page. A body that
 * failed to parse as JSON also arrives frameless, from native code, and stays.
 */
const evaluatedSyntaxError = (item: { type?: string; value?: string; stacktrace?: { frames?: unknown[] } }) =>
  item?.type === "SyntaxError" && !item.stacktrace?.frames?.length && !/JSON/.test(item.value ?? "");

// How Safari words a failed call to the browser API only extensions have; the
// reason after it is in the visitor's language.
const EXTENSION_CALL = /^Invalid call to runtime\.\w+\(\)/;

/**
 * Whether this exception is a browser extension failing to reach its own
 * parts. A Safari extension asks its companion app for data through
 * runtime.sendNativeMessage(), and the rejection lands on the page with no
 * stack when that app doesn't answer. Nothing this site ships calls that API.
 */
const extensionCall = (item: { value?: string }) =>
  typeof item?.value === "string" && EXTENSION_CALL.test(item.value);

// A tab left open across a deploy recovers from the old build's missing chunks.
const chunkReloading = process.env.NODE_ENV === "production" ? reloadOnChunkError(window) : () => false;

// The error name the bundler's runtime gives a lazy chunk that failed to load.
const CHUNK_LOAD_ERROR = "ChunkLoadError";

/** Whether this exception is a failed chunk load the page is reloading for.
 * A chunk that fails again after that reload is reported. */
const recoveredChunk = (item: { type?: string }) => item?.type === CHUNK_LOAD_ERROR && chunkReloading();

// Production builds only: a dev server on localhost sends HMR build overlays
// and half-saved-file errors straight into production error tracking.
if (process.env.NEXT_PUBLIC_POSTHOG_KEY && process.env.NODE_ENV === "production") {
  posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY, {
    api_host: "https://e.donkeycut.com",
    ui_host: "https://us.posthog.com",
    defaults: "2026-05-30",
    disable_session_recording: replayFree(),
    // Error tracking: unhandled errors, unhandled rejections, and every
    // console.error become $exception events. Failures a feature carries on
    // past reach it through cut/lib/report.ts, which words the report and
    // holds back the transient shapes — console.warn is not captured. Event
    // capture is memory-queued batches — none of session replay's canvas
    // readback cost, so it runs on the Cut surfaces too.
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: true,
    },
    before_send: (event) => {
      if (event?.event === "$exception") {
        const list = event.properties?.$exception_list;
        if (Array.isArray(list)) {
          // Only as the exception itself: a report worded around one (its
          // cause, further down the list) is a failure that outlived retries.
          if (
            list.some(fromInjectedScript) ||
            list.some(fromDocumentScript) ||
            recoveredMediaRead(list[0]) ||
            opaqueScriptError(list[0]) ||
            browserNoise(list[0]) ||
            translatorArtifact(list[0]) ||
            droppedFetch(list[0]) ||
            cancellation(list[0]) ||
            recoveredChunk(list[0]) ||
            evaluatedSyntaxError(list[0]) ||
            extensionCall(list[0])
          ) {
            return null;
          }
          for (const item of list) {
            if (typeof item?.value === "string") item.value = scrubUrls(item.value);
          }
        }
      }
      return event;
    },
  });

  // Failures Cut carried on past go straight to error tracking under the key
  // report.ts groups them by, and to the console for whoever has it open.
  bindFailureSink((error, fingerprint) => {
    console.warn(error);
    posthog.captureException(error, { $exception_fingerprint: fingerprint });
  });
}
