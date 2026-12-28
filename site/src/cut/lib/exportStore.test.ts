import { afterEach, expect, spyOn, test } from "bun:test";
import * as api from "@/cut/lib/api";
import * as backend from "@/cut/lib/backend";
import * as exportClient from "@/cut/lib/exportClient";
import * as exportRender from "@/cut/lib/exportRender";
import * as media from "@/cut/lib/media";
import { EXPORT_PRESETS } from "@/cut/lib/exportPresets";
import { exportBackend, exportCancelable, useExports, type ExportJob, type LocalRow } from "@/cut/lib/exportStore";
import type { ExportDoc } from "@/cut/lib/renderSnapshot";
import { bindFailureSink } from "@/cut/lib/report";
import { useEditor } from "@/cut/lib/store";
import type { MediaAsset, VideoClip } from "@/cut/lib/types";
import { UserError } from "@/cut/lib/userError";
import posthog from "posthog-js";

const initial = useExports.getState();
const restores: (() => void)[] = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  useExports.setState(initial, true);
});

/** Every failure report sent from here on, as the errors the sink got. */
function sinkReports(): Error[] {
  const reports: Error[] = [];
  bindFailureSink((error) => reports.push(error));
  restores.push(() => bindFailureSink((error) => console.error(error)));
  return reports;
}

/** Every analytics event captured from here on; `finished` is the last
 * export_finished's properties. */
function captured() {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const capture = spyOn(posthog, "capture").mockImplementation(((name: string, props?: Record<string, unknown>) => {
    calls.push([name, props]);
    return undefined;
  }) as typeof posthog.capture);
  restores.push(() => capture.mockRestore());
  return { finished: () => calls.findLast(([name]) => name === "export_finished")?.[1] };
}

function feed(jobs: ExportJob[] = []) {
  const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  restores.push(() => {
    if (online) Object.defineProperty(navigator, "onLine", online);
    else Reflect.deleteProperty(navigator, "onLine");
  });
  for (const residency of ["browser", "local", "cloud"] as const) {
    const mock = spyOn(exportBackend(residency), "fetch").mockImplementation(async () =>
      Response.json(jobs.filter((job) => job.residency === residency))
    );
    restores.push(() => mock.mockRestore());
  }
}

for (const residency of ["browser", "local", "cloud"] as const) {
  test(`${residency}: hiding a tab render preserves progress and explicit cancellation`, async () => {
    const row: LocalRow = {
      id: "local-render", projectId: "project", residency, status: "rendering",
      progress: 0.25, createdAt: 1, abort: new AbortController(),
    };
    useExports.setState({ local: [row] });
    useExports.getState().dismiss(row.id);
    expect(row.abort!.signal.aborted).toBe(false);
    expect(useExports.getState().local).toEqual([row]);
    expect(useExports.getState().dismissed).toContain(row.id);
    expect(exportCancelable({ kind: "local", data: row })).toBe(true);

    feed([{ id: "other", projectId: "other", residency: "browser", status: "running", progress: 0.5 }]);
    await useExports.getState().refresh();
    expect(useExports.getState().dismissed).toContain(row.id);
    expect(useExports.getState().local[0].progress).toBe(0.25);

    useExports.getState().cancel(row.id);
    expect(row.abort!.signal.aborted).toBe(true);
    expect(useExports.getState().local).toEqual([]);
  });
}

test("hiding preparation keeps its row until the export starts", () => {
  const row: LocalRow = {
    id: "local-preparing", projectId: "project", residency: "local", status: "preparing", createdAt: 1,
  };
  useExports.setState({ local: [row] });
  useExports.getState().dismiss(row.id);
  expect(useExports.getState().local).toEqual([row]);
  expect(useExports.getState().dismissed).toContain(row.id);
});

test("a hidden tab render stays hidden when its finished job reaches the feed", async () => {
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  restores.push(() => probe.mockRestore());
  const render = spyOn(exportClient, "runBrowserExport").mockImplementation(async (_project, _doc, _settings, opts) => {
    opts?.onClaimed?.("finished");
    const row = useExports.getState().local[0];
    useExports.getState().dismiss(row.id);
    opts?.onProgress?.(0.75);
    expect(useExports.getState().local[0].progress).toBe(0.75);
    expect(opts?.signal?.aborted).toBe(false);
    return "finished";
  });
  restores.push(() => render.mockRestore());
  feed([{ id: "finished", projectId: "project", residency: "browser", status: "done", progress: 1 }]);

  await useExports.getState().start("project", useEditor.getState(), {
    width: 1280, height: 720, ...EXPORT_PRESETS[0].settings,
  });
  expect(render).toHaveBeenCalled();
  expect(useExports.getState().local).toEqual([]);
  expect(useExports.getState().rendering).toEqual([]);
  expect(useExports.getState().dismissed).toEqual(["finished"]);
  expect(useExports.getState().jobs[0].status).toBe("done");
});

