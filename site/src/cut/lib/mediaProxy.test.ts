import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { stubModule } from "@/lib/testing/stubModule";
import type { CutBackend } from "./backend/types";
import type { MediaAsset } from "./types";

let features = new Set<string>();
await stubModule("./api", import.meta.url, {
  engineFeatures: async () => features as ReadonlySet<string>,
});
await stubModule("./mediaSync", import.meta.url, {
  storedMediaUrl: async (projectId: string, fileName: string) => `stored:${projectId}/${fileName}`,
});
let storedReads = true;
/** The codec the stored proxy file carries: the worker's and the Mac's are
 * HEVC; a page without HEVC builds AV1 or VP9. */
let proxyCodec: "hevc" | "av1" = "hevc";
await stubModule<typeof import("./mediaRead")>("./mediaRead", import.meta.url, {
  probeMediaFile: (async () => {
    if (!storedReads) throw new Error("gone");
    return { hasVideo: true };
  }) as never,
  withMedia: (async (_src: unknown, fn: (input: unknown) => Promise<unknown>) =>
    fn({ canRead: async () => storedReads })) as never,
  hasUndecodableVideo: async () => proxyCodec === "hevc" && !hevc,
});
/** The stream of the master this browser cannot decode, per asset id. */
let compatNeeds: Record<string, "audio" | "video"> = {};
await stubModule<typeof import("./codecSupport")>("./codecSupport", import.meta.url, {
  compatNeedOf: (async (asset: { id?: string }) => compatNeeds[asset.id ?? ""] ?? null) as never,
});
const staged: { name: string; cover: string }[] = [];
await stubModule<typeof import("./cloudLibraryUpload")>("./cloudLibraryUpload", import.meta.url, {
  compatInTheCloud: async (file: File, cover: string) => {
    staged.push({ name: file.name, cover });
    return new Blob(["webm"], { type: "video/webm" });
  },
});
const enriched: string[] = [];
const stored: string[] = [];
await stubModule<typeof import("./media")>("./media", import.meta.url, {
  enrichAsset: (async (asset: MediaAsset) => void enriched.push(asset.id)) as never,
  uploadProjectMediaTo: (async (_b: unknown, _p: string, _blob: Blob, name: string) => (stored.push(name), name)) as never,
});
const { ensureProxy, HEAVY_PROXY_MAX_HEIGHT, needsProxy, proxyUndecodable, proxyUnreadable, useProxyJobs } = await import("./mediaProxy");
const { coveredSrc } = await import("./mediaRead");
const { useEditor } = await import("./store");

const prores = (id: string, extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id,
  fileName: `${id}.MOV`,
  name: `${id}.MOV`,
  type: "video",
  duration: 4,
  url: `https://example.test/${id}.MOV`,
  color: { matrix: "bt2020nc", fullRange: false, bitDepth: 10, detected: "apple-log", codec: "apch" },
  ...extra,
});

/** A Pexels-style H.264 master: 4K at about 20 Mbps unless told otherwise. */
const h264 = (id: string, extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id,
  fileName: `${id}.mp4`,
  name: `${id}.mp4`,
  type: "video",
  duration: 10,
  width: 3840,
  height: 2160,
  sizeBytes: 25_000_000,
  url: `https://example.test/${id}.mp4`,
  color: { matrix: "bt709", fullRange: false, bitDepth: 8, detected: "rec709", codec: "avc1" },
  ...extra,
});

/** What the browser answers when asked whether it decodes the proxy's HEVC. */
let hevc = true;
// The suite shares one global scope, so the stand-in comes out after this
// file: left in, every later file's H.264 probe reads as decodable.
const decoder = globalThis as { VideoDecoder?: unknown };
const realDecoder = Object.getOwnPropertyDescriptor(decoder, "VideoDecoder");
decoder.VideoDecoder = {
  isConfigSupported: async () => ({ supported: hevc }),
};
afterAll(() => {
  if (realDecoder) {
    Object.defineProperty(decoder, "VideoDecoder", realDecoder);
    return;
  }
  delete decoder.VideoDecoder;
});

function backend(kind: CutBackend["kind"], answer: (path: string, body: unknown) => Response) {
  const calls: { path: string; body: unknown }[] = [];
  const fetch = mock(async (path: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, body });
    return answer(path, body);
  });
  return { api: { kind, caps: {}, fetch, url: (p: string) => p } as unknown as CutBackend, calls };
}

