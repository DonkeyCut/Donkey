import { afterAll, describe, expect, spyOn, test } from "bun:test";

import { stubModule } from "@/lib/testing/stubModule";
import { bindFailureSink } from "./report";
import { useEditor } from "./store";
import type { MediaAsset } from "./types";
import { SIGNATURE_SIZE } from "./watch/types";

// The strip's reads decode; the scene probe's small reads hit a decoder that
// gives up partway: "EncodingError: Decoding task did not complete".
let probeReads = 0;
await stubModule<typeof import("./mediaRead")>("./mediaRead", import.meta.url, {
  withMedia: (async (_src: unknown, fn: (input: unknown) => Promise<unknown>) => fn({})) as never,
  videoTrackOf: (async () => ({})) as never,
  readMediaFileSize: async () => 1234,
});
await stubModule<typeof import("./baseFrame")>("./baseFrame", import.meta.url, {
  baseFramesAt: async function* (_url: string, times: number[], size?: { height?: number }) {
    if (size?.height === SIGNATURE_SIZE) {
      probeReads++;
      throw new DOMException("Decoding task did not complete", "EncodingError");
    }
    for (let i = 0; i < times.length; i++) yield { canvas: {} } as never;
  },
});
await stubModule<typeof import("./raster")>("./raster", import.meta.url, {
  rasterCanvasToDataUrl: async () => "data:image/jpeg;base64,tile",
  createRasterCanvas: (() => ({ getContext: () => ({}) })) as never,
});
await stubModule<typeof import("./mediaProxy")>("./mediaProxy", import.meta.url, {
  ensureProxy: async () => {},
  awaitsCompat: async () => false,
});

const { enrichAsset } = await import("./media");

const reported: Error[] = [];
bindFailureSink((error) => reported.push(error));

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => {
  warn.mockRestore();
});

const clip = (): MediaAsset => ({
  id: "v1",
  fileName: "recap.mp4",
  name: "recap.mp4",
  type: "video",
  duration: 20,
  url: "stored:p1/recap.mp4",
  peaks: [],
  color: { matrix: "bt709", fullRange: false, bitDepth: 8, detected: "rec709", codec: "avc1" },
});

const live = () => useEditor.getState().assets.find((a) => a.id === "v1");

/** Let the probe that runs behind the enrich settle. */
async function settle(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe("a decoder that gives up on the scene probe", () => {
  test("keeps the strip, reports nothing, and is not probed again this session", async () => {
    useEditor.setState({ projectId: "p1", readOnly: false, playing: false, assets: [clip()] });

    await enrichAsset(clip());
    await settle(() => probeReads > 0 && warn.mock.calls.length > 0);

    expect(live()?.thumbs?.length).toBeGreaterThan(0);
    expect(reported).toEqual([]);

    // The next open finds a complete strip with no cuts and leaves it be.
    const reads = probeReads;
    await enrichAsset(live()!);
    await settle(() => false);
    expect(probeReads).toBe(reads);
    expect(reported).toEqual([]);
  });
});
