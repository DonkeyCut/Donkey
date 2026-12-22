"use client";

import { useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { track } from "@/lib/analytics";
import { engineOrigin, servedFromEngine } from "./api";
import { getBackend, type CutBackend, type CutMode } from "./backend";
import { browserBackend } from "./backend/browser";
import { cloudBackend } from "./backend/cloud";
import { localBackend } from "./backend/local";
import { reportFailure } from "./report";
import { errorFields, failureCode, UserError, type UserErrorParams } from "./userError";
import {
  matchSourceSettings,
  cancelExportJob,
  createExportJob,
  ExportRefusedError,
  runBrowserExport,
  runBrowserExportInCloud,
  type ExportSettings,
} from "./exportClient";
import type { ExportDoc } from "./renderSnapshot";
import { exportDevice } from "./exportDevice";
import { recordPace } from "./exportPace";
import { canRenderInBrowser, sourceExportProfile, type RenderTiming } from "./exportRender";
import { useGenNotify } from "./genNotify";
import { STORAGE_FULL } from "./operationFailure";
import { emitStorageQuota } from "./storageQuota";

// Exports are tracked app-wide, not per-open-project. The engine holds every
// export job in one process-global registry, so this store is a thin reflection
// of that feed: every tab polls the same list and shows the same queue, and
// starting an export in one project while another still renders just adds a row.
// The dock (ExportsDock) renders it; the engine does the queueing.
//
// Local and cloud jobs can be in flight at once, so the store reflects both
// backends' feeds; each row is tagged with the residency it came from and
// every per-row action goes to that row's own backend — the globally bound
// mode rebinds whenever a project of the other residency opens.

export interface ExportJob {
  id: string;
  projectId: string;
  projectName?: string;
  status: "queued" | "running" | "done" | "error";
  progress: number; // 0..1
  outName?: string;
  error?: string;
  /** The failure's code, beside `error`, for the dock to word it. */
  errorCode?: string;
  errorParams?: UserErrorParams;
  /** Epoch ms the encode began (elapsed clock) and the job was created (order). */
  startedAt?: number;
  createdAt?: number;
  /** Which backend's feed the row came from — stamped on merge, not sent by
   * the server. */
  residency: CutMode;
}

const EXPORT_CANCELED = new UserError("export_canceled", "Export canceled.");

/** Whether an export ended because someone stopped it: this tab's own abort,
 * or a backend answering that the job was canceled, e.g. from another tab's
 * dock while this one rendered. */
function exportStopped(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  return failureCode(err)?.code === EXPORT_CANCELED.code;
}

/** The backend a dock row lives on; per-row actions hit this, never the
 * globally bound mode. */
export function exportBackend(residency: CutMode): CutBackend {
  if (residency === "cloud") return cloudBackend;
  if (residency === "browser") return browserBackend;
  return localBackend;
}

/** A client-only dock row for work no server job covers: the window before the
 * engine has a job id ("preparing"), a failure that happened before a job ever
 * existed ("error"), and the whole of a browser render ("rendering"), which has
 * no server row until the file is stored. Kept apart from the engine feed so a
 * poll tick never clears it. */
export interface LocalRow {
  id: string;
  projectId: string;
  projectName?: string;
  status: "preparing" | "rendering" | "error";
  error?: string;
  errorCode?: string;
  errorParams?: UserErrorParams;
  /** 0..1 while rendering in this tab. */
  progress?: number;
  createdAt: number;
  /** The backend the export is starting on, captured when it was kicked off. */
  residency: CutMode;
  /** Stops a browser render; absent for work a server owns. */
  abort?: AbortController;
}

interface ExportsState {
  /** The engine's export feed, reflected verbatim on each poll. */
  jobs: ExportJob[];
  /** Rows that don't have an engine job yet (preparing / start error). */
  local: LocalRow[];
  /** Export notifications hidden from this tab's dock. */
  dismissed: string[];
  /** Reserved job rows this tab is rendering itself. They are real rows in the
   * feed, but the local row beside them is the one carrying progress, so they
   * stay hidden until the render settles. */
  rendering: string[];
  /** Build the cut and hand it to the engine; the dock tracks it from there. */
  start: (
    projectId: string,
    doc: ExportDoc,
    settings: ExportSettings,
    projectName?: string
  ) => Promise<void>;
  cancel: (id: string) => void;
  dismiss: (id: string) => void;
  /** Clear every finished/failed row at once; running work stays. */
  dismissSettled: () => void;
  /** One poll of every export feed. "now" reads each one; "paced", the
   * poller's tick, reads the hosted cloud feed only once it is due. */
  refresh: (pace?: FeedPace) => Promise<void>;
}

export type FeedPace = "now" | "paced";

const MB = 1024 ** 2;

/** What a failure was, by its catalog code or its error's name — never its
 * words, which carry file names. Never empty: an error with a blank name
 * reports its class, and anything else its type. */
function failureName(err: unknown): string {
  const code = errorFields(err, String(err)).errorCode;
  if (code) {
    return code;
  }
  if (err instanceof Error) {
    return err.name || err.constructor.name || "Error";
  }
  return typeof err;
}

/**
 * What lay under a failure, for the event beside its code: the innermost
 * cause by name, e.g. `NotReadableError` or R2's `SignatureDoesNotMatch`,
 * and the HTTP status a refusal carried. Names and numbers only — the words
 * can carry file names.
 */
function causeFields(err: unknown): { errorCause?: string; errorStatus?: number } {
  let inner: unknown = err;
  while (inner instanceof Error && inner.cause != null) {
    inner = inner.cause;
  }
  const status = errorFields(err, String(err)).errorParams?.status;
  return {
    ...(inner === err ? {} : { errorCause: failureName(inner) }),
    ...(typeof status === "number" ? { errorStatus: status } : {}),
  };
}

/** The megabytes this origin can still store, when the browser says. A full
 * disk fails a tab render's scratch file and its saved export. */
async function freeStorage(): Promise<number | undefined> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota === undefined || usage === undefined) {
      return undefined;
    }
    return Math.round((quota - usage) / MB);
  } catch {
    return undefined;
  }
}

