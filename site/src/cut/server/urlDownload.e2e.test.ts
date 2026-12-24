import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { download, playableMedia } from "./urlDownload";
import { videoDimensions } from "./util";

// What a link import lands has to play on every surface it reaches: the
// phone's viewer and the Mac's player go through AVFoundation, which decodes
// H.264 and nothing like VP9 or AV1. This hands the gate real files in the
// codecs those sites actually serve and checks what comes out the other side.

const available = (cmd: string) =>
  spawnSync(cmd, ["-version"], { stdio: "ignore" }).status === 0;
const tools = available("ffmpeg") && available("ffprobe");

const ff = (args: string[]) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed:\n${r.stderr}`);
};

const probe = (file: string) => {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt", "-of", "json", file],
    { encoding: "utf8" }
  );
  const streams = (JSON.parse(r.stdout).streams ?? []) as {
    codec_type?: string;
    codec_name?: string;
    pix_fmt?: string;
  }[];
  return {
    audio: streams.find((s) => s.codec_type === "audio")?.codec_name,
    pixFmt: streams.find((s) => s.codec_type === "video")?.pix_fmt,
    video: streams.find((s) => s.codec_type === "video")?.codec_name,
  };
};

const source = (dir: string, name: string, encode: string[]) => {
  const file = path.join(dir, name);
  ff([
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    ...encode,
    file,
  ]);
  return file;
};

// Without ffmpeg on the box there is nothing to hand the gate, so the suite
// stands down.
const suite = tools ? describe : (() => {});

const downloadTools = tools && spawnSync("yt-dlp", ["--version"], { stdio: "ignore" }).status === 0;

test.skipIf(!downloadTools)("imports media from a signed attachment URL with a long query", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cut-attachment-"));
  const file = source(dir, "fixture.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
  const bytes = await readFile(file);
  const signature = "a".repeat(600);
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    if (url.pathname !== "/raw" || url.searchParams.get("sig") !== signature) {
      response.writeHead(403).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": bytes.length });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address.");
    const url = `http://127.0.0.1:${address.port}/raw?sig=${signature}`;
    const result = await download(url, dir);
    expect(result.files).toHaveLength(1);
    const landed = result.files[0].file;
    expect(Buffer.byteLength(path.basename(landed))).toBeLessThan(100);
    expect(path.basename(landed)).not.toContain("sig");
    expect(await readFile(landed)).toEqual(bytes);
    expect(probe(landed).video).toBe("h264");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(dir, { force: true, recursive: true });
  }
}, 60_000);

