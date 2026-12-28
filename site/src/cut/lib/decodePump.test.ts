import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AudioBufferSink,
  AudioSample,
  AudioSampleSink,
  BlobSource,
  CustomAudioDecoder,
  CustomVideoDecoder,
  type EncodedPacket,
  Input,
  MP4,
  registerDecoder,
  VideoSample,
  VideoSampleSink,
} from "mediabunny";
import { AudioBuffer } from "node-web-audio-api";

// mediabunny's decode pump, as patched (patches/mediabunny+1.61.0.patch):
// what happens to a decoder that fails while the reader has stopped pulling.

const CLIP = join(dirname(fileURLToPath(import.meta.url)), "../../../public/cut-starter/media/recap-01-6a6c904b.mp4");
const bytes = readFileSync(CLIP);

// Registered decoders are process-wide and permanent, so each answers only
// while a case of its own runs.
let active = false;
let closed = 0;
let steady = false;

/** A decoder that hands back a frame per packet and fails out of band a
 * moment after its fourth: by then the pump has filled the queue and is
 * parked waiting for the reader. */
class FailingDecoder extends CustomVideoDecoder {
  private n = 0;

  static override supports() {
    return active;
  }

  init() {}

  decode(packet: EncodedPacket) {
    this.onSample(
      new VideoSample(new Uint8Array(16), {
        format: "RGBX",
        codedWidth: 2,
        codedHeight: 2,
        timestamp: packet.timestamp,
        duration: packet.duration,
      })
    );
    if (++this.n === 4) {
      setTimeout(() => this.onError(new DOMException("Decoder failure", "EncodingError")), 20);
    }
  }

  flush() {}

  close() {
    closed++;
  }
}
registerDecoder(FailingDecoder);

/** Every frame a SteadyDecoder made, to check each was closed. */
const made: VideoSample[] = [];

/** A decoder that hands back a frame per packet and never fails. */
class SteadyDecoder extends CustomVideoDecoder {
  static override supports() {
    return steady;
  }

  init() {}

  decode(packet: EncodedPacket) {
    const sample = new VideoSample(new Uint8Array(16), {
      format: "RGBX",
      codedWidth: 2,
      codedHeight: 2,
      timestamp: packet.timestamp,
      duration: packet.duration,
    });
    made.push(sample);
    this.onSample(sample);
  }

  flush() {}

  close() {}
}
registerDecoder(SteadyDecoder);

afterAll(() => {
  active = false;
  steady = false;
});

/** Whether mediabunny has let a sample's frame go. */
const isClosed = (sample: VideoSample) => (sample as unknown as { _closed: boolean })._closed;

const settle = () => new Promise((r) => setTimeout(r, 60));

describe("decode pump", () => {
  const reads = {
    "a run of frames": (sink: VideoSampleSink) => sink.samples(),
    "frames at timestamps": (sink: VideoSampleSink) => sink.samplesAtTimestamps(Array.from({ length: 48 }, (_, i) => i / 24)),
  };

  for (const [name, read] of Object.entries(reads)) {
    test(`a decoder that fails mid-read is closed: ${name}`, async () => {
      active = true;
      closed = 0;
      const input = new Input({ source: new BlobSource(new Blob([bytes])), formats: [MP4] });
      try {
        const track = await input.getPrimaryVideoTrack();
        const samples = read(new VideoSampleSink(track!));

        // One frame read, then the reader stops while the pump fills up.
        (await samples.next()).value?.close();
        await settle();

        await expect(samples.next()).rejects.toThrow("Decoder failure");
        await settle();

        expect(closed).toBe(1);
      } finally {
        active = false;
        input.dispose();
      }
    });
  }

  for (const [name, read] of Object.entries(reads)) {
    test(`an input disposed under an idle reader closes what the pump queued: ${name}`, async () => {
      steady = true;
      made.length = 0;
      const input = new Input({ source: new BlobSource(new Blob([bytes])), formats: [MP4] });
      try {
        const track = await input.getPrimaryVideoTrack();
        const samples = read(new VideoSampleSink(track!));

        // One frame read, then the reader goes idle and never asks again
        // while the pump fills the queue and parks.
        (await samples.next()).value?.close();
        await settle();
        expect(made.length).toBeGreaterThan(1);

        input.dispose();
        await settle();

        expect(made.filter((sample) => !isClosed(sample))).toEqual([]);
      } finally {
        steady = false;
      }
    });
  }
});