export const useExports = create<ExportsState>((set, get) => ({
  jobs: [],
  local: [],
  dismissed: [],
  rendering: [],

  start: async (projectId, doc, settings, projectName) => {
    const localId = `local-${crypto.randomUUID().slice(0, 8)}`;
    const backend = getBackend();
    if (settings.matchSource) {
      const source = await sourceExportProfile(doc, (asset) => asset.url);
      settings = matchSourceSettings(settings, { ...source, ...(doc.audioClips.length ? { audioBitrate: undefined, audioSampleRate: undefined, audioChannels: undefined } : {}) });
    }
    // Every project renders in the tab: the file matches the preview because
    // the compositor that drew the stage and the graph that played the sound
    // draw and mix the file. A browser that can't carry the render — no
    // encoder for the codec, no scratch storage — hands it to the machine
    // behind the project: the engine on this Mac for a Mac project, the
    // worker for a cloud one, and the worker again for a browser project,
    // whose media goes up with the job and whose file comes back into its own
    // storage. Whatever the user chose, something renders it.
    const inBrowser = await canRenderInBrowser(doc, settings, doc.colorSpace ?? "sdr");
    const tabOwned = backend.kind !== "local" || inBrowser;
    const abort = tabOwned ? new AbortController() : undefined;
    // Who ends up rendering, for the start and finish reports: the tab, or the
    // machine behind the project when the tab can't or gives up.
    let renderer: "tab" | "machine" = inBrowser ? "tab" : "machine";
    const shape = { residency: backend.kind, width: settings.width, height: settings.height, fps: settings.fps, codec: settings.codec };
    track("export_started", { ...shape, renderer });
    // How long the person waits, and where a tab render spent it.
    const startedAt = performance.now();
    const elapsed = () => ({ elapsedMs: Math.round(performance.now() - startedAt) });
    let timing: RenderTiming | undefined;
    // The machine under the render; a probe that fails reports nothing.
    const device = exportDevice(settings).catch(() => ({}));
    set((s) => ({
      local: [
        ...s.local,
        {
          id: localId,
          projectId,
          projectName,
          status: tabOwned ? "rendering" : "preparing",
          ...(tabOwned ? { progress: 0 } : {}),
          createdAt: Date.now(),
          residency: backend.kind,
          abort,
        },
      ],
    }));
    // The loop may have been idling minutes deep; this export needs the fast
    // cadence from its first frame.
    wake();
    // Every job row this export claims — a tab render's reservation, and for
    // a borrowed render the cloud row too — stays hidden behind the local row.
    let claimed: string[] = [];
    const release = () => {
      const gone = new Set(claimed);
      claimed = [];
      set((s) => ({ rendering: s.rendering.filter((id) => !gone.has(id)) }));
    };
    const fail = (err: unknown) => {
      const failure = errorFields(err, String(err));
      set((s) => ({
        local: s.local.map((r) =>
          r.id === localId ? { ...r, status: "error" as const, ...failure, abort: undefined } : r
        ),
      }));
    };
    const tabOpts = {
      signal: abort?.signal,
      projectName,
      // The reservation is a real job row, so the feed would show it beside
      // the local row that carries the progress. Hide it until this tab is
      // done with it.
      onClaimed: (jobId: string) => {
        claimed.push(jobId);
        set((s) => ({ rendering: [...new Set([...s.rendering, jobId])] }));
      },
      onProgress: (progress: number) =>
        set((s) => ({
          local: s.local.map((r) => (r.id === localId ? { ...r, progress } : r)),
        })),
      onTiming: (t: RenderTiming) => {
        timing = t;
        // The dialog's next time estimate reads this device's pace.
        recordPace(t, settings);
      },
    };
    // The machine behind the project renders what the tab could not: the
    // engine has a Mac project's media, the worker a cloud project's, and a
    // browser project's goes up with the job.
    // A job handed to the engine or the worker returns once queued; its file
    // lands later, in the feed.
    let queued = false;
    // Why the tab gave the render up, by code or by the error's name — never
    // its words, which carry file names.
    let tabError: string | undefined;
    const renderOnWorker = async () => {
      release();
      renderer = "machine";
      if (backend.kind === "browser") {
        await runBrowserExportInCloud(projectId, doc, settings, tabOpts);
        return;
      }
      set((s) => ({
        local: s.local.map((r) =>
          r.id === localId ? { ...r, status: "preparing" as const, progress: undefined, abort: undefined } : r
        ),
      }));
      tabOpts.onClaimed(await createExportJob(projectId, doc, settings, backend));
      queued = true;
    };
    try {
      if (inBrowser) {
        try {
          await runBrowserExport(projectId, doc, settings, tabOpts, backend);
        } catch (err) {
          // The probe said yes and the browser then failed anyway — an encoder
          // that refuses mid-stream, scratch storage that gives out. The
          // export goes to the machine behind the project and the user sees
          // it carry on, never an error for a render they could not have done
          // anything about. A stopped render is theirs, and a gate's refusal
          // is final: the worker sits behind the same gate.
          if (exportStopped(err)) throw err;
          if (err instanceof ExportRefusedError) throw err;
          // The dock shows only the worker's row; error tracking keeps the
          // reason the tab gave up, or no one could find it.
          reportFailure("[cut] the tab's export failed; the worker renders it instead", err);
          tabError = failureName(err);
          await renderOnWorker();
        }
      } else {
        await renderOnWorker();
      }
      const freeStorageMb = tabError ? await freeStorage() : undefined;
      track("export_finished", {
        ...shape, renderer, result: queued ? "queued" : "done", ...elapsed(), ...timing, ...(await device),
        ...(tabError ? { tabError } : {}),
        ...(freeStorageMb === undefined ? {} : { freeStorageMb }),
      });
      // Pull the finished (or queued) job into the feed *before* retiring the
      // placeholder — dropping the local row first left a round-trip with
      // neither row on screen — and while the job row is still hidden, since
      // showing it early stacked two identical cards for the same round-trip.
      // One set() then swaps the placeholder for the job row. A failed poll
      // must not mark a started export as a start error, so it never reaches
      // the catch below.
      await get().refresh().catch(() => {});
      const shown = new Set(claimed);
      set((s) => ({
        rendering: s.rendering.filter((id) => !shown.has(id)),
        local: s.local.filter((r) => r.id !== localId),
        dismissed: s.dismissed.includes(localId)
          ? [...new Set([...s.dismissed.filter((id) => id !== localId), ...claimed])]
          : s.dismissed,
      }));
    } catch (err) {
      release();
      // A render the user stopped leaves no row at all — the dock already
      // showed it going, and an error card for their own cancel reads as a
      // failure.
      if (exportStopped(err)) {
        set((s) => ({ local: s.local.filter((r) => r.id !== localId) }));
        track("export_finished", { ...shape, renderer, result: "cancelled", ...elapsed(), ...(await device) });
        return;
      }
      // A refusal is the gate answering; anything else is a failure someone
      // has to trace, with the free storage that rules a full disk in or out.
      if (!(err instanceof ExportRefusedError)) {
        reportFailure("[cut] export failed", err);
      }
      const freeStorageMb = await freeStorage();
      track("export_finished", {
        ...shape, renderer, result: "failed", error: errorFields(err, String(err)).errorCode ?? "unknown", ...elapsed(), ...(await device),
        ...(tabError ? { tabError } : {}),
        ...(freeStorageMb === undefined ? {} : { freeStorageMb }),
        ...causeFields(err),
      });
      fail(err);
    }
  },

  cancel: (id) => {
    const local = get().local.find((r) => r.id === id);
    if (local) {
      local.abort?.abort();
      set((s) => ({ local: s.local.filter((r) => r.id !== id) }));
      return;
    }
    const job = get().jobs.find((j) => j.id === id);
    cancelExportJob(id, job ? exportBackend(job.residency) : undefined);
    set((s) => ({
      jobs: s.jobs.map((j) =>
        j.id === id ? { ...j, status: "error", ...errorFields(EXPORT_CANCELED, "") } : j
      ),
    }));
    void get().refresh();
  },

  dismiss: (id) => {
    // A settled row is retired from its backend's feed too (the same DELETE
    // that cancels a live job), so it stays gone across tabs and reloads —
    // the `dismissed` entry only hides it until the next poll confirms.
    // Hiding a still-running row stays local: the export keeps rendering.
    const job = get().jobs.find((j) => j.id === id);
    if (job && (job.status === "done" || job.status === "error")) {
      cancelExportJob(id, exportBackend(job.residency));
    }
    set((s) => ({
      local: s.local.filter((r) => r.id !== id || r.status !== "error"),
      dismissed: s.jobs.some((j) => j.id === id) || s.local.some((r) => r.id === id && r.status !== "error")
        ? [...new Set([...s.dismissed, id])]
        : s.dismissed,
    }));
  },

  dismissSettled: () => {
    for (const j of get().jobs) {
      if (j.status === "done" || j.status === "error") {
        cancelExportJob(j.id, exportBackend(j.residency));
      }
    }
    set((s) => ({
      local: s.local.filter((r) => r.status !== "error"),
      dismissed: [
        ...new Set([
          ...s.dismissed,
          ...s.jobs
            .filter((j) => j.status === "done" || j.status === "error")
            .map((j) => j.id),
        ]),
      ],
    }));
  },

  refresh: async (pace = "now") => {
    // One backend's feed, rows stamped with its residency; null on a hiccup so
    // the caller keeps that backend's last good view.
    const fetchFeed = async (backend: CutBackend): Promise<ExportJob[] | null> => {
      try {
        const res = await backend.fetch("/api/cut/export-jobs");
        if (!res.ok) return null;
        const list = (await res.json()) as ExportJob[];
        return list.map((j) => ({ ...j, residency: backend.kind }));
      } catch {
        return null;
      }
    };
    // Jobs of both residencies can run at once, so poll every feed this
    // browser can reach: local once an engine has answered, the cloud while
    // the browser is online and the feed isn't backing off after failures.
    // The local engine is on localhost, so it stays reachable offline.
    const pollLocal = engineOrigin() !== "" || servedFromEngine();
    const pollCloud =
      (typeof navigator === "undefined" || navigator.onLine) &&
      Date.now() >= cloudRetryAt &&
      (pace === "now" || Date.now() >= cloudDueAt);
    if (pollCloud) cloudDueAt = Date.now() + (hidden() ? HIDDEN_ACTIVE_MS : CLOUD_ACTIVE_MS);
    // The browser feed is this tab's own memory, so it always answers.
    const [localRows, cloudRows, browserRows] = await Promise.all([
      pollLocal ? fetchFeed(localBackend) : Promise.resolve(null),
      pollCloud ? fetchFeed(cloudBackend) : Promise.resolve(null),
      fetchFeed(browserBackend),
    ]);
    if (pollCloud) {
      if (cloudRows === null) {
        cloudFailures++;
        cloudRetryAt = Date.now() + Math.min(3000 * 2 ** cloudFailures, 60_000);
      } else {
        cloudFailures = 0;
        cloudRetryAt = 0;
      }
    }
    // A failed or skipped feed keeps its previous rows; only a fresh answer
    // replaces that backend's slice.
    const slice = (kind: CutMode, fresh: ExportJob[] | null) =>
      fresh ?? get().jobs.filter((j) => j.residency === kind);
    const jobs = [
      ...slice("local", localRows),
      ...slice("cloud", cloudRows),
      ...slice("browser", browserRows),
    ];
    // A render the machine refused for space never answered a request with a
    // 413 — it failed hours later, in a queue. The wall it would have raised
    // is raised here instead, once per job: the row stays in the feed for a
    // day, and a user who has closed the dialog is done being told.
    // The set follows the feed: an id whose row has aged out is forgotten.
    for (const id of walledJobs) if (!jobs.some((j) => j.id === id)) walledJobs.delete(id);
    for (const job of jobs) {
      if (job.status !== "error" || job.error !== STORAGE_FULL || walledJobs.has(job.id)) continue;
      // Marked only once it lands. Before the dialog mounts, and while a wall
      // is already standing, the emit tells nobody — and a job marked then
      // would never raise its wall at all.
      if (!emitStorageQuota({ source: "render" })) break;
      walledJobs.add(job.id);
    }
    set((s) => {
      // Polls land in the middle of drags. The same rows again hand back the
      // state as it was, so nothing that reads the feed re-renders; a fresh
      // array for an unchanged list re-rendered the dock and the Media tab on
      // every poll, a long task under the scrub.
      if (sameJobs(jobs, s.jobs)) return s;
      return {
        jobs,
        dismissed: s.dismissed.filter((id) =>
          jobs.some((j) => j.id === id) || s.local.some((r) => r.id === id)
        ),
      };
    });
  },
}));