// A stand-in yt-dlp, first on PATH: it writes down the arguments of each run,
// answers the probe, and lands the fixture where the download asked for it.
// `refuse` is a shell test on "$*" that picks the runs it fails, with `reason`.
const withYtDlp = async (
  refuse: string,
  reason: string,
  check: (runs: string[], files: number) => void
) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cut-ytdlp-"));
  const oldPath = process.env.PATH;
  try {
    const fixture = source(dir, "fixture.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
    const bin = path.join(dir, "bin");
    const log = path.join(dir, "runs.log");
    await mkdir(bin);
    await writeFile(path.join(bin, "yt-dlp"), `#!/bin/sh
echo "BUN_BE_BUN=$BUN_BE_BUN $*" >> "${log}"
if ${refuse}; then echo "${reason}" >&2; exit 2; fi
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then cp "${fixture}" "$(printf '%s' "$2" | sed 's/%(ext)s$/mp4/')"; fi
  shift
done
echo '{"title":"Clip","extractor":"youtube"}'
`);
    await chmod(path.join(bin, "yt-dlp"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    const result = await download("https://www.youtube.com/watch?v=fixture", dir);
    check((await readFile(log, "utf8")).trim().split("\n"), result.files.length);
  } finally {
    process.env.PATH = oldPath;
    await rm(dir, { force: true, recursive: true });
  }
};

suite("the JavaScript runtime YouTube's challenge needs", () => {
  const flag = `--js-runtimes bun:${process.execPath}`;

  test("goes to the probe and the download", async () => {
    await withYtDlp("false", "", (runs, files) => {
      expect(files).toBe(1);
      expect(runs).toHaveLength(2);
      for (const run of runs) {
        expect(run.startsWith("BUN_BE_BUN=1 ")).toBe(true);
        expect(run).toContain(flag);
      }
    });
  });

  test("yt-dlp gets none of this process's secrets with it", async () => {
    const refuse = `case "$*" in *--js-runtimes*) [ -n "$CUT_RUNNER_SECRET" ];; *) false;; esac`;
    const oldSecret = process.env.CUT_RUNNER_SECRET;
    process.env.CUT_RUNNER_SECRET = "fixture";
    try {
      await withYtDlp(refuse, "ERROR: [youtube] fixture: saw the secret", (runs, files) => {
        expect(files).toBe(1);
        expect(runs.map((run) => run.includes(flag))).toEqual([true, true]);
      });
    } finally {
      if (oldSecret === undefined) {
        delete process.env.CUT_RUNNER_SECRET;
      } else {
        process.env.CUT_RUNNER_SECRET = oldSecret;
      }
    }
  });

  test("a yt-dlp from before the option runs without it", async () => {
    const refuse = `case "$*" in *--js-runtimes*) true;; *) false;; esac`;
    await withYtDlp(refuse, "yt-dlp: error: no such option: --js-runtimes", (runs, files) => {
      expect(files).toBe(1);
      expect(runs.map((run) => run.includes(flag))).toEqual([true, false, true, false]);
    });
  });

  test("a download that fails with it is tried again without", async () => {
    const refuse = `case "$*" in *--js-runtimes*--print-json*) true;; *) false;; esac`;
    await withYtDlp(refuse, "ERROR: [youtube] fixture: HTTP Error 403: Forbidden", (runs, files) => {
      expect(files).toBe(1);
      expect(runs.map((run) => run.includes(flag))).toEqual([true, true, false]);
    });
  });
});

suite("playableMedia", () => {
  test("an H.264 mp4 is handed back untouched", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-play-"));
    try {
      const file = source(dir, "h264.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
      expect(await playableMedia(file)).toBe(file);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test("a VP9 mp4 comes back as H.264", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-play-"));
    try {
      const file = source(dir, "vp9.mp4", [
        "-c:v", "libvpx-vp9", "-b:v", "200k", "-pix_fmt", "yuv420p", "-c:a", "aac",
      ]);
      expect(probe(file).video).toBe("vp9");
      const out = await playableMedia(file);
      expect(out).not.toBe(file);
      expect(probe(out)).toEqual({ audio: "aac", pixFmt: "yuv420p", video: "h264" });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }, 120_000);

  test("HEVC picture and Opus sound both come back playable", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-play-"));
    try {
      const file = source(dir, "hevc.mp4", [
        "-c:v", "libx265", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", "-c:a", "libopus",
      ]);
      const out = await playableMedia(file);
      expect(probe(out)).toEqual({ audio: "aac", pixFmt: "yuv420p", video: "h264" });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }, 120_000);

  test("sound with no picture is left alone", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-play-"));
    try {
      const file = path.join(dir, "audio.m4a");
      ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", file]);
      expect(await playableMedia(file)).toBe(file);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

// Serve fixed bodies by path on a local port, so a page and its pictures
// import the way a real site's would.
async function serve(routes: Record<string, { type: string; body: Buffer | string; status?: number }>) {
  const server = createServer((request, response) => {
    const route = routes[new URL(request.url!, "http://localhost").pathname];
    if (!route) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(route.status ?? 200, { "Content-Type": route.type }).end(route.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address.");
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

suite("page pictures", () => {
  // A file page links one picture as its preview, a smaller rendition and a
  // srcset entry; the import keeps it once, at its sharpest size.
  test("one picture shown at several sizes imports once, at its largest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-page-"));
    const big = path.join(dir, "big.png");
    const small = path.join(dir, "small.png");
    const bars = path.join(dir, "bars.png");
    ff(["-f", "lavfi", "-i", "testsrc=size=1280x1280", "-frames:v", "1", big]);
    ff(["-i", big, "-vf", "scale=960:960", small]);
    ff(["-f", "lavfi", "-i", "mandelbrot=size=960x540", "-frames:v", "1", bars]);
    const prose = "A page about one logo, with enough words for a reader to keep. ".repeat(4);
    const site = await serve({
      "/page": {
        type: "text/html",
        body: `<html><head><title>Logo</title><meta property="og:image" content="/big.png?from=og"></head>
          <body><article><h1>Logo</h1><p>${prose}</p>
          <img src="/small.png" alt="Logo"><img srcset="/big.png?from=srcset 1280w"><img src="/bars.png" alt="Bars">
          </article></body></html>`,
      },
      "/big.png": { type: "image/png", body: await readFile(big) },
      "/small.png": { type: "image/png", body: await readFile(small) },
      "/bars.png": { type: "image/png", body: await readFile(bars) },
    });
    try {
      const result = await download(`${site.base}/page`, dir);
      expect(result.files).toHaveLength(2);
      expect((await videoDimensions(result.files[0].file))?.width).toBe(1280);
      expect(result.files[1].title).toBe("Bars");
    } finally {
      await site.close();
      await rm(dir, { force: true, recursive: true });
    }
  }, 60_000);

  // ChatGPT hands over a user's picture as a signed link ending in /raw, with
  // no extension: what the server says it is decides that it is an image.
  test("an image behind a link with no extension imports as the image", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-image-"));
    const still = path.join(dir, "still.png");
    ff(["-f", "lavfi", "-i", "testsrc=size=640x360", "-frames:v", "1", still]);
    const bytes = await readFile(still);
    const site = await serve({ "/files/abc/raw": { type: "image/png", body: bytes } });
    try {
      const result = await download(`${site.base}/files/abc/raw?se=2026-12-01&sig=x%2By`, dir);
      expect(result.files).toHaveLength(1);
      expect(path.extname(result.files[0].file)).toBe(".png");
      expect(await readFile(result.files[0].file)).toEqual(bytes);
    } finally {
      await site.close();
      await rm(dir, { force: true, recursive: true });
    }
  }, 60_000);

  // The chat retries a refused image link only when it can see why it failed.
  test("a refused image link says what the server answered", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-image-"));
    const site = await serve({ "/logo.png": { type: "text/html", body: "Bad thumbnail width", status: 400 } });
    try {
      await expect(download(`${site.base}/logo.png`, dir)).rejects.toThrow("400");
    } finally {
      await site.close();
      await rm(dir, { force: true, recursive: true });
    }
  });
});