test("dismissing a local error removes the settled row", () => {
  useExports.setState({ local: [{
    id: "failed", projectId: "project", residency: "browser", status: "error", createdAt: 1,
  }] });
  useExports.getState().dismiss("failed");
  expect(useExports.getState().local).toEqual([]);
});

test("hidden preparation stays hidden when the worker queues its job", async () => {
  const mode = spyOn(backend, "getBackend").mockReturnValue(exportBackend("cloud"));
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(false);
  restores.push(() => mode.mockRestore(), () => probe.mockRestore());
  const create = spyOn(exportClient, "createExportJob").mockImplementation(async () => {
    const row = useExports.getState().local[0];
    expect(row.status).toBe("preparing");
    useExports.getState().dismiss(row.id);
    expect(useExports.getState().local).toEqual([row]);
    return "queued";
  });
  restores.push(() => create.mockRestore());
  feed([{ id: "queued", projectId: "project", residency: "cloud", status: "queued", progress: 0 }]);

  await useExports.getState().start("project", useEditor.getState(), {
    width: 1280, height: 720, ...EXPORT_PRESETS[0].settings,
  });
  expect(create).toHaveBeenCalled();
  expect(useExports.getState().local).toEqual([]);
  expect(useExports.getState().rendering).toEqual([]);
  expect(useExports.getState().dismissed).toEqual(["queued"]);
  expect(useExports.getState().jobs[0].status).toBe("queued");
});

test("a tab render that fails goes to the worker and reports why", async () => {
  const mode = spyOn(backend, "getBackend").mockReturnValue(exportBackend("cloud"));
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  const failure = new DOMException("The operation failed because it would cause the application to exceed its storage quota.", "QuotaExceededError");
  const render = spyOn(exportClient, "runBrowserExport").mockImplementation(async () => {
    throw failure;
  });
  const create = spyOn(exportClient, "createExportJob").mockResolvedValue("queued");
  restores.push(() => mode.mockRestore(), () => probe.mockRestore(), () => render.mockRestore(), () => create.mockRestore());
  const reports = sinkReports();
  const events = captured();
  feed([{ id: "queued", projectId: "project", residency: "cloud", status: "queued", progress: 0 }]);

  await useExports.getState().start("project", useEditor.getState(), {
    width: 1280, height: 720, ...EXPORT_PRESETS[0].settings,
  });
  expect(create).toHaveBeenCalled();
  expect(reports[0]?.message).toContain("worker");
  expect(reports[0]?.cause).toBe(failure);
  expect(events.finished()?.tabError).toBe("QuotaExceededError");
});

test("a browser export the tab and the worker both fail names both failures, their cause and the free storage", async () => {
  const mode = spyOn(backend, "getBackend").mockReturnValue(exportBackend("browser"));
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  // A failure with no name of its own still has to say what it was.
  const tabFailure = Object.assign(new Error("Encoder gave up."), { name: "" });
  const render = spyOn(exportClient, "runBrowserExport").mockImplementation(async () => {
    throw tabFailure;
  });
  const uploadFailure = new UserError("upload_failed", "Upload failed.", { status: 403 });
  uploadFailure.cause = Object.assign(new Error("The storage answered 403 SignatureDoesNotMatch."), { name: "SignatureDoesNotMatch" });
  const borrowed = spyOn(exportClient, "runBrowserExportInCloud").mockImplementation(async () => {
    throw uploadFailure;
  });
  const storage = Object.getOwnPropertyDescriptor(navigator, "storage");
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { estimate: async () => ({ quota: 300 * 1024 ** 2, usage: 100 * 1024 ** 2 }) },
  });
  restores.push(
    () => mode.mockRestore(), () => probe.mockRestore(), () => render.mockRestore(), () => borrowed.mockRestore(),
    () => (storage ? Object.defineProperty(navigator, "storage", storage) : Reflect.deleteProperty(navigator, "storage")),
  );
  const reports = sinkReports();
  const events = captured();
  feed();

  await useExports.getState().start("project", useEditor.getState(), {
    width: 1280, height: 720, ...EXPORT_PRESETS[0].settings,
  });
  const finished = events.finished();
  expect(finished?.result).toBe("failed");
  expect(finished?.error).toBe("upload_failed");
  expect(finished?.tabError).toBe("Error");
  expect(finished?.freeStorageMb).toBe(200);
  expect(finished?.errorCause).toBe("SignatureDoesNotMatch");
  expect(finished?.errorStatus).toBe(403);
  expect(reports.map((r) => r.cause)).toEqual([tabFailure, uploadFailure]);
});