/** Whether two feed rows say the same thing. Every field is a primitive, so
 * a shallow compare is the whole compare. */
const sameJob = (a: ExportJob, b: ExportJob): boolean => {
  const keys = Object.keys(a) as (keyof ExportJob)[];
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]))
  );
};

const sameJobs = (a: ExportJob[], b: ExportJob[]): boolean =>
  a.length === b.length && a.every((j, i) => sameJob(j, b[i]));

/** One row a surface shows: an engine job, or a local row this tab owns. */
export type ExportRow =
  | { kind: "job"; data: ExportJob }
  | { kind: "local"; data: LocalRow };

/** Running first, then waiting, then what has settled. */
const statusRank = (status: string) =>
  status === "running" || status === "rendering"
    ? 0
    : status === "queued" || status === "preparing"
      ? 1
      : status === "done"
        ? 2
        : 3;

/**
 * Every export row a surface should show, in that order — the one assembly the
 * dock and the Media tab share, so the two never disagree about what is in
 * flight.
 *
 * A render this tab is doing itself appears once: the local row carries the
 * progress, and the reserved job row behind it is held back until the render
 * settles. Pass a projectId to narrow it to one project's work.
 *
 * Dismissal is left to the caller. `dismissed` is the dock's own hide list —
 * an X there on a still-running export silences the notification while the
 * render carries on — and the Media tab, which is the project's record of its
 * work and the only place with a cancel, keeps showing it.
 */