// The audio sinks, as patched: a sample the sink drops on its way to the
// reader is closed there, since nothing else holds it to close.

const SOUND = join(dirname(fileURLToPath(import.meta.url)), "../../../public/cut-starter/media/46c4041b-04d2-4286-b7ff-6949f92d06f5-9e64fc63.m4a");
const sound = readFileSync(SOUND);

/** How the planned decoder lays out its output, set by each case. */
const plan = { active: false, rate: 48_000, backAt: -1 };
/** Every sample the planned decoder made. */
const sounds: AudioSample[] = [];

/** A decoder that hands back a sample per packet at `plan.rate`, and the
 * sample for decode `plan.backAt` stamped back at zero: a file whose
 * timestamps step back past where the read began. */
class PlannedAudioDecoder extends CustomAudioDecoder {
  private n = 0;

  static override supports() {
    return plan.active;
  }

  init() {}

  decode(packet: EncodedPacket) {
    const frames = Math.max(1, Math.round(packet.duration * plan.rate));
    const sample = new AudioSample({
      format: "f32-planar",
      data: new Float32Array(frames),
      numberOfChannels: 1,
      sampleRate: plan.rate,
      timestamp: this.n++ === plan.backAt ? 0 : packet.timestamp,
    });
    sounds.push(sample);
    this.onSample(sample);
  }

  flush() {}

  close() {}
}
registerDecoder(PlannedAudioDecoder);

const realAudioBuffer = (globalThis as Record<string, unknown>).AudioBuffer;
afterAll(() => {
  plan.active = false;
  (globalThis as Record<string, unknown>).AudioBuffer = realAudioBuffer;
});

const soundClosed = (sample: AudioSample) => (sample as unknown as { _closed: boolean })._closed;

describe("audio sinks", () => {
  test("a sample stamped before the read once it has begun is closed", async () => {
    Object.assign(plan, { active: true, rate: 48_000, backAt: 4 });
    sounds.length = 0;
    const input = new Input({ source: new BlobSource(new Blob([sound])), formats: [MP4] });
    try {
      const track = await input.getPrimaryAudioTrack();
      for await (const sample of new AudioSampleSink(track!).samples(0.5)) {
        sample.close();
      }
      await settle();

      expect(sounds.length).toBeGreaterThan(plan.backAt);
      expect(sounds.filter((sample) => !soundClosed(sample)).length).toBe(0);
    } finally {
      plan.active = false;
      input.dispose();
    }
  });

  test("a sample no AudioBuffer can hold is closed", async () => {
    // The Web Audio API holds 3 kHz to 768 kHz.
    Object.assign(plan, { active: true, rate: 1_000, backAt: -1 });
    sounds.length = 0;
    (globalThis as Record<string, unknown>).AudioBuffer = AudioBuffer;
    const input = new Input({ source: new BlobSource(new Blob([sound])), formats: [MP4] });
    try {
      const track = await input.getPrimaryAudioTrack();
      const buffers = new AudioBufferSink(track!).buffers();
      await expect(buffers.next()).rejects.toThrow("sample rate");
      await buffers.return();
      await settle();

      expect(sounds.length).toBeGreaterThan(0);
      expect(sounds.filter((sample) => !soundClosed(sample)).length).toBe(0);
    } finally {
      plan.active = false;
      input.dispose();
    }
  });
});