afterEach(() => {
  useProxyJobs.setState({ jobs: {} });
  useEditor.setState({ projectId: null, assets: [], readOnly: false });
});

describe("needsProxy", () => {
  test("a ProRes video without a proxy needs one; everything else does not", () => {
    expect(needsProxy(prores("a"))).toBe(true);
    expect(needsProxy(prores("a", { proxy: { fileName: "a.proxy.mp4", sizeBytes: 1 } }))).toBe(false);
    expect(needsProxy(prores("a", { color: { matrix: "bt709", fullRange: false, bitDepth: 8, detected: "rec709", codec: "avc1" } }))).toBe(false);
    expect(needsProxy(prores("a", { color: undefined }))).toBe(false);
    expect(needsProxy(prores("a", { type: "audio" }))).toBe(false);
  });

  // A fast cut streamed from the cloud opens a new file at every cut, and a
  // 4K or high-bitrate master takes longer to reach its frame than the shot
  // lasts. Its preview reads a lighter copy; a file on this machine, read
  // off its own disk, does not need one.
  test("a heavy streamed video needs one: over 1080p, or over the bitrate line", () => {
    expect(needsProxy(h264("uhd"), true)).toBe(true);
    expect(needsProxy(h264("qhd", { width: 2560, height: 1440, sizeBytes: 5_000_000 }), true)).toBe(true);
    expect(needsProxy(h264("dense", { width: 1920, height: 1080, sizeBytes: 22_000_000 }), true)).toBe(true);
  });

  test("a light streamed video, or any video read off this machine, does not", () => {
    expect(needsProxy(h264("hd", { width: 1920, height: 1080, sizeBytes: 7_000_000 }), true)).toBe(false);
    expect(needsProxy(h264("wide", { width: 2048, height: 1080, sizeBytes: 6_000_000 }), true)).toBe(false);
    expect(needsProxy(h264("uhd"))).toBe(false);
    expect(needsProxy(h264("uhd", { proxy: { fileName: "uhd.mp4.light.mp4", sizeBytes: 1 } }), true)).toBe(false);
  });

  // The first heavy proxies were built at the account's quality with no
  // ceiling, and a dense 1080p master came back heavier than itself (20 Mbps
  // over 14). A heavy video's proxy is the capped light copy; one carrying
  // the old full-quality proxy asks again, and gets the light one.
  test("a heavy streamed video on the old full-quality proxy needs the light one", () => {
    expect(needsProxy(h264("uhd", { proxy: { fileName: "uhd.proxy.mp4", sizeBytes: 1 } }), true)).toBe(true);
    expect(needsProxy(h264("uhd", { proxy: { fileName: "uhd.mp4.light-1.mp4", sizeBytes: 1 } }), true)).toBe(false);
    // ProRes keeps its own proxy, wherever it plays.
    expect(needsProxy(prores("a", { proxy: { fileName: "a.proxy.mp4", sizeBytes: 1 } }), true)).toBe(false);
  });
});