test("a paced poll reads the cloud feed at most every few seconds; a direct refresh always does", async () => {
  feed();
  const cloud = exportBackend("cloud").fetch as unknown as { mock: { calls: unknown[] } };
  await useExports.getState().refresh();
  await useExports.getState().refresh("paced");
  expect(cloud.mock.calls.length).toBe(1);
  await useExports.getState().refresh();
  expect(cloud.mock.calls.length).toBe(2);
});

test("a finished tab render reports its wait and its stage times", async () => {
  const mode = spyOn(backend, "getBackend").mockReturnValue(exportBackend("cloud"));
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  const timing = { frames: 1800, spanSec: 30, audioMs: 400, prepareMs: 900, drawMs: 52_000, decodeMs: 31_000, encodeMs: 7_000, finalizeMs: 120 };
  const render = spyOn(exportClient, "runBrowserExport").mockImplementation(async (_id, _doc, _settings, opts) => {
    opts?.onTiming?.(timing);
    return "done";
  });
  restores.push(() => mode.mockRestore(), () => probe.mockRestore(), () => render.mockRestore());
  const events = captured();
  feed();

  await useExports.getState().start("project", useEditor.getState(), {
    width: 1280, height: 720, ...EXPORT_PRESETS[0].settings,
  });
  const finished = events.finished();
  expect(finished).toMatchObject({ result: "done", ...timing });
  expect(finished?.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(typeof finished?.cores).toBe("number");
  expect(typeof finished?.hwEncoder).toBe("boolean");
});

// One plain clip: a cut whose render needs no overlay uploads.
const oneClip: ExportDoc = {
  aspect: "16:9",
  assets: [{
    id: "v", fileName: "v.mp4", name: "V", type: "video", duration: 2, width: 1280, height: 720, url: "",
    color: { matrix: "bt709", fullRange: false, bitDepth: 8, detected: "rec709" },
  } as MediaAsset],
  clips: [{ id: "c", assetId: "v", track: 0, start: 0, in: 0, out: 1, muted: true } as VideoClip],
  audioClips: [],
  overlays: [],
  subtitles: { cues: [], showOnVideo: false, showOnTimeline: false } as ExportDoc["subtitles"],
};

test("a tab render that fails after another project opened goes to its own project's worker", async () => {
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  const render = spyOn(exportClient, "runBrowserExport").mockImplementation(async () => {
    // The person opened a project stored in this browser while this one rendered.
    backend.bindCutMode("browser");
    throw new Error("Encoder gave up.");
  });
  const posted: string[] = [];
  const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posted.push(url);
    return Response.json({ id: "queued" });
  }) as typeof fetch);
  restores.push(
    () => probe.mockRestore(), () => render.mockRestore(), () => fetcher.mockRestore(), () => backend.releaseCutMode(),
  );
  const reports = sinkReports();
  const events = captured();
  feed([{ id: "queued", projectId: "project", residency: "cloud", status: "queued", progress: 0 }]);

  backend.bindCutMode("cloud");
  await useExports.getState().start("project", oneClip, { width: 1280, height: 720, ...EXPORT_PRESETS[0].settings });
  expect(posted).toEqual(["/api/cut-cloud/export"]);
  expect(events.finished()).toMatchObject({ result: "queued", residency: "cloud" });
  expect(reports.map((r) => r.message)).toEqual(["[cut] the tab's export failed; the worker renders it instead"]);
  expect(useExports.getState().local).toEqual([]);
});

for (const residency of ["local", "cloud"] as const) {
  for (const inBrowser of [true, false]) {
    test(`${residency}: a deleted project ends the export with that answer (${inBrowser ? "tab" : "machine"} render)`, async () => {
      const asked: string[] = [];
      const mode = spyOn(backend, "getBackend").mockReturnValue({
        ...exportBackend(residency),
        fetch: async (path: string) => {
          asked.push(path);
          return Response.json({ error: "Project not found.", code: "project_not_found", params: {} }, { status: 400 });
        },
      });
      const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(inBrowser);
      const features = spyOn(api, "engineFeatures").mockResolvedValue(new Set(["color.v2", "export.name"]) as never);
      restores.push(() => mode.mockRestore(), () => probe.mockRestore(), () => features.mockRestore());
      const reports = sinkReports();
      const events = captured();
      feed();

      await useExports.getState().start("project", oneClip, { width: 1280, height: 720, ...EXPORT_PRESETS[0].settings });
      // One ask: every renderer behind the project would answer the same.
      expect(asked.length).toBe(1);
      expect(reports).toEqual([]);
      expect(events.finished()).toMatchObject({ result: "failed", error: "project_not_found" });
      expect(useExports.getState().local[0]).toMatchObject({ status: "error", errorCode: "project_not_found" });
    });
  }
}

