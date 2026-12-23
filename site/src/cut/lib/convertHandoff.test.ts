import { expect, test } from "bun:test";
import { claimAudioEncoder } from "@/lib/testing/claimAudioEncoder";
import { stubModule } from "@/lib/testing/stubModule";
import { browserBackend } from "./backend/browser";
import { registerBlobFile } from "./backend/browser/registry";
import { encodeWav } from "./cloudTranscribe";

// A browser project's file converts in the page. A page whose AAC encoder is
// claimed and then refuses to open sends the file to be prepared elsewhere.

const PREPARED = { fileName: "prepared.mp4", reencoded: true, duration: 1 };
const prepared: string[] = [];
await stubModule<typeof import("./cloudLibraryUpload")>("./cloudLibraryUpload", import.meta.url, {
  withCloudPreparedMedia: (async (file: File) => {
    prepared.push(file.name);
    return PREPARED;
  }) as never,
});

const { convertProjectFile } = await import("./mediaConvert");

test("a page that cannot open its AAC encoder hands the conversion on", async () => {
  claimAudioEncoder(new DOMException("Unsupported codec type.", "NotSupportedError"));
  const voice = new File([encodeWav(new Float32Array(16_000))], "voice.wav");
  const url = registerBlobFile("/api/cut/projects/p1/media/voice.wav", voice);

  const made = await convertProjectFile("p1", { fileName: "voice.wav", url, name: "voice.wav" }, { backend: browserBackend });

  expect(prepared).toEqual(["voice.wav"]);
  expect(made).toEqual(PREPARED);
});