export function useExportRows(projectId?: string): ExportRow[] {
  const jobs = useExports((s) => s.jobs);
  const local = useExports((s) => s.local);
  const rendering = useExports((s) => s.rendering);
  return useMemo(() => {
    const mine = (x: { projectId: string }) => !projectId || x.projectId === projectId;
    return [
      ...jobs
        .filter((j) => mine(j) && !rendering.includes(j.id))
        .map((j) => ({ kind: "job" as const, data: j })),
      ...local.filter(mine).map((r) => ({ kind: "local" as const, data: r })),
    ].sort((a, b) => {
      const dr = statusRank(a.data.status) - statusRank(b.data.status);
      return dr !== 0 ? dr : (a.data.createdAt ?? 0) - (b.data.createdAt ?? 0);
    });
  }, [jobs, local, rendering, projectId]);
}

/** True while that row is still being worked on. */
export const exportInFlight = (row: ExportRow) => statusRank(row.data.status) <= 1;

/** Whether {@link ExportsState.cancel} can actually stop this row. A job is
 * cancelable through its backend, and a render this tab is doing itself
 * through the controller it holds. The seconds a local row spends handing the
 * cut to the engine ("preparing") hold no controller: that hand-off runs to
 * the job it creates, which is cancelable the moment it joins the feed. */
