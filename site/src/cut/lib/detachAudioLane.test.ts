import { beforeEach, expect, test } from "bun:test";
import { useEditor } from "./store";

beforeEach(() => {
  useEditor.setState({
    clips: [{ id: "talk", assetId: "talk", track: 0, start: 0, in: 0, out: 12 }],
    overlays: [], transitions: [], audioClips: [],
    assets: [{ id: "talk", fileName: "talk.mp4", name: "Talking", type: "video", duration: 12, width: 1080, height: 1920, url: "" },
      { id: "music", fileName: "music.m4a", name: "Music", type: "audio", duration: 60, url: "" }],
    selection: { kind: "clip", id: "talk" },
  } as never);
});

// Detaching a talking head under music put the voice on lane 0, on top of the
// music, so one of the two vanished from the timeline.
test("detached audio goes to the lowest lane free across its span", () => {
  useEditor.setState({ audioClips: [{ id: "bed", assetId: "music", start: 0, in: 0, out: 12, volume: 1 }] });
  useEditor.getState().detachAudio();
  const voice = useEditor.getState().audioClips.find((a) => a.assetId === "talk")!;
  expect(voice.lane).toBe(1);
});

test("detached audio stays on lane 0 when it is free", () => {
  useEditor.getState().detachAudio();
  const voice = useEditor.getState().audioClips.find((a) => a.assetId === "talk")!;
  expect(voice.lane ?? 0).toBe(0);
});