describe("ensureProxy", () => {
  test("a Mac project asks its engine and writes the proxy onto the asset", async () => {
    features = new Set(["media.proxy"]);
    const asset = prores("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({ fileName: "a.proxy.mp4", sizeBytes: 321, width: 64, height: 64 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0].path).toBe("/api/cut/projects/p/proxy");
    const body = b.calls[0].body as { file: string; maxHeight: number; crf: number };
    expect(body.file).toBe("a.MOV");
    expect(body.maxHeight).toBeGreaterThan(0);
    expect(body.crf).toBeGreaterThanOrEqual(0);
    const after = useEditor.getState().assets[0];
    expect(after.proxy).toEqual({ fileName: "a.proxy.mp4", sizeBytes: 321 });
    expect(after.proxyUrl).toBe("stored:p/a.proxy.mp4");
    expect(useProxyJobs.getState().jobs.a).toBeUndefined();
  });

  test("an engine without the route makes none, and the panel is told", async () => {
    features = new Set();
    const asset = prores("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({}));
    await ensureProxy("p", asset, b.api);
    expect(b.calls).toHaveLength(0);
    expect(useEditor.getState().assets[0].proxy).toBeUndefined();
    expect(useProxyJobs.getState().jobs.a).toEqual({ kind: "none" });
  });

  test("a cloud project takes a proxy the worker already built", async () => {
    const asset = prores("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({ fileName: "a.proxy.mp4", sizeBytes: 9 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0]).toEqual({ path: "/api/cut/projects/p/proxy", body: { file: "a.MOV" } });
    expect(useEditor.getState().assets[0].proxy).toEqual({ fileName: "a.proxy.mp4", sizeBytes: 9 });
  });

  test("a heavy cloud video asks the worker for a copy no taller than 1080p", async () => {
    hevc = true;
    const asset = h264("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({ fileName: "a.proxy.mp4", sizeBytes: 9 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0]).toEqual({ path: "/api/cut/projects/p/proxy", body: { file: "a.mp4", maxHeight: HEAVY_PROXY_MAX_HEIGHT } });
    expect(HEAVY_PROXY_MAX_HEIGHT).toBeLessThanOrEqual(1080);
    expect(useEditor.getState().assets[0].proxy).toEqual({ fileName: "a.proxy.mp4", sizeBytes: 9 });
  });

  test("a browser that cannot play the proxy's HEVC keeps the master and builds nothing", async () => {
    hevc = false;
    const asset = h264("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({ fileName: "a.proxy.mp4", sizeBytes: 9 }));
    await ensureProxy("p", asset, b.api);
    hevc = true;
    expect(b.calls).toHaveLength(0);
    expect(useEditor.getState().assets[0].proxy).toBeUndefined();
  });

  test("a heavy video in a Mac project is left alone", async () => {
    features = new Set(["media.proxy"]);
    const b = backend("local", () => Response.json({}));
    await ensureProxy("p", h264("a"), b.api);
    expect(b.calls).toHaveLength(0);
  });

  test("a failure leaves the asset on the master and says why", async () => {
    features = new Set(["media.proxy"]);
    const asset = prores("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({ error: "ffmpeg fell over" }, { status: 500 }));
    await ensureProxy("p", asset, b.api);
    expect(useEditor.getState().assets[0].proxy).toBeUndefined();
    expect(useProxyJobs.getState().jobs.a).toEqual({ kind: "failed", error: "ffmpeg fell over" });
  });

  test("a viewer of a shared project builds none: there is nowhere to put it", async () => {
    const asset = prores("a");
    useEditor.setState({ projectId: "p", readOnly: true, assets: [asset] });
    const b = backend("shared", () => Response.json({ error: "Not found." }, { status: 404 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls).toEqual([]);
    expect(useProxyJobs.getState().jobs.a).toBeUndefined();
  });

  test("an asset still uploading, or one with a proxy, is left alone", async () => {
    features = new Set(["media.proxy"]);
    const b = backend("local", () => Response.json({}));
    await ensureProxy("p", prores("a", { upload: { progress: 0.5 } }), b.api);
    await ensureProxy("p", prores("b", { proxy: { fileName: "b.proxy.mp4", sizeBytes: 1 } }), b.api);
    expect(b.calls).toHaveLength(0);
  });
});

describe("compat proxy", () => {
  // A browser that cannot decode a master's H.264 or AAC reads that stream
  // from a compat proxy, built where the project's media is.
  afterEach(() => {
    compatNeeds = {};
    staged.length = 0;
    enriched.length = 0;
    stored.length = 0;
  });

  test("a cloud project asks the worker for the cover and reads the stream from it", async () => {
    compatNeeds = { a: "video" };
    const asset = h264("a", { width: 1280, height: 720, sizeBytes: 2_000_000 });
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({ fileName: "a.mp4.compat.webm", sizeBytes: 9 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0]).toEqual({ path: "/api/cut/projects/p/proxy", body: { file: "a.mp4", compat: "video" } });
    expect(useEditor.getState().assets[0].proxy).toEqual({ fileName: "a.mp4.compat.webm", sizeBytes: 9 });
    // The strip waited on the proxy, and reads it now.
    expect(enriched).toEqual(["a"]);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(coveredSrc("video", asset.url)).toBe("stored:p/a.mp4.compat.webm");
    expect(coveredSrc("audio", asset.url)).toBe("stored:p/a.mp4.compat.webm");
  });

  test("an ask that arrives while one runs goes again once it lands", async () => {
    // The enrich asks at open and builds the preview proxy; the strip then
    // finds the picture undecodable here and asks for a cover mid-build.
    hevc = true;
    const asset = h264("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    let land!: () => void;
    const landed = new Promise<void>((r) => (land = r));
    const b = backend("cloud", ((_path: string, body: { compat?: string }) =>
      body.compat
        ? Response.json({ fileName: "a.mp4.compat.light.webm", sizeBytes: 9 })
        : landed.then(() => Response.json({ fileName: "a.mp4.light.mp4", sizeBytes: 9 }))) as never);
    const first = ensureProxy("p", asset, b.api);
    await new Promise((r) => setTimeout(r, 0));

    compatNeeds = { a: "video" };
    await ensureProxy("p", asset, b.api);
    land();
    await first;
    for (let i = 0; i < 20 && b.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 0));

    expect(b.calls[1]?.body).toEqual({ file: "a.mp4", compat: "video", maxHeight: HEAVY_PROXY_MAX_HEIGHT });
  });

  test("a heavy cloud video gets the light cover", async () => {
    compatNeeds = { a: "audio" };
    const asset = h264("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({ fileName: "a.mp4.compat.light.mp4", sizeBytes: 9 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0].body).toEqual({ file: "a.mp4", compat: "audio", maxHeight: HEAVY_PROXY_MAX_HEIGHT });
    await new Promise((r) => setTimeout(r, 0));
    // Only the sound reads from the proxy; this browser decodes the picture.
    expect(coveredSrc("audio", asset.url)).toBe("stored:p/a.mp4.compat.light.mp4");
    expect(coveredSrc("video", asset.url)).toBe(asset.url);
  });

  test("a Mac project asks its engine, and an older engine makes none", async () => {
    compatNeeds = { a: "audio" };
    features = new Set(["media.proxy", "media.compat"]);
    const asset = h264("a");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({ fileName: "a.mp4.compat.mp4", sizeBytes: 4 }));
    await ensureProxy("p", asset, b.api);
    expect(b.calls[0].body).toMatchObject({ file: "a.mp4", compat: "audio" });

    features = new Set(["media.proxy"]);
    useEditor.setState({ projectId: "p", assets: [h264("b")] });
    compatNeeds = { b: "audio" };
    const old = backend("local", () => Response.json({}));
    await ensureProxy("p", h264("b"), old.api);
    expect(old.calls).toHaveLength(0);
    expect(useProxyJobs.getState().jobs.b).toEqual({ kind: "none" });
  });

  test("a browser project borrows the worker through the cloud shelf and stores the cover itself", async () => {
    compatNeeds = { a: "video" };
    const asset = h264("a", { url: "blob:a" });
    useEditor.setState({ projectId: "p", assets: [asset] });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("master")) as unknown as typeof fetch;
    try {
      await ensureProxy("p", asset, backend("browser", () => Response.json({})).api);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(staged).toEqual([{ name: "a.mp4", cover: "video" }]);
    expect(stored).toEqual(["a.mp4.compat.webm"]);
    expect(useEditor.getState().assets[0].proxy?.fileName).toBe("a.mp4.compat.webm");
  });

  test("a Mac project's picture cover is built by the worker and stored on the Mac", async () => {
    // The Mac's ffmpeg carries no VP9 encoder, so only a sound cover is the engine's.
    compatNeeds = { a: "video" };
    features = new Set(["media.proxy", "media.compat"]);
    const asset = h264("a", { url: "http://127.0.0.1:41417/file?p=a.mp4" });
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({}));
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("master")) as unknown as typeof fetch;
    try {
      await ensureProxy("p", asset, b.api);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(b.calls).toHaveLength(0);
    expect(staged).toEqual([{ name: "a.mp4", cover: "video" }]);
    expect(stored).toEqual(["a.mp4.compat.webm"]);
    expect(useEditor.getState().assets[0].proxy?.fileName).toBe("a.mp4.compat.webm");
  });

  test("a cover already on the asset is kept; a VP9 cover carries the sound too", async () => {
    compatNeeds = { a: "audio" };
    const b = backend("cloud", () => Response.json({}));
    await ensureProxy("p", h264("a", { width: 1280, height: 720, sizeBytes: 2_000_000, proxy: { fileName: "a.mp4.compat.webm", sizeBytes: 1 } }), b.api);
    expect(b.calls).toHaveLength(0);
  });
});

describe("proxyUnreadable", () => {
  // A doc can name a proxy whose file is not there (a copy made before
  // proxies travelled, a file lost from storage). The reader that failed to
  // open it hands it here: the asset drops back to the master at once, and
  // the project heals it once.
  const broken = (id: string) =>
    prores(id, { proxy: { fileName: `${id}.proxy.mp4`, sizeBytes: 3 }, proxyUrl: `https://example.test/${id}.proxy.mp4` });

  test("a proxy whose file is gone comes off the asset and is made again", async () => {
    features = new Set(["media.proxy"]);
    storedReads = false;
    const asset = broken("gone");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({ fileName: "gone.proxy.mp4", sizeBytes: 44 }));
    const healed = proxyUnreadable(asset, b.api);
    // The master plays from the moment the reader gives up.
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    await healed;
    expect(b.calls[0].path).toBe("/api/cut/projects/p/proxy");
    expect(useEditor.getState().assets[0].proxy).toEqual({ fileName: "gone.proxy.mp4", sizeBytes: 44 });
    storedReads = true;
  });

  test("a proxy that still reads comes back under a fresh address, unbuilt", async () => {
    storedReads = true;
    const asset = broken("lapsed");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({}));
    await proxyUnreadable(asset, b.api);
    expect(b.calls).toHaveLength(0);
    expect(useEditor.getState().assets[0].proxy).toEqual(asset.proxy!);
    expect(useEditor.getState().assets[0].proxyUrl).toBe("stored:p/lapsed.proxy.mp4");
  });

  test("heals once a session: a second failure leaves the master playing", async () => {
    storedReads = true;
    const asset = broken("twice");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({}));
    await proxyUnreadable(asset, b.api);
    const back = useEditor.getState().assets[0];
    await proxyUnreadable(back, b.api);
    expect(useEditor.getState().assets[0].proxy).toBeUndefined();
  });

  test("a browser that cannot decode the proxy plays the master and leaves the doc's proxy alone", async () => {
    // Firefox has no HEVC: the proxy is fine, only this page cannot play it.
    // Dropping it from the doc would take it from every other viewer too.
    hevc = false;
    const asset = broken("nohevc");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("cloud", () => Response.json({}));
    await proxyUnreadable(asset, b.api);
    expect(useEditor.getState().assets[0].proxy).toEqual(asset.proxy!);
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    expect(b.calls).toHaveLength(0);
    // A link refresh re-mints the master's address but keeps the proxy off.
    useEditor.getState().applyMediaUrls(new Map([["nohevc.MOV", "https://x/m"], ["nohevc.proxy.mp4", "https://x/p"]]));
    expect(useEditor.getState().assets[0].url).toBe("https://x/m");
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    hevc = true;
  });

  test("a browser project's own proxy still heals on a browser with no HEVC", async () => {
    // The page built it (AV1 or VP9 where HEVC is missing), so it decodes
    // here; a failure means the file, and the usual drop and heal apply.
    hevc = false;
    proxyCodec = "av1";
    storedReads = true;
    const asset = broken("pagebuilt");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("browser", () => Response.json({}));
    await proxyUnreadable(asset, b.api);
    expect(useEditor.getState().assets[0].proxyUrl).toBe("stored:p/pagebuilt.proxy.mp4");
    hevc = true;
    proxyCodec = "hevc";
  });

  test("a Mac project's HEVC proxy stays on the doc in a browser with no HEVC", async () => {
    // The engine encodes HEVC, and a Mac project opens in any browser on
    // that Mac: Firefox cannot play the proxy, Safari still can.
    features = new Set(["media.proxy"]);
    hevc = false;
    const asset = broken("machevc");
    useEditor.setState({ projectId: "p", assets: [asset] });
    const b = backend("local", () => Response.json({ fileName: "machevc.proxy.mp4", sizeBytes: 9 }));
    await proxyUnreadable(asset, b.api);
    expect(useEditor.getState().assets[0].proxy).toEqual(asset.proxy!);
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    expect(b.calls).toHaveLength(0);
    hevc = true;
  });

  test("a shared view drops the proxy for itself and builds nothing", async () => {
    const asset = broken("viewer");
    useEditor.setState({ projectId: "p", assets: [asset], readOnly: true });
    const b = backend("local", () => Response.json({}));
    await proxyUnreadable(asset, b.api);
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    expect(b.calls).toHaveLength(0);
  });
});

describe("proxyUndecodable", () => {
  const held = (id: string) =>
    h264(id, { proxy: { fileName: `${id}.mp4.light.mp4`, sizeBytes: 3 }, proxyUrl: `https://example.test/${id}.light.mp4` });

  test("the master plays here, and the doc keeps its proxy", () => {
    const asset = held("deadhevc");
    useEditor.setState({ projectId: "p", assets: [asset] });
    proxyUndecodable(asset);
    expect(useEditor.getState().assets[0].proxyUrl).toBeUndefined();
    expect(useEditor.getState().assets[0].proxy).toEqual(asset.proxy!);
  });

  test("a proxy replaced since the reader tried it stays", () => {
    const asset = held("replaced");
    useEditor.setState({ projectId: "p", assets: [{ ...asset, proxyUrl: "https://example.test/new.webm" }] });
    proxyUndecodable(asset);
    expect(useEditor.getState().assets[0].proxyUrl).toBe("https://example.test/new.webm");
  });

  test("a cover that lands after it follows the link refresh", async () => {
    // The master turned out undecodable too, and its cover took the slot.
    const asset = held("covered");
    useEditor.setState({ projectId: "p", assets: [asset] });
    proxyUndecodable(asset);
    compatNeeds = { covered: "video" };
    const b = backend("cloud", () => Response.json({ fileName: "covered.mp4.compat.light.webm", sizeBytes: 5 }));
    await ensureProxy("p", useEditor.getState().assets[0], b.api);
    compatNeeds = {};

    useEditor.getState().applyMediaUrls(new Map([["covered.mp4.compat.light.webm", "https://x/fresh"]]));
    expect(useEditor.getState().assets[0].proxyUrl).toBe("https://x/fresh");
  });
});

describe("the in-page proxy's muxer", () => {
  // The page writes the proxy to disk while it encodes. What it holds between
  // writes is one chunk, whatever the master's length, and the header it
  // reserved up front makes the finished file read from its start.
  test("streams the file out a bounded chunk at a time and reads back", async () => {
    const { EncodedPacket, EncodedVideoPacketSource, Input, BufferSource, MP4 } = await import("mediabunny");
    const { PROXY_WRITE_CHUNK, proxyOutput, proxyPacketBudget } = await import("./proxyEncode");
    const file = new Uint8Array(64 * 1024 * 1024);
    let size = 0;
    let written = 0;
    let largestWrite = 0;
    const writable = new WritableStream<{ type: "write"; data: Uint8Array; position: number }>({
      write(chunk) {
        file.set(chunk.data, chunk.position);
        size = Math.max(size, chunk.position + chunk.data.byteLength);
        written += chunk.data.byteLength;
        largestWrite = Math.max(largestWrite, chunk.data.byteLength);
      },
    });
    const frames = 240;
    const frameBytes = 128 * 1024;
    const output = proxyOutput(writable);
    const source = new EncodedVideoPacketSource("vp9");
    output.addVideoTrack(source, { maximumPacketCount: proxyPacketBudget(frames, 8, 0).video });
    await output.start();
    let writtenMidway = 0;
    for (let i = 0; i < frames; i++) {
      const packet = new EncodedPacket(new Uint8Array(frameBytes).fill(i & 0xff), i === 0 ? "key" : "delta", i / 30, 1 / 30);
      await source.add(packet, i === 0 ? { decoderConfig: { codec: "vp09.02.51.10", codedWidth: 64, codedHeight: 64 } } : undefined);
      if (i === frames / 2) writtenMidway = written;
    }
    await output.finalize();
    // Half the frames in, most of their bytes are already on disk.
    expect(writtenMidway).toBeGreaterThan((frames / 2) * frameBytes - 2 * PROXY_WRITE_CHUNK);
    expect(largestWrite).toBeLessThanOrEqual(PROXY_WRITE_CHUNK);
    const input = new Input({ source: new BufferSource(file.slice(0, size).buffer), formats: [MP4] });
    const track = await input.getPrimaryVideoTrack();
    expect(track).not.toBeNull();
    expect((await track!.computePacketStats()).packetCount).toBe(frames);
    // Fast start: the header sits ahead of the media.
    const text = new TextDecoder("latin1").decode(file.slice(0, 64 * 1024));
    expect(text.indexOf("moov")).toBeGreaterThan(-1);
    expect(text.indexOf("moov")).toBeLessThan(text.indexOf("mdat"));
  });
});