export const exportCancelable = (row: ExportRow) =>
  row.kind === "job" ? exportInFlight(row) : !!row.data.abort;

/** Badge the Media tab when one of this project's exports finishes in the
 * background: watch the engine feed for jobs newly turned done and report each
 * to the gen-notify store, keyed by file name so the export row can pulse.
 * The first sight of the feed only seeds the baseline — exports that were
 * already done when the editor opened aren't news. */
export function useWatchExportLands(projectId: string) {
  const jobs = useExports((s) => s.jobs);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    seen.current = null;
  }, [projectId]);
  useEffect(() => {
    const done = jobs.filter((j) => j.projectId === projectId && j.status === "done");
    if (seen.current === null) {
      seen.current = new Set(done.map((j) => j.id));
      return;
    }
    for (const j of done) {
      if (seen.current.has(j.id)) continue;
      seen.current.add(j.id);
      if (j.outName) useGenNotify.getState().landed("media", j.outName);
    }
  }, [jobs, projectId]);
}

// The dock is mounted app-wide, so polling runs the whole time the Cut app is
// open. Three cadences: fast while this tab has work in flight, a widening idle
// interval otherwise, and parked while the tab is hidden with nothing running.
//
// The idle poll exists to find jobs this tab never started — another tab, an
// engine job that outlived a reload, the cloud render worker — so it can't stop
// on an empty feed. It widens instead, and anything that means the user is back
// (the tab shown, the window focused, the network returning) or that work just
// started snaps it to the floor and polls immediately.
const ACTIVE_MS = 700;
const IDLE_MIN_MS = 3000;
const IDLE_MAX_MS = 30_000;

