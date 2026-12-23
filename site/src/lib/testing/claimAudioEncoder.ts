import { afterEach } from "bun:test";
import { AudioBuffer } from "node-web-audio-api";

const STUBBED = ["AudioBuffer", "AudioEncoder", "AudioData"] as const;

/**
 * Give this test a browser that says yes to every audio codec. Opening its
 * encoder ends in `refusal` when there is one, the way Chrome refuses an AAC
 * config it has no encoder for; otherwise it opens and writes nothing. The
 * file's own globals come back after each test.
 */
export function claimAudioEncoder(refusal: DOMException | null): void {
  class ClaimedEncoder extends EventTarget {
    static isConfigSupported = async (config: AudioEncoderConfig) => ({ supported: true, config });
    state = "unconfigured";
    encodeQueueSize = 0;

    constructor(private readonly callbacks: AudioEncoderInit) {
      super();
    }

    configure(): void {
      this.state = "configured";
      if (!refusal) {
        return;
      }

      // Chrome reports a refused config from a later task.
      setTimeout(() => {
        this.state = "closed";
        this.callbacks.error(refusal);
      });
    }

    encode(): void {}

    flush(): Promise<void> {
      return new Promise((done, fail) => setTimeout(() => (refusal ? fail(refusal) : done())));
    }

    close(): void {
      this.state = "closed";
    }
  }

  Object.assign(globalThis, {
    AudioBuffer,
    AudioEncoder: ClaimedEncoder,
    AudioData: class {
      close() {}
    },
  });
}

const own = STUBBED.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterEach(() => {
  for (const [name, descriptor] of own) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
      continue;
    }
    delete (globalThis as Record<string, unknown>)[name];
  }
});