test("a cloud tab render canceled from another dock ends there: no report, no worker render", async () => {
  const asked: string[] = [];
  const mode = spyOn(backend, "getBackend").mockReturnValue({
    ...exportBackend("cloud"),
    fetch: async (path: string) => {
      asked.push(path);
      if (path.endsWith("/presign")) {
        return Response.json({ jobId: "claimed", url: "https://storage.test/put", outName: "export.mp4", type: "video/mp4" });
      }
      if (path.endsWith("/complete")) {
        return Response.json({ error: "Export canceled.", code: "export_canceled", params: {} }, { status: 400 });
      }
      return Response.json({ ok: true });
    },
  });
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  const render = spyOn(exportRender, "renderProjectToMp4").mockResolvedValue({
    file: new File(["mp4"], "export.mp4"), discard: async () => {},
  } as Awaited<ReturnType<typeof exportRender.renderProjectToMp4>>);
  const upload = spyOn(media, "putSignedResending").mockResolvedValue(undefined);
  restores.push(() => mode.mockRestore(), () => probe.mockRestore(), () => render.mockRestore(), () => upload.mockRestore());
  const reports = sinkReports();
  const events = captured();
  feed();

  await useExports.getState().start("project", oneClip, { width: 1280, height: 720, ...EXPORT_PRESETS[0].settings });
  expect(asked).toContain("/api/cut/export/client/complete");
  expect(asked).not.toContain("/api/cut/export");
  expect(reports).toEqual([]);
  expect(events.finished()).toMatchObject({ result: "cancelled", renderer: "tab" });
  expect(useExports.getState().local).toEqual([]);
  expect(useExports.getState().rendering).toEqual([]);
});

test("a cloud tab render whose completion drops asks again and keeps its file", async () => {
  const asked: string[] = [];
  const mode = spyOn(backend, "getBackend").mockReturnValue({
    ...exportBackend("cloud"),
    fetch: async (path: string) => {
      asked.push(path);
      if (path.endsWith("/presign")) {
        return Response.json({ jobId: "claimed", url: "https://storage.test/put", outName: "export.mp4", type: "video/mp4" });
      }
      if (path.endsWith("/complete") && asked.filter((p) => p === path).length === 1) {
        throw new TypeError("Failed to fetch");
      }
      return Response.json({ id: "claimed" });
    },
  });
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(true);
  const render = spyOn(exportRender, "renderProjectToMp4").mockResolvedValue({
    file: new File(["mp4"], "export.mp4"), discard: async () => {},
  } as Awaited<ReturnType<typeof exportRender.renderProjectToMp4>>);
  const upload = spyOn(media, "putSignedResending").mockResolvedValue(undefined);
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
    queueMicrotask(run);
    return 0;
  }) as unknown as typeof setTimeout);
  restores.push(
    () => mode.mockRestore(), () => probe.mockRestore(), () => render.mockRestore(), () => upload.mockRestore(), () => timers.mockRestore(),
  );
  const reports = sinkReports();
  const events = captured();
  feed();

  await useExports.getState().start("project", oneClip, { width: 1280, height: 720, ...EXPORT_PRESETS[0].settings });
  expect(asked.filter((p) => p.endsWith("/complete")).length).toBe(2);
  expect(asked).not.toContain("/api/cut/export");
  expect(reports).toEqual([]);
  expect(events.finished()).toMatchObject({ result: "done", renderer: "tab" });
});

test("a borrowed worker render the person cancels leaves no row and no report", async () => {
  const mode = spyOn(backend, "getBackend").mockReturnValue(exportBackend("browser"));
  const probe = spyOn(exportRender, "canRenderInBrowser").mockResolvedValue(false);
  const borrowed = spyOn(exportClient, "runBrowserExportInCloud").mockImplementation(async () => {
    // The status poll words a stop with its catalog code.
    throw new UserError("export_canceled", "Export canceled.");
  });
  restores.push(() => mode.mockRestore(), () => probe.mockRestore(), () => borrowed.mockRestore());
  const reports = sinkReports();
  const events = captured();
  feed();

  await useExports.getState().start("project", oneClip, { width: 1280, height: 720, ...EXPORT_PRESETS[0].settings });
  expect(reports).toEqual([]);
  expect(events.finished()).toMatchObject({ result: "cancelled", renderer: "machine" });
  expect(useExports.getState().local).toEqual([]);
});