// The cloud feed is a hosted request per read and its renders run for
// minutes, so a tick reads it at this pace even while a tab render polls the
// in-page feed at ACTIVE_MS. A hidden tab with work in flight polls every feed
// at the slower pace: its landing still registers, and nobody watches the bar.
const CLOUD_ACTIVE_MS = 3000;
const HIDDEN_ACTIVE_MS = 10_000;

// Jobs whose storage failure has already raised the wall, so a day of polling
// the same errored row asks once.
const walledJobs = new Set<string>();

// The cloud feed drops out while the browser is offline and backs off while the
// server is unreachable; coming back online resets both and polls right away.
let cloudFailures = 0;
let cloudRetryAt = 0;
// When a paced tick next reads the cloud feed.
let cloudDueAt = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let ticking = false;
let mounts = 0;
let idleMs = IDLE_MIN_MS;

const hidden = () => typeof document !== "undefined" && document.hidden;

/** Work this tab is showing progress for: its own rows plus any unfinished job
 * in either feed. */
const inFlight = () => {
  const s = useExports.getState();
  return (
    s.local.length > 0 || s.jobs.some((j) => j.status === "queued" || j.status === "running")
  );
};

const schedule = (ms: number) => {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = setTimeout(tick, ms);
};

const tick = async () => {
  pollTimer = null;
  if (mounts === 0 || ticking) return;
  ticking = true;
  try {
    await useExports.getState().refresh("paced");
  } finally {
    ticking = false;
  }
  if (mounts === 0) return;
  if (inFlight()) {
    idleMs = IDLE_MIN_MS;
    schedule(hidden() ? HIDDEN_ACTIVE_MS : ACTIVE_MS);
    return;
  }
  // Idle and out of sight: park. A visibility, focus, or online event restarts
  // the loop at the floor, and a tab still tracking an export never gets here.
  if (hidden()) return;
  schedule(idleMs);
  idleMs = Math.min(idleMs * 2, IDLE_MAX_MS);
};

/** Snap back to the fast cadence and poll now. */
const wake = () => {
  idleMs = IDLE_MIN_MS;
  cloudDueAt = 0;
  // A tick already in flight schedules the next one off the reset interval.
  if (mounts === 0 || ticking) return;
  schedule(0);
};

const handleOnline = () => {
  cloudFailures = 0;
  cloudRetryAt = 0;
  wake();
};

const handleVisibility = () => {
  if (hidden()) {
    // Park immediately rather than waiting out the pending interval; work in
    // flight keeps polling so its landing still registers.
    if (!inFlight() && pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    return;
  }
  wake();
};

export function beginExportPolling() {
  mounts++;
  if (mounts > 1) return;
  window.addEventListener("online", handleOnline);
  window.addEventListener("focus", handleVisibility);
  document.addEventListener("visibilitychange", handleVisibility);
  idleMs = IDLE_MIN_MS;
  schedule(0);
}

export function endExportPolling() {
  mounts = Math.max(0, mounts - 1);
  if (mounts === 0) {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("focus", handleVisibility);
    document.removeEventListener("visibilitychange", handleVisibility);
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }
}
