"use client";
import { noteProjectRevision } from "./projectRevision";
import { creatorNames } from "./defaultNames";
import { freeItemName } from "./itemName";
import { clipLen, timelineEnd } from "./timelineEnd";

import { EMPTY_GUIDE_LINES, sanitizeGuideLines, sanitizeGuides, type GuideId, type GuideLines } from "./guides";
import {
  groupRemap,
  isAudioEffect,
  KEY_EPSILON,
  keyAt,
  dealsMarks,
  DOODLE_FILL,
  DOODLE_INKS,
  lineLikeShape,
  maskKeyAt,
  removeKeyAt,
  headSrc,
  retimeOf,
  tailSrc,
  speedCurveOf,
  speedCurvePreset,
  upsertKey,
  type EffectId,
  type MaskKey,
  OUTPUT_SPACES,
  type OutputSpace,
  type OverlayKey,
  type SourceProfile,
  type SpeedNode,
} from "@donkeycut/effects-kit";
import { create } from "zustand";
import type {
  Aspect,
  CaptionLook,
  AssetBeats,
  AudioClip,
  ClipAnim,
  ClipSpan,
  LibraryTemplate,
  MediaAsset,
  MediaFolder,
  Overlay,
  OverlayKind,
  OverlayPatch,
  ProjectDoc,
  RenderRecord,
  Selection,
  ShapeKind,
  ShareFeatures,
  SoundFrom,
  StoredAsset,
  SubtitleCue,
  SubtitlesBlock,
  SubtitleTrackMeta,
  TemplateAudio,
  TemplateLayer,
  TemplateMedia,
  TemplateSaveInput,
  TimelineBody,
  TimelineId,
  TimelineTransition,
  TransitionStyle,
  VideoClip,
} from "./types";
import type { VideoProject } from "./genvideo/types";
import { expandTimelineGroups, reorderTimelineClip, selectedGroupIds, setTimelineGroup } from "./timelineGroups";
import { groupCameraOf, settleCameras, withGroupCamera, withoutCamera } from "./groupCamera";
import type { CameraKey } from "@donkeycut/effects-kit";
import { mapTimelineItems, pasteTimelineItems, splitTimelineItems, shiftedTimelineItems, timelineCopies, timelinePlacementDelta, timelineRange } from "./timelineItems";
import { fillSlot } from "./genvideo/fillSlot";
import { apiFetch, apiJson, getBackend, hasLocalCompute } from "./backend";
import { errorFields, errorFromBody, replyError, UserError, type ErrorFields } from "./userError";
import { fetchSignedMediaUrls, pinDocBase } from "./backend/cloud";
import type { DocSave } from "./backend/docSave";
import { cancelRevoke, resolveRegisteredBlob, revokeRegistered } from "./backend/browser/registry";
import { markSignedBatch } from "./mediaLinks";
import { dropLocalMedia, localMediaUrl, prefetchCloudMedia } from "./mediaSync";
import { clipWarmBusy, clipWarmSettled, stopClipWarm, warmClipSpans, warmOrder } from "./spanWarm";
import {
  dropCachedDoc,
  readCachedDoc,
  readCachedMediaLinks,
  writeCachedDoc,
  writeCachedMediaLinks,
} from "./docCache";
import { renderMix, transcribeSamples, type CloudTranscribeSpec } from "./cloudTranscribe";
import { alignCues } from "./cueAlign";
import {
  chunkCues,
  cueWordCount,
  MAX_WORDS_PER_CUE,
  MIN_WORDS_PER_CUE,
  spreadWordsEvenly,
} from "./cueChunk";
import { syncToSpeech } from "./cueSync";
import { useGenNotify } from "./genNotify";
import { clampPlayhead, playheadAt, previewAt, setPlayhead, setSkim } from "./playhead";
import { engineTranscribeSamples, withEngineStt } from "./localStt";
import { laneCues, subtitleLaneCount, trackLocale } from "./subtitles";
import { cueEmphasis, mergeEmphasis, remapEmphasis, splitEmphasis, toggleEmphasis, withEmphasis } from "./captionEmphasis";
import { clipboardItemAssetIds, clipboardItemFor, listedAssetIds, type TimelineClipboardItem } from "./itemKinds";
import { ANIM_STYLE_IDS, animStyleOfTransition, assetIsSilent, CLIP_MIN_SECONDS, clipPoseAt, DEFAULT_BACKGROUND, emptySubtitles, frameOf, IMAGE_CLIP_SECONDS, isAudioTransition, fontAssetId, isEffectOverlay, isStickerOverlay, MAX_SUBTITLE_LANES, mediaUrl, migrateBehindSubject, migrateLegacyTransitions, normalizeAspect, overlayAnimStyle, projectBackground, SPEED_FLOOR, SPEED_MIN, stampOverlayKinds, stripDefaultOverlayKinds, isTimelineId, laneOf, sanitizeTimelines, timelineAspect, TRANSITION_MAX, TRANSITION_STYLE_IDS, transitionBarAt, transitionBarStart, transitionStyleOfAnim, type TransitionBoundaryKind } from "./types";
import { clampBand, clampFeather, takesBand, takesFeather } from "./transitionShape";
import { liftMoveTracks } from "./textMotion";
import { OWN_SOUND, soundRoom, soundSourceOf, soundWindow, SPLIT_EDIT_MAX_S } from "./soundSource";
import { CUT_SOUND } from "./soundSettings";
import { readTextStyle } from "./textStyle";
import { isDragActive, subscribeDragActive } from "./drag";
import { loadUiState, saveUiState, type ProjectUiState } from "./uiState";
import { captureTimelineFrames } from "./visualFrames";
import { isLottieAsset } from "./lottieAssets";
import { overlayClipBox, replaceInPoint } from "./replaceItem";

const uid = () => crypto.randomUUID().slice(0, 8);

/** How a clip meets its box, for a template to remember. */
const framingOf = (c: VideoClip) => ({
  ...(c.frame ? { frame: c.frame } : {}),
  ...(c.fit ? { fit: c.fit } : {}),
  ...(c.zoom && c.zoom > 1 ? { zoom: c.zoom } : {}),
  ...(c.panX ? { panX: c.panX } : {}),
  ...(c.panY ? { panY: c.panY } : {}),
  ...(c.flipH ? { flipH: true } : {}),
  ...(c.flipV ? { flipV: true } : {}),
  ...(c.rotation ? { rotation: c.rotation } : {}),
  ...((c.opacity ?? 1) < 1 ? { opacity: c.opacity } : {}),
});

/** The same framing, back on a clip a template stands up. */
const templateFraming = (l: TemplateLayer) => ({
  ...(l.frame ? { frame: l.frame } : {}),
  ...(l.fit ? { fit: l.fit } : {}),
  ...(l.zoom && l.zoom > 1 ? { zoom: l.zoom } : {}),
  ...(l.panX ? { panX: l.panX } : {}),
  ...(l.panY ? { panY: l.panY } : {}),
  ...(l.flipH ? { flipH: true } : {}),
  ...(l.flipV ? { flipV: true } : {}),
  ...(l.rotation ? { rotation: l.rotation } : {}),
  ...((l.opacity ?? 1) < 1 ? { opacity: l.opacity } : {}),
});

/** The clip's rate, sound and treatment as a template layer carries them:
 * everything on the clip that is the edit, so the clip a template stands up
 * is the clip that was saved. A look is already an effect element by the
 * time a clip is read (the loader lifts it), the clip's edges are its bars
 * (the template carries those as transitions), and background removal stays
 * behind. */
const clipTreatment = (c: VideoClip) => ({
  ...(c.volume !== undefined && c.volume !== 1 ? { volume: c.volume } : {}),
  ...(c.speed ? { speed: c.speed } : {}),
  ...(c.speedCurve ? { speedCurve: c.speedCurve } : {}),
  ...(c.reverse ? { reverse: true } : {}),
  ...(c.smoothSlow ? { smoothSlow: true } : {}),
  ...(c.sound ? { sound: c.sound } : {}),
  ...(c.grade ? { grade: c.grade } : {}),
  ...(c.mask ? { mask: c.mask } : {}),
  ...(c.effects?.length ? { effects: c.effects } : {}),
  ...(c.effects?.length && c.effectsFrom ? { effectsFrom: c.effectsFrom } : {}),
  ...(c.boxStyle ? { boxStyle: c.boxStyle } : {}),
  ...(c.kf?.length ? { kf: c.kf } : {}),
  ...(c.hidden ? { hidden: true } : {}),
  ...(c.card ? { card: { ...c.card, matte: undefined } } : {}),
});

/** One clip as a template layer, timed from the template's start. A track-0
 * clip re-materializes onto track 0 (asClip); an upper-track clip keeps its
 * height as `track + 1`. */
export function layerFromClip(
  c: VideoClip,
  start0: number,
  mediaIndex: number,
  timelineStart = c.start
): TemplateLayer {
  return {
    ...(c.groupId ? { groupId: c.groupId } : {}),
    media: mediaIndex,
    start: timelineStart - start0,
    in: c.in,
    out: c.out,
    ...framingOf(c),
    muted: c.muted,
    ...clipTreatment(c),
    track: c.track === 0 ? 1 : c.track + 1,
    ...(c.track === 0 ? { asClip: true } : {}),
  };
}

/** The treatment back on a clip the layer stands up. */
const templateTreatment = (l: TemplateLayer) => ({
  ...(l.volume !== undefined ? { volume: l.volume } : {}),
  ...(l.speed ? { speed: l.speed } : {}),
  ...(l.speedCurve ? { speedCurve: l.speedCurve } : {}),
  ...(l.reverse ? { reverse: true } : {}),
  ...(l.smoothSlow ? { smoothSlow: true } : {}),
  ...(l.sound ? { sound: l.sound } : {}),
  ...(l.grade ? { grade: l.grade } : {}),
  ...(l.mask ? { mask: l.mask } : {}),
  ...(l.effects?.length ? { effects: l.effects } : {}),
  ...(l.effects?.length && l.effectsFrom ? { effectsFrom: l.effectsFrom } : {}),
  ...(l.boxStyle ? { boxStyle: l.boxStyle } : {}),
  ...(l.kf?.length ? { kf: l.kf } : {}),
  ...(l.hidden ? { hidden: true } : {}),
  ...(l.card ? { card: { ...l.card, matte: undefined } } : {}),
});

const MIN_LEN = CLIP_MIN_SECONDS;

/** Where a video clip lands when dropped: an existing track or a brand-new
 * track inserted at z-level `level`. Tracks number 0..N bottom-up: track 0 is
 * the bottom row, higher tracks composite in front. Inserting shifts the
 * tracks at/above `level` up to open the slot — inserting at 0 opens a new
 * bottom row, which becomes the spine (ripple, transitions, playback master). */
export type VideoTrackPlacement =
  | { kind: "track"; track: number }
  | { kind: "insert"; level: number };

/** The track-0 clips — the sequence that drives playback and ripple. */
export const track0Clips = (clips: VideoClip[]) => clips.filter((c) => c.track === 0);
/** Every video clip not on track 0 — the composited layers. */
export const overlayLayers = (clips: VideoClip[]) => clips.filter((c) => c.track !== 0);

/** The block a time falls inside on track 0, if any. Footage released on one
 * takes its place instead of squeezing in beside it, which is how a blocked-out
 * cut gets filled in. */
export function blockClipAt(
  clips: VideoClip[],
  assets: MediaAsset[],
  t: number
): VideoClip | null {
  // A drag calls this once per frame, so it walks the row and looks up one
  // asset — the clip the pointer is over — instead of building a set over
  // every asset in the project.
  for (const c of clips) {
    if (c.track !== 0 || t < c.start || t >= c.start + clipLen(c)) continue;
    return assets.find((a) => a.id === c.assetId)?.block !== undefined ? c : null;
  }
  return null;
}

/** Ground a clip stack: the lowest occupied row becomes track 0. Deleting or
 * dragging away the last track-0 clip re-grounds the rows above it, so the
 * spine — the sequence that carries transitions, fades, and ripple — always
 * exists while any clip does. */
/**
 * Two clips on one track closer than this abut. The sound fold has always
 * closed a gap this small, and a picture drawn at a fixed frame rate lands a
 * frame of bare background in one, so the document never keeps it.
 */
export const MICRO_GAP_S = 0.05;

/**
 * Every clip within `MICRO_GAP_S` of the end of the clip before it on its
 * track — or of the head of the timeline — moved onto that edge. A drop that
 * lands a hair short of a neighbour, and a speed change that leaves the run
 * behind it a hair adrift, both close here, so no renderer meets a gap too
 * small to mean anything. The same array comes back when nothing moves.
 */
export function closeMicroGaps(clips: VideoClip[]): VideoClip[] {
  const byTrack = new Map<number, VideoClip[]>();
  for (const c of clips) {
    const run = byTrack.get(c.track);
    if (run) run.push(c);
    else byTrack.set(c.track, [c]);
  }
  let out: VideoClip[] | null = null;
  for (const run of byTrack.values()) {
    // A gap is judged where the run ended before anything moved, so a row of
    // clips each dropped a hair short closes onto its own neighbour as the
    // run pulls left. A clip that abutted its neighbour follows it too: a
    // shrink that pulled the run left would otherwise open a gap behind it.
    let end = 0;
    let judged = 0;
    for (const c of [...run].sort((a, b) => a.start - b.start)) {
      const gap = c.start - judged;
      const start = gap > -1e-6 && gap <= MICRO_GAP_S && Math.abs(end - c.start) > 1e-6 ? end : c.start;
      if (start !== c.start) {
        out ??= [...clips];
        out[clips.indexOf(c)] = { ...c, start };
      }
      judged = Math.max(judged, c.start + clipLen(c));
      end = Math.max(end, start + clipLen(c));
    }
  }
  return out ?? clips;
}

export function groundTracks(clips: VideoClip[]): VideoClip[] {
  const lift = clips.length ? Math.min(...clips.map((c) => c.track)) : 0;
  return lift > 0 ? clips.map((c) => ({ ...c, track: c.track - lift })) : clips;
}

/** Open a slot at `level`, shifting the tracks at/above it up by one. Level 0
 * shifts the whole stack up: the placed clip becomes the new track 0 — the
 * spine transplants to it. */
function openInsertSlot(clips: VideoClip[], level: number): VideoClip[] {
  return clips.map((c) => (c.track >= level ? { ...c, track: c.track + 1 } : c));
}
const shiftTracksUp = (clips: VideoClip[], place: VideoTrackPlacement): VideoClip[] =>
  place.kind === "insert" ? openInsertSlot(clips, place.level) : clips;

/** The renumbering a row move produces: the row at index `from` lifts out of
 * `used` and drops at `to`, and the result maps every old row key to its new
 * index. Null when the move is a no-op or points off the end, so callers can
 * skip the undo step entirely. */
function rowRenumber(used: number[], from: number, to: number): Map<number, number> | null {
  if (from === to || from < 0 || to < 0 || from >= used.length || to >= used.length) return null;
  const next = [...used];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return new Map(next.map((row, i) => [row, i]));
}

/** A single-item selection: the primary that drives the Inspector plus the
 * one-element multiSelection that bulk actions (delete, copy) and the timeline
 * highlight read. Every mutation that selects its own result funnels through
 * this so the two can never drift apart. */
const sole = (sel: NonNullable<Selection>) => ({ selection: sel, multiSelection: [sel] });

/** Where a `len`-long clip aimed at `place`/`start` lands: the resolved track,
 * the landing start, and the ripple shifts it pushes onto that row. An
 * existing track has residents — insert at the pointer and ripple that
 * track's later clips right. An inserted track is brand-new, so the start
 * holds as-is. */
function landOnPlacement(
  clips: VideoClip[],
  place: VideoTrackPlacement,
  start: number,
  len: number
): { track: number; start: number; shifts: { id: string; start: number }[] } {
  const track = place.kind === "insert" ? place.level : place.track;
  const landing =
    place.kind === "track"
      ? rippleInsert(
          clips.filter((c) => c.track === track),
          Math.max(0, start),
          len
        )
      : { start: Math.max(0, start), shifts: [] as { id: string; start: number }[] };
  return { track, ...landing };
}

/** The state patch every placement commits: clips sorted by start, transitions
 * re-anchored to the cuts they sat on, and the placed clip selected. */
function placedState(
  s: { clips: VideoClip[]; transitions: TimelineTransition[] },
  next: VideoClip[],
  id: string
) {
  const clips = [...next].sort((a, b) => a.start - b.start);
  return {
    clips,
    transitions: reanchorTransitions(s.clips, clips, s.transitions),
    ...sole({ kind: "clip", id }),
  };
}

export const TIMELINE_H_DEFAULT = 272;
export const TIMELINE_H_MIN = 194;
/**
 * Timeline zoom bounds, in px per second of media. The low end is a sanity
 * floor only: how far out a project may zoom depends on how wide the timeline
 * is on screen, which the store cannot see, so the real floor is the
 * viewport-aware one the timeline computes (`zoomFloor`). A long project needs
 * to reach well under a px/s for its whole strip to fit, so anything higher
 * here silently overrides that and puts the end of the project out of reach.
 */
export const PPS_MIN = 0.01;
export const PPS_MAX = 800;
const clampPps = (v: number) =>
  Number.isFinite(v) ? Math.max(PPS_MIN, Math.min(PPS_MAX, v)) : 60;
/** An asset filed into a Media folder. The Media panel shows what the user put
 * there — assets with no `origin` — so filing a created clip (a render, a
 * voiceover, a recording) is also its move out of the place that made it. */
/** Whether writing `patch` onto `asset` would leave it as it is. Values are
 * compared as they are, and a flat record (an asset's color) field by field;
 * lists compare by identity, so a new strip is always a change. */
export function patchIsNoop(asset: MediaAsset, patch: Partial<MediaAsset>): boolean {
  const same = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  };
  return (Object.keys(patch) as (keyof MediaAsset)[]).every((k) => same(asset[k], patch[k]));
}

const filedInMedia = (a: MediaAsset, folderId: string | null): MediaAsset => ({
  ...a,
  folderId: folderId ?? undefined,
  origin: undefined,
  chatId: undefined,
});
/** Tallest the timeline may grow: the window height less room for the top bar
 * and a usable preview. The constant covers code running without a window. */
export const timelineHMax = () =>
  typeof window === "undefined" ? 600 : Math.max(TIMELINE_H_MIN, window.innerHeight - 220);

interface DocSnapshot {
  clips: VideoClip[];
  transitions: TimelineTransition[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  subtitles: SubtitlesBlock;
  /** The custom guide lines: placed, dragged and removed on the preview, so
   * undo brings one back. */
  guideLines: GuideLines;
  /** The delivery's color space, set from the export dialog, the Color
   * panel and the chat. */
  colorSpace: OutputSpace;
  /** The magnet: turning it on closes track 0 up, so undo turns it back off
   * with the gaps it closed. */
  magnet: boolean;
  /** Each asset's beat grid. Beats are edited on the timeline like anything
   * else — dragged, added, removed, cleared — but they live on the asset
   * rather than in the doc arrays, so the checkpoint carries them separately
   * and the restore puts them back. */
  beats: { id: string; grid: AssetBeats | undefined }[];
  /** Each asset's source-colour override, set from the Color panel and the
   * chat; it lives on the asset like the beat grid, so the checkpoint
   * carries it the same way. */
  sourceColor: { id: string; profile: SourceProfile | undefined }[];
  /** Each video's bound recording, set from the Audio tab and the chat; on
   * the asset like the source-colour override, carried the same way. */
  soundFrom: { id: string; from: SoundFrom | undefined }[];
}

export type SubtitleStatus = "idle" | "running" | "ready" | "empty" | "error";

export type SaveState = "saved" | "dirty" | "saving" | "error";

/** Where a new title's look starts: the last title the person styled, or the
 * built-in defaults. */
export type TitleSeed = "remembered" | "defaults";

export interface EditorState {
  projectId: string | null;
  projectName: string;
  loaded: boolean;
  /** Bumped every time a document is hydrated into the store — the cached
   * copy an open paints first, the live one that replaces it, a re-read.
   * Autosave watches it to re-baseline, so a document that arrived
   * from the server is never saved straight back to it. */
  loadEpoch: number;
  loadError: string | null;
  /** loadError with its code, for the page to word it. */
  loadFailure: ErrorFields | null;
  saveState: SaveState;
  /** Set when an open resumed unsaved edits from the dirty disk snapshot, to
   * the kind of save they make: autosave sees it, clears it, and pushes the
   * resumed document up. */
  resumePush: DocSave | null;
  /** Read-only shared view: the set wrapper strips doc-mutating writes, so
   * every edit path is inert by construction. View state stays live. */
  readOnly: boolean;
  /** The share's opted-in surfaces; null outside a shared view. */
  sharedFeatures: ShareFeatures | null;

  assets: MediaAsset[];
  /** Media files still streaming into the browser store, by fileName.
   * Timeline items on these show a loading chip and hold their hover
   * controls until the local bytes land — or the prefetch gives up and
   * signed URLs carry the file. */
  loadingMedia: Set<string>;
  /** Every video clip, on any track. Tracks number 0..N bottom-up: track 0
   * carries the transition sequence, higher tracks composite in front. A
   * clip's `track` field is the only thing that places it. */
  clips: VideoClip[];
  /** Transition bars: free objects on the transitions row, owned by no clip.
   * A bar plays when it lines up with a cut or an open edge (resolveTransitions)
   * and sits inert anywhere else; the per-clip transition/anim fields are
   * caches derived from these in the set wrapper. */
  transitions: TimelineTransition[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  /** The open timeline: clips, transitions, audio, elements, subtitles and
   * aspect are its content. */
  timeline: TimelineId;
  /** The closed timelines' content, parked as the document stores it. */
  timelines: Partial<Record<TimelineId, TimelineBody>>;
  /** Park the open timeline and open another. Each timeline keeps its own
   * undo history for the session, and its own frame where the storage keeps
   * one per timeline (`ownAspect`). */
  switchTimeline: (id: TimelineId, opts?: { ownAspect?: boolean }) => void;
  /** Output frame ratio ("W:H", short side 1080), persisted per timeline. */
  aspect: Aspect;
  /** The aspect was chosen deliberately (picker, set_aspect, or saved in the
   * doc) — the first-import orientation guess stands down. Not a doc field. */
  aspectTouched: boolean;
  /** The gallery template the project was made from, while it is unchanged:
   * the timeline offers the template tour until then. The first edit clears
   * it. */
  fromTemplate: string | null;
  /** Preview guides turned on, persisted per project. */
  guides: GuideId[];
  /** The custom guide lines, drawn when "custom" is among `guides`. */
  guideLines: GuideLines;
  /** Guides stay chosen but draw nothing (⌘;). View state, kept per project
   * in this browser. */
  guidesHidden: boolean;
  /** The frame's own color, behind every clip and element. A cut made of
   * nothing but titles and shapes plays over it, a fitted clip letterboxes
   * into it, and a gap on track 0 shows it. */
  background: string;
  /** The delivery's color space: SDR, or HDR in HLG or PQ. The export writes
   * it and the preview shows it on an HDR display. */
  colorSpace: OutputSpace;
  /** The magnet: track 0 stays closed up (`closeTrack0`) and nothing lands
   * below it. Off, track 0 keeps its gaps. */
  magnet: boolean;
  selection: Selection;
  /** Everything selected, including `selection` (the primary that drives the
   * inspector). Bulk actions — delete, copy — act on this whole set. */
  multiSelection: Selection[];
  /** The keyframe picked on a timeline bar — an element's or a video
   * clip's, on its pose track or its mask's — if any. It rides alongside
   * the item selection: the item is still what the inspector edits, but
   * Delete takes the key. Any other selection clears it. */
  selectedKey: {
    kind: "overlay" | "clip";
    id: string;
    /** The key's time; for a speed node, the source second it sits on. */
    t: number;
    track: "pose" | "mask" | "speed";
  } | null;
  playing: boolean;
  /** Set while a play is held at a standstill because the cut has nothing to
   * show yet — a file still opening, a link that has not delivered. The
   * playhead stops where it is and the preview says so. */
  buffering: boolean;
  /** While playing a scoped effect preview, the time playback auto-pauses at;
   * null otherwise. Manual seek/play/pause clears it. */
  previewStopAt: number | null;
  /** A clip whose background removal is temporarily bypassed — the removal
   * panel's eye toggle showing the original picture; null otherwise. View
   * state, never saved. */
  removalPeek: string | null;
  pxPerSec: number;
  /** Timeline panel height in px (drag the panel's top border to change). */
  timelineH: number;
  /** TikTok publishing metadata (caption, hashtags, sound title). */
  publish: { caption: string; tags: string; soundTitle: string; handle: string };
  /** Free-form maker notes: published date, source links, reminders. */
  notes: { text: string; publishedAt: string; links: string[] };
  /** Subtitles: cues + visibility, persisted with the project. */
  subtitles: SubtitlesBlock;
  subtitleStatus: SubtitleStatus;
  subtitleError: string | null;
  /** subtitleError with its code, for the page to word it. */
  subtitleFailure: ErrorFields | null;
  /** Epoch ms when the running transcription/translation started — the panel
   * shows a ticking elapsed beside its spinner. */
  subtitleStartedAt: number | null;
  exportOpen: boolean;
  /** OS file drag in flight: "media" when it carries video/audio/image (so the
   * timeline is a valid target), "other" for text-only drags, null when idle. */
  dropActive: "media" | "other" | null;
  /** Whether the AI assistant panel is open (remembered across sessions). */
  aiOpen: boolean;
  /** Whether the settings panel shows its body beside its tab rail. Hiding it
   * holds across sessions and selections: only the rail brings it back. */
  inspectorOpen: boolean;
  /** Whether the timeline shows under the preview. Hiding it holds across
   * sessions; a button over the canvas brings it back. */
  timelineOpen: boolean;
  /** In-progress or finished brief-to-video run; persisted on ProjectDoc.genvideo
   * and driven by the genScene store. Absent when no scene was generated. */
  genvideo?: VideoProject;
  /** Chat-launched renders mirrored from the job store (ProjectDoc.renders),
   * so their chat cards render on machines that never ran the job. Outside the
   * undo history, like assets. */
  renders: RenderRecord[];
  /** The doc's first-open presentation (ProjectDoc.firstOpen), carried so the
   * editor can apply it and saves keep it. */
  firstOpen?: ProjectDoc["firstOpen"];

  /** Load a project into the store. `inPlace` is for re-reading a project the
   * editor is already showing (the change poll):
   * the stored copy has moved on, so the head-start snapshot is skipped and
   * only the live document is applied. `viewer` is a share view opening, the
   * one kind of open that refuses edits; every other open clears the flag. */
  loadProject: (id: string, opts?: { inPlace?: boolean; viewer?: boolean }) => Promise<void>;
  /** Apply one project document to the store: the legacy migrations and the
   * state swap, shared by every hydration path — the snapshot paint, the live
   * load, a re-read, and a headless open. */
  applyDocState: (doc: Partial<ProjectDoc>, assets: MediaAsset[], ui: ProjectUiState) => void;
  /** Take a stored document over the one on screen as an edit: one undo
   * step, view and selection kept. The merge of this tab's edits with
   * another writer's save lands through here. */
  adoptDoc: (doc: Partial<ProjectDoc>) => void;
  /** Open a project from an already-fetched document. The headless runner's
   * open: resets the store, drains pending doc writes, and hydrates straight
   * from the given document. */
  closeProject: (id: string) => void;
  openProjectDoc: (id: string, doc: Partial<ProjectDoc>, assets: MediaAsset[]) => Promise<void>;
  setProjectName: (name: string) => void;
  setSaveState: (s: SaveState) => void;
  /** Enter read-only shared mode; call before loadProject. */
  setSharedView: (features: ShareFeatures) => void;

  setAspect: (a: Aspect) => void;
  setGuides: (ids: GuideId[]) => void;
  toggleGuide: (id: GuideId) => void;
  setGuidesHidden: (hidden: boolean) => void;
  /** The guides button and ⌘;: hide or show what is chosen; with nothing
   * chosen, turn on the safe margins. */
  toggleGuidesShown: () => void;
  setGuideLines: (lines: GuideLines) => void;
  /** Add a custom line at the frame center (stepping aside from one already
   * there), turning the custom set on and the guides visible. */
  addGuideLine: (axis: "v" | "h") => void;
  moveGuideLine: (axis: "v" | "h", index: number, at: number) => void;
  removeGuideLine: (axis: "v" | "h", index: number) => void;
  /** Set the frame color. Project-level, so it sits outside undo like the
   * aspect. */
  setBackground: (hex: string) => void;
  /** Set the delivery's color space, with undo. */
  setColorSpace: (space: OutputSpace) => void;
  /** Turn the magnet on or off, with undo. */
  toggleMagnet: () => void;
  addAsset: (asset: MediaAsset) => void;
  updateAsset: (id: string, patch: Partial<MediaAsset>) => void;
  /** Rename a project file under the rule every Library shelf applies. */
  renameAsset: (id: string, name: string) => void;
  /** Set what a source's code values mean — the person's override of the
   * profile the header read — with an undo step. `undefined` returns the
   * asset to the detected profile. */
  setAssetColorProfile: (id: string, profile: SourceProfile | undefined) => void;
  /** Bind a separately recorded sound to a video, so every clip of it plays
   * the recording; `undefined` returns the video to its own track. One undo
   * step. */
  setAssetSoundFrom: (id: string, from: SoundFrom | undefined) => void;
  /** Write the preview proxy that landed beside a master onto its asset, and
   * the address the preview reads it from. The preview retargets on the next
   * frame; the document saves the proxy with the asset. No undo step: the
   * proxy is a fact about the file. */
  setAssetProxy: (id: string, proxy: NonNullable<StoredAsset["proxy"]>, proxyUrl: string) => void;
  /** Take a proxy that would not open off its asset, so every reader falls
   * back to the master. A read-only view drops it for this session only. */
  dropAssetProxy: (id: string) => void;
  /** This page cannot decode the asset's proxy: play the master here and
   * keep the proxy on the doc for the viewers who can. */
  holdProxyOff: (id: string) => void;
  /** Give a video asset stored without a length the duration and size a probe
   * read off its file, and open every zero-length clip cut from it to the
   * footage — up to the next clip on its track, so nothing overlaps. A doc
   * repair: no history checkpoint, and an asset that already has a length is
   * left alone. */
  repairAssetDuration: (
    id: string,
    meta: { duration: number; width?: number; height?: number }
  ) => void;
  /** Swap asset URLs in place (fileName -> url), e.g. after re-minting an
   * expired signed batch. Runtime-only — the stored projection omits url —
   * and allowed in read-only shared views. */
  applyMediaUrls: (urls: Map<string, string>) => void;
  /** Remove a project asset and any clips/audio that reference it. */
  removeAsset: (id: string) => void;
  /** Add a video clip from an asset onto video track 0 — at `start` (sliding
   * to the track's next free slot), or appended at the end when omitted. */
  addClipFromAsset: (assetId: string, start?: number) => string | null;
  /** Swap what a video clip plays, keeping its place and its length: the
   * slot a block holds becomes the person's own footage,
   * trimmed from the source's head to the block's length (a shorter source
   * makes the clip its own length). The block it replaced is dropped with it
   * when nothing else plays it. `opts.from` starts the new source at that
   * second instead, held so the slot's length still fits inside it. */
  replaceClipAsset: (clipId: string, assetId: string, opts?: { keepMask?: boolean; from?: number }) => void;
  /** Put footage where an element sits: a box shape, or a sticker given a
   * video, becomes a clip on a new top track over the element's span, framed
   * to its box with its outline as the mask, and the element goes. One undo
   * step. Returns the new clip's id, null when the element has no box. */
  overlayToClip: (overlayId: string, assetId: string, from?: number) => string | null;
  /** Show another still on a sticker, in place. */
  replaceSticker: (overlayId: string, assetId: string) => void;
  /** Add a soundtrack clip from an audio asset at `start` (default: the
   * playhead). `opts.duck` marks it a voiceover that lowers everything else
   * to that gain while it plays; `opts.lane` picks the audio track it lands
   * on (default: the first one). */
  addAudioFromAsset: (assetId: string, start?: number, opts?: { duck?: number; lane?: number }) => void;
  /** Swap a soundtrack clip's source, keeping its slot: the clip stays where
   * it starts and plays the new sound from its head, up to the slot's length
   * or all the source has. `from` starts the new sound at that second. */
  replaceAudioAsset: (clipId: string, assetId: string, from?: number) => void;
  /** The panel “+” add, and every paste: the asset lands at `at` — by default
   * the preview time (the skimmer while one is live, the playhead otherwise) —
   * on the lowest video track or audio lane with room for its whole length
   * there. When every existing row is occupied at that moment it opens a new
   * row above. A paste passes the time of the keystroke, so the still lands
   * where the indicator was rather than wherever it drifted while the import
   * ran. */
  addAssetAtPlayhead: (assetId: string, at?: number) => void;
  /** Set (or clear) the persisted brief-to-video run. Replaces the object by
   * reference so autosave detects the change. */
  setGenvideo: (project: VideoProject | undefined) => void;
  /** Brief-to-video placement: place a generated clip filling a [startSec,
   * endSec)-sized slot on track 0 — muted, time-stretched or trimmed to the
   * slot — and return its id. Where it lands goes through `placeInRun`:
   * anchored after the run's earlier clips, never past its later ones, slid
   * clear of everything else. Leaves selection untouched (the run is a
   * background process). */
  placeGenClip: (assetId: string, startSec: number, endSec: number, opts?: { srcInSec?: number; muted?: boolean; anchorAfterIds?: string[]; followClipIds?: string[] }) => string | null;
  /** Brief-to-video placement: place a generated audio clip at the next free
   * slot at/after startSec on its soundtrack lane, spanning up to durSec
   * (duck/lane/volume optional), returning its id. */
  placeGenAudio: (assetId: string, startSec: number, durSec: number, opts?: { duck?: number; lane?: number; volume?: number }) => string | null;
  /** Remove a video clip by id (a background gen swap; leaves its slot empty). */
  removeClipById: (id: string) => void;
  /** Remove a soundtrack clip by id (background gen swap, idempotent placement). */
  removeAudioById: (id: string) => void;
  /** Re-mark a resumed run's already-placed clips as render-owned. The gen sets
   * reset on load, so hydrate re-registers the persisted plan's clip ids to keep
   * undo/redo off them while the run finishes. */
  adoptGenClips: (clipIds: string[], audioIds: string[]) => void;
  /** Hand a finished run's clips over to the user's undo domain: splice them
   * into every existing history snapshot (which excluded them while the run
   * owned them) and clear the gen sets, so post-run edits to generated clips
   * undo like any other edit. */
  releaseGenClips: () => void;
  /** Place a title element; a drop (or the assistant) passes where it landed,
   * and the editor passes the placeholder `text` in the page's language. */
  addOverlay: (aim?: { at?: number; lane?: number; seed?: TitleSeed; text?: string }) => void;
  /** Add a vector shape element on the title lanes at the playhead. */
  /** Place a shape element; a drop passes where it landed. */
  addShape: (shape: ShapeKind, aim?: { at?: number; lane?: number }) => void;
  /** Add a sticker element (a project image asset, a Lottie animation, or an
   * image asset) on the title lanes at the playhead. */
  /** Place a sticker element. A drop passes `at`/`lane` to land where it was
   * released; without them it goes to the playhead on the home row. */
  addSticker: (init: { assetId: string; lottie?: boolean; at?: number; lane?: number }) => void;
  /** Add a time-ranged visual effect element at the playhead. */
  /** Place an effect element; a drop passes where it landed. */
  addEffect: (effect: EffectId, aim?: { at?: number; lane?: number }) => void;
  updateClip: (id: string, patch: Partial<VideoClip>) => void;
  /** Set playback rate; a longer footprint pushes overlapping clips on its row. */
  setClipSpeed: (id: string, speed: number) => void;
  /** Replace a clip's speed curve (undefined clears it back to a uniform rate
   * at the curve's average). Nodes are [source second, rate]; the footprint
   * change follows the same row rules as setClipSpeed. */
  setClipSpeedCurve: (id: string, nodes: SpeedNode[] | undefined) => void;
  /** Lay a preset ramp over the clip's trimmed span. */
  setClipSpeedPreset: (id: string, preset: string) => void;
  /** Smooth the clip's slow motion: synthesize the frames between source
   * frames wherever its rate runs below 1×. */
  setClipSmoothSlow: (id: string, on: boolean) => void;
  /** Play the clip's footage backward (picture and sound); the footprint
   * stays. */
  setClipReverse: (id: string, reverse: boolean) => void;
  /** Set source trim points. Growth pushes overlapping neighbors on the row; shrinking leaves a gap. */
  setClipTrim: (id: string, nextIn: number, nextOut: number) => void;
  /** Set the transition into the next clip (seconds; 0 clears it), optionally
   * changing its style; omitting the style keeps the current one. Upserts the
   * bar playing the clip's tail — the clip fields follow by derivation. */
  setClipTransition: (id: string, seconds: number, style?: TransitionStyle) => void;
  /** Set (or clear with null) a clip's own entrance/exit animation. Upserts
   * the bar on that edge; never moves the layout. */
  setClipAnim: (id: string, which: "in" | "out", anim: ClipAnim | null) => void;
  /** Put a new transition bar on the row, wherever `start` says. Returns its
   * id. It plays only where it lines up with a cut or an open edge. */
  addTransition: (bar: { start: number; seconds: number; style: TransitionStyle }) => string;
  /** Move, retime or restyle a bar (one undo entry). */
  updateTransition: (id: string, patch: Partial<Omit<TimelineTransition, "id">>) => void;
  /** The same, with no undo checkpoint — for mid-gesture updates. */
  updateTransitionTransient: (id: string, patch: Partial<Omit<TimelineTransition, "id">>) => void;
  removeTransition: (id: string) => void;
  /** Carry the bars through a retime the caller just wrote: given the clip row
   * as it stood before, every bar keeps playing the boundary it played, at
   * wherever that boundary moved to. No undo checkpoint — the caller's own
   * push covers the whole edit. For the retiming paths outside this store. */
  reanchorBars: (before: VideoClip[]) => void;
  /** Set (or clear with null) a clip's preset filter look; amount 0..1. */
  updateAudio: (id: string, patch: Partial<AudioClip>) => void;
  /** Hide or show every clip on one video track, in one undo step. Showing a
   * track also shows its individually hidden clips. */
  setTrackHidden: (track: number, hidden: boolean) => void;
  /** Mute or unmute every clip on one video track, in one undo step. */
  setTrackMuted: (track: number, muted: boolean) => void;
  /** Mute or unmute every segment on one soundtrack lane, in one undo step. */
  setAudioLaneHidden: (lane: number, hidden: boolean) => void;
  /** Hide or show every title on one title lane, in one undo step. */
  setTextLaneHidden: (lane: number, hidden: boolean) => void;
  /** Hide or show every bar on the transitions row at once. */
  setTransitionsHidden: (hidden: boolean) => void;
  /** Reorder the occupied video tracks: the track sitting at z-index `from`
   * (0 = the bottom track) lands at `to` and the rest close up around it.
   * Tracks renumber to 0..n-1, so whatever lands at 0 becomes the spine. */
  moveVideoTrack: (from: number, to: number) => void;
  /** Reorder the element rows: the row at display index `from` (0 = the top
   * row) lands at `to`. Lanes renumber to 0..n-1 in the new order. */
  moveOverlayLane: (from: number, to: number) => void;
  /** Reorder the soundtrack lanes the same way, top row first. */
  moveAudioLane: (from: number, to: number) => void;
  updateOverlay: (id: string, patch: OverlayPatch) => void;
  /** Live-drag updates that should not create undo entries. */
  updateOverlayTransient: (id: string, patch: OverlayPatch) => void;
  /** Keyframes. `tLocal` is seconds from the element's start; a key already
   * sitting there is replaced rather than doubled. Adding one captures the
   * element's pose at that moment, so the first key never moves anything.
   * `patch` (position, scale, rotation, opacity) edits the key in place —
   * that is how dragging a keyframed element in the preview records. */
  setOverlayKey: (
    id: string,
    tLocal: number,
    patch?: Partial<Omit<OverlayKey, "t">>,
    opts?: { transient?: boolean }
  ) => void;
  /** Delete one element outright — the clip panel taking an effect back off. */
  removeOverlay: (id: string) => void;
  removeOverlayKey: (id: string, tLocal: number) => void;
  /** Pick a keyframe on the timeline: the element becomes the selection and
   * the key rides along, so Delete removes the key rather than the element. */
  selectOverlayKey: (id: string, tLocal: number) => void;
  /** Retime a key, keeping its pose — dragging one along the timeline bar.
   * Dropped onto another key it replaces that one, same as setting a key
   * where one already sits. */
  moveOverlayKey: (
    id: string,
    fromT: number,
    toT: number,
    opts?: { transient?: boolean }
  ) => void;
  clearOverlayKeys: (id: string) => void;
  /** Mask keyframes, the mask's own track beside the pose track. Same rules:
   * adding a key captures the mask's live geometry, `patch` edits it in
   * place, and a key already sitting at `tLocal` is replaced. */
  setOverlayMaskKey: (
    id: string,
    tLocal: number,
    patch?: Partial<Omit<MaskKey, "t">>,
    opts?: { transient?: boolean }
  ) => void;
  removeOverlayMaskKey: (id: string, tLocal: number) => void;
  selectOverlayMaskKey: (id: string, tLocal: number) => void;
  moveOverlayMaskKey: (
    id: string,
    fromT: number,
    toT: number,
    opts?: { transient?: boolean }
  ) => void;
  clearOverlayMaskKeys: (id: string) => void;
  /** The same mask-key track on a video clip; `tLocal` is seconds from the
   * clip's timeline start. */
  setClipMaskKey: (
    id: string,
    tLocal: number,
    patch?: Partial<Omit<MaskKey, "t">>,
    opts?: { transient?: boolean }
  ) => void;
  removeClipMaskKey: (id: string, tLocal: number) => void;
  selectClipMaskKey: (id: string, tLocal: number) => void;
  moveClipMaskKey: (
    id: string,
    fromT: number,
    toT: number,
    opts?: { transient?: boolean }
  ) => void;
  clearClipMaskKeys: (id: string) => void;
  /** The pose-key track on a video clip, the overlay contract over the
   * clip's anchor: adding a key captures the clip's pose at that moment,
   * `patch` edits it in place, and a key already at `tLocal` is replaced. */
  setClipKey: (
    id: string,
    tLocal: number,
    patch?: Partial<Omit<OverlayKey, "t">>,
    opts?: { transient?: boolean }
  ) => void;
  removeClipKey: (id: string, tLocal: number) => void;
  selectClipKey: (id: string, tLocal: number) => void;
  moveClipKey: (id: string, fromT: number, toT: number, opts?: { transient?: boolean }) => void;
  clearClipKeys: (id: string) => void;
  /** Patch several items in one commit — the lane coordinator's gestures part
   * and push whole lanes at a time (one bulk patcher per lane-track kind). */
  updateOverlaysTransient: (patches: { id: string; patch: OverlayPatch }[]) => void;
  updateAudiosTransient: (patches: { id: string; patch: Partial<AudioClip> }[]) => void;
  updateCuesTransient: (patches: { id: string; patch: Partial<SubtitleCue> }[]) => void;
  updateClipsTransient: (patches: { id: string; patch: Partial<VideoClip> }[]) => void;
  /** Patch every collection in one write — a trim gesture's ripple lands the
   * whole document per pointer move, so the frame renders once. */
  updateDocTransient: (patches: {
    clips?: { id: string; patch: Partial<VideoClip> }[];
    audioClips?: { id: string; patch: Partial<AudioClip> }[];
    overlays?: { id: string; patch: OverlayPatch }[];
    cues?: { id: string; patch: Partial<SubtitleCue> }[];
  }) => void;
  updateClipTransient: (id: string, patch: Partial<VideoClip>) => void;
  updateAudioTransient: (id: string, patch: Partial<AudioClip>) => void;
  /** Keep the clips array sorted by start (consumers read `clips[0]` as the
   * timeline's first clip). Called after a lane-coordinator move commits. */
  sortClips: () => void;
  /** Reorder video track 0 by index (the AI reorder op): the clip lifts out
   * (leaving a gap) and a slot opens at the target index — clips from the
   * landing point shift right; nothing else moves. */
  moveClip: (id: string, toIndex: number) => void;
  /** Add a video asset to the timeline at a placement: an existing track or a
   * freshly inserted one. Used by media / library drops. */
  /** `len` sets the clip's timeline length (default: an image's
   * IMAGE_CLIP_SECONDS, a video's whole source). */
  addVideoFromAsset: (assetId: string, place: VideoTrackPlacement, start: number, len?: number) => void;
  /** "Detach Audio": lift the selected clip's sound onto the
   * soundtrack track (and mute the clip) so it can be cut independently. */
  detachAudio: () => void;
  /** Split at the given time, or the playhead when omitted: the given items,
   * else the selection, else the track-0 video there. */
  splitAtPlayhead: (at?: number, items?: NonNullable<Selection>[]) => void;
  setPublish: (patch: Partial<{ caption: string; tags: string; soundTitle: string; handle: string }>) => void;
  setNotes: (patch: Partial<{ text: string; publishedAt: string; links: string[] }>) => void;
  /** Kick off (and poll) an on-device transcription of the current cut. */
  generateSubtitles: () => Promise<void>;
  /** The cut's audible mix as mono samples — the audio a caption is measured
   * against. Null when nothing on the timeline makes a sound, or the mix
   * could not be rendered. */
  cutMixSamples: () => Promise<{ samples: Float32Array; sampleRate: number } | null>;
  /** Transcribe one clip's own audio (even when muted) and merge its cues into
   * the subtitles; cues elsewhere on the timeline stay put. Throws a
   * user-facing error on failure. */
  generateClipSubtitles: (clipId: string) => Promise<void>;
  /** Caption the cut from its picture alone (no audio needed): sample frames
   * along the timeline and have the AI write timed narration cues. */
  generateVisualSubtitles: () => Promise<void>;
  /** Transcribe (if needed) then rewrite the cues into social captions in the
   * given style, one-to-one so cue timings are preserved. */
  generateCaptions: (style: "clean" | "hook" | "punchy") => Promise<void>;
  /** Fill the active track by translating another track's cues into the active
   * track's language. Timings copy over; word timings don't survive
   * translation, so the new cues carry none. */
  translateSubtitleTrack: (fromLane: number) => Promise<void>;
  setSubtitlesView: (patch: CaptionLook & Partial<Pick<SubtitlesBlock, "showOnTimeline" | "locale">>) => void;
  /** How many words a caption holds at a time. Every track is re-cut on its
   * own words and then measured against the cut's mix, so the new captions
   * land on the speech instead of on arithmetic. One undo step. */
  setSubtitleWordsPerCue: (n: number) => Promise<void>;
  /** The subtitle track (row) the panel edits and generation writes to. */
  subtitleLane: number;
  setSubtitleLane: (lane: number) => void;
  /** Add a subtitle track — one language each, capped at MAX_SUBTITLE_LANES —
   * and make it the active one. */
  addSubtitleTrack: (locale?: string) => void;
  /** Remove a subtitle track: drops its cues and shifts higher tracks down. */
  removeSubtitleTrack: (lane: number) => void;
  /** Patch one track's settings (locale, dragged caption anchor). */
  setSubtitleTrackMeta: (lane: number, patch: Partial<SubtitleTrackMeta>) => void;
  /** Commit a cue's edited text (empty text deletes the cue). */
  setCueText: (id: string, text: string) => void;
  /** Set caption words on or off in the track's emphasis style, by cue id and
   * display-word index; `on` absent flips each word. `clear` first removes
   * every emphasized word (on `clear.lane` when given). One undo step. */
  setCueEmphasis: (
    edits: { id: string; indices: number[]; on?: boolean }[],
    clear?: { lane?: number }
  ) => void;
  /** Give one caption its own anchor (frame fractions), or hand it back to
   * its track's with null. Not an undo step on its own: a drag checkpoints
   * once and writes many. */
  setCuePosition: (id: string, pos: { x: number; y: number } | null) => void;
  /** Split a cue at a character offset — at real word timings when known. */
  splitCue: (id: string, charOffset: number) => void;
  mergeCueIntoPrev: (id: string) => void;
  deleteCue: (id: string) => void;
  updateCueTransient: (id: string, patch: Partial<SubtitleCue>) => void;
  /** Committed single-cue retime: keep the requested window's length, slide
   * right past occupied stretches on the cue's own lane so cues never overlap,
   * and detach the word timings (they described the old window). One undo step. */
  setCueTiming: (id: string, start: number, end: number) => void;
  /** Re-time cues and elements onto windows something else measured — the
   * caption alignment pass, which reads the mix itself. Exact times, ids,
   * text, word timings and lanes all kept, in one undo step, and nothing
   * slides: the caller's windows are already in order and non-overlapping,
   * so a per-item write that shoved its neighbours would undo the alignment
   * it was given. */
  retimeItems: (patch: {
    cues?: { id: string; start: number; end: number; words?: { t0: number; t1: number; w: string }[] }[];
    overlays?: { id: string; start: number; end: number }[];
  }) => void;
  /** Replace one subtitle track's captions wholesale, in timeline seconds —
   * what a lyric sync writes once it knows when every line lands. */
  setLaneCues: (lane: number, cues: { start: number; end: number; text: string; words?: { t0: number; t1: number; w: string }[] }[]) => void;
  /** Re-time listed cues to a generated voiceover: set each cue's [start, end]
   * and spread its words across the new span (the AI voice paces differently
   * from the original recording, so the word highlighter would otherwise drift). */
  retimeCues: (entries: { id: string; start: number; end: number }[]) => void;
  sortCues: () => void;
  /** Delete selected items and their explicit groups. Other items keep their times. */
  deleteSelection: () => void;
  /** Close the empty span on `lane` containing `at` — a video track, an audio
   * track, or a title track. Only that row's later items slide left; every
   * other row stays put. No-op when `at` isn't inside a gap. */
  removeLaneGap: (lane: LaneRef, at: number) => void;
  /** Timeline window [start, end) spanned by the current selection, or null if
   * nothing selectable is chosen. */
  selectionRange: () => { start: number; end: number } | null;
  /** Build a by-reference template from the current selection (media + the edit
   * that arranges it, rebased to 0), or null if nothing usable is selected. */
  selectionTemplate: () => TemplateSaveInput | null;
  /** Re-materialize a template into the project at `offset` seconds. `assetIds`
   * maps each `template.media` index to a freshly-added project asset id. */
  insertTemplate: (template: LibraryTemplate, assetIds: string[], offset: number) => void;
  /** Templates saved in this project (shown in the Media panel; persisted on
   * the doc). Their media reference project files by name. */
  templates: LibraryTemplate[];
  addTemplate: (input: TemplateSaveInput) => LibraryTemplate;
  renameTemplate: (id: string, name: string) => void;
  removeTemplate: (id: string) => void;
  /** The Media panel's folders (ProjectDoc.mediaFolders). Like the asset
   * list, they sit outside the undo history. */
  mediaFolders: MediaFolder[];
  /** Create a Media folder, filing `assetIds` into it; returns the new id. */
  addMediaFolder: (name: string, assetIds?: string[]) => string;
  renameMediaFolder: (id: string, name: string) => void;
  /** Delete a Media folder and every asset in it, timeline clips and all. */
  removeMediaFolder: (id: string) => void;
  /** File assets into a Media folder (null = back to the top level). */
  moveAssetsToMediaFolder: (ids: string[], folderId: string | null) => void;
  /** Append a project asset to a template as one more part at its end. */
  addAssetToTemplate: (templateId: string, assetId: string) => void;
  select: (sel: Selection) => void;
  /** Group selected timeline items; selecting a member selects the whole set. */
  groupSelection: () => string | null;
  moveTimelineSelection: (delta: number) => number;
  ungroupSelection: () => void;
  /** Write a group's camera onto every element member, keys in seconds from
   * the group's start; null removes it. */
  setGroupCamera: (
    groupId: string,
    cam: { keys: CameraKey[]; motionBlur?: number } | null,
    opts?: { transient?: boolean }
  ) => void;
  /** ⌘/⇧-click: add the item to the selection (or remove it if already in),
   * making it the new primary. */
  toggleSelect: (sel: NonNullable<Selection>) => void;
  /** Marquee sweep: replace the whole selection at once, last item primary. */
  setMultiSelection: (sels: NonNullable<Selection>[]) => void;
  seek: (t: number) => void;
  setPlaying: (p: boolean) => void;
  /** Play just the [start, end] stretch in the preview: seek to `start`,
   * play, and auto-pause at `end`. Effect pickers use it so choosing a
   * transition/animation immediately shows the real footage doing it. */
  previewRange: (start: number, end: number) => void;
  setPxPerSec: (v: number) => void;
  setTimelineH: (h: number) => void;
  setExportOpen: (v: boolean) => void;
  setDropActive: (v: "media" | "other" | null) => void;
  setAiOpen: (v: boolean) => void;
  setInspectorOpen: (v: boolean) => void;
  setTimelineOpen: (v: boolean) => void;
  /** Step the history; false when there is nothing to step to. */
  undo: () => boolean;
  redo: () => boolean;
  /** The same steps, answering what the step took back or put back: the
   * label its batch was opened with (a chat tool's name), or null when it
   * had none. Null when there is nothing to step to. */
  undoStep: () => { label: string | null } | null;
  redoStep: () => { label: string | null } | null;
  upsertRender: (r: RenderRecord) => void;
  removeRenders: (ids: string[]) => void;
  pushHistory: () => void;
  /** Coalesce every edit until the matching `endHistoryBatch` into one undo
   * step. Used so a whole assistant turn reverts with a single ⌘Z. Batches
   * opened while one is open join it: the run ends when the last one closes.
   * `label` names what the step was for. */
  beginHistoryBatch: (label?: string) => void;
  endHistoryBatch: () => void;
  /** Open one step inside the open run (a chat tool call inside its turn), so
   * an undo mid-turn takes back that call alone. With no run open the step is
   * a run of its own. Steps that overlap share one checkpoint. */
  beginHistoryStep: (label: string) => HistoryStep;
  /** Close `step`. A step whose run closed first was cut loose then, so its
   * close does nothing: the person's edits after the run are their own. */
  endHistoryStep: (step: HistoryStep) => void;
  /** Copy the selected clip/audio/overlay/title/cue(s) to the timeline clipboard. */
  copySelection: () => boolean;
  /** What the timeline clipboard holds, for a copy that leaves the tab. */
  copiedItems: () => TimelineClipboardItem[];
  /** Hand the timeline clipboard items that arrived from elsewhere — another
   * tab, another project — so the next paste lands them the way it lands a
   * copy made here. */
  setClipboard: (items: TimelineClipboardItem[]) => void;
  /** Empty the timeline clipboard, so the next paste is somebody else's — a
   * frame copied off the preview canvas takes the clipboard over this way. */
  clearClipboard: () => void;
  /** Paste the clipboard at the preview time (the skimmer while one is live,
   * the playhead otherwise) — sliding past anything already on the target
   * lane — and select the pasted item(s). */
  paste: (at?: number) => boolean;
  /** Paste `items` at `at` the way `paste` lands the clipboard, and answer
   * what landed, or null when nothing could. Copies from another timeline
   * come in this way, leaving the clipboard to the person. */
  pasteCopies: (items: TimelineClipboardItem[], at: number) => NonNullable<Selection>[] | null;
}

/** One open step of the history, held by whoever opened it so it closes
 * itself and no other. */
export interface HistoryStep {
  readonly label: string;
}

/** The label a chat turn's batch opens with, so an undo that steps back into
 * an earlier turn says that it took the whole turn. */
export const CHAT_TURN_LABEL = "chat turn";

// Per-project undo/redo stacks; both reset when a project loads. Capped so a
// long session (each snapshot deep-copies every clip/cue) can't grow unbounded.
const HISTORY_CAP = 100;
/** Most chat render records a doc keeps — settled cards past this fall off. */
export const RENDERS_CAP = 100;
const history: DocSnapshot[] = [];
const future: DocSnapshot[] = [];
/** A checkpoint captured on pointerdown/focus but not yet committed: it lands
 * in `history` only once an edit actually follows (see flush), so a bare
 * click-to-select never records a no-op snapshot or clears the redo branch. */
let pending: { snap: DocSnapshot; seq: number } | null = null;
/** Bumped whenever the persistable doc actually changes, letting a pending
 * checkpoint tell a real edit apart from a select/seek that touched nothing. */
let docSeq = 0;
/** >0 while a run of edits is being coalesced into one undo step (see
 * beginHistoryBatch). One checkpoint is captured when it goes 0→1. */
let batchDepth = 0;
/** While a run is open, the checkpoints of the steps opened inside it — one
 * per chat tool call — so the chat's undo mid-turn takes back its last call,
 * not the whole turn so far. Gone once the run closes: after the turn, ⌘Z
 * takes the turn back whole. */
const steps: DocSnapshot[] = [];
/** The steps open inside the run, by the handle each opener holds. They
 * share `stepPending`; the last one to close seals it. */
const openSteps = new Set<HistoryStep>();
/** What the open steps' shared checkpoint was for: every open step's name. */
const openStepLabel = () => [...openSteps].map((step) => step.label).join(", ");
/** Steps that opened with no run open and so hold a run of their own. */
const runSteps = new WeakSet<HistoryStep>();
/** The open steps' checkpoint, committed to `steps` as the last of them
 * closes if the doc changed meanwhile (see sealStep). */
let stepPending: { snap: DocSnapshot; seq: number } | null = null;
/** What each checkpoint was taken for — the label its batch opened with —
 * kept off the snapshot so every copy of the stacks carries it for free. */
const historyLabels = new WeakMap<DocSnapshot, string>();
/** Redo entries an undo of an inner step left, which go back onto `steps`. */
const stepRedos = new WeakSet<DocSnapshot>();
/** Set when an undo inside the open batch took a step back, so the batch's
 * close checks whether anything of the turn is left to record. */
let stepUndone = false;

/** The project-wide fields a history snapshot also carries, as they stood
 * when a timeline was closed. */
interface SharedFields {
  guideLines: GuideLines;
  colorSpace: OutputSpace;
  magnet: boolean;
  beats: Map<string, AssetBeats | undefined>;
  profiles: Map<string, SourceProfile | undefined>;
  sounds: Map<string, SoundFrom | undefined>;
}
/** Each closed timeline's undo and redo stacks: opening a timeline again
 * brings its history back. Session only, cleared when a project opens. */
const parkedHistory = new Map<TimelineId, { history: DocSnapshot[]; future: DocSnapshot[]; shared: SharedFields }>();

const sharedFields = (s: Pick<EditorState, "guideLines" | "colorSpace" | "magnet" | "assets">): SharedFields => ({
  guideLines: s.guideLines,
  colorSpace: s.colorSpace,
  magnet: s.magnet,
  beats: new Map(s.assets.map((a) => [a.id, a.beats])),
  profiles: new Map(s.assets.map((a) => [a.id, a.colorProfile])),
  sounds: new Map(s.assets.map((a) => [a.id, a.soundFrom])),
});

/** A project-wide setting changed on another timeline while this one was
 * closed is not this timeline's to undo: its snapshots take that setting as
 * it stands now. Settings untouched meanwhile keep their history. */
function rebaseShared(snaps: DocSnapshot[], then: SharedFields, now: SharedFields) {
  const moved = <T,>(a: Map<string, T>, b: Map<string, T>) =>
    new Set([...b].filter(([id, v]) => a.has(id) && a.get(id) !== v).map(([id]) => id));
  const beats = moved(then.beats, now.beats);
  const profiles = moved(then.profiles, now.profiles);
  const sounds = moved(then.sounds, now.sounds);
  for (const snap of snaps) {
    if (now.guideLines !== then.guideLines) snap.guideLines = { v: [...now.guideLines.v], h: [...now.guideLines.h] };
    if (now.colorSpace !== then.colorSpace) snap.colorSpace = now.colorSpace;
    if (now.magnet !== then.magnet) snap.magnet = now.magnet;
    if (beats.size) snap.beats = snap.beats.map((b) => (beats.has(b.id) ? { id: b.id, grid: now.beats.get(b.id) } : b));
    if (profiles.size)
      snap.sourceColor = snap.sourceColor.map((c) =>
        profiles.has(c.id) ? { id: c.id, profile: now.profiles.get(c.id) } : c
      );
    if (sounds.size)
      snap.soundFrom = snap.soundFrom.map((c) => (sounds.has(c.id) ? { id: c.id, from: now.sounds.get(c.id) } : c));
  }
}

/** Ids of clips a background generation run placed. Those clips are the
 * orchestrator's to manage — it swaps them idempotently and holds each shot's
 * timeline id — so the user's undo/redo must neither remove nor resurrect them.
 * They are dropped from every history snapshot and re-attached live on restore,
 * so stepping through history can't open a black gap under a running render or
 * bring back a shot the run already replaced. Transient: not persisted and
 * cleared on load, so a reopened project treats them as ordinary clips. */
const genClipIds = new Set<string>();
const genAudioIds = new Set<string>();

/** Timeline clipboard (⌘C/⌘V) — survives across projects in one session. One
 * entry per copied item so a multi-selection round-trips. */
export type { TimelineClipboardItem } from "./itemKinds";
let clipboard: TimelineClipboardItem[] = [];

/** Bumped whenever subtitle lanes renumber (a track removal). Async work that
 * captured a lane index checks it before landing, so a result can't write to
 * what is now a different language's track. */
let laneEpoch = 0;

/** Fields whose committed change moves or resizes a footprint. `in` checks
 * (not undefined-checks) because some patches clear a field by writing
 * `undefined` (e.g. speed back to 1×). */
const touches = (patch: object, keys: readonly string[]) => keys.some((k) => k in patch);

/**
 * Committed patches keep the lane invariant: segments never overlap. Each
 * settle runs after a committed update lands, scoped to the item's own lane.
 * A move (start / track / lane) re-places the item at the first spot where it
 * intrudes into no resident; a resize (in / out / speed / end) keeps its start
 * and pushes the following same-lane run right by the overflow. Video clips
 * never overlap — a transition is a render-time blend at the cut, not layout.
 * Writes are transient: the committed action that calls this owns the history
 * entry, so the patch and its settle undo as one step.
 */
function settleClipFootprint(id: string, patch: Partial<VideoClip>) {
  const moved = touches(patch, ["start", "track"]);
  if (!moved && !touches(patch, ["in", "out", "speed", "speedCurve"])) return;
  const st = useEditor.getState();
  const clip = st.clips.find((c) => c.id === id);
  if (!clip) return;
  const others = st.clips
    .filter((c) => c.id !== id && c.track === clip.track)
    .sort((a, b) => a.start - b.start);
  const len = clipLen(clip);
  if (moved) {
    let at = clip.start;
    for (const c of others) {
      const blockEnd = c.start + clipLen(c);
      if (blockEnd <= at + 1e-3) continue;
      if (c.start >= at + len - 1e-3) break;
      at = blockEnd;
    }
    if (Math.abs(at - clip.start) > 1e-9) st.updateClipTransient(id, { start: at });
    st.sortClips();
    return;
  }
  const next = others.find((c) => c.start >= clip.start - 1e-9);
  if (!next) return;
  const delta = clip.start + len - next.start;
  if (delta <= 1e-9) return;
  useEditor.setState((s) => ({
    clips: s.clips
      .map((c) =>
        c.id !== id && c.track === clip.track && c.start >= next.start - 1e-9
          ? { ...c, start: c.start + delta }
          : c
      )
      .sort((a, b) => a.start - b.start),
  }));
}

function settleAudioFootprint(id: string, patch: Partial<AudioClip>) {
  const moved = touches(patch, ["start", "lane"]);
  if (!moved && !touches(patch, ["in", "out", "speed"])) return;
  const st = useEditor.getState();
  const self = st.audioClips.find((a) => a.id === id);
  if (!self) return;
  const others = st.audioClips
    .filter((a) => a.id !== id && (a.lane ?? 0) === (self.lane ?? 0))
    .sort((a, b) => a.start - b.start);
  const len = clipLen(self);
  if (moved) {
    const at = nextFreeStart(footprints(others), self.start, len);
    if (Math.abs(at - self.start) > 1e-9) st.updateAudioTransient(id, { start: at });
    return;
  }
  const next = others.find((a) => a.start >= self.start - 1e-9);
  if (!next) return;
  const delta = self.start + len - next.start;
  if (delta <= 1e-9) return;
  useEditor.setState((s) => ({
    audioClips: s.audioClips.map((a) =>
      a.id !== id && (a.lane ?? 0) === (self.lane ?? 0) && a.start >= next.start - 1e-9
        ? { ...a, start: a.start + delta }
        : a
    ),
  }));
}

/** Apply a committed title patch and settle its lane. A start move without an
 * explicit end translates the title — its length rides along; an end change
 * resizes in place and pushes the run. Writes are transient: callers own the
 * history entry (exported for the AI's add_title, which patches inside the
 * add's own undo step; everything else comes through `updateOverlay`). */
export function applyOverlayPatchSettled(id: string, patch: OverlayPatch) {
  const st = useEditor.getState();
  const before = st.overlays.find((o) => o.id === id);
  if (!before) return;
  const p = { ...patch };
  if ("start" in p && !("end" in p) && p.start !== undefined)
    p.end = p.start + (before.end - before.start);
  const was = st.overlays;
  st.updateOverlayTransient(id, p);
  settleOverlayFootprint(id, p);

  // A member that moved alone, or pushed one aside, leaves its group's camera
  // on the timeline.
  const moved = useEditor.getState().overlays;
  const settled = settleCameras(was, moved);
  if (settled !== moved) useEditor.setState({ overlays: settled });
}

function settleOverlayFootprint(id: string, patch: OverlayPatch) {
  const moved = touches(patch, ["start", "lane"]);
  if (!moved && !touches(patch, ["end"])) return;
  const st = useEditor.getState();
  const self = st.overlays.find((o) => o.id === id);
  if (!self) return;
  const others = st.overlays
    .filter((o) => o.id !== id && (o.lane ?? 0) === (self.lane ?? 0))
    .sort((a, b) => a.start - b.start);
  // Its own length: a card cut on the beat can run a few frames, and a floor
  // here would read it as overlapping the next card and slide it away.
  const len = Math.max(1e-3, self.end - self.start);
  if (moved) {
    const at = nextFreeStart(
      others.map((o) => ({ start: o.start, end: o.end })),
      self.start,
      len
    );
    if (Math.abs(at - self.start) > 1e-9)
      st.updateOverlayTransient(id, { start: at, end: at + len });
    return;
  }
  const next = others.find((o) => o.start >= self.start - 1e-9);
  if (!next) return;
  const delta = self.end - next.start;
  if (delta <= 1e-9) return;
  useEditor.setState((s) => ({
    overlays: s.overlays.map((o) =>
      o.id !== id && (o.lane ?? 0) === (self.lane ?? 0) && o.start >= next.start - 1e-9
        ? { ...o, start: o.start + delta, end: o.end + delta }
        : o
    ),
  }));
}

/**
 * Shift a group's other members after one of them has been dragged, keeping
 * the set rigid: everyone moves by the same delta, so durations and the
 * spacing between members survive the move. A shift that would carry a member
 * before zero moves the whole group — the dragged element included — right by
 * the shortfall instead of squashing anyone. Unrelated elements the group
 * lands on are then pushed clear, so no lane ends up with two overlapping
 * overlays.
 *
 * Writes are transient: the caller's gesture already opened the undo step.
 */
export function moveOverlayGroup(anchor: Overlay, delta: number) {
  if (!anchor.groupId || Math.abs(delta) < 1e-9) return;
  const st = useEditor.getState();
  const members = st.overlays.filter((o) => o.groupId === anchor.groupId);
  if (members.length < 2) return;
  // `anchor` is the pre-drag element: it already sits at start + delta, while
  // the peers are still where they were, so both read their target off the
  // original start.
  const startOf = (o: Overlay) => (o.id === anchor.id ? anchor.start : o.start);
  const shortfall = Math.max(0, -Math.min(...members.map((o) => startOf(o) + delta)));
  const d = delta + shortfall;
  st.updateOverlaysTransient(
    members.map((o) => {
      const start = startOf(o) + d;
      return { id: o.id, patch: { start, end: start + (o.end - o.start) } };
    })
  );
  pushOverlaysClearOf(new Set(members.map((o) => o.id)));
}

/** Slide everything that is not in `ids` far enough right, lane by lane, that
 * nothing overlaps the moved set. Shifts only ever grow along a lane, so the
 * elements being pushed keep their own order and spacing. */
function pushOverlaysClearOf(ids: Set<string>) {
  const overlays = useEditor.getState().overlays;
  const cleared = overlaysClearOf(overlays, ids);
  if (cleared !== overlays) useEditor.setState({ overlays: cleared });
}

/** `overlays` with everything outside `ids` slid clear of the set, as a new
 * array; the same array back when nothing had to move. */
function overlaysClearOf(overlays: Overlay[], ids: Set<string>): Overlay[] {
  const moved = overlays.filter((o) => ids.has(o.id));
  const shifted = new Map<string, number>();
  for (const lane of new Set(moved.map((o) => o.lane ?? 0))) {
    const blocks = moved
      .filter((o) => (o.lane ?? 0) === lane)
      .map((o) => ({ start: o.start, end: o.end }));
    const others = overlays
      .filter((o) => !ids.has(o.id) && (o.lane ?? 0) === lane)
      .sort((a, b) => a.start - b.start);
    // Each element takes the first free spot at or after where it was, and
    // never before the one ahead of it — the same slide `nextFreeStart` gives
    // every other placement.
    let floor = -Infinity;
    for (const o of others) {
      const len = o.end - o.start;
      const start = nextFreeStart(blocks, Math.max(o.start, floor), len);
      if (start > o.start + 1e-6) shifted.set(o.id, start - o.start);
      floor = start + len;
    }
  }
  if (shifted.size === 0) return overlays;
  const cleared = overlays.map((o) => {
    const by = shifted.get(o.id);
    return by ? { ...o, start: o.start + by, end: o.end + by } : o;
  });
  return settleCameras(overlays, cleared);
}

/**
 * A clip with `patch` applied. A mask keyed on the clip's own picture stays
 * on its footage when the patch retimes the clip: a key at source second 2
 * still lands on source second 2 after a head trim or a speed change, so a
 * tracked outline keeps tracing the hand it was drawn around.
 */
function patchClip(c: VideoClip, patch: Partial<VideoClip>): VideoClip {
  const next = { ...c, ...patch };
  const kf = next.mask?.kf;
  if (!kf?.length || "mask" in patch) return next;
  const was = retimeOf(c);
  const now = retimeOf(next);
  if (was.key === now.key) return next;
  const moved = kf.map((k) => ({ ...k, t: now.tAt(was.srcAt(k.t)) })).sort((a, b) => a.t - b.t);
  return { ...next, mask: { ...next.mask!, kf: moved } };
}

/** Apply a source trim or speed change with the shared same-row collision rule. */
function resizeClipFootprint(clip: VideoClip, patch: Partial<VideoClip>) {
  useEditor.getState().pushHistory();
  useEditor.getState().updateClipTransient(clip.id, patch);
  settleClipFootprint(clip.id, patch);
}
// A failure as the store keeps it: the English the assistant and logs read,
// and its code beside it for the page to word.
const textOf = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));
const subtitleFailed = (failure: unknown) => ({
  subtitleError: textOf(failure),
  subtitleFailure: errorFields(failure, textOf(failure)),
});
const loadFailed = (failure: unknown) => ({
  loadError: textOf(failure),
  loadFailure: errorFields(failure, textOf(failure)),
});

const staleLaneError = {
  subtitleStatus: "error" as const,
  ...subtitleFailed(new UserError("subtitle_tracks_changed", "Subtitle tracks changed while working — run it again.")),
};

/** Earliest start at/after `t` where a `len`-long item fits between the
 * occupied `spans` of one lane: each blocker slides the candidate right to its
 * end until a big-enough gap opens. The one placement-collision primitive for
 * every lane track (add, paste, drop). */
export function nextFreeStart(spans: { start: number; end: number }[], t: number, len: number): number {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let at = t;
  for (const sp of sorted) {
    if (sp.end <= at + 1e-3) continue;
    if (sp.start >= at + len - 1e-3) break;
    at = sp.end;
  }
  return at;
}

/** The timeline footprints (start/end) of a set of clips, for the `nextFreeStart`
 * collision test. Every placement path — add, drop, paste — occupies the same
 * shape, so they share this instead of re-deriving `start + clipLen` inline. */
export function footprints(items: (VideoClip | AudioClip)[]): { start: number; end: number }[] {
  return items.map((c) => ({ start: c.start, end: c.start + clipLen(c) }));
}

/** Where a scene run's clip lands on a lane that may have moved since the
 * plan. `want` is the target spot (the plan's, or the live end of the run's
 * previous shot). Free residents slide the landing right exactly like
 * `nextFreeStart`; clips in `follow` — the run's own later shots — are never
 * slid past, because that would reorder the story: the landing pushes them
 * (and everything at or after them) right as one run instead. So takes that
 * render out of order still assemble in shot order, whatever the user moved
 * meanwhile. The one placement primitive for generated-scene clips, shared by
 * the live store and the background doc writer. */
export function placeInRun(
  row: { id: string; start: number; end: number }[],
  want: number,
  len: number,
  follow: ReadonlySet<string>
): { start: number; shifts: { id: string; start: number }[] } {
  const sorted = [...row].sort((a, b) => a.start - b.start);
  const followStart = sorted
    .filter((s) => follow.has(s.id))
    .reduce((m, s) => Math.min(m, s.start), Infinity);
  let at = Math.max(0, want);
  for (const sp of sorted) {
    if (sp.start >= followStart - 1e-6) break; // the push below clears these
    if (sp.end <= at + 1e-3) continue;
    if (sp.start >= at + len - 1e-3) break;
    at = sp.end;
  }
  const delta = at + len - followStart;
  const shifts =
    Number.isFinite(followStart) && delta > 1e-9
      ? sorted
          .filter((s) => s.start >= followStart - 1e-6)
          .map((s) => ({ id: s.id, start: s.start + delta }))
      : [];
  return { start: at, shifts };
}

/** Where a `len`-long clip dropped at pointer-time `t` lands on its row,
 * and how the clips after it slide to open room. The drop-at-pointer companion
 * to `nextFreeStart` (which only ever appends). The pointer is the insertion
 * point: a resident whose center sits left of it holds its place, and the rest
 * shift right as one run. The drop lands at the pointer, or right after the
 * last holding resident when the pointer is inside one, so every drop lands
 * beside where it was let go whatever its length — a long clip dropped near
 * the head of the row inserts there and carries the row after it. */
export function rippleInsert(
  row: VideoClip[],
  t: number,
  len: number
): { start: number; shifts: { id: string; start: number }[] } {
  const items = row
    .map((c) => ({ id: c.id, start: c.start, len: clipLen(c) }))
    .sort((a, b) => a.start - b.start);
  const before = items.filter((c) => c.start + c.len / 2 <= t);
  const after = items.filter((c) => c.start + c.len / 2 > t);
  const floor = before.reduce((m, c) => Math.max(m, c.start + c.len), 0);
  const start = Math.max(t, floor);
  const delta = after.length ? Math.max(0, start + len - after[0].start) : 0;
  const shifts = delta > 0 ? after.map((c) => ({ id: c.id, start: c.start + delta })) : [];
  return { start, shifts };
}

/** POST a transcribe spec and poll the job to completion. Returns the cues, or
 * null when the user switches projects mid-run. Throws user-facing errors.
 * Shared with the brief-to-video transcribe adapter. */
export async function runTranscription(projectId: string, spec: object): Promise<SubtitleCue[] | null> {
  // A cloud or browser project's media isn't on the engine's disk, so the
  // engine can't render the mix — the browser does, and then hands it to
  // whoever can transcribe it: this Mac when the app is running (on-device,
  // free, real word timings), the hosted route otherwise (included up to the
  // account's allowance, metered past it). A local project skips all of it;
  // the engine already holds the media and runs the whole job.
  if (getBackend().kind !== "local") {
    const s = spec as CloudTranscribeSpec;
    if (s.clips.length === 0 && s.audio.length === 0) {
      throw new UserError("timeline_media_required", "Add audio or video to the timeline first.");
    }
    const stale = () => useEditor.getState().projectId !== projectId;
    const mix = await renderMix(projectId, s, useEditor.getState().assets);
    if (stale()) return null;
    if (!mix) return []; // nothing audible — no speech, like the engine's short-circuit
    const samples = mix.getChannelData(0);
    if (hasLocalCompute()) {
      try {
        return await engineTranscribeSamples(samples, s.duration, s.locale, stale);
      } catch {
        // The app went away, or on-device speech is unavailable on this Mac.
        // The hosted route still works, so the user never sees the difference.
      }
    }
    // The hosted model reads cue times off the audio by ear, so they land near
    // the speech rather than on it; the mix is right here to settle it.
    const cues = await transcribeSamples(samples, s.locale, stale);
    return cues && alignCues(cues, samples, mix.sampleRate, { snap: 0.6 });
  }
  // The engine runs one transcription at a time; the client-side turn queue
  // keeps this job from colliding with a background sweep chunk (or vice
  // versa) and failing on the busy slot.
  return withEngineStt(async () => {
    const res = await apiFetch(`/api/cut/projects/${projectId}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(spec),
    });
    const body = await apiJson<{ id?: string }>(res);
    if (!res.ok || !body.id) {
      throw errorFromBody(body, new UserError("transcription_start_failed", "Transcription failed to start."));
    }
    for (;;) {
      await new Promise((r) => setTimeout(r, 600));
      if (useEditor.getState().projectId !== projectId) return null;
      const st = await apiFetch(`/api/cut/projects/${projectId}/transcribe?job=${body.id}`);
      if (!st.ok) throw new UserError("transcription_job_lost", "The transcription job was lost — try again.");
      const status = (await st.json()) as { status: string; error?: string; cues?: SubtitleCue[] };
      if (status.status === "error") {
        throw errorFromBody(status, new UserError("transcription_failed", "Transcription failed."));
      }
      if (status.status === "done") {
        return useEditor.getState().projectId === projectId ? (status.cues ?? []) : null;
      }
    }
  });
}

// Doc-mutating state: in a read-only shared view the set wrapper drops these
// keys from every write, so edit paths anywhere in the app become no-ops.
// Hydration (loadProject, the shared-view poll) escapes via `hydrating`.
export const DOC_KEYS = [
  "projectName",
  "saveState",
  "assets",
  "clips",
  "transitions",
  "audioClips",
  "overlays",
  "timeline",
  "timelines",
  "templates",
  "mediaFolders",
  "aspect",
  "guides",
  "guideLines",
  "background",
  "colorSpace",
  "magnet",
  "fromTemplate",
  "publish",
  "notes",
  "subtitles",
  "genvideo",
  "renders",
] as const;
let hydrating = false;
/** Assets whose proxy this page cannot decode (`holdProxyOff`): their links
 * are minted without one, while the doc keeps it. */
const proxyOffHere = new Set<string>();
const proxyOn = (a: { id: string; proxy?: unknown }) => !!a.proxy && !proxyOffHere.has(a.id);
/** A held proxy is going to be dropped or replaced: links mint it again. */
export const releaseProxyHold = (id: string) => void proxyOffHere.delete(id);

/**
 * The magnet's part of a write: with it on, a write that touches the clips —
 * or turns the magnet on — leaves track 0 closed up. A live drag holds off
 * until release (the drag-end settle below), so the slot a move parts open
 * stays open under the pointer. A read-only view shows the doc as stored.
 */
function closeUpWrite(prev: EditorState, next: Partial<EditorState>): Partial<EditorState> {
  const magnet = next.magnet ?? prev.magnet;
  if (!magnet || prev.readOnly || isDragActive() || !(next.clips || next.magnet)) {
    return next;
  }

  const clips = next.clips ?? prev.clips;
  const subtitles = next.subtitles ?? prev.subtitles;
  const closed = closeTrack0({
    clips,
    transitions: next.transitions ?? prev.transitions,
    audioClips: next.audioClips ?? prev.audioClips,
    overlays: next.overlays ?? prev.overlays,
    cues: subtitles.cues,
  });
  if (closed.clips === clips) {
    return next;
  }

  return {
    ...next,
    clips: closed.clips,
    transitions: closed.transitions,
    audioClips: closed.audioClips,
    overlays: closed.overlays,
    subtitles: { ...subtitles, cues: closed.cues },
  };
}

/**
 * The invariants every write to the store passes through, wherever it comes
 * from: a read-only project takes no doc changes, the track stack stays
 * grounded, the per-clip transition/anim fields stay caches of the bars, and
 * the playhead stays inside the timeline.
 *
 * The clip fields are what the preview and the export actually render from,
 * so a write that moved clips or bars without re-deriving them would ship a
 * blend at a joint that no longer has one. This runs inside `setState`
 * itself, so no caller — action, module helper, or anything outside this
 * file — can write past it.
 */
function normalizeWrite(prev: EditorState, incoming: Partial<EditorState>): Partial<EditorState> {
  let next = incoming;
  if (prev.readOnly && !hydrating) {
    next = { ...next };
    for (const k of DOC_KEYS) delete (next as Record<string, unknown>)[k];
  }
  if (next.clips) next = { ...next, clips: closeMicroGaps(groundTracks(next.clips)) };
  next = closeUpWrite(prev, next);
  if (next.clips || next.transitions) {
    const clips = next.clips ?? prev.clips;
    const derived = deriveTransitionFields(clips, next.transitions ?? prev.transitions);
    if (derived !== clips) next = { ...next, clips: derived };
  }
  // The playhead cannot outlive the timeline. Deleting the last of a long
  // row shortens the project under a playhead standing past the new end,
  // which leaves the readout ahead of the total and — since the playhead is
  // placed with a transform, and transforms count toward scrollable
  // overflow — stretches the scroll area into empty space. Clamping here
  // covers every edit that shortens anything, present and future.
  if (next.clips || next.audioClips || next.overlays) {
    clampPlayhead(
      projectDuration({
        clips: next.clips ?? prev.clips,
        audioClips: next.audioClips ?? prev.audioClips,
        overlays: next.overlays ?? prev.overlays,
      })
    );
  }
  return next;
}

/**
 * The whole cut as a transcribe spec: the track-0 spans in order with their
 * gaps as explicit silent spacers, plus every audible soundtrack and layer
 * clip as a positioned source. Speech can live anywhere on the timeline, so
 * dialogue on a layer clip gets captioned and a layer-only cut still works.
 *
 * One builder serves both readers of the cut's audio — the transcriber and
 * the mix render the caption alignment pass measures against — so a caption is
 * always checked against the same audio it was written from. Null when the
 * timeline has nothing audible.
 */
export function cutTranscribeSpec(
  s: Pick<EditorState, "clips" | "assets" | "audioClips" | "overlays">,
  locale?: string
): CloudTranscribeSpec | null {
  const spans = getClipSpans(s.clips, s.assets);
  const duration = projectDuration(s);
  const assetById = new Map(s.assets.map((a) => [a.id, a]));
  type Item = CloudTranscribeSpec["audio"][number];
  /** The stretch `[fromT, toT]` of a span's sound (timeline seconds from its
   * head at `start`) as a placed item, read off its sound file: the video's
   * own track or the recording bound to it. Null when that file holds none
   * of it. */
  const placed = (
    c: Parameters<typeof soundWindow>[0],
    src: { asset: MediaAsset; offset: number; limit: number },
    start: number,
    fromT: number,
    toT: number,
    volume: number
  ): Item | null => {
    const w = soundWindow(c, src, fromT, toT);
    return w
      ? {
          file: src.asset.fileName,
          in: w.lo,
          out: w.hi,
          start: start + fromT + w.at,
          volume,
          speed: w.span.speed,
          speedCurve: w.span.speedCurve,
          reverse: w.span.reverse,
        }
      : null;
  };
  const own = (asset: MediaAsset) => ({ asset, ...OWN_SOUND });
  const audio: Item[] = [];
  for (const a of s.audioClips) {
    const asset = assetById.get(a.assetId);
    if (!asset || a.hidden || a.reverse || a.start >= duration) continue;
    const src = soundSourceOf(asset, assetById);
    if (!src.bound && assetIsSilent(asset)) continue;
    const item = placed(a, src, a.start, 0, retimeOf(a).len, a.volume);
    if (item) audio.push(item);
  }
  // Every upper-track clip's sound, split edit included; on track 0 the fold
  // carries the clip itself, so only what plays off its own footprint — a
  // bound recording, a split edit's lead and tail — rides here.
  const audible = (sp: ClipSpan) =>
    !sp.clip.hidden && !sp.clip.muted && !sp.clip.reverse && (!!sp.sound || !assetIsSilent(sp.asset));
  for (const track of new Set(overlayLayers(s.clips).map((c) => c.track))) {
    for (const sp of getClipSpans(s.clips, s.assets, track)) {
      if (!audible(sp) || sp.start >= duration) continue;
      const item = placed(sp.clip, sp.sound ?? own(sp.asset), sp.start, -(sp.soundLead ?? 0), sp.len + (sp.soundTail ?? 0), 1);
      if (item) audio.push(item);
    }
  }
  for (const sp of spans) {
    if (!audible(sp)) continue;
    const src = sp.sound ?? own(sp.asset);
    const pieces: [number, number][] = sp.sound
      ? [[-(sp.soundLead ?? 0), sp.len + (sp.soundTail ?? 0)]]
      : [
          [-(sp.soundLead ?? 0), 0],
          [sp.len, sp.len + (sp.soundTail ?? 0)],
        ];
    for (const [from, to] of pieces) {
      if (to - from <= 1e-3) continue;
      const item = placed(sp.clip, src, sp.start, from, to, 1);
      if (item) audio.push(item);
    }
  }
  if (spans.length === 0 && audio.length === 0) return null;
  const silentSpacer = (len: number) => ({ file: "", in: 0, out: len, muted: true, speed: 1, transition: 0 });
  return {
    duration,
    ...(locale ? { locale } : {}),
    // The mix is a sequential fold, so gaps between the free-placed clips ship
    // as explicit silent spacers (empty file). An overlay-only cut has no
    // track-0 spans: the whole bed is one spacer.
    clips:
      spans.length === 0
        ? [silentSpacer(duration)]
        : spanSequence(spans).flatMap(({ gapBefore, span: sp }) => [
            ...(gapBefore > 0 ? [silentSpacer(gapBefore)] : []),
            {
              file: sp.asset.fileName,
              in: sp.clip.in,
              out: sp.clip.out,
              // Sound played backward is not speech; the clip keeps its
              // time in the mix as silence. A bound recording plays from
              // the items above, so the slot holds silence too.
              muted: sp.clip.muted || assetIsSilent(sp.asset) || !!sp.clip.reverse || !!sp.sound,
              speed: clipSpeed(sp.clip),
              speedCurve: sp.clip.speedCurve,
              // The clamped cross-dissolve overlap, so the mix overlaps clip
              // audio the same way the timeline does and cues stay in sync.
              transition: sp.transitionOut,
            },
          ]),
    audio,
  };
}

/** The frame size the user chose most recently, across projects. A project
 * whose doc carries no aspect opens at this size; the choice counts as
 * deliberate, so the first-footage guess leaves it alone. */
const LAST_ASPECT_KEY = "cut-last-aspect";

export function lastChosenAspect(): Aspect | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return normalizeAspect(localStorage.getItem(LAST_ASPECT_KEY));
  } catch {
    return null;
  }
}

function rememberAspect(a: Aspect) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(LAST_ASPECT_KEY, a);
  } catch {
    // Private-mode storage rejections leave the in-project choice intact.
  }
}

export const useEditor = create<EditorState>((baseSet, get, api) => {
  // Normalizing is bolted onto setState itself, not onto a local helper the
  // actions happen to use: the store's own module-level helpers write through
  // `useEditor.setState`, and one of those skipping the derive is how a clip
  // kept rendering a transition its bar had already left.
  const set = (
    partial:
      | Partial<EditorState>
      | ((s: EditorState) => Partial<EditorState>),
    replace?: boolean
  ) =>
    baseSet(
      (prev) => normalizeWrite(prev, typeof partial === "function" ? partial(prev) : partial),
      replace as false | undefined
    );
  api.setState = set as typeof api.setState;

  const snapshot = (): DocSnapshot => {
    const { clips, transitions, audioClips, overlays, subtitles, assets, guideLines, colorSpace, magnet } = get();
    return {
      beats: assets.map((a) => ({ id: a.id, grid: a.beats })),
      sourceColor: assets.map((a) => ({ id: a.id, profile: a.colorProfile })),
      soundFrom: assets.map((a) => ({ id: a.id, from: a.soundFrom })),
      guideLines: { v: [...guideLines.v], h: [...guideLines.h] },
      colorSpace,
      magnet,
      // Render-owned clips are excluded — history captures the user's timeline,
      // not the background run's placements (restoreDoc re-attaches the live ones).
      clips: clips.filter((c) => !genClipIds.has(c.id)).map((c) => ({ ...c })),
      transitions: transitions.map((t) => ({ ...t })),
      audioClips: audioClips.filter((c) => !genAudioIds.has(c.id)).map((c) => ({ ...c })),
      overlays: overlays.map((o) => ({ ...o })),
      subtitles: {
        ...subtitles,
        cues: subtitles.cues.map((c) => ({ ...c, words: c.words?.map((w) => ({ ...w })) })),
      },
    };
  };

  /** Apply a history snapshot, re-attaching the render-owned clips it omitted so
   * an undo/redo never disturbs a background run's placements. The live gen
   * clips are read at restore time, so the set is always current. The
   * selection survives when what it points at still exists in the restored
   * doc — an undo mid-session (a brush stroke, a panel edit) keeps the panel
   * and its stage gizmos on the clip being worked. */
  const restoreDoc = (snap: DocSnapshot) => {
    const { beats, sourceColor, soundFrom, ...doc } = snap;
    const { clips, audioClips, assets, selection, multiSelection } = get();
    const genClips = clips.filter((c) => genClipIds.has(c.id));
    const genAudio = audioClips.filter((c) => genAudioIds.has(c.id));
    // Beat grids go back onto the assets they came off. An asset imported
    // since the checkpoint was taken is not in it and keeps the grid it has.
    const grids = new Map(beats.map((b) => [b.id, b.grid]));
    const profiles = new Map(sourceColor.map((c) => [c.id, c.profile]));
    const sounds = new Map(soundFrom.map((c) => [c.id, c.from]));
    const withBeats = assets.map((a) => {
      let next = a;
      if (grids.has(a.id) && grids.get(a.id) !== a.beats) next = { ...next, beats: grids.get(a.id) };
      if (profiles.has(a.id) && profiles.get(a.id) !== a.colorProfile)
        next = withAssetField(next, "colorProfile", profiles.get(a.id));
      if (sounds.has(a.id) && sounds.get(a.id) !== a.soundFrom) next = withAssetField(next, "soundFrom", sounds.get(a.id));
      return next;
    });
    const beatsMoved = withBeats.some((a, i) => a !== assets[i]);
    const nextClips = [...doc.clips, ...genClips].sort((a, b) => a.start - b.start);
    const nextAudio = [...doc.audioClips, ...genAudio];
    const survives = (sel: Selection): boolean => {
      if (!sel) return false;
      switch (sel.kind) {
        case "clip":
          return nextClips.some((c) => c.id === sel.id);
        case "audio":
          return nextAudio.some((c) => c.id === sel.id);
        case "overlay":
          return doc.overlays.some((o) => o.id === sel.id);
        case "cue":
          return doc.subtitles.cues.some((c) => c.id === sel.id);
        case "transition":
          return doc.transitions.some((t) => t.id === sel.id);
      }
    };
    const nextMulti = multiSelection.filter(survives);
    set({
      ...doc,
      clips: nextClips,
      audioClips: nextAudio,
      ...(beatsMoved ? { assets: withBeats } : {}),
      selection: survives(selection) ? selection : nextMulti[nextMulti.length - 1] ?? null,
      multiSelection: nextMulti,
    });
  };

  /** Seal the deferred checkpoint: commit it to history only if the doc
   * changed since it was taken; otherwise drop it and leave redo intact. */
  const flush = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    if (docSeq !== p.seq) {
      history.push(p.snap);
      if (history.length > HISTORY_CAP) history.shift();
      future.length = 0; // a real edit invalidates the redo branch
    }
  };

  /** An undo inside a batch spends its checkpoint, so the rest of the batch
   * takes a fresh one from where the undo left the doc — else the next undo in
   * the same chat turn would step back into the turn before. */
  const rearmBatch = () => {
    if (batchDepth > 0) pending = { snap: snapshot(), seq: docSeq };
    rearmStep();
  };

  /** The same for an open step an undo ran inside: the undo is not that
   * step's edit to record. */
  const rearmStep = () => {
    if (openSteps.size === 0) return;
    stepPending = { snap: snapshot(), seq: docSeq };
    historyLabels.set(stepPending.snap, openStepLabel());
  };

  /** Seal the open steps' checkpoint into `steps` if the doc changed under
   * it, the way flush seals a run's. */
  const sealStep = () => {
    if (!stepPending) return;
    const p = stepPending;
    stepPending = null;
    if (docSeq !== p.seq) {
      steps.push(p.snap);
      if (steps.length > HISTORY_CAP) steps.shift();
      future.length = 0;
    }
  };

  /** Drop the open batch's checkpoint when the doc stands where it did as the
   * batch opened — every step of it undone — so the batch records no step
   * that changes nothing, and an undo past it reaches the edit before. */
  const dropIdlePending = () => {
    if (pending && JSON.stringify(snapshot()) === JSON.stringify(pending.snap)) pending = null;
  };

  /** A checkpoint of the doc as it stands, carrying `like`'s label: the entry
   * the other stack gets when a step moves across. */
  const labelledSnapshot = (like: DocSnapshot): DocSnapshot => {
    const snap = snapshot();
    const label = historyLabels.get(like);
    if (label !== undefined) historyLabels.set(snap, label);
    return snap;
  };

  const push = () => {
    // Inside a batch a single checkpoint (taken at beginHistoryBatch) already
    // covers every edit, so individual pushes are no-ops.
    if (batchDepth > 0) return;
    flush(); // seal the previous edit's checkpoint before starting a new one
    pending = { snap: snapshot(), seq: docSeq };
  };

  /** Remove one gen-swap placement (video or audio) by id: the clip, its
   * gen-set entry, and any selection pointing at it. No push() — the
   * orchestrator's swaps stay off the undo stack. */
  const removeGenPlacement = (id: string, kind: "clip" | "audio") => {
    const exists =
      kind === "clip"
        ? get().clips.some((c) => c.id === id)
        : get().audioClips.some((c) => c.id === id);
    if (!exists) return;
    (kind === "clip" ? genClipIds : genAudioIds).delete(id);
    set((s) => {
      const keep = (sel: Selection) => !(!!sel && sel.kind === kind && sel.id === id);
      const multiSelection = s.multiSelection.filter(keep);
      return {
        ...(kind === "clip"
          ? { clips: s.clips.filter((c) => c.id !== id) }
          : { audioClips: s.audioClips.filter((c) => c.id !== id) }),
        multiSelection,
        selection: keep(s.selection) ? s.selection : multiSelection[multiSelection.length - 1] ?? null,
      };
    });
  };

  /** Shared add for overlay elements: aim for the playhead, slide to the
   * home lane's next free slot so the new element never lands on an existing
   * one, and select the result. One undo step.
   *
   * Effects keep their own rows. An effect filters the picture under it while
   * the rest draw on top, so they read as separate work and the timeline
   * carries them as separate rows — which is also what lets effect rows lead
   * the band (`overlayLaneOrder`). */
  const addElement = (
    kind: OverlayKind,
    build: (start: number, end: number, lane: number) => Overlay,
    /** A drop aims at where it landed — a time on the timeline and, when it
     * came down on a row, that row. Absent, the playhead and the home row. */
    aim: { at?: number; lane?: number; len?: number } = {}
  ) => {
    push();
    const place =
      aim.lane !== undefined
        ? { lane: aim.lane, shiftDown: false }
        : elementPlacement(get().overlays, kind);
    // A row opening at the top pushes every existing row down one.
    const rest = place.shiftDown
      ? get().overlays.map((o) => ({ ...o, lane: (o.lane ?? 0) + 1 }))
      : get().overlays;
    const t = aim.at ?? playheadAt();
    const total = totalDuration(get().clips);
    const taken = rest
      .filter((o) => (o.lane ?? 0) === place.lane)
      .map((o) => ({ start: o.start, end: o.end }));
    const len = aim.len ?? 3;
    // Keep the element within the film; with no clips yet there is no film
    // to stay inside, so it lands where it was aimed.
    const start = nextFreeStart(taken, total > 0 ? Math.min(t, Math.max(0, total - 0.5)) : t, len);
    const overlay = build(start, Math.min(start + len, Math.max(total, start + len)), place.lane);
    set(() => ({
      overlays: [...rest, overlay],
      ...sole({ kind: "overlay", id: overlay.id }),
    }));
  };

  /** Reset to an empty, loading project and drain any background doc writes
   * still queued for it, so no open ever reads a half-written document. */
  let loadGeneration = 0;
  let loadTarget: string | null = null;
  const resetForOpen = async (id: string, viewer: boolean, generation: number) => {
    const { holdEditorLoad } = await import("./editorWork");
    const release = await holdEditorLoad();
    try {
      if (generation !== loadGeneration) return;
      // Blob URLs minted for the project being left go with it; the next open
      // of that project re-registers what its store holds. A re-open of the
      // same project keeps them — its state still points at them.
      const prev = get().projectId;
      if (prev && prev !== id) revokeRegistered(`/api/cut/projects/${prev}/`);
      // Coming back to a project whose revoke is still waiting on an in-flight
      // render's hold: the subtree is live again, so the revoke no longer
      // applies — hydration is about to reuse those registrations.
      cancelRevoke(`/api/cut/projects/${id}/`);
      history.length = 0;
      future.length = 0;
      pending = null;
      steps.length = 0;
      stepPending = null;
      parkedHistory.clear();
      // A fresh project owns no live run — any prior run's render-owned ids are
      // stale, and the loaded clips are ordinary, fully-undoable content.
      genClipIds.clear();
      genAudioIds.clear();
      hydrating = true;
      set({
        projectId: id,
        loaded: false,
        loadError: null, loadFailure: null,
        saveState: "saved",
        resumePush: null,
        // A share view is the one that refuses edits, and the surface opening
        // the project is what knows it is one. Every other open clears the flag:
        // left standing, it follows a tab out of a share link and back into that
        // person's own projects, where a read-only editor keeps the mouse and
        // loses the keyboard — which reads as a keyboard that has stopped
        // working.
        readOnly: viewer,
        sharedFeatures: viewer ? get().sharedFeatures : null,
        selectedKey: null,
        assets: [],
        loadingMedia: new Set<string>(),
        clips: [],
        transitions: [],
        audioClips: [],
        overlays: [],
        timeline: "main",
        timelines: {},
        templates: [],
        mediaFolders: [],
        aspect: lastChosenAspect() ?? "9:16",
        aspectTouched: lastChosenAspect() !== null,
        fromTemplate: null,
        guides: [],
        guidesHidden: false,
        guideLines: EMPTY_GUIDE_LINES,
        background: DEFAULT_BACKGROUND,
        colorSpace: "sdr",
        magnet: false,
        selection: null,
        multiSelection: [],
        playing: false,
        buffering: false,
        previewStopAt: null,
        removalPeek: null,
        subtitles: emptySubtitles(),
        subtitleLane: 0,
        subtitleStatus: "idle",
        subtitleError: null, subtitleFailure: null,
        exportOpen: false,
        genvideo: undefined,
        renders: [],
        firstOpen: undefined,
      });
      hydrating = false;
      // A background scene run may still be writing this project's doc — drain
      // its queued writes so the open never reads a half-written doc. Ordering
      // matters: projectId is set (loaded false) BEFORE this await, so a write
      // arriving during the drain waits for the load (projectWriteMode) instead
      // of queueing a doc write the drain would miss — nothing can land between
      // the drain and the fetch that follows. Lazy import: docWriter reads store
      // helpers, so a static import would be a cycle.
      await import("./genvideo/docWriter").then((m) => m.docWriterIdle(id)).catch(() => {});
    } finally { release(); }
  };

  return {
    projectId: null,
    projectName: "",
    loaded: false,
    loadEpoch: 0,
    loadError: null, loadFailure: null,
    saveState: "saved",
    resumePush: null,
    readOnly: false,
    sharedFeatures: null,

    assets: [],
    loadingMedia: new Set<string>(),
    clips: [],
    transitions: [],
    audioClips: [],
    overlays: [],
    timeline: "main",
    timelines: {},
    templates: [],
    mediaFolders: [],
    aspect: lastChosenAspect() ?? "9:16",
    aspectTouched: lastChosenAspect() !== null,
    fromTemplate: null,
    guides: [],
    guidesHidden: false,
    guideLines: EMPTY_GUIDE_LINES,
    background: DEFAULT_BACKGROUND,
    colorSpace: "sdr",
    magnet: false,
    selection: null,
    multiSelection: [],
    selectedKey: null,
    playing: false,
    buffering: false,
    previewStopAt: null,
    removalPeek: null,
    pxPerSec: 60,
    timelineH: TIMELINE_H_DEFAULT,
    publish: { caption: "", tags: "", soundTitle: "", handle: "" },
    notes: { text: "", publishedAt: "", links: [] },
    subtitles: emptySubtitles(),
    subtitleLane: 0,
    subtitleStatus: "idle",
    subtitleError: null, subtitleFailure: null,
    subtitleStartedAt: null,
    exportOpen: false,
    dropActive: null,
    aiOpen: typeof window !== "undefined" && localStorage.getItem("cut-ai-open") === "1",
    inspectorOpen: typeof window === "undefined" || localStorage.getItem("cut-inspector-open") !== "0",
    timelineOpen: typeof window === "undefined" || localStorage.getItem("cut-timeline-open") !== "0",
    genvideo: undefined,
    renders: [],

    loadProject: async (id, opts) => {
      // In-place re-reads (the change poll) say so
      // explicitly: the whole point of those is that the stored copy has moved
      // on, so the snapshot below is exactly the wrong thing to paint. A fresh
      // open of a project this store happened to hold last — going home and
      // clicking back in — is not a re-read, and gets the snapshot's head
      // start like any other open.
      const inPlace = opts?.inPlace === true;
      const generation = ++loadGeneration;
      loadTarget = id;
      const current = () => generation === loadGeneration;
      await resetForOpen(id, opts?.viewer === true, generation);
      if (!current()) return;

      // One shape of hydration, used by both the snapshot painted below and
      // the live document that replaces it, so the legacy migrations happen
      // once per document rather than once per code path.
      const hydrate = (doc: Partial<ProjectDoc>, assets: MediaAsset[], ui: ProjectUiState) =>
        get().applyDocState(doc, assets, ui);

      // Filmstrips and waveforms live in the IndexedDB caches, so a sweep
      // right after each paint puts them on the timeline in the same breath
      // as the clips. enrichAsset skips whatever is already filled, so the
      // snapshot's sweep and the live document's compose.
      const sweepEnrich = () =>
        void import("./media")
          .then((m) => {
            if (!current() || get().projectId !== id || !get().loaded) return;
            for (const a of get().assets) void m.enrichAsset(a);
          })
          .catch(() => {});

      // The live document goes out first, so everything below is a head start
      // on it and never a substitute for it.
      const docReq = apiFetch(`/api/cut/projects/${id}`);
      const uiReq = loadUiState(id);
      let landed = false;
      const settle = () => {
        landed = true;
      };
      void docReq.then(settle, settle);

      // Paint the copy this browser last held. It is written on load and on
      // every successful save, so for the ordinary case — reopening your own
      // project — it is the document, and the editor draws on the next frame
      // instead of a round trip later. Whether it is still on screen when the
      // live document arrives decides how that one is applied.
      let paintedFromCache = false;
      // The painted snapshot held unsaved edits: they resume as the document,
      // and autosave pushes them back up.
      let paintedDirty = false;
      let dirtyBase: string | null = null;
      try {
        const [cached, ui] = inPlace
          ? [null, null]
          : await Promise.all([readCachedDoc(id), uiReq]);
        const stored = cached?.doc;
        const openable = () => current() && !landed && get().projectId === id && !get().loaded;
        if (stored && ui && openable()) {
          const stale = stored.assets ?? [];
          // Signed R2 links are cached alongside the doc, so a snapshot open
          // hands its clips the very URLs the live load is about to hand
          // them: identical strings, so nothing reloads when it lands. Local
          // and browser projects serve their own bytes; their URLs are minted
          // per session and never cached.
          const kind = getBackend().kind;
          // Files this browser already holds paint straight off disk: the
          // snapshot resolves the same blob URLs the live load is about to
          // resolve, so a reopened cloud project's images and audio are on
          // screen before any request returns.
          const [links, held] = await Promise.all([
            kind === "local" || kind === "browser"
              ? null
              : readCachedMediaLinks(id, stale.map((a) => a.fileName)),
            (async () => {
              const held = new Map<string, string>();
              if (kind !== "cloud") return held;
              await Promise.all(
                stale.map(async (a) => {
                  const url = await localMediaUrl(id, a.fileName);
                  if (url) held.set(a.fileName, url);
                })
              );
              return held;
            })(),
          ]);
          if (openable()) {
            hydrate(
              stored,
              stale.map((a) => ({
                ...a,
                url: held.get(a.fileName) ?? links?.urls.get(a.fileName) ?? mediaUrl(id, a.fileName),
                ...(a.proxy && proxyOn(a) ? { proxyUrl: links?.urls.get(a.proxy.fileName) ?? mediaUrl(id, a.proxy.fileName) } : {}),
              })),
              ui
            );
            // Keep the re-mint schedule honest even if the live load never
            // arrives: these links do expire.
            markSignedBatch(id, links?.expiresAt ?? null);
            paintedFromCache = true;
            sweepEnrich();
            if (cached?.dirty && !get().readOnly) {
              paintedDirty = true;
              dirtyBase = cached.baseVersion;
              // The push must carry the version these edits were made on top
              // of, so a server copy that moved on answers 409 instead of
              // being overwritten. Pinned now, before any save can dispatch.
              if (getBackend().kind === "cloud") pinDocBase(id, dirtyBase);
              set({ saveState: "dirty", resumePush: cached.save });
            }
          }
        }
      } catch {
        // A snapshot miss costs a spinner and nothing else.
      }

      try {
        const [res, ui] = await Promise.all([docReq, uiReq]);
        if (!current()) return;
        if (!res.ok) {
          // Gone, or no longer ours to read: the server is the authority on
          // that, so retire the snapshot and show the error even when it is
          // already on screen. Any other status is a server having a bad
          // moment, which is the same case as not reaching it at all.
          if ([401, 403, 404].includes(res.status)) {
            pinDocBase(id, null);
            dropCachedDoc(id);
            set({ loaded: false, ...loadFailed(new UserError("project_gone", "This project no longer exists.")), resumePush: null });
            return;
          }
          throw new UserError("project_load_failed", "This project could not be loaded.");
        }
        const doc = (await res.json()) as ProjectDoc;
        if (!current()) return;
        if (get().projectId === id) noteProjectRevision(id, res.headers.get("x-cut-doc-version"));
        // The strips and peaks the snapshot's sweep already filled ride
        // across the replacement — the landing document names the same
        // assets, and blanking them would gray the timeline it just painted.
        const prior = new Map(get().assets.map((a) => [a.id, a]));
        const assets: MediaAsset[] = doc.assets.map((a) => {
          const kept = prior.get(a.id);
          return {
            ...a,
            ...(kept?.thumbs ? { thumbs: kept.thumbs, thumbStep: kept.thumbStep } : {}),
            ...(kept?.sceneCuts !== undefined ? { sceneCuts: kept.sceneCuts } : {}),
            ...(kept?.peaks !== undefined ? { peaks: kept.peaks } : {}),
            url: mediaUrl(id, a.fileName),
            ...(a.proxy && proxyOn(a) ? { proxyUrl: mediaUrl(id, a.proxy.fileName) } : {}),
          };
        });
        // Cloud and shared media ride signed R2 URLs, batch-minted once per
        // load; the /media route's 302 stays the fallback for anything the
        // mint misses. mediaLinks re-mints the batch as it nears expiry.
        if (getBackend().kind !== "local") {
          // A cloud project plays what this browser already holds — imports
          // that haven't drained plus files cached from earlier reads — so
          // only the rest asks for signed links.
          const held = new Map<string, string>();
          if (getBackend().kind === "cloud") {
            await Promise.all(
              assets.map(async (a) => {
                const url = await localMediaUrl(id, a.fileName);
                if (url) held.set(a.fileName, url);
              })
            );
          }
          if (!current()) return;
          const missing = assets.filter((a) => !held.has(a.fileName));
          // A proxy is served like the master it stands in for, so its link
          // is minted in the same batch.
          const proxies = assets.flatMap((a) => (a.proxy ? [a.proxy.fileName] : []));
          const signed = await fetchSignedMediaUrls(id, [...missing.map((a) => a.fileName), ...proxies]);
          if (!current()) return;
          for (const a of assets) {
            a.url = held.get(a.fileName) ?? signed.urls.get(a.fileName) ?? a.url;
            if (a.proxy && proxyOn(a)) a.proxyUrl = signed.urls.get(a.proxy.fileName) ?? a.proxyUrl;
          }
          markSignedBatch(id, signed.expiresAt);
          // A browser project's "mint" hands back session blob URLs, dead on
          // the next load — only time-limited signed links are worth caching.
          if (getBackend().kind !== "browser") {
            writeCachedMediaLinks(id, signed.urls, signed.expiresAt);
          }
          if (getBackend().kind === "cloud") {
            // Pull every missing file into the browser store behind the
            // editor, nearest timeline use first, and swap each asset onto
            // its local bytes as it lands — scrubbing goes local front to
            // back, and the next open plays entirely from disk.
            const firstUse = new Map<string, number>();
            for (const c of [...doc.clips, ...doc.audioClips]) {
              const asset = doc.assets.find((x) => x.id === c.assetId);
              if (!asset) continue;
              firstUse.set(
                asset.fileName,
                Math.min(firstUse.get(asset.fileName) ?? Infinity, c.start)
              );
            }
            // A video the preview plays through its proxy is walked as the
            // proxy: the preview never reads that master, and a render reads
            // it on the worker or on demand.
            const queue = missing
              .flatMap((a) => {
                const url = (a.type === "video" ? a.proxyUrl : undefined) ?? signed.urls.get(a.fileName);
                return url ? [{ fileName: a.fileName, url, type: a.type }] : [];
              })
              .sort(
                (x, y) =>
                  (firstUse.get(x.fileName) ?? Infinity) - (firstUse.get(y.fileName) ?? Infinity)
              );
            // What the cut plays is read first — each clip's span, from the
            // file the preview decodes, in timeline order (spanWarm.ts) — and
            // the whole videos wait for it, so their walk never competes with
            // the first play.
            void warmClipSpans(warmOrder(doc.clips, assets, playheadAt()));
            // Video reads through the chunk cache and plays from its first
            // chunk, so only whole-file fetches show as loading.
            set({
              loadingMedia: new Set(
                queue.filter((f) => f.type !== "video").map((f) => f.fileName)
              ),
            });
            prefetchCloudMedia(id, queue, (fileName, url) => {
              const st = get();
              if (!current() || st.projectId !== id) return;
              if (url) st.applyMediaUrls(new Map([[fileName, url]]));
              // Video was never in the set; re-seating it would hand every
              // subscriber a new Set identity for no change.
              if (!st.loadingMedia.has(fileName)) return;
              set((s) => {
                const next = new Set(s.loadingMedia);
                next.delete(fileName);
                return { loadingMedia: next };
              });
            }, videoWalkGate);
          }
        } else {
          markSignedBatch(id, null);
        }
        // Ledger pins survive the reload; once the document is in hand, its
        // unsynced imports re-enter the upload queue. Lazy import: media.ts
        // reaches back into the store.
        const resumeUploads = () =>
          void import("./media")
            .then((m) => m.resumePendingUploads(id))
            .catch(() => {});
        // A dirty snapshot resumes only onto the version its edits were made
        // on top of. The server having moved past that base is a conflict,
        // and the server wins it the way it wins any conflict — even over
        // edits made in the seconds since the resume painted, which were
        // built on the losing base.
        const serverVersion = res.headers.get("x-cut-doc-version");
        const staleDirty =
          paintedDirty && getBackend().kind === "cloud" && dirtyBase !== serverVersion;
        if (staleDirty) {
          pinDocBase(id, null);
          set({ saveState: "saved", resumePush: null });
        }
        // The snapshot is on screen and is the newer document — resumed
        // unsaved work, an undoable edit made since it painted, or a
        // project-level one like a rename that autosave has already marked
        // dirty. Replacing it would throw that work away, so only the media
        // links go in; the edits don't touch them and they do expire. The
        // edits save as usual, and a stored copy that really has moved on
        // answers that save with a conflict, which merges the two.
        if (
          paintedFromCache &&
          !staleDirty &&
          (paintedDirty || history.length > 0 || get().saveState !== "saved")
        ) {
          get().applyMediaUrls(new Map(assets.map((a) => [a.fileName, a.url])));
          resumeUploads();
          return;
        }
        writeCachedDoc(id, doc);
        hydrate(doc, assets, ui);
        sweepEnrich();
        resumeUploads();
      } catch (err) {
        // Couldn't reach the server. A snapshot already on screen is the
        // better answer than an error page: the project is open and editable,
        // a version behind at worst, and autosave retries until the link is
        // back.
        if (current() && !paintedFromCache) {
          set(loadFailed(err));
        }
      } finally {
        if (current()) hydrating = false;
      }
    },

    applyDocState: (doc, assets, ui) => {
      hydrating = true;
      try {
        set({
          ...docFields(doc, assets),
          guidesHidden: ui.guidesHidden === true,
          // View state lives in IndexedDB; doc.ui covers projects saved
          // before the move.
          pxPerSec: clampPps(ui.pxPerSec ?? doc.ui?.pxPerSec ?? 60),
          timelineH: Math.max(
            TIMELINE_H_MIN,
            Math.min(timelineHMax(), ui.timelineH ?? TIMELINE_H_DEFAULT)
          ),
          loaded: true,
          loadEpoch: get().loadEpoch + 1,
        });
      } finally {
        // Reset on every path: a doc bad enough to throw inside set() must
        // never leave the store treating ordinary writes as hydration.
        hydrating = false;
      }
    },

    adoptDoc: (doc) => {
      // Assets keep what this tab filled in at runtime (links, strips, peaks),
      // and imports still copying from this tab stay with their clips: the
      // stored copy cannot name them yet. A file another writer added plays
      // through the media route until the next sweep fills it in.
      const s = get();
      const live = new Map(s.assets.map((a) => [a.id, a]));
      const id = s.projectId;
      const assets: MediaAsset[] = (doc.assets ?? []).map((stored) => {
        const own = live.get(stored.id);
        const runtime = own ? omitStored(own) : { url: id ? mediaUrl(id, stored.fileName) : "" };
        return { ...runtime, ...stored } as MediaAsset;
      });
      const copying = s.assets.filter(tabOnlyUpload);
      const held = new Set(copying.map((a) => a.id));
      const own = <T extends { assetId: string }>(clips: T[]) => clips.filter((c) => held.has(c.assetId));
      const merged: Partial<ProjectDoc> = {
        ...doc,
        clips: [...(doc.clips ?? []), ...own(s.clips)],
        audioClips: [...(doc.audioClips ?? []), ...own(s.audioClips)],
      };

      // One undo step, and a selection that still names something.
      get().beginHistoryBatch();
      const fields = docFields(merged, [...assets, ...copying]);
      const ids = new Set([...fields.clips, ...fields.audioClips, ...fields.overlays, ...fields.subtitles.cues, ...fields.transitions].map((x) => x.id));
      const kept = (sel: Selection) => !!sel && ids.has(sel.id);
      const multiSelection = s.multiSelection.filter(kept);
      set({ ...fields, multiSelection, selection: kept(s.selection) ? s.selection : multiSelection[multiSelection.length - 1] ?? null });
      get().endHistoryBatch();
      for (const a of assets) {
        if (!live.has(a.id)) {
          void import("./media").then((m) => m.enrichAsset(a)).catch(() => {});
        }
      }
    },

    closeProject: (id) => {
      if (loadTarget === id) { loadGeneration++; loadTarget = null; }
      if (get().projectId === id) {
        stopClipWarm();
        set({ projectId: null, loaded: false, playing: false });
      }
    },

    openProjectDoc: async (id, doc, assets) => {
      const generation = ++loadGeneration;
      loadTarget = id;
      await resetForOpen(id, false, generation);
      if (generation !== loadGeneration) return;
      get().applyDocState(doc, assets, {});
    },

    setProjectName: (name) => set({ projectName: name }),
    setSaveState: (s) => set({ saveState: s }),
    setSharedView: (features) => set({ readOnly: true, sharedFeatures: features }),

    // Clone so each persist yields a fresh top-level reference: the orchestrator
    // mutates one project object in place, and autosave detects a genvideo change
    // by identity — without the clone every save after the first looks unchanged
    // and the plan is never written back.
    setGenvideo: (project) => set({ genvideo: project ? { ...project } : undefined }),

    upsertRender: (r) =>
      set((s) => ({
        renders: [...s.renders.filter((x) => x.id !== r.id), r].slice(-RENDERS_CAP),
      })),
    removeRenders: (ids) =>
      set((s) => ({ renders: s.renders.filter((x) => !ids.includes(x.id)) })),

    placeGenClip: (assetId, startSec, endSec, opts) => {
      const asset = get().assets.find((a) => a.id === assetId);
      if (!asset || (asset.type !== "video" && asset.type !== "image")) return null;
      const slot = Math.max(MIN_LEN, endSec - startSec);
      // The reviewer's chosen window: start the source there, clamped so the
      // slot still fits inside the file.
      const srcIn =
        asset.type === "video"
          ? Math.min(Math.max(0, opts?.srcInSec ?? 0), Math.max(0, asset.duration - slot))
          : 0;
      // Fill the slot exactly so the track never opens a gap between shots —
      // fillSlot mirrors the plan's frame-coverage invariant at this boundary.
      const { out, speed } = fillSlot(
        asset.type,
        Math.max(MIN_LEN, asset.duration - srcIn),
        slot,
        SPEED_MIN
      );
      // Land through the run placement primitive against the live row: after
      // the furthest clip the run's earlier shots still hold, never past a
      // later shot's clip, slid clear of everything else on the track.
      const row = track0Clips(get().clips);
      const spans = row.map((c) => ({ id: c.id, start: c.start, end: c.start + clipLen(c) }));
      const anchorIds = new Set(opts?.anchorAfterIds ?? []);
      const prevEnd = spans
        .filter((s) => anchorIds.has(s.id))
        .reduce((m, s) => Math.max(m, s.end), -1);
      const len = speed !== undefined && speed > 0 ? out / speed : out;
      const { start, shifts } = placeInRun(
        spans,
        prevEnd >= 0 ? prevEnd : Math.max(0, startSec),
        Math.max(MIN_LEN, len),
        new Set(opts?.followClipIds ?? [])
      );
      const move = new Map(shifts.map((sh) => [sh.id, sh.start]));
      const clip: VideoClip = {
        id: uid(),
        assetId,
        track: 0,
        start,
        in: srcIn,
        out: srcIn + out,
        // Muted only when the caller asks — a provided-audio scene mutes its
        // b-roll under the user's spine, but a generated scene keeps the shot's
        // own audio (the model burns the narration into the clip) audible.
        muted: opts?.muted ?? true,
        ...(speed !== undefined ? { speed } : {}),
      };
      // Render-owned: no push(), and tracked so history snapshots exclude it —
      // the orchestrator manages this clip (it swaps clips idempotently), so a
      // mid-render Cmd+Z must not pull a shot out from under the run.
      genClipIds.add(clip.id);
      set((s) => {
        const clips = [
          ...s.clips.map((c) => (move.has(c.id) ? { ...c, start: move.get(c.id)! } : c)),
          clip,
        ].sort((a, b) => a.start - b.start);
        return { clips, transitions: reanchorTransitions(s.clips, clips, s.transitions) };
      });
      return clip.id;
    },

    placeGenAudio: (assetId, startSec, durSec, opts) => {
      const asset = get().assets.find((a) => a.id === assetId);
      if (!asset || asset.type !== "audio") return null;
      const out = Math.min(asset.duration, Math.max(MIN_LEN, durSec));
      const lane = opts?.lane ?? 0;
      // Slide to the lane's next free slot so a background run never lands a
      // bed or voiceover on top of a sound the user placed meanwhile.
      const taken = footprints(get().audioClips.filter((a) => (a.lane ?? 0) === lane));
      const clip: AudioClip = {
        id: uid(),
        assetId,
        start: nextFreeStart(taken, Math.max(0, startSec), out),
        in: 0,
        out,
        volume: opts?.volume ?? 1,
        ...(opts?.duck !== undefined && opts.duck < 1 ? { duck: Math.max(0, opts.duck) } : {}),
        ...(lane > 0 ? { lane } : {}),
      };
      // Render-owned: no push(), tracked so history snapshots exclude it.
      genAudioIds.add(clip.id);
      set((s) => ({ audioClips: [...s.audioClips, clip] }));
      return clip.id;
    },

    // Shared body of the two gen-swap removals: drop the clip, its gen-set
    // entry, and any selection pointing at it — with no push(), because the
    // orchestrator's swaps stay off the undo stack.
    removeClipById: (id) => removeGenPlacement(id, "clip"),

    adoptGenClips: (clipIds, audioIds) => {
      for (const id of clipIds) genClipIds.add(id);
      for (const id of audioIds) genAudioIds.add(id);
      // The invariant is exact: no history snapshot holds a gen-owned clip.
      // Re-adopting released clips (a regeneration after done) scrubs them back
      // out of existing snapshots, so the eventual release grafts exactly one
      // copy and an undo never restores a clip the run has since swapped.
      const scrub = (snap: DocSnapshot) => {
        snap.clips = snap.clips.filter((c) => !genClipIds.has(c.id));
        snap.audioClips = snap.audioClips.filter((c) => !genAudioIds.has(c.id));
      };
      for (const snap of history) scrub(snap);
      for (const snap of future) scrub(snap);
      for (const snap of steps) scrub(snap);
      if (pending) scrub(pending.snap);
      if (stepPending) scrub(stepPending.snap);
    },

    releaseGenClips: () => {
      if (genClipIds.size === 0 && genAudioIds.size === 0) return;
      const { clips, audioClips } = get();
      const relClips = clips.filter((c) => genClipIds.has(c.id));
      const relAudio = audioClips.filter((c) => genAudioIds.has(c.id));
      // Every existing snapshot omitted these clips; splice them in at their
      // final state (matching what restoreDoc would have re-attached), so an
      // undo across the run's lifetime never drops a paid render.
      const graft = (snap: DocSnapshot) => {
        if (relClips.length > 0) {
          const have = new Set(snap.clips.map((c) => c.id));
          snap.clips = [...snap.clips, ...relClips.filter((c) => !have.has(c.id)).map((c) => ({ ...c }))].sort(
            (a, b) => a.start - b.start
          );
        }
        if (relAudio.length > 0) {
          const have = new Set(snap.audioClips.map((c) => c.id));
          snap.audioClips = [...snap.audioClips, ...relAudio.filter((c) => !have.has(c.id)).map((c) => ({ ...c }))];
        }
      };
      for (const snap of history) graft(snap);
      for (const snap of future) graft(snap);
      for (const snap of steps) graft(snap);
      if (pending) graft(pending.snap);
      if (stepPending) graft(stepPending.snap);
      genClipIds.clear();
      genAudioIds.clear();
    },

    removeAudioById: (id) => removeGenPlacement(id, "audio"),

    pushHistory: push,

    beginHistoryBatch: (label) => {
      if (batchDepth === 0) {
        flush(); // seal any prior edit before opening the batch
        pending = { snap: snapshot(), seq: docSeq };
        if (label) historyLabels.set(pending.snap, label);
      }
      batchDepth++;
    },
    endHistoryBatch: () => {
      batchDepth = Math.max(0, batchDepth - 1);
      if (batchDepth > 0) return;

      // The run is over: steps still open belong to work that outlived it
      // (a tool call its stopped turn left running), so they are cut loose
      // and the edits after this point are nobody's batch.
      openSteps.clear();
      sealStep();
      steps.length = 0;
      if (stepUndone) dropIdlePending();
      stepUndone = false;
      flush(); // commit the whole run as one undo step
    },

    beginHistoryStep: (label) => {
      const step: HistoryStep = { label };

      // No run open: the step is an ordinary history entry, named for itself.
      if (batchDepth === 0) {
        runSteps.add(step);
        get().beginHistoryBatch(label);
        return step;
      }

      // The first open step takes the checkpoint; one that overlaps it joins
      // it, named for both, since an undo cannot pull their edits apart.
      if (openSteps.size === 0) {
        sealStep();
        stepPending = { snap: snapshot(), seq: docSeq };
      }
      openSteps.add(step);
      if (stepPending) {
        historyLabels.set(stepPending.snap, openStepLabel());
      }
      return step;
    },
    endHistoryStep: (step) => {
      if (runSteps.delete(step)) {
        get().endHistoryBatch();
        return;
      }
      if (!openSteps.delete(step)) return;
      if (openSteps.size === 0) sealStep();
    },

    setAspect: (a) => {
      const n = normalizeAspect(a);
      if (!n) return;
      rememberAspect(n);
      set({ aspect: n, aspectTouched: true });
    },
    setGuides: (ids) => set({ guides: sanitizeGuides(ids) }),
    toggleGuide: (id) =>
      set((s) => ({
        guides: s.guides.includes(id)
          ? s.guides.filter((g) => g !== id)
          : sanitizeGuides([...s.guides, id]),
        // Turning a guide on is a request to see it.
        guidesHidden: s.guides.includes(id) ? s.guidesHidden : false,
      })),
    setGuidesHidden: (hidden) => set({ guidesHidden: hidden }),
    toggleGuidesShown: () =>
      set((s) =>
        s.guides.length === 0
          ? { guides: ["margins"], guidesHidden: false }
          : { guidesHidden: !s.guidesHidden }
      ),
    setGuideLines: (lines) => {
      push();
      set({ guideLines: sanitizeGuideLines(lines) });
    },
    addGuideLine: (axis) => {
      push();
      set((s) => {
        const have = s.guideLines[axis];
        let at = 0.5;
        while (have.some((n) => Math.abs(n - at) < 0.01) && at < 0.95) at += 0.05;
        return {
          guideLines: { ...s.guideLines, [axis]: [...have, at] },
          guides: s.guides.includes("custom") ? s.guides : sanitizeGuides([...s.guides, "custom"]),
          guidesHidden: false,
        };
      });
    },
    moveGuideLine: (axis, index, at) => {
      push();
      set((s) => {
        if (index < 0 || index >= s.guideLines[axis].length) return {};
        const next = [...s.guideLines[axis]];
        next[index] = Math.min(1, Math.max(0, at));
        return { guideLines: { ...s.guideLines, [axis]: next } };
      });
    },
    removeGuideLine: (axis, index) => {
      push();
      set((s) => ({
        guideLines: { ...s.guideLines, [axis]: s.guideLines[axis].filter((_, i) => i !== index) },
      }));
    },
    setBackground: (hex) => set({ background: projectBackground(hex) }),
    switchTimeline: (id, opts) => {
      const s = get();
      if (id === s.timeline || s.readOnly || !isTimelineId(id)) return;
      const opened = normalizeDocState(s.timelines[id] ?? {}, s.assets);
      const parked: TimelineBody = {
        clips: s.clips,
        audioClips: s.audioClips,
        transitions: s.transitions,
        overlays: docOverlays(s.overlays),
        subtitles: s.subtitles,
        aspect: s.aspect,
      };
      const rest = { ...s.timelines };
      delete rest[id];
      // The history goes with the timeline it was made on.
      flush();
      const now = sharedFields(s);
      parkedHistory.set(s.timeline, { history: [...history], future: [...future], shared: now });
      const back = parkedHistory.get(id);
      parkedHistory.delete(id);
      history.length = 0;
      future.length = 0;
      if (back) {
        rebaseShared([...back.history, ...back.future], back.shared, now);
        history.push(...back.history);
        future.push(...back.future);
      }
      laneEpoch++; // caption work in flight belongs to the timeline being left
      set({
        timeline: id,
        timelines: { ...rest, [s.timeline]: parked },
        clips: opened.clips,
        transitions: opened.transitions,
        audioClips: opened.audioClips,
        overlays: opened.overlays,
        subtitles: opened.subtitles,
        aspect: opts?.ownAspect === false ? s.aspect : timelineAspect(s, id),
        subtitleLane: 0,
        subtitleStatus: opened.subtitles.cues.length > 0 ? "ready" : "idle",
        subtitleError: null, subtitleFailure: null,
        selection: null,
        multiSelection: [],
        selectedKey: null,
      });
      // A batch still open (a chat turn's run of edits) keeps going on this
      // timeline, as one undo step of its own; its inner steps stay behind
      // inside the step the leaving timeline just recorded.
      steps.length = 0;
      stepPending = null;
      if (batchDepth > 0) pending = { snap: snapshot(), seq: docSeq };
      rearmStep();
    },
    setColorSpace: (space) => {
      if (get().colorSpace === space || get().readOnly) return;
      push();
      set({ colorSpace: space });
    },
    toggleMagnet: () => {
      if (get().readOnly) {
        return;
      }
      push();
      set({ magnet: !get().magnet });
    },

    addAsset: (asset) =>
      set((s) => {
        // The first video in an untouched project decides the starting frame
        // (landscape footage → 16:9, portrait → 9:16); the user can switch it
        // any time from the top bar. A deliberately chosen aspect wins — the
        // guess never overrides it.
        const guess =
          !s.aspectTouched &&
          (asset.type === "video" || asset.type === "image") &&
          asset.width !== undefined &&
          asset.height !== undefined &&
          s.clips.length === 0 &&
          !s.assets.some((a) => a.type === "video" || a.type === "image")
            ? asset.width >= asset.height
              ? ("16:9" as Aspect)
              : ("9:16" as Aspect)
            : null;
        return { assets: [...s.assets, asset], ...(guess ? { aspect: guess } : {}) };
      }),

    setAssetColorProfile: (id, profile) => {
      const asset = get().assets.find((a) => a.id === id);
      if (!asset || get().readOnly || asset.colorProfile === profile) return;
      push();
      set((s) => ({
        assets: s.assets.map((a) => (a.id === id ? withAssetField(a, "colorProfile", profile) : a)),
      }));
    },

    setAssetSoundFrom: (id, from) => {
      const asset = get().assets.find((a) => a.id === id);
      if (!asset || get().readOnly) return;
      if (asset.soundFrom?.assetId === from?.assetId && asset.soundFrom?.offset === from?.offset) return;
      push();
      // The source's transcript was heard off the sound it had; the sweep
      // hears the new one.
      set((s) => ({
        assets: s.assets.map((a) => (a.id === id ? { ...withAssetField(a, "soundFrom", from), speech: undefined } : a)),
      }));
    },

    setAssetProxy: (id, proxy, proxyUrl) => {
      if (get().readOnly) return;
      set((s) => ({
        assets: s.assets.map((a) => (a.id === id ? { ...a, proxy, proxyUrl } : a)),
      }));
    },

    dropAssetProxy: (id) => {
      const target = get().assets.find((a) => a.id === id);
      if (!target || (!target.proxy && !target.proxyUrl)) return;
      const drop = (s: EditorState) => ({
        assets: s.assets.map((a) => {
          if (a.id !== id) return a;
          const rest = { ...a };
          delete rest.proxy;
          delete rest.proxyUrl;
          return rest;
        }),
      });
      if (!get().readOnly) return set(drop);
      hydrating = true;
      try {
        set(drop);
      } finally {
        hydrating = false;
      }
    },

    holdProxyOff: (id) => {
      proxyOffHere.add(id);
      const target = get().assets.find((a) => a.id === id);
      if (!target?.proxyUrl) return;
      // Only the page's address goes; `proxy` stays, so the doc saves it.
      hydrating = true;
      try {
        set((s) => ({
          assets: s.assets.map((a) => {
            if (a.id !== id) return a;
            const rest = { ...a };
            delete rest.proxyUrl;
            return rest;
          }),
        }));
      } finally {
        hydrating = false;
      }
    },

    renameAsset: (id, name) =>
      get().updateAsset(id, {
        name: freeItemName(name, get().assets.filter((a) => a.id !== id).map((a) => a.name)),
      }),

    updateAsset: (id, patch) => {
      // A read-only view still takes runtime enrichment (signed URLs,
      // filmstrips, waveforms) — decorative fields only; doc fields stay
      // stripped with every other edit.
      if (get().readOnly) {
        const runtime: Partial<MediaAsset> = {};
        if (patch.url !== undefined) runtime.url = patch.url;
        if (patch.thumbs !== undefined) runtime.thumbs = patch.thumbs;
        if (patch.thumbStep !== undefined) runtime.thumbStep = patch.thumbStep;
        if (patch.peaks !== undefined) runtime.peaks = patch.peaks;
        if (patch.sceneCuts !== undefined) runtime.sceneCuts = patch.sceneCuts;
        if (Object.keys(runtime).length === 0) return;
        hydrating = true;
        try {
          set((s) => ({
            assets: s.assets.map((a) => (a.id === id ? { ...a, ...runtime } : a)),
          }));
        } finally {
          hydrating = false;
        }
        return;
      }
      // A patch that changes nothing writes nothing: every asset write
      // re-renders what reads the assets, and probes that land twice with
      // the same answer (an import's and the lazy fill's) cost one render.
      const current = get().assets.find((a) => a.id === id);
      if (!current || patchIsNoop(current, patch)) return;
      set((s) => ({
        assets: s.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)),
      }));
    },

    repairAssetDuration: (id, meta) => {
      const st = get();
      const asset = st.assets.find((a) => a.id === id);
      if (!asset || asset.type !== "video" || asset.duration > 0 || !(meta.duration > 0)) return;
      if (st.readOnly) return;
      const size = meta.width && meta.height ? { width: meta.width, height: meta.height } : {};
      set((s) => {
        const empty = (c: VideoClip) => c.assetId === id && c.out - c.in <= 0;
        let clips = s.clips;
        if (s.clips.some(empty)) {
          clips = s.clips.map((c) => {
            if (!empty(c)) return c;
            // The whole footage, held short of the next clip on the track.
            const next = s.clips.reduce(
              (acc, o) =>
                o.id !== c.id && o.track === c.track && o.start > c.start + 1e-9
                  ? Math.min(acc, o.start)
                  : acc,
              Infinity
            );
            const room = next === Infinity ? meta.duration : next - c.start;
            return { ...c, in: 0, out: Math.max(MIN_LEN, Math.min(meta.duration, room)) };
          });
        }
        return {
          assets: s.assets.map((a) =>
            a.id === id ? { ...a, duration: meta.duration, ...size } : a
          ),
          ...(clips !== s.clips ? { clips } : {}),
        };
      });
    },

    applyMediaUrls: (urls) => {
      hydrating = true;
      try {
        set((s) => ({
          assets: s.assets.map((a) => {
            // An import still uploading plays from local bytes; a signed URL
            // for an object that hasn't landed would only 404. An asset the
            // browser store serves keeps its blob URL — link rotation is for
            // links that expire.
            if (a.upload || resolveRegisteredBlob(a.url)) return a;
            const url = urls.get(a.fileName) ?? a.url;
            const proxyUrl = a.proxy && proxyOn(a) ? (urls.get(a.proxy.fileName) ?? a.proxyUrl) : a.proxyUrl;
            if (url === a.url && proxyUrl === a.proxyUrl) return a;
            // A still's filmstrip is its source URL, so it moves with it.
            const thumbs =
              a.type === "image" && a.thumbs?.length && a.thumbs.every((t) => t === a.url)
                ? [url]
                : a.thumbs;
            return {
              ...a,
              url,
              ...(proxyUrl !== undefined ? { proxyUrl } : {}),
              ...(thumbs !== a.thumbs ? { thumbs } : {}),
            };
          }),
        }));
      } finally {
        hydrating = false;
      }
    },

    removeAsset: (id) => {
      const st = get();
      const gone = st.assets.find((a) => a.id === id);
      if (!gone) return;
      // The media file dies with its last referencing asset, so no undo may
      // bring a clip of it back to point at bytes that no longer exist: take
      // this asset's clips out of every snapshot that holds them. Deleting an
      // asset is not itself undoable, and the asset list is not in a snapshot,
      // so nothing can resurrect either the clips or the file.
      const scrub = (snap: DocSnapshot) => {
        snap.clips = snap.clips.filter((c) => c.assetId !== id);
        snap.audioClips = snap.audioClips.filter((c) => c.assetId !== id);
        snap.soundFrom = snap.soundFrom.map((c) => (c.from?.assetId === id ? { id: c.id, from: undefined } : c));
      };
      // A video bound to this recording goes back to its own track.
      const remaining = (assets: MediaAsset[]) =>
        assets
          .filter((a) => a.id !== id)
          .map((a) => (a.soundFrom?.assetId === id ? withAssetField(a, "soundFrom", undefined) : a));
      for (const snap of history) scrub(snap);
      for (const snap of future) scrub(snap);
      for (const snap of steps) scrub(snap);
      if (pending) scrub(pending.snap);
      if (stepPending) scrub(stepPending.snap);
      for (const parked of parkedHistory.values()) [...parked.history, ...parked.future].forEach(scrub);
      const dropFile = () => {
        const s = get();
        if (!s.projectId) return;
        const drop = (fileName: string) => {
          void apiFetch(
            `/api/cut/projects/${s.projectId}/media/${encodeURIComponent(fileName)}`,
            { method: "DELETE" }
          ).catch(() => {});
          // A cloud project's browser-store copy — pin, bytes, and blob URL —
          // dies with the cloud object.
          if (getBackend().kind === "cloud") void dropLocalMedia(s.projectId!, fileName);
        };
        if (!s.assets.some((a) => a.fileName === gone.fileName)) drop(gone.fileName);
        // The master's preview proxy goes with it.
        const proxy = gone.proxy?.fileName;
        if (proxy && !s.assets.some((a) => a.proxy?.fileName === proxy)) drop(proxy);
      };
      // An unreferenced asset is no doc edit: history snapshots don't cover
      // the asset list, so removing one must not open a checkpoint or churn
      // the clip arrays (a fresh clips reference would count as a doc change
      // and wipe the redo branch).
      if (
        !st.clips.some((c) => c.assetId === id) &&
        !st.audioClips.some((c) => c.assetId === id)
      ) {
        set((s) => ({ assets: remaining(s.assets), timelines: timelinesWithout(s.timelines, id) }));
        dropFile();
        return;
      }
      // Cascade removes this asset's clips; every clip is free-positioned, so
      // the rest of the timeline (and its annotations) stays where it is.
      set((s) => {
        const goneClips = new Set(s.clips.filter((c) => c.assetId === id).map((c) => c.id));
        const goneAudio = new Set(s.audioClips.filter((c) => c.assetId === id).map((c) => c.id));
        const keep = (sel: Selection) =>
          !!sel &&
          !((sel.kind === "clip" && goneClips.has(sel.id)) ||
            (sel.kind === "audio" && goneAudio.has(sel.id)));
        const multiSelection = s.multiSelection.filter(keep);
        return {
          assets: remaining(s.assets),
          clips: s.clips.filter((c) => c.assetId !== id),
          audioClips: s.audioClips.filter((c) => c.assetId !== id),
          timelines: timelinesWithout(s.timelines, id),
          multiSelection,
          selection: keep(s.selection) ? s.selection : multiSelection[multiSelection.length - 1] ?? null,
        };
      });
      dropFile();
    },

    addClipFromAsset: (assetId, start) => {
      const asset = get().assets.find((a) => a.id === assetId);
      if (!asset || (asset.type !== "video" && asset.type !== "image")) return null;
      push();
      // A block runs its shot's own length, so it fits the gap it was made for.
      const out = asset.type === "image" && !asset.block ? IMAGE_CLIP_SECONDS : asset.duration;
      const len = Math.max(MIN_LEN, out);
      const row = track0Clips(get().clips);
      // An explicit target time always wins (a drop at the pointer, AI placing
      // b-roll against a voiceover). Without one: the first clip on an empty
      // track 0 anchors at 0 — a lone clip with dead space before it reads as
      // broken — and later clips append at the end of the row.
      const want = Math.max(0, start ?? (row.length === 0 ? 0 : totalDuration(get().clips)));
      const taken = footprints(row);
      const clip: VideoClip = {
        id: uid(),
        assetId,
        track: 0,
        start: nextFreeStart(taken, want, len),
        in: 0,
        out,
        muted: false,
      };
      set((s) => ({
        clips: [...s.clips, clip].sort((a, b) => a.start - b.start),
        ...sole({ kind: "clip", id: clip.id }),
      }));
      return clip.id;
    },

    replaceClipAsset: (clipId, assetId, opts) => {
      const clip = get().clips.find((c) => c.id === clipId);
      const asset = get().assets.find((a) => a.id === assetId);
      if (!clip || !asset || (asset.type !== "video" && asset.type !== "image")) return;
      if (clip.assetId === assetId) return;
      const was = get().assets.find((a) => a.id === clip.assetId);
      // The slot the clip holds is what the new source fills.
      const slot = clipLen(clip);
      // Never past the end of what now plays there: a source shorter than the
      // slot plays all it has.
      const len =
        asset.type === "image" ? Math.max(MIN_LEN, slot) : Math.min(asset.duration, Math.max(MIN_LEN, slot));
      const from = asset.type === "image" ? 0 : replaceInPoint(asset.duration, len, opts?.from);
      get().beginHistoryBatch();
      set((s) => ({
        clips: s.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                assetId,
                in: from,
                out: from + len,
                speed: undefined,
                speedCurve: undefined,
                reverse: undefined,
                // Coverage drawn over the old picture means nothing to the
                // new one. A subject matte is computed from whatever plays, so
                // it stays, and so does a mask the caller names as the
                // layer's own region (a screen a recording is cut to).
                ...(clip.mask && clip.mask.kind !== "subject" && !opts?.keepMask ? { mask: undefined } : {}),
                removal: undefined,
                // The card's layout stays; its matte belongs to the old
                // picture, and the new one bakes its own.
                ...(clip.card ? { card: { ...clip.card, matte: undefined } } : {}),
              }
            : c
        ),
      }));
      // A block exists for the footage that replaces it; once nothing plays
      // it, it goes with it.
      if (was?.block !== undefined && assetClipUses(get(), new Set([was.id])) === 0)
        get().removeAsset(was.id);
      get().endHistoryBatch();
    },

    replaceAudioAsset: (clipId, assetId, from) => {
      const clip = get().audioClips.find((a) => a.id === clipId);
      const asset = get().assets.find((a) => a.id === assetId);
      // A video gives its sound, as a detached clip plays it.
      if (!clip || !asset || (asset.type !== "audio" && asset.type !== "video") || clip.assetId === assetId) {
        return;
      }
      const slot = clip.out - clip.in;
      const len = Math.max(MIN_LEN, Math.min(asset.duration, slot));
      const at = replaceInPoint(asset.duration, len, from);
      push();
      set((s) => ({
        audioClips: s.audioClips.map((a) => (a.id === clipId ? { ...a, assetId, in: at, out: at + len } : a)),
      }));
    },

    overlayToClip: (overlayId, assetId, from) => {
      const s0 = get();
      const o = s0.overlays.find((x) => x.id === overlayId);
      const asset = s0.assets.find((a) => a.id === assetId);
      if (!o || !asset || (asset.type !== "video" && asset.type !== "image")) {
        return null;
      }
      const sticker = isStickerOverlay(o) ? s0.assets.find((a) => a.id === o.assetId) : undefined;
      const box = overlayClipBox(o, sticker, frameOf(s0.aspect));
      if (!box) {
        return null;
      }

      // The element's span is the slot: a still holds it, footage fills it
      // from the in-point or runs out early when it is shorter.
      const slot = Math.max(MIN_LEN, o.end - o.start);
      const len = asset.type === "image" ? slot : Math.min(asset.duration, slot);
      const at = asset.type === "image" ? 0 : replaceInPoint(asset.duration, len, from);

      // A new row above every track, so the picture sits in front the way the
      // element did. An empty timeline takes it on track 0.
      const level = s0.clips.length === 0 ? 0 : Math.max(...s0.clips.map((c) => c.track)) + 1;
      const place: VideoTrackPlacement = { kind: "insert", level };

      // The clip wears the element's pose: rotation, opacity, its key track
      // (both use the same keys, centered on the box), group and visibility.
      const clip: VideoClip = {
        id: uid(),
        assetId,
        track: level,
        start: Math.max(0, o.start),
        in: at,
        out: at + len,
        muted: false,
        fit: "fill",
        frame: box.frame,
        ...(box.mask ? { mask: box.mask } : {}),
        ...(o.name ? { name: o.name } : {}),
        ...(o.rotation ? { rotation: o.rotation } : {}),
        ...(o.opacity !== undefined ? { opacity: o.opacity } : {}),
        ...(o.kf?.length ? { kf: o.kf } : {}),
        ...(o.motionBlur ? { motionBlur: o.motionBlur } : {}),
        ...(o.groupId ? { groupId: o.groupId } : {}),
        ...(o.hidden ? { hidden: true } : {}),
      };
      get().beginHistoryBatch();
      push();
      set((s) => placedState(s, [...shiftTracksUp(s.clips, place), clip], clip.id));
      get().removeOverlay(o.id);
      get().endHistoryBatch();
      return clip.id;
    },

    replaceSticker: (overlayId, assetId) => {
      const o = get().overlays.find((x) => x.id === overlayId);
      const asset = get().assets.find((a) => a.id === assetId);
      if (!o || !isStickerOverlay(o) || !asset || asset.type !== "image" || o.assetId === assetId) {
        return;
      }
      // A Lottie document animates and a still does not; the flag is read off
      // the source, so it moves with it or the export plays the wrong one.
      get().updateOverlay(o.id, { assetId, lottie: isLottieAsset(asset) || undefined });
    },

    addAudioFromAsset: (assetId, start, opts) => {
      const asset = get().assets.find((a) => a.id === assetId);
      // A video's own track plays on the soundtrack the same way a sound file
      // does — it is what detaching a clip's audio leaves behind — so a cut
      // laid out as empty shots can still carry the reference's sound.
      if (!asset || asset.type === "image" || (assetIsSilent(asset) && !soundSourceOf(asset, get().assets).bound)) return;
      push();
      // Within its lane the clip slides to the next free slot at or after the
      // target so it never lands on top of an existing sound.
      const want = Math.max(0, start ?? playheadAt());
      const len = Math.max(MIN_LEN, asset.duration);
      const lane = opts?.lane ?? 0;
      const taken = footprints(get().audioClips.filter((a) => (a.lane ?? 0) === lane));
      const clip: AudioClip = {
        id: uid(),
        assetId,
        start: nextFreeStart(taken, want, len),
        in: 0,
        out: asset.duration,
        volume: 1,
        ...(opts?.duck !== undefined && opts.duck < 1
          ? { duck: Math.max(0, opts.duck) }
          : {}),
        ...(lane > 0 ? { lane } : {}),
      };
      set((s) => ({
        audioClips: [...s.audioClips, clip],
        ...sole({ kind: "audio", id: clip.id }),
      }));
    },

    addAssetAtPlayhead: (assetId, at) => {
      const asset = get().assets.find((a) => a.id === assetId);
      if (!asset) return;
      const t = Math.max(0, at ?? previewAt());
      // A row fits when `nextFreeStart` keeps the clip at the preview time
      // itself; the scan climbs until one does. A brand-new row always fits,
      // so the clip lands under the indicator no matter how full the stack is.
      // The add itself delegates to the placement actions (which checkpoint
      // history themselves), landing exactly at `t` on the fitting row.
      const firstFit = <T extends VideoClip | AudioClip>(
        all: T[],
        rowOf: (c: T) => number,
        len: number
      ) => {
        const top = all.reduce((m, c) => Math.max(m, rowOf(c)), 0);
        let row = 0;
        while (
          row <= top &&
          nextFreeStart(footprints(all.filter((c) => rowOf(c) === row)), t, len) >= t + 1e-3
        )
          row++;
        return row;
      };
      if (asset.type === "audio") {
        const lane = firstFit(get().audioClips, (c) => c.lane ?? 0, Math.max(MIN_LEN, asset.duration));
        get().addAudioFromAsset(assetId, t, { lane });
        return;
      }
      if (asset.type !== "video" && asset.type !== "image") return;
      const out = asset.type === "image" ? IMAGE_CLIP_SECONDS : asset.duration;
      const track = firstFit(get().clips, (c) => c.track, Math.max(MIN_LEN, out));
      get().addVideoFromAsset(assetId, { kind: "track", track }, t);
    },

    addOverlay: (aim) => {
      // Seed the visual style from the last-used title so repeated titles in a
      // project share one look; fall back to the built-in defaults. The
      // assistant asks for the defaults: its tools state them, and a look
      // remembered from another title would ride along unseen.
      const remembered = aim?.seed === "defaults" ? {} : readTextStyle();
      addElement("text", (start, end, lane) => ({
        id: uid(),
        kind: "text",
        text: aim?.text ?? creatorNames().text,
        start,
        end,
        x: 0.5,
        y: 0.42,
        size: remembered.size ?? 88,
        font: remembered.font ?? "sf",
        weight: remembered.weight ?? 700,
        italic: remembered.italic,
        color: remembered.color ?? "#FFFFFF",
        stroke: remembered.stroke,
        letterSpacing: remembered.letterSpacing,
        lineHeight: remembered.lineHeight,
        align: remembered.align,
        shadow: remembered.shadow ?? true,
        plate: remembered.plate ?? false,
        plateColor: remembered.plateColor,
        plateOpacity: remembered.plateOpacity,
        plateRadius: remembered.plateRadius,
        lane,
      }), aim);
    },

    addShape: (shape, aim) => {
      const frame = frameOf(get().aspect);
      // A square-reading default box whatever the aspect; lines/arrows are a
      // wider box whose height is the stroke thickness. A doodle paints
      // across the whole frame in the graffiti set.
      const marks = dealsMarks(shape);
      const w = lineLikeShape(shape) ? 0.42 : marks ? 1 : 0.3;
      const h =
        shape === "line"
          ? 6 / frame.h
          : shape === "arrow"
            ? 10 / frame.h
            : marks
              ? 1
              : (w * frame.w) / frame.h;
      addElement(
        "shape",
        (start, end, lane) => ({
          id: uid(),
          kind: "shape",
          shape,
          start,
          end,
          x: 0.5,
          y: 0.5,
          w,
          h,
          fill: marks ? DOODLE_FILL : "#FFFFFF",
          ...(marks ? { inks: [...DOODLE_INKS] } : {}),
          lane,
        }),
        aim
      );
    },

    addSticker: (init) => {
      if (!init.assetId) return;
      addElement(
        "sticker",
        (start, end, lane) => ({
          id: uid(),
          kind: "sticker",
          assetId: init.assetId,
          ...(init.lottie ? { lottie: true } : {}),
          start,
          end,
          x: 0.5,
          y: 0.5,
          w: 0.25,
          lane,
        }),
        { at: init.at, lane: init.lane }
      );
    },

    addEffect: (effect, aim) => {
      // A picture effect grades a stretch of the picture, and a clip is the
      // stretch people mean: dropped anywhere over one, it opens covering that
      // clip. Off the end of the cut it falls back to the standard length.
      //
      // A treatment on the sound is aimed at a moment — a line, a word, the
      // bar the music turns on — so it opens at the standard length where it
      // was dropped and is stretched from there.
      const s0 = get();
      const t = aim?.at ?? playheadAt();
      const span = isAudioEffect(effect)
        ? undefined
        : getClipSpans(s0.clips, s0.assets).find(
            (sp) => t >= sp.start - 1e-6 && t < sp.start + sp.len
          );
      const fit = span ? { at: span.start, len: span.len } : { at: aim?.at };
      addElement(
        "effect",
        (start, end, lane) => ({
          id: uid(),
          kind: "effect",
          effect,
          start,
          end,
          x: 0.5,
          y: 0.5,
          lane,
        }),
        { ...fit, lane: aim?.lane }
      );
    },

    // The non-transient updaters are just a checkpoint plus the live update.
    updateClip: (id, patch) => {
      push();
      get().updateClipTransient(id, patch);
      settleClipFootprint(id, patch);
    },

    setClipSpeed: (id, speed) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip) return;
      const clamped = Math.max(SPEED_FLOOR, speed);
      // A uniform rate replaces any curve the clip carried.
      if (!clip.speedCurve && Math.abs(clamped - clipSpeed(clip)) < 1e-4) return;
      resizeClipFootprint(
        clip,
        { speed: clamped, speedCurve: undefined }
      );
    },

    setClipSpeedCurve: (id, nodes) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip) return;
      const cleaned = nodes ? speedCurveOf({ speedCurve: nodes }) : undefined;
      if (!cleaned) {
        if (!clip.speedCurve) return;
        // Leaving curve mode keeps the clip's length: the uniform rate is the
        // curve's average.
        const avg = Math.max(SPEED_FLOOR, retimeOf(clip).rate);
        resizeClipFootprint(clip, { speed: avg, speedCurve: undefined });
        return;
      }
      const next = { ...clip, speedCurve: cleaned };
      if (retimeOf(next).key === retimeOf(clip).key) return;
      resizeClipFootprint(clip, { speedCurve: cleaned });
    },

    setClipSpeedPreset: (id, preset) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip) return;
      const nodes = speedCurvePreset(preset, clip.in, clip.out);
      if (!nodes) return;
      get().setClipSpeedCurve(id, nodes);
    },

    setClipSmoothSlow: (id, on) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip || !!clip.smoothSlow === on) return;
      get().updateClip(id, { smoothSlow: on || undefined });
    },

    setClipReverse: (id, reverse) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip || !!clip.reverse === reverse) return;
      get().updateClip(id, { reverse: reverse || undefined });
    },

    setClipTrim: (id, nextIn, nextOut) => {
      const clip = get().clips.find((c) => c.id === id);
      if (!clip) return;
      if (Math.abs(nextIn - clip.in) < 1e-6 && Math.abs(nextOut - clip.out) < 1e-6) return;
      resizeClipFootprint(
        clip,
        { in: nextIn, out: nextOut }
      );
    },

    setClipTransition: (id, seconds, style) => {
      const s = get();
      const clip = s.clips.find((c) => c.id === id);
      if (!clip) return;
      // The bar playing this clip's tail — its cut, or its open end. Failing
      // that, a parked bar already ending on the tail: with several tracks
      // cutting at the same instant, this clip's bar can lose its boundary
      // claim to a newer neighbour, and writing a fresh bar on top of it
      // would stack identical twins.
      const roles = resolveTransitions(s.clips, s.transitions);
      const tail = clip.start + clipLen(clip);
      const existing =
        s.transitions.find((t) =>
          (roles.get(t.id) ?? []).some((r) => r.kind !== "in" && r.clipId === id)
        ) ??
        s.transitions.find(
          (t) => !roles.has(t.id) && Math.abs(transitionBarAt(t, "cut") - tail) <= TOUCH_EPS
        );
      const value = Math.max(0, Math.min(TRANSITION_MAX, seconds));
      if (value <= 0) {
        if (existing) get().removeTransition(existing.id);
        return;
      }
      const barStyle = style ?? existing?.style ?? "crossfade";
      const bar = {
        start: transitionBarStart(barStyle, "cut", tail, value),
        seconds: value,
        style: barStyle,
      };
      push();
      set((s2) => ({
        transitions: existing
          ? s2.transitions.map((t) => (t.id === existing.id ? { ...t, ...bar } : t))
          : [...s2.transitions, { id: uid(), ...bar }],
      }));
    },

    setClipAnim: (id, which, anim) => {
      const s = get();
      const clip = s.clips.find((c) => c.id === id);
      if (!clip) return;
      // The bar riding this edge, whichever role it resolved to there — or a
      // parked bar already sitting exactly on it, so a lost boundary claim
      // (another track cutting at the same instant) never stacks a twin.
      const roles = resolveTransitions(s.clips, s.transitions);
      const edgeAt = which === "in" ? clip.start : clip.start + clipLen(clip);
      const existing =
        s.transitions.find((t) =>
          (roles.get(t.id) ?? []).some(
            (r) => r.clipId === id && (which === "in" ? r.kind === "in" : r.kind !== "in")
          )
        ) ??
        s.transitions.find(
          (t) =>
            !roles.has(t.id) &&
            Math.abs(transitionBarAt(t, which === "in" ? "in" : "cut") - edgeAt) <= TOUCH_EPS
        );
      if (!anim || !ANIM_STYLE_IDS.includes(anim.style)) {
        if (existing) get().removeTransition(existing.id);
        return;
      }
      const seconds = Math.max(0.1, Math.min(TRANSITION_MAX, anim.seconds));
      const animStyle = transitionStyleOfAnim(anim.style);
      const bar = {
        start: transitionBarStart(animStyle, which === "in" ? "in" : "cut", edgeAt, seconds),
        seconds,
        style: animStyle,
      };
      push();
      set((s2) => ({
        transitions: existing
          ? s2.transitions.map((t) => (t.id === existing.id ? { ...t, ...bar } : t))
          : [...s2.transitions, { id: uid(), ...bar }],
      }));
    },

    reanchorBars: (before) => {
      const s = get();
      if (s.transitions.length === 0) return;
      const next = reanchorTransitions(before, s.clips, s.transitions);
      if (next !== s.transitions) set({ transitions: next });
    },

    addTransition: (bar) => {
      const id = uid();
      push();
      set((s) => ({
        transitions: [
          ...s.transitions,
          { id, start: bar.start, seconds: clampBarSeconds(bar.seconds), style: bar.style },
        ],
      }));
      return id;
    },

    updateTransition: (id, patch) => {
      push();
      get().updateTransitionTransient(id, patch);
    },

    updateTransitionTransient: (id, patch) => {
      set((s) => ({
        transitions: s.transitions.map((t) =>
          t.id === id
            ? {
                ...t,
                ...patch,
                ...(patch.seconds !== undefined ? { seconds: clampBarSeconds(patch.seconds) } : {}),
              }
            : t
        ),
      }));
    },

    removeTransition: (id) => {
      if (!get().transitions.some((t) => t.id === id)) return;
      push();
      set((s) => {
        const keep = (sel: Selection) => !(sel?.kind === "transition" && sel.id === id);
        const multiSelection = s.multiSelection.filter(keep);
        return {
          transitions: s.transitions.filter((t) => t.id !== id),
          multiSelection,
          selection: keep(s.selection)
            ? s.selection
            : multiSelection[multiSelection.length - 1] ?? null,
        };
      });
    },

    updateAudio: (id, patch) => {
      push();
      get().updateAudioTransient(id, patch);
      settleAudioFootprint(id, patch);
    },

    setTrackHidden: (track, hidden) => {
      const ids = get()
        .clips.filter((c) => c.track === track && !!c.hidden !== hidden)
        .map((c) => c.id);
      if (!ids.length) return;
      push();
      get().updateClipsTransient(ids.map((id) => ({ id, patch: { hidden } })));
    },

    setTrackMuted: (track, muted) => {
      const ids = get()
        .clips.filter((c) => c.track === track && c.muted !== muted)
        .map((c) => c.id);
      if (!ids.length) return;
      push();
      get().updateClipsTransient(ids.map((id) => ({ id, patch: { muted } })));
    },

    setAudioLaneHidden: (lane, hidden) => {
      const ids = get()
        .audioClips.filter((a) => (a.lane ?? 0) === lane && !!a.hidden !== hidden)
        .map((a) => a.id);
      if (!ids.length) return;
      push();
      get().updateAudiosTransient(ids.map((id) => ({ id, patch: { hidden } })));
    },

    setTextLaneHidden: (lane, hidden) => {
      const ids = get()
        .overlays.filter((o) => (o.lane ?? 0) === lane && !!o.hidden !== hidden)
        .map((o) => o.id);
      if (!ids.length) return;
      push();
      get().updateOverlaysTransient(ids.map((id) => ({ id, patch: { hidden } })));
    },

    setTransitionsHidden: (hidden) => {
      if (!get().transitions.some((t) => !!t.hidden !== hidden)) return;
      push();
      set((s) => ({
        transitions: s.transitions.map((t) =>
          !!t.hidden === hidden ? t : { ...t, hidden: hidden || undefined }
        ),
      }));
    },

    moveVideoTrack: (from, to) => {
      const s = get();
      const map = rowRenumber([...new Set(s.clips.map((c) => c.track))].sort((a, b) => a - b), from, to);
      if (!map) return;
      push();
      s.updateClipsTransient(
        s.clips
          .filter((c) => map.get(c.track) !== c.track)
          .map((c) => ({ id: c.id, patch: { track: map.get(c.track)! } }))
      );
    },

    moveOverlayLane: (from, to) => {
      const s = get();
      const map = rowRenumber(overlayLaneOrder(s.overlays), from, to);
      if (!map) return;
      push();
      s.updateOverlaysTransient(
        s.overlays
          .filter((o) => map.get(o.lane ?? 0) !== (o.lane ?? 0))
          .map((o) => ({ id: o.id, patch: { lane: map.get(o.lane ?? 0)! } }))
      );
    },

    moveAudioLane: (from, to) => {
      const s = get();
      const map = rowRenumber(
        [...new Set(s.audioClips.map((a) => a.lane ?? 0))].sort((a, b) => a - b),
        from,
        to
      );
      if (!map) return;
      push();
      s.updateAudiosTransient(
        s.audioClips
          .filter((a) => map.get(a.lane ?? 0) !== (a.lane ?? 0))
          .map((a) => {
            const lane = map.get(a.lane ?? 0)!;
            return { id: a.id, patch: { lane: lane > 0 ? lane : undefined } };
          })
      );
    },
    updateOverlay: (id, patch) => {
      push();
      applyOverlayPatchSettled(id, patch);
    },

    setOverlayKey: (id, tLocal, patch, opts) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o) return;
      const t = Math.max(0, Math.min(tLocal, Math.max(0.1, o.end - o.start)));
      const existing = o.kf?.find((k) => Math.abs(k.t - t) <= KEY_EPSILON);
      // A brand-new key holds the pose the element already had at `t`, so
      // adding one changes nothing until something edits it.
      const next = { ...(existing ?? keyAt(o, t)), ...patch, t };
      if (!opts?.transient) push();
      get().updateOverlayTransient(id, { kf: upsertKey(o.kf, next) });
    },

    removeOverlay: (id) => {
      if (!get().overlays.some((o) => o.id === id)) return;
      push();
      set((s) => ({
        overlays: s.overlays.filter((o) => o.id !== id),
        selection: s.selection?.kind === "overlay" && s.selection.id === id ? null : s.selection,
        multiSelection: s.multiSelection.filter(
          (x) => !(x && x.kind === "overlay" && x.id === id)
        ),
      }));
    },

    removeOverlayKey: (id, tLocal) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o || !o.kf?.length) return;
      const kf = removeKeyAt(o.kf, tLocal);
      if (kf.length === o.kf.length) return;
      push();
      // The last key going means the element holds its own resting pose
      // again, so the track leaves with it.
      get().updateOverlayTransient(id, { kf: kf.length ? kf : undefined });
    },

    selectOverlayKey: (id, tLocal) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o) return;
      get().select({ kind: "overlay", id });
      set({ selectedKey: { kind: "overlay", id, t: tLocal, track: "pose" } });
    },

    moveOverlayKey: (id, fromT, toT, opts) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.kf?.length) return;
      const key = o.kf.find((k) => Math.abs(k.t - fromT) <= KEY_EPSILON);
      if (!key) return;
      const t = Math.max(0, Math.min(toT, Math.max(0.1, o.end - o.start)));
      if (!opts?.transient) push();
      get().updateOverlayTransient(id, {
        kf: upsertKey(removeKeyAt(o.kf, fromT), { ...key, t }),
      });
      // The pick follows the key it is on, so dragging never drops it.
      const picked = get().selectedKey;
      if (
        picked &&
        picked.kind === "overlay" &&
        picked.track === "pose" &&
        picked.id === id &&
        Math.abs(picked.t - fromT) <= KEY_EPSILON
      ) {
        set({ selectedKey: { kind: "overlay", id, t, track: "pose" } });
      }
    },

    clearOverlayKeys: (id) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.kf?.length) return;
      push();
      get().updateOverlayTransient(id, { kf: undefined });
    },

    setOverlayMaskKey: (id, tLocal, patch, opts) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.mask) return;
      const t = Math.max(0, Math.min(tLocal, Math.max(0.1, o.end - o.start)));
      const existing = o.mask.kf?.find((k) => Math.abs(k.t - t) <= KEY_EPSILON);
      // A brand-new key holds the geometry the mask already had at `t`, so
      // adding one changes nothing until something edits it.
      const next = { ...(existing ?? maskKeyAt(o.mask, t)), ...patch, t };
      if (!opts?.transient) push();
      get().updateOverlayTransient(id, { mask: { ...o.mask, kf: upsertKey(o.mask.kf, next) } });
    },

    removeOverlayMaskKey: (id, tLocal) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.mask?.kf?.length) return;
      const kf = removeKeyAt(o.mask.kf, tLocal);
      if (kf.length === o.mask.kf.length) return;
      push();
      // The last key going means the mask holds its own resting geometry
      // again, so the track leaves with it.
      get().updateOverlayTransient(id, { mask: { ...o.mask, kf: kf.length ? kf : undefined } });
    },

    selectOverlayMaskKey: (id, tLocal) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o) return;
      get().select({ kind: "overlay", id });
      set({ selectedKey: { kind: "overlay", id, t: tLocal, track: "mask" } });
    },

    moveOverlayMaskKey: (id, fromT, toT, opts) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.mask?.kf?.length) return;
      const key = o.mask.kf.find((k) => Math.abs(k.t - fromT) <= KEY_EPSILON);
      if (!key) return;
      const t = Math.max(0, Math.min(toT, Math.max(0.1, o.end - o.start)));
      if (!opts?.transient) push();
      get().updateOverlayTransient(id, {
        mask: { ...o.mask, kf: upsertKey(removeKeyAt(o.mask.kf, fromT), { ...key, t }) },
      });
      // The pick follows the key it is on, so dragging never drops it.
      const picked = get().selectedKey;
      if (
        picked &&
        picked.kind === "overlay" &&
        picked.track === "mask" &&
        picked.id === id &&
        Math.abs(picked.t - fromT) <= KEY_EPSILON
      ) {
        set({ selectedKey: { kind: "overlay", id, t, track: "mask" } });
      }
    },

    clearOverlayMaskKeys: (id) => {
      const o = get().overlays.find((x) => x.id === id);
      if (!o?.mask?.kf?.length) return;
      push();
      get().updateOverlayTransient(id, { mask: { ...o.mask, kf: undefined } });
    },

    setClipMaskKey: (id, tLocal, patch, opts) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.mask) return;
      const len = clipLen(c);
      const t = Math.max(0, Math.min(tLocal, len));
      const existing = c.mask.kf?.find((k) => Math.abs(k.t - t) <= KEY_EPSILON);
      const next = { ...(existing ?? maskKeyAt(c.mask, t)), ...patch, t };
      if (!opts?.transient) push();
      get().updateClipTransient(id, { mask: { ...c.mask, kf: upsertKey(c.mask.kf, next) } });
    },

    removeClipMaskKey: (id, tLocal) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.mask?.kf?.length) return;
      const kf = removeKeyAt(c.mask.kf, tLocal);
      if (kf.length === c.mask.kf.length) return;
      push();
      get().updateClipTransient(id, { mask: { ...c.mask, kf: kf.length ? kf : undefined } });
    },

    selectClipMaskKey: (id, tLocal) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c) return;
      get().select({ kind: "clip", id });
      set({ selectedKey: { kind: "clip", id, t: tLocal, track: "mask" } });
    },

    moveClipMaskKey: (id, fromT, toT, opts) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.mask?.kf?.length) return;
      const key = c.mask.kf.find((k) => Math.abs(k.t - fromT) <= KEY_EPSILON);
      if (!key) return;
      const t = Math.max(0, Math.min(toT, clipLen(c)));
      if (!opts?.transient) push();
      get().updateClipTransient(id, {
        mask: { ...c.mask, kf: upsertKey(removeKeyAt(c.mask.kf, fromT), { ...key, t }) },
      });
      // The pick follows the key it is on, so dragging never drops it.
      const picked = get().selectedKey;
      if (
        picked &&
        picked.kind === "clip" &&
        picked.track === "mask" &&
        picked.id === id &&
        Math.abs(picked.t - fromT) <= KEY_EPSILON
      ) {
        set({ selectedKey: { kind: "clip", id, t, track: "mask" } });
      }
    },

    clearClipMaskKeys: (id) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.mask?.kf?.length) return;
      push();
      get().updateClipTransient(id, { mask: { ...c.mask, kf: undefined } });
    },

    setClipKey: (id, tLocal, patch, opts) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c) return;
      const t = Math.max(0, Math.min(tLocal, clipLen(c)));
      const existing = c.kf?.find((k) => Math.abs(k.t - t) <= KEY_EPSILON);
      // A brand-new key holds the pose the clip already had at `t`, so
      // adding one changes nothing until something edits it.
      const next = { ...(existing ?? { t, ...clipPoseAt(c, t) }), ...patch, t };
      if (!opts?.transient) push();
      get().updateClipTransient(id, { kf: upsertKey(c.kf, next) });
    },

    removeClipKey: (id, tLocal) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.kf?.length) return;
      const kf = removeKeyAt(c.kf, tLocal);
      if (kf.length === c.kf.length) return;
      push();
      // The last key going means the clip rests in its region again, so the
      // track leaves with it.
      get().updateClipTransient(id, { kf: kf.length ? kf : undefined });
    },

    selectClipKey: (id, tLocal) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c) return;
      get().select({ kind: "clip", id });
      set({ selectedKey: { kind: "clip", id, t: tLocal, track: "pose" } });
    },

    moveClipKey: (id, fromT, toT, opts) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.kf?.length) return;
      const key = c.kf.find((k) => Math.abs(k.t - fromT) <= KEY_EPSILON);
      if (!key) return;
      const t = Math.max(0, Math.min(toT, clipLen(c)));
      if (!opts?.transient) push();
      get().updateClipTransient(id, { kf: upsertKey(removeKeyAt(c.kf, fromT), { ...key, t }) });
      // The pick follows the key it is on, so dragging never drops it.
      const picked = get().selectedKey;
      if (
        picked &&
        picked.kind === "clip" &&
        picked.track === "pose" &&
        picked.id === id &&
        Math.abs(picked.t - fromT) <= KEY_EPSILON
      ) {
        set({ selectedKey: { kind: "clip", id, t, track: "pose" } });
      }
    },

    clearClipKeys: (id) => {
      const c = get().clips.find((x) => x.id === id);
      if (!c?.kf?.length) return;
      push();
      get().updateClipTransient(id, { kf: undefined });
    },

    updateOverlayTransient: (id, patch) =>
      set((s) => ({
        overlays: s.overlays.map((o) => (o.id === id ? { ...o, ...patch } : o)),
      })),

    updateOverlaysTransient: (patches) =>
      set((s) => {
        const byId = new Map(patches.map((p) => [p.id, p.patch]));
        return {
          overlays: s.overlays.map((o) => {
            const patch = byId.get(o.id);
            return patch ? { ...o, ...patch } : o;
          }),
        };
      }),

    updateAudiosTransient: (patches) =>
      set((s) => {
        const byId = new Map(patches.map((p) => [p.id, p.patch]));
        return {
          audioClips: s.audioClips.map((c) => {
            const patch = byId.get(c.id);
            return patch ? { ...c, ...patch } : c;
          }),
        };
      }),

    updateCuesTransient: (patches) =>
      set((s) => {
        const byId = new Map(patches.map((p) => [p.id, p.patch]));
        return {
          subtitles: {
            ...s.subtitles,
            cues: s.subtitles.cues.map((c) => {
              const patch = byId.get(c.id);
              return patch ? { ...c, ...patch } : c;
            }),
          },
        };
      }),

    updateClipTransient: (id, patch) =>
      set((s) => ({
        clips: s.clips.map((c) => (c.id === id ? patchClip(c, patch) : c)),
      })),

    updateClipsTransient: (patches) =>
      set((s) => {
        const byId = new Map(patches.map((p) => [p.id, p.patch]));
        return {
          clips: s.clips.map((c) => {
            const patch = byId.get(c.id);
            return patch ? patchClip(c, patch) : c;
          }),
        };
      }),

    updateDocTransient: (patches) =>
      set((s) => {
        const out: Partial<EditorState> = {};
        if (patches.clips?.length) {
          const byId = new Map(patches.clips.map((p) => [p.id, p.patch]));
          out.clips = s.clips.map((c) => {
            const patch = byId.get(c.id);
            return patch ? patchClip(c, patch) : c;
          });
        }
        if (patches.audioClips?.length) {
          const byId = new Map(patches.audioClips.map((p) => [p.id, p.patch]));
          out.audioClips = s.audioClips.map((a) => {
            const patch = byId.get(a.id);
            return patch ? { ...a, ...patch } : a;
          });
        }
        if (patches.overlays?.length) {
          const byId = new Map(patches.overlays.map((p) => [p.id, p.patch]));
          out.overlays = s.overlays.map((o) => {
            const patch = byId.get(o.id);
            return patch ? { ...o, ...patch } : o;
          });
        }
        if (patches.cues?.length) {
          const byId = new Map(patches.cues.map((p) => [p.id, p.patch]));
          out.subtitles = {
            ...s.subtitles,
            cues: s.subtitles.cues.map((c) => {
              const patch = byId.get(c.id);
              return patch ? { ...c, ...patch } : c;
            }),
          };
        }
        return out;
      }),

    sortClips: () =>
      set((s) => ({ clips: [...s.clips].sort((a, b) => a.start - b.start) })),

    updateAudioTransient: (id, patch) =>
      set((s) => ({
        audioClips: s.audioClips.map((c) =>
          c.id === id ? { ...c, ...patch } : c
        ),
      })),

    moveClip: (id, toIndex) => {
      const s = get();
      if (s.readOnly) return;
      const next = reorderTimelineClip(s, id, toIndex);
      if (next === s) return;
      push();
      set({ ...next, clips: [...next.clips].sort((a, b) => a.start - b.start), subtitles: { ...s.subtitles, cues: next.subtitles.cues } });
    },

    addVideoFromAsset: (assetId, aimed, start, len) => {
      const asset = get().assets.find((a) => a.id === assetId);
      if (!asset || (asset.type !== "video" && asset.type !== "image")) return;
      // With the magnet on, nothing opens a row below track 0: a drop aimed
      // under the stack inserts into track 0 at the pointer.
      const place: VideoTrackPlacement =
        get().magnet && aimed.kind === "insert" && aimed.level === 0 ? { kind: "track", track: 0 } : aimed;
      // A given length lands as it is placed, so the collision-safe landing
      // measures the clip it will be; a video never runs past its source.
      const natural = asset.type === "image" ? IMAGE_CLIP_SECONDS : asset.duration;
      const out = len === undefined ? natural : asset.type === "image" ? len : Math.min(natural, len);
      push();
      const { track, start: at, shifts } = landOnPlacement(
        get().clips,
        place,
        start,
        Math.max(MIN_LEN, out)
      );
      const move = new Map(shifts.map((sh) => [sh.id, sh.start]));
      // Full-frame by default: covers track 0 ("topmost plays"); the inspector
      // regions it (split half / corner PiP).
      const v: VideoClip = { id: uid(), assetId, track, start: at, in: 0, out, muted: false };
      set((s) =>
        placedState(
          s,
          [
            ...shiftTracksUp(s.clips, place).map((c) =>
              move.has(c.id) ? { ...c, start: move.get(c.id)! } : c
            ),
            v,
          ],
          v.id
        )
      );
    },

    detachAudio: () => {
      const { clips, assets, selection } = get();
      if (selection?.kind !== "clip") return;
      const clip = clips.find((c) => c.id === selection.id);
      if (!clip || clip.muted) return; // no sound to detach
      const span = clipWindow(clips, assets, clip.id);
      // A still has none either; a bound recording counts as the clip's sound.
      if (!span || (assetIsSilent(span.asset) && !soundSourceOf(span.asset, assets).bound)) return;
      push();
      // The lowest soundtrack lane free across the clip's span, so the sound
      // never lands on top of music already there (and hides under it).
      const len = span.len;
      let lane = 0;
      for (const all = get().audioClips; ; lane++) {
        const taken = footprints(all.filter((a) => (a.lane ?? 0) === lane));
        if (nextFreeStart(taken, span.start, len) < span.start + 1e-3) break;
      }
      const audio: AudioClip = {
        id: uid(),
        assetId: clip.assetId,
        start: span.start,
        in: clip.in,
        out: clip.out,
        volume: 1,
        ...(lane > 0 ? { lane } : {}),
        // Carry the clip's rate so the detached track keeps the muted picture's
        // length and stays in sync (an AudioClip plays at its own `speed`).
        ...(clipSpeed(clip) !== 1 ? { speed: clipSpeed(clip) } : {}),
        ...(clip.speedCurve ? { speedCurve: clip.speedCurve } : {}),
        ...(clip.reverse ? { reverse: true } : {}),
      };
      set((s) => ({
        audioClips: [...s.audioClips, audio],
        clips: s.clips.map((c) => (c.id === clip.id ? { ...c, muted: true } : c)),
        ...sole({ kind: "audio", id: audio.id }),
      }));
    },

    splitAtPlayhead: (at, items) => {
      const s = get();
      const t = at ?? playheadAt();
      if (s.readOnly || !Number.isFinite(t)) return;
      const selected = items?.length ? items : s.multiSelection.length ? s.multiSelection : s.selection ? [s.selection] : s.clips
        .filter((c) => c.track === 0 && t > c.start && t < c.start + clipLen(c))
        .map((c) => ({ kind: "clip" as const, id: c.id }));
      const result = splitTimelineItems(s, expandTimelineGroups(s, selected), t, uid);
      if (!result.selection.length) return;
      push();
      set({ ...result.next, subtitles: { ...s.subtitles, cues: result.next.subtitles.cues },
        selection: result.selection.at(-1)!, multiSelection: result.selection, selectedKey: null });
    },

    deleteSelection: () => {
      const st = get();
      if (st.readOnly) return;
      // A picked keyframe is the smaller thing under the cursor: Delete takes
      // the key and leaves the item it belongs to alone.
      const key = st.selectedKey;
      if (key?.track === "speed") {
        // A speed node is the whole of this branch: its times are source
        // seconds, so falling through to the pose track would delete a
        // keyframe that merely shares the number.
        set({ selectedKey: null });
        const clip = st.clips.find((x) => x.id === key.id);
        const nodes = clip ? speedCurveOf(clip) : undefined;
        if (nodes && nodes.length > 1 && nodes.some((nd) => Math.abs(nd[0] - key.t) <= KEY_EPSILON)) {
          st.setClipSpeedCurve(key.id, nodes.filter((nd) => Math.abs(nd[0] - key.t) > KEY_EPSILON));
        }
        return;
      }
      if (key) {
        set({ selectedKey: null });
        const item =
          key.kind === "overlay"
            ? st.overlays.find((x) => x.id === key.id)
            : st.clips.find((x) => x.id === key.id);
        const keys = key.track === "mask" ? item?.mask?.kf : item?.kf;
        if (keys?.some((k) => Math.abs(k.t - key.t) <= KEY_EPSILON)) {
          if (key.kind === "overlay") {
            if (key.track === "mask") st.removeOverlayMaskKey(key.id, key.t);
            else st.removeOverlayKey(key.id, key.t);
          } else if (key.track === "mask") st.removeClipMaskKey(key.id, key.t);
          else st.removeClipKey(key.id, key.t);
          return;
        }
      }
      const sels = expandTimelineGroups(st, st.multiSelection.length ? st.multiSelection : [st.selection]);
      if (!sels.length) return;
      push();
      const next = mapTimelineItems(st, sels, () => null);
      set({ ...next, subtitles: { ...st.subtitles, cues: next.subtitles.cues }, selection: null, multiSelection: [], selectedKey: null });
    },

    removeLaneGap: (lane, at) => {
      const gap = laneGapAt(get(), lane, at);
      if (!gap) return;
      push();
      const after = gap.start + gap.len - 0.001;
      const shift = gap.len;
      set((s) => {
        if (lane.kind === "video") {
          const clips = s.clips
            .map((c) =>
              c.track === lane.index && c.start >= after ? { ...c, start: c.start - shift } : c
            )
            .sort((a, b) => a.start - b.start);
          return { clips, transitions: reanchorTransitions(s.clips, clips, s.transitions) };
        }
        if (lane.kind === "audio")
          return {
            audioClips: s.audioClips
              .map((a) =>
                (a.lane ?? 0) === lane.index && a.start >= after
                  ? { ...a, start: a.start - shift }
                  : a
              )
              .sort((a, b) => a.start - b.start),
          };
        return {
          overlays: s.overlays
            .map((o) =>
              (o.lane ?? 0) === lane.index && o.start >= after
                ? { ...o, start: o.start - shift, end: o.end - shift }
                : o
            )
            .sort((a, b) => a.start - b.start),
        };
      });
    },

    selectionRange: () => {
      const s = get();
      return timelineRange(s, expandTimelineGroups(s, s.multiSelection.length ? s.multiSelection : [s.selection]));
    },

    selectionTemplate: () => {
      const s = get();
      const sels = (s.multiSelection.length ? s.multiSelection : s.selection ? [s.selection] : [])
        .filter((x): x is NonNullable<Selection> => !!x);
      if (sels.length === 0) return null;
      const range = get().selectionRange();
      const start0 = range ? range.start : 0;
      const spans = getClipSpans(s.clips, s.assets);

      // Media is referenced by array index; each source is listed once.
      const media: TemplateMedia[] = [];
      const indexByAsset = new Map<string, number>();
      const mediaFor = (assetId: string): number | null => {
        const cached = indexByAsset.get(assetId);
        if (cached != null) return cached;
        const a = s.assets.find((x) => x.id === assetId);
        if (!a) return null;
        const i = media.length;
        media.push({ fileName: a.fileName, name: a.name, type: a.type, duration: a.duration, width: a.width, height: a.height });
        indexByAsset.set(assetId, i);
        return i;
      };

      const layers: TemplateLayer[] = [];
      const audio: TemplateAudio[] = [];
      const texts: Overlay[] = [];
      const stickers: { text: number; media: number }[] = [];
      const cues: SubtitleCue[] = [];
      const clipIds = new Set<string>();
      for (const sel of sels) {
        if (sel.kind === "clip") {
          const sp = spans.find((x) => x.clip.id === sel.id);
          const c = sp?.clip ?? s.clips.find((x) => x.id === sel.id);
          if (!c) continue;
          const mi = mediaFor(c.assetId);
          if (mi == null) continue;
          clipIds.add(c.id);
          // Track-0 clips re-materialize onto track 0 (asClip), so a template
          // stands up its own video instead of an empty timeline.
          layers.push(layerFromClip(c, start0, mi, sp ? sp.start : c.start));
        } else if (sel.kind === "audio") {
          const c = s.audioClips.find((x) => x.id === sel.id);
          if (!c) continue;
          const mi = mediaFor(c.assetId);
          if (mi == null) continue;
          audio.push({ groupId: c.groupId, media: mi, start: c.start - start0, in: c.in, out: c.out, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, speed: c.speed, speedCurve: c.speedCurve, reverse: c.reverse, sound: c.sound, duck: c.duck, lane: c.lane });
        } else if (sel.kind === "overlay") {
          const o = s.overlays.find((x) => x.id === sel.id);
          if (!o) continue;
          // A sticker's image travels as template media, so it comes back
          // pointing at the copy.
          if (isStickerOverlay(o) && o.assetId) {
            const mi = mediaFor(o.assetId);
            if (mi == null) continue;
            stickers.push({ text: texts.length, media: mi });
          }
          texts.push({ ...o, start: o.start - start0, end: o.end - start0 });
        } else if (sel.kind === "cue") {
          const c = s.subtitles.cues.find((x) => x.id === sel.id);
          if (c) cues.push({ ...c, start: c.start - start0, end: c.end - start0 });
        }
      }
      if (media.length === 0 && texts.length === 0 && cues.length === 0 && !sels.some((x) => x.kind === "transition")) return null;
      const duration = range
        ? range.end - range.start
        : Math.max(0.1, ...texts.map((t) => t.end), ...cues.map((c) => c.end));
      // The bars playing between the saved clips travel too, timed from the
      // template's start.
      const roles = resolveTransitions(s.clips, s.transitions);
      const transitions = s.transitions
        .filter((t) => sels.some((sel) => sel.kind === "transition" && sel.id === t.id) || (roles.get(t.id) ?? []).some((rl) => clipIds.has(rl.clipId)))
        .map((t) => ({ ...t, start: t.start - start0 }));
      return {
        name: "Template",
        duration,
        media,
        layers,
        audio,
        texts,
        cues,
        ...(stickers.length ? { stickers } : {}),
        ...(transitions.length ? { transitions } : {}),
      };
    },

    addTemplate: (input) => {
      const t: LibraryTemplate = { id: uid(), addedAt: Date.now(), ...input };
      set({ templates: [t, ...get().templates] });
      return t;
    },

    renameTemplate: (id, name) =>
      set({
        templates: get().templates.map((t) => (t.id === id ? { ...t, name } : t)),
      }),

    removeTemplate: (id) => set({ templates: get().templates.filter((t) => t.id !== id) }),

    addMediaFolder: (name, assetIds) => {
      const folder: MediaFolder = {
        id: crypto.randomUUID().slice(0, 10),
        name,
        createdAt: Date.now(),
      };
      const file = new Set(assetIds ?? []);
      set((s) => ({
        mediaFolders: [...s.mediaFolders, folder],
        ...(file.size > 0
          ? { assets: s.assets.map((a) => (file.has(a.id) ? filedInMedia(a, folder.id) : a)) }
          : {}),
      }));
      return folder.id;
    },

    renameMediaFolder: (id, name) =>
      set((s) => ({
        mediaFolders: s.mediaFolders.map((f) => (f.id === id ? { ...f, name } : f)),
      })),

    removeMediaFolder: (id) => {
      // Every file in the folder goes the way its own delete goes, timeline
      // clips and all; then the folder.
      const s = get();
      for (const a of s.assets) if (a.folderId === id) s.removeAsset(a.id);
      set((s) => ({ mediaFolders: s.mediaFolders.filter((f) => f.id !== id) }));
    },

    moveAssetsToMediaFolder: (ids, folderId) => {
      const move = new Set(ids);
      set((s) => ({
        assets: s.assets.map((a) => (move.has(a.id) ? filedInMedia(a, folderId) : a)),
      }));
    },

    addAssetToTemplate: (templateId, assetId) => {
      const s = get();
      const t = s.templates.find((x) => x.id === templateId);
      const a = s.assets.find((x) => x.id === assetId);
      if (!t || !a) return;
      // Reuse the media entry when the template already references this file.
      const existing = t.media.findIndex((m) => m.fileName === a.fileName);
      const media =
        existing >= 0
          ? t.media
          : [
              ...t.media,
              { fileName: a.fileName, name: a.name, type: a.type, duration: a.duration, width: a.width, height: a.height },
            ];
      const mi = existing >= 0 ? existing : media.length - 1;
      const len = a.type === "image" ? IMAGE_CLIP_SECONDS : a.duration;
      const updated: LibraryTemplate =
        a.type === "audio"
          ? {
              ...t,
              media,
              duration: t.duration + len,
              audio: [...t.audio, { media: mi, start: t.duration, in: 0, out: len, volume: 1 }],
            }
          : {
              ...t,
              media,
              duration: t.duration + len,
              layers: [
                ...t.layers,
                { media: mi, start: t.duration, in: 0, out: len, muted: false, track: 1, asClip: true },
              ],
            };
      set({ templates: s.templates.map((x) => (x.id === templateId ? updated : x)) });
    },

    insertTemplate: (template, assetIds, offset) => {
      push();
      const regroup = groupRemap(uid);
      const usable = template.layers.filter((l) => assetIds[l.media]);
      // Templates saved by older builds persisted `onBase`;
      // read it as asClip so their footage still lands on track 0.
      const isClip = (l: (typeof usable)[number]) =>
        l.asClip ?? (l as { onBase?: boolean }).onBase;
      const clipLayers = usable.filter((l) => isClip(l));
      const overlayLayerDefs = usable.filter((l) => !isClip(l));
      // Clip layers append at the end of the current track 0; the
      // free-positioned parts (overlays, audio, captions) shift to line up with
      // that segment. A template with no clip layers drops in at the playhead.
      const shift = clipLayers.length ? totalDuration(get().clips) : Math.max(0, offset);
      const newClips: VideoClip[] = [...clipLayers]
        .sort((a, b) => a.start - b.start)
        .map((l) => ({
          ...regroup(l),
          track: 0,
          start: l.start + shift,
          id: uid(),
          assetId: assetIds[l.media],
          in: l.in,
          out: l.out,
          muted: l.muted,
          ...templateFraming(l),
          ...templateTreatment(l),
        }));
      const topTrack = Math.max(0, ...overlayLayers(get().clips).map((c) => c.track));
      // Template layers store `track` as the source track + 1 (so a track-1
      // layer saved as 2). Layers stack on top of the project's current top —
      // never onto track 0 itself, which would splice them into the transition
      // sequence — keeping their rows relative to each other: the template's
      // lowest layer lands on the row above the top, so a project with no
      // layers yet gets the template's layers on the rows they had. Templates
      // saved when tracks could go negative (backdrops) clamp into the stack
      // above too.
      const lowest = Math.min(...overlayLayerDefs.map((l) => Math.max(1, l.track)));
      const newLayers: VideoClip[] = overlayLayerDefs.map((l) => ({
        ...regroup(l),
        id: uid(),
        assetId: assetIds[l.media],
        track: topTrack + 1 + (Math.max(1, l.track) - lowest),
        start: l.start + shift,
        in: l.in,
        out: l.out,
        muted: l.muted,
        ...templateFraming(l),
        ...templateTreatment(l),
      }));
      const newAudio: AudioClip[] = template.audio
        .filter((a) => assetIds[a.media])
        .map((a) => ({
          ...regroup(a),
          id: uid(),
          assetId: assetIds[a.media],
          start: a.start + shift,
          in: a.in,
          out: a.out,
          volume: a.volume,
          ...(a.fadeIn ? { fadeIn: a.fadeIn } : {}),
          ...(a.fadeOut ? { fadeOut: a.fadeOut } : {}),
          ...(a.speed ? { speed: a.speed } : {}),
          ...(a.speedCurve ? { speedCurve: a.speedCurve } : {}),
          ...(a.reverse ? { reverse: true } : {}),
          ...(a.sound ? { sound: a.sound } : {}),
          ...(a.duck !== undefined && a.duck < 1 ? { duck: a.duck } : {}),
          ...(a.lane ? { lane: a.lane } : {}),
        }));
      // Templates saved before the union carry bare titles — same stamp,
      // behind-speaker migration, and move-track lift as the doc loader, so
      // every in-memory element has its discriminant, one mask model, and its
      // move in the slot. Groups are remapped per application, so adding the
      // same template twice gives two independent groups.
      // A sticker drawn from template media points at the copy that landed;
      // one whose media is unmapped stays out, like a layer would.
      const stickerMedia = new Map((template.stickers ?? []).map((st) => [st.text, st.media]));
      const newTexts: Overlay[] = liftMoveTracks(
        migrateBehindSubject(stampOverlayKinds(template.texts))
      )
        // The sticker map is keyed by the template's own index, so each
        // element keeps its index through the filter.
        .map((o, i) => ({ o, i }))
        .filter(({ i }) => {
          const mi = stickerMedia.get(i);
          return mi === undefined || !!assetIds[mi];
        })
        .map(({ o, i }) => ({
          ...o,
          id: uid(),
          start: o.start + shift,
          end: o.end + shift,
          ...regroup(o),
          ...(stickerMedia.has(i) ? { assetId: assetIds[stickerMedia.get(i)!] } : {}),
        }));
      const newCues: SubtitleCue[] = template.cues.map((c) => ({
        ...c,
        ...regroup(c),
        id: uid(),
        start: c.start + shift,
        end: c.end + shift,
        // Word timings are timeline seconds, so they move with the cue.
        ...(c.words ? { words: c.words.map((w) => ({ ...w, t0: w.t0 + shift, t1: w.t1 + shift })) } : {}),
      }));
      const newBars: TimelineTransition[] = (template.transitions ?? []).map((t) => ({
        ...regroup(t),
        id: uid(),
        start: t.start + shift,
        seconds: clampBarSeconds(t.seconds),
        style: t.style,
        ...(t.hidden ? { hidden: true } : {}),
      }));
      set((s) => ({
        clips: [...s.clips, ...newClips, ...newLayers].sort((a, b) => a.start - b.start),
        audioClips: [...s.audioClips, ...newAudio],
        overlays: [...s.overlays, ...newTexts],
        transitions: newBars.length ? [...s.transitions, ...newBars] : s.transitions,
        subtitles: {
          ...s.subtitles,
          cues: [...s.subtitles.cues, ...newCues].sort((a, b) => a.start - b.start),
        },
      }));
    },

    select: (sel) => {
      set({ selection: sel, multiSelection: expandTimelineGroups(get(), [sel]), selectedKey: null });
    },

    moveTimelineSelection: (delta) => {
      const s = get();
      if (s.readOnly || !Number.isFinite(delta)) return 0;
      const members = expandTimelineGroups(s, s.multiSelection);
      const items = members.flatMap((sel) => {
        const item = clipboardItemFor(s, sel);
        return item ? [item] : [];
      });
      if (!items.length) return 0;
      const placed = timelinePlacementDelta(s, items, delta, true);
      if (Math.abs(placed) < 1e-9) return 0;
      push();
      const shifted = shiftedTimelineItems(s, items, placed);
      set({ ...shifted, subtitles: { ...s.subtitles, cues: shifted.subtitles.cues } });
      return placed;
    },

    groupSelection: () => {
      const s = get();
      const members = expandTimelineGroups(s, s.multiSelection);
      if (s.readOnly || members.length < 2) return null;
      push();
      const groupId = uid();
      const grouped = setTimelineGroup(s, members, groupId);
      // A camera one of the old groups carried films the new one: the
      // earliest such group's track, on the new group's clock.
      const filmed = [...selectedGroupIds(s, members)]
        .map((id) => groupCameraOf(s.overlays, id))
        .filter((v) => !!v && (v.keys.length > 0 || !!v.motionBlur))
        .sort((a, b) => a!.start - b!.start)[0];
      const fresh = grouped.overlays.map((o) => (o.groupId === groupId ? withoutCamera(o) : o));
      const at = groupCameraOf(fresh, groupId);
      const overlays = filmed && at
        ? withGroupCamera(fresh, groupId, {
            keys: filmed.keys.map((k) => ({ ...k, t: k.t + filmed.start - at.start })),
            motionBlur: filmed.motionBlur,
          })
        : fresh;
      set({ ...grouped, overlays, subtitles: { ...s.subtitles, cues: grouped.subtitles.cues }, multiSelection: members });
      return groupId;
    },

    ungroupSelection: () => {
      const s = get();
      if (s.readOnly || !selectedGroupIds(s, s.multiSelection).size) return;
      push();
      const ungrouped = setTimelineGroup(s, s.multiSelection, undefined);
      // An element out of its group leaves the group's camera behind.
      const overlays = ungrouped.overlays.map((o) => (o.groupId ? o : withoutCamera(o)));
      set({ ...ungrouped, overlays, subtitles: { ...s.subtitles, cues: ungrouped.subtitles.cues } });
    },

    setGroupCamera: (groupId, cam, opts) => {
      const s = get();
      if (s.readOnly || !s.overlays.some((o) => o.groupId === groupId)) return;
      if (!opts?.transient) push();
      set({ overlays: withGroupCamera(s.overlays, groupId, cam) });
    },

    toggleSelect: (sel) => set((s) => {
      const members = expandTimelineGroups(s, [sel]);
      const keys = new Set(members.map((m) => `${m.kind}:${m.id}`));
      const has = s.multiSelection.some((x) => x?.kind === sel.kind && x.id === sel.id);
      const next = has
        ? s.multiSelection.filter((x) => x && !keys.has(`${x.kind}:${x.id}`))
        : expandTimelineGroups(s, [...s.multiSelection, ...members]);
      return { multiSelection: next, selection: has ? next[next.length - 1] ?? null : sel };
    }),

    setMultiSelection: (sels) => set((s) => ({
      multiSelection: expandTimelineGroups(s, sels),
      selection: sels[sels.length - 1] ?? null,
      selectedKey: null,
    })),

    seek: (t) => {
      const total = projectDuration(get());
      setPlayhead(Math.max(0, Math.min(total, t)));
      // A manual seek cancels any scoped effect preview.
      if (get().previewStopAt !== null) set({ previewStopAt: null });
    },

    // A manual play/pause cancels any scoped effect preview. Starting playback
    // also drops the skimmer: the picture belongs to the playhead again, and a
    // pointer left standing over the timeline would otherwise keep claiming it.
    setPlaying: (p) => {
      if (p) setSkim(null);
      set({ playing: p, previewStopAt: null });
    },

    previewRange: (start, end) => {
      const total = projectDuration(get());
      const from = Math.max(0, Math.min(total, start));
      const to = Math.max(from + 0.05, Math.min(total, end));
      setPlayhead(from);
      // Starting playback drops the skimmer, same as setPlaying: while the
      // cut plays, the playhead owns the picture everywhere — a skim left
      // standing would freeze the DOM surfaces on one frame while the canvas
      // runs.
      setSkim(null);
      set({ playing: true, previewStopAt: to });
    },
    setPublish: (patch) => set((s) => ({ publish: { ...s.publish, ...patch } })),
    setNotes: (patch) => set((s) => ({ notes: { ...s.notes, ...patch } })),

    cutMixSamples: async () => {
      const s = get();
      if (!s.projectId) return null;
      const spec = cutTranscribeSpec(s);
      if (!spec) return null;
      const mix = await renderMix(s.projectId, spec, s.assets);
      if (!mix) return null;
      return { samples: mix.getChannelData(0), sampleRate: mix.sampleRate };
    },

    generateSubtitles: async () => {
      const s = get();
      if (!s.projectId || s.subtitleStatus === "running") return;
      const projectId = s.projectId;
      // Generation targets the active subtitle track, with its own language.
      const lane = s.subtitleLane;
      const spec = cutTranscribeSpec(s, trackLocale(s.subtitles, lane));
      if (!spec) {
        set({ subtitleStatus: "error", ...subtitleFailed(new UserError("timeline_video_required", "Add a video to the timeline first.")) });
        return;
      }
      const epoch = laneEpoch;
      set({ subtitleStatus: "running", subtitleError: null, subtitleFailure: null, subtitleStartedAt: Date.now() });
      try {
        const heard = await runTranscription(projectId, spec);
        if (heard === null) return; // switched projects mid-run
        if (laneEpoch !== epoch) return set(staleLaneError);
        // The transcriber groups its own words its own way; the project says
        // how many a caption holds, and the cut is made on the measured words.
        const cues = chunkCues(heard, cueWordCount(get().subtitles));
        // Only the active track's cues are replaced; other languages stay.
        const tagged = cues.map((c) => ({ ...c, ...(lane > 0 ? { lane } : {}) }));
        if (cues.length === 0) {
          // No speech in the audio — leave the other tracks untouched. This
          // still deletes the active track's cues (possibly hand-edited), so
          // it checkpoints like the replace path: ⌘Z brings them back.
          if (get().subtitles.cues.some((c) => (c.lane ?? 0) === lane)) push();
          set((cur) => ({
            subtitles: {
              ...cur.subtitles,
              cues: cur.subtitles.cues.filter((c) => (c.lane ?? 0) !== lane),
              generatedAt: Date.now(),
            },
            subtitleStatus: "empty",
          }));
          return;
        }
        push();
        set((cur) => ({
          subtitles: {
            ...cur.subtitles,
            cues: [
              ...cur.subtitles.cues.filter((c) => (c.lane ?? 0) !== lane),
              ...tagged,
            ].sort((a, b) => a.start - b.start),
            generatedAt: Date.now(),
          },
          subtitleStatus: "ready",
        }));
      } catch (err) {
        if (get().projectId !== projectId) return;
        set({
          subtitleStatus: "error",
          ...subtitleFailed(err),
        });
      }
    },

    generateClipSubtitles: async (clipId) => {
      const s = get();
      if (!s.projectId) throw new UserError("project_open_required", "Open a project first.");
      if (s.subtitleStatus === "running") {
        throw new UserError("subtitles_busy", "Subtitles are already generating — try again in a moment.");
      }
      const projectId = s.projectId;
      const sp = clipWindow(s.clips, s.assets, clipId);
      if (!sp) throw new UserError("clip_not_on_timeline", "The clip is no longer on the timeline.");
      const src = soundSourceOf(sp.asset, s.assets);
      if (assetIsSilent(sp.asset) && !src.bound) throw new UserError("clip_has_no_sound", "This clip is a still — it has no sound.");
      if (sp.clip.reverse) {
        throw new UserError("clip_plays_backward", "This clip plays backward — its sound is not speech.");
      }
      // A recording bound to the video is what the clip says; it is read on
      // the video's clock, starting late where it rolled late.
      const heard = src.bound ? soundWindow(sp.clip, src, 0, sp.len) : null;
      if (src.bound && !heard) {
        throw new UserError("bound_recording_misses_clip", "The recording bound to this video holds none of this clip.");
      }
      const lane = s.subtitleLane;
      const epoch = laneEpoch;
      // The clip's own sound, deliberately unmuted: this transcribes what the
      // clip says even when its timeline audio is muted.
      const spec: CloudTranscribeSpec = {
        duration: sp.len,
        locale: trackLocale(s.subtitles, lane),
        clips: [
          heard
            ? { file: "", in: 0, out: sp.len, muted: true, speed: 1, transition: 0 }
            : {
                file: sp.asset.fileName,
                in: sp.clip.in,
                out: sp.clip.out,
                muted: false,
                speed: clipSpeed(sp.clip),
                speedCurve: sp.clip.speedCurve,
                transition: 0,
              },
        ],
        audio: heard
          ? [
              {
                file: src.asset.fileName,
                in: heard.lo,
                out: heard.hi,
                start: heard.at,
                volume: 1,
                speed: heard.span.speed,
                speedCurve: heard.span.speedCurve,
              },
            ]
          : [],
      };
      set({ subtitleStatus: "running", subtitleError: null, subtitleFailure: null, subtitleStartedAt: Date.now() });
      try {
        const cues = await runTranscription(projectId, spec);
        if (cues === null) return; // switched projects mid-run
        if (laneEpoch !== epoch) {
          set(staleLaneError);
          throw new UserError("subtitle_tracks_changed", staleLaneError.subtitleError);
        }
        // The job timed cues against the lone clip, so shift them (and their
        // word timings) onto the clip's timeline span. New cues replace any
        // on the active track that overlapped the clip; the rest of the
        // timeline — and every other track — keeps its cues.
        const placed = chunkCues(cues, cueWordCount(get().subtitles)).map((c) => ({
          ...c,
          start: c.start + sp.start,
          end: c.end + sp.start,
          words: c.words?.map((w) => ({ ...w, t0: w.t0 + sp.start, t1: w.t1 + sp.start })),
          ...(lane > 0 ? { lane } : {}),
        }));
        if (placed.length > 0) push();
        set((cur) => {
          const kept = cur.subtitles.cues.filter(
            (c) =>
              (c.lane ?? 0) !== lane || !(c.end > sp.start && c.start < sp.start + sp.len)
          );
          const merged = [...kept, ...placed].sort((a, b) => a.start - b.start);
          return {
            subtitles: { ...cur.subtitles, cues: merged, generatedAt: Date.now() },
            subtitleStatus: merged.length > 0 ? "ready" : "empty",
          };
        });
      } catch (err) {
        // The clip panel reports the error; just clear the global busy flag.
        if (get().projectId === projectId) {
          set({ subtitleStatus: get().subtitles.cues.length > 0 ? "ready" : "idle" });
        }
        throw err;
      }
    },

    generateVisualSubtitles: async () => {
      const s = get();
      if (!s.projectId || s.subtitleStatus === "running") return;
      if (!getBackend().caps.captionAi) {
        set({ subtitleStatus: "error", ...subtitleFailed(new UserError("cloud_mode_unavailable", "Not available in cloud mode yet.")) });
        return;
      }
      const projectId = s.projectId;
      const spans = getClipSpans(s.clips, s.assets);
      if (spans.length === 0) {
        set({ subtitleStatus: "error", ...subtitleFailed(new UserError("timeline_video_required", "Add a video to the timeline first.")) });
        return;
      }
      const duration = totalDuration(s.clips);
      const lane = s.subtitleLane;
      const epoch = laneEpoch;
      set({ subtitleStatus: "running", subtitleError: null, subtitleFailure: null, subtitleStartedAt: Date.now() });
      try {
        const frames = await captureTimelineFrames(spans);
        if (frames.length === 0) throw new UserError("cut_frames_unreadable", "Could not read any frames from the cut.");
        const res = await apiFetch("/api/cut/ai/visual-subtitles", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            frames,
            duration,
            locale: trackLocale(s.subtitles, lane),
          }),
        });
        const body = await apiJson<{
          cues?: { start: number; end: number; text: string }[];
        }>(res);
        if (!res.ok || !Array.isArray(body.cues)) {
          throw replyError(res.status, body, new UserError("captioning_failed", "Captioning failed."));
        }
        if (get().projectId !== projectId) return; // switched projects mid-run
        if (laneEpoch !== epoch) return set(staleLaneError);
        const cues: SubtitleCue[] = chunkCues(
          body.cues.map((c) => ({ id: uid(), start: c.start, end: c.end, text: c.text })),
          cueWordCount(get().subtitles)
        ).map((c) => ({ ...c, ...(lane > 0 ? { lane } : {}) }));
        push();
        set((cur) => ({
          subtitles: {
            ...cur.subtitles,
            cues: [
              ...cur.subtitles.cues.filter((c) => (c.lane ?? 0) !== lane),
              ...cues,
            ].sort((a, b) => a.start - b.start),
            generatedAt: Date.now(),
          },
          subtitleStatus: cues.length > 0 ? "ready" : "empty",
        }));
      } catch (err) {
        if (get().projectId !== projectId) return;
        set({
          subtitleStatus: "error",
          ...subtitleFailed(err),
        });
      }
    },

    generateCaptions: async (style) => {
      const s = get();
      if (!s.projectId || s.subtitleStatus === "running") return;
      if (!getBackend().caps.captionAi) {
        set({ subtitleStatus: "error", ...subtitleFailed(new UserError("cloud_mode_unavailable", "Not available in cloud mode yet.")) });
        return;
      }
      const lane = s.subtitleLane;
      const laneOf = (c: SubtitleCue) => c.lane ?? 0;
      // Need cues first — transcribe if the active track hasn't been captioned.
      if (!s.subtitles.cues.some((c) => laneOf(c) === lane)) {
        await s.generateSubtitles();
        if (!get().subtitles.cues.some((c) => laneOf(c) === lane)) return; // no speech, or an error
      }
      const projectId = get().projectId;
      // Apply the look right away for instant feedback, then rewrite the text.
      set((cur) => ({
        subtitles: { ...cur.subtitles, style },
        subtitleStatus: "running",
        subtitleError: null, subtitleFailure: null,
        subtitleStartedAt: Date.now(),
      }));
      // Rewrite only the active track — other languages keep their text.
      const cues = get().subtitles.cues.filter((c) => laneOf(c) === lane);
      try {
        const res = await apiFetch("/api/cut/ai/captions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            style,
            cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.text })),
          }),
        });
        const body = await apiJson<{ texts?: string[] }>(res);
        if (get().projectId !== projectId) return;
        push();
        if (res.ok && Array.isArray(body.texts) && body.texts.length === cues.length) {
          // Key the rewrite to the cue ids it was generated from, so an edit
          // that reordered/split cues mid-request can't apply text by a stale
          // index onto the wrong cue.
          const byId = new Map(cues.map((c, i) => [c.id, body.texts![i]]));
          set((cur) => {
            // Rewriting the text drops per-word timings (they no longer match),
            // but the cue's own start/end are untouched.
            const written = cur.subtitles.cues.map((c) => {
              const t = byId.get(c.id);
              return t && t !== c.text
                ? withEmphasis(
                    { ...c, text: t, words: undefined },
                    remapEmphasis(c.text, t, cueEmphasis(c))
                  )
                : c;
            });
            // A rewritten line still reads at the project's word count: one
            // that came back long is cut, one that came back short is left as
            // the model wrote it.
            const recut = chunkCues(
              written.filter((c) => laneOf(c) === lane),
              cueWordCount(cur.subtitles)
            );
            return {
              subtitles: {
                ...cur.subtitles,
                style,
                cues: [...written.filter((c) => laneOf(c) !== lane), ...recut].sort(
                  (a, b) => a.start - b.start
                ),
              },
              subtitleStatus: "ready" as const,
            };
          });
        } else {
          // The style still applied; leave the text as-is.
          set({ subtitleStatus: "ready" });
        }
      } catch (err) {
        if (get().projectId !== projectId) return;
        set({
          subtitleStatus: "ready",
          ...subtitleFailed(err),
        });
      }
    },

    translateSubtitleTrack: async (fromLane) => {
      const s = get();
      const lane = s.subtitleLane;
      if (!s.projectId || s.subtitleStatus === "running" || fromLane === lane) return;
      if (!getBackend().caps.captionAi) {
        set({ subtitleStatus: "error", ...subtitleFailed(new UserError("cloud_mode_unavailable", "Not available in cloud mode yet.")) });
        return;
      }
      const laneOf = (c: SubtitleCue) => c.lane ?? 0;
      const source = s.subtitles.cues.filter((c) => laneOf(c) === fromLane);
      if (source.length === 0) return;
      const locale = trackLocale(s.subtitles, lane);
      const projectId = s.projectId;
      const epoch = laneEpoch;
      set({ subtitleStatus: "running", subtitleError: null, subtitleFailure: null, subtitleStartedAt: Date.now() });
      try {
        const res = await apiFetch("/api/cut/ai/captions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            translateTo: locale,
            cues: source.map((c) => ({ start: c.start, end: c.end, text: c.text })),
          }),
        });
        const body = await apiJson<{ texts?: string[]; error?: string }>(res);
        if (get().projectId !== projectId) return;
        if (!res.ok || !Array.isArray(body.texts) || body.texts.length !== source.length) {
          throw replyError(res.status, body, new UserError("captions_translate_failed", "Could not translate the captions."));
        }
        if (laneEpoch !== epoch) return set(staleLaneError);
        push();
        const texts = body.texts;
        set((cur) => ({
          subtitles: {
            ...cur.subtitles,
            cues: [
              ...cur.subtitles.cues.filter((c) => laneOf(c) !== lane),
              ...chunkCues(
                source.map((c, i) => ({
                  id: uid(),
                  start: c.start,
                  end: c.end,
                  text: texts[i],
                })),
                cueWordCount(cur.subtitles)
              ).map((c) => ({ ...c, ...(lane > 0 ? { lane } : {}) })),
            ].sort((a, b) => a.start - b.start),
            generatedAt: Date.now(),
          },
          subtitleStatus: "ready",
        }));
      } catch (err) {
        if (get().projectId !== projectId) return;
        set({
          subtitleStatus: "error",
          ...subtitleFailed(err),
        });
      }
    },

    setSubtitlesView: (patch) =>
      set((s) => ({ subtitles: { ...s.subtitles, ...patch } })),

    setSubtitleWordsPerCue: async (n) => {
      const s = get();
      const per = Math.min(MAX_WORDS_PER_CUE, Math.max(MIN_WORDS_PER_CUE, Math.round(n)));
      if (
        s.subtitles.wordsPerCue === per &&
        s.subtitles.cues.every((cue) => cue.text.split(/\s+/).filter(Boolean).length <= per)
      ) return;
      const projectId = s.projectId;
      const epoch = laneEpoch;
      push();
      set((cur) => {
        const cues = chunkCues(cur.subtitles.cues, per);
        // Re-cutting mints a cue where a caption opens mid-line, so a
        // selection pointing at a cue that no longer exists is dropped.
        const alive = new Set(cues.map((c) => c.id));
        const kept = (sel: Selection) => !sel || sel.kind !== "cue" || alive.has(sel.id);
        const multiSelection = cur.multiSelection.filter(kept);
        return {
          subtitles: { ...cur.subtitles, wordsPerCue: per, cues },
          multiSelection,
          selection: kept(cur.selection)
            ? cur.selection
            : (multiSelection[multiSelection.length - 1] ?? null),
        };
      });
      // The new edges are word onsets where the transcriber measured them and
      // a share of a line where it didn't. The mix is what tells the two
      // apart, so the re-cut track is measured against it — the same pass
      // align_to_audio runs, folded into the change that needed it.
      const mix = await get().cutMixSamples().catch(() => null);
      if (!mix) return;
      if (get().projectId !== projectId || laneEpoch !== epoch) return;
      set((cur) => {
        if (cur.subtitles.wordsPerCue !== per) return {}; // changed again mid-render
        let cues = cur.subtitles.cues;
        for (let lane = 0; lane < subtitleLaneCount(cur.subtitles); lane++) {
          const list = laneCues({ ...cur.subtitles, cues }, lane);
          if (list.length === 0) continue;
          // A track cut from measured words is nearly right already; one whose
          // times are a share of a line (a translation, narration, a
          // hand-edit) earns the wider reach a guess deserves.
          const guessed = list.some((c) => !c.words || c.words.length === 0);
          const report = syncToSpeech(list, mix.samples, mix.sampleRate, {
            ...(guessed ? { reach: 0.6 } : {}),
          });
          if (!report.evidence) continue;
          const byId = new Map(report.items.map((c) => [c.id, c]));
          cues = cues.map((c) => byId.get(c.id) ?? c);
        }
        return {
          subtitles: { ...cur.subtitles, cues: [...cues].sort((a, b) => a.start - b.start) },
        };
      });
    },

    setSubtitleLane: (lane) => {
      const count = Math.max(
        1,
        get().subtitles.tracks?.length ?? 0,
        ...get().subtitles.cues.map((c) => (c.lane ?? 0) + 1)
      );
      set({ subtitleLane: Math.max(0, Math.min(count - 1, lane)) });
    },

    addSubtitleTrack: (locale) => {
      const s = get();
      const count = Math.max(
        1,
        s.subtitles.tracks?.length ?? 0,
        ...s.subtitles.cues.map((c) => (c.lane ?? 0) + 1)
      );
      if (count >= MAX_SUBTITLE_LANES) return;
      push();
      // Materialize metas up to the new track so indices stay aligned.
      const tracks: SubtitleTrackMeta[] = Array.from(
        { length: count + 1 },
        (_, i) => s.subtitles.tracks?.[i] ?? {}
      );
      tracks[count] = { ...(locale ? { locale } : {}) };
      set((cur) => ({
        subtitles: { ...cur.subtitles, tracks },
        subtitleLane: count,
      }));
    },

    removeSubtitleTrack: (lane) => {
      const s = get();
      const count = Math.max(
        1,
        s.subtitles.tracks?.length ?? 0,
        ...s.subtitles.cues.map((c) => (c.lane ?? 0) + 1)
      );
      if (count <= 1) {
        // The editor always keeps one subtitle lane, so removing the only
        // track empties it: cues, language, and dragged anchor all reset.
        if (s.subtitles.cues.length === 0) return;
        push();
        laneEpoch++; // invalidate in-flight lane-targeted work
        const keep = (sel: Selection) => !!sel && sel.kind !== "cue";
        set((cur) => {
          const multiSelection = cur.multiSelection.filter(keep);
          return {
            subtitles: {
              ...cur.subtitles,
              tracks: undefined,
              locale: undefined,
              x: undefined,
              y: undefined,
              cues: [],
            },
            subtitleLane: 0,
            multiSelection,
            selection: keep(cur.selection)
              ? cur.selection
              : multiSelection[multiSelection.length - 1] ?? null,
          };
        });
        return;
      }
      push();
      laneEpoch++; // lanes renumber: invalidate in-flight lane-targeted work
      const gone = new Set(
        s.subtitles.cues.filter((c) => (c.lane ?? 0) === lane).map((c) => c.id)
      );
      const keep = (sel: Selection) => !!sel && !(sel.kind === "cue" && gone.has(sel.id));
      set((cur) => {
        const tracks = Array.from(
          { length: count },
          (_, i) => cur.subtitles.tracks?.[i] ?? {}
        ).filter((_, i) => i !== lane);
        const multiSelection = cur.multiSelection.filter(keep);
        return {
          subtitles: {
            ...cur.subtitles,
            tracks,
            // The block-level legacy locale and dragged anchor described the
            // first track; when that track goes, they go with it — the
            // promoted track must not inherit the deleted one's language or
            // caption spot.
            ...(lane === 0 ? { locale: undefined, x: undefined, y: undefined } : {}),
            cues: cur.subtitles.cues
              .filter((c) => (c.lane ?? 0) !== lane)
              .map((c) => {
                const l = c.lane ?? 0;
                return l > lane ? { ...c, lane: l - 1 > 0 ? l - 1 : undefined } : c;
              }),
          },
          // The active lane follows its track: lanes above the removed one
          // shift down; removing the active one clamps into range.
          subtitleLane: Math.max(
            0,
            Math.min(count - 2, cur.subtitleLane > lane ? cur.subtitleLane - 1 : cur.subtitleLane)
          ),
          multiSelection,
          selection: keep(cur.selection)
            ? cur.selection
            : multiSelection[multiSelection.length - 1] ?? null,
        };
      });
    },

    setSubtitleTrackMeta: (lane, patch) =>
      set((s) => {
        const count = Math.max(
          1,
          s.subtitles.tracks?.length ?? 0,
          ...s.subtitles.cues.map((c) => (c.lane ?? 0) + 1),
          lane + 1
        );
        const tracks: SubtitleTrackMeta[] = Array.from(
          { length: count },
          (_, i) => s.subtitles.tracks?.[i] ?? {}
        );
        tracks[lane] = { ...tracks[lane], ...patch };
        return { subtitles: { ...s.subtitles, tracks } };
      }),

    setCueText: (id, text) => {
      const trimmed = text.replace(/\s+/g, " ").trim();
      const cue = get().subtitles.cues.find((c) => c.id === id);
      if (!cue || cue.text === trimmed) return;
      push();
      // A same-length edit (fixing a misheard word) keeps the real per-word
      // timings, just swapping the text; a word added/removed drops them and
      // falls back to proportional timing.
      const parts = trimmed.split(" ").filter(Boolean);
      const words =
        cue.words && cue.words.length === parts.length
          ? parts.map((w, i) => ({ ...cue.words![i], w }))
          : undefined;
      // Emphasis stays on every word the edit kept, wherever it now sits.
      const emphasis = remapEmphasis(cue.text, trimmed, cueEmphasis(cue));
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: trimmed
            ? s.subtitles.cues.map((c) =>
                c.id === id ? withEmphasis({ ...c, text: trimmed, words }, emphasis) : c
              )
            : s.subtitles.cues.filter((c) => c.id !== id),
        },
      }));
    },

    setCueEmphasis: (edits, clear) => {
      const by = new Map<string, { indices: number[]; on?: boolean }[]>();
      for (const e of edits) {
        const list = by.get(e.id);
        if (list) list.push(e);
        else by.set(e.id, [e]);
      }
      const cleared = (c: SubtitleCue) =>
        !!clear && !!c.emphasis?.length && (clear.lane === undefined || (c.lane ?? 0) === clear.lane);
      if (!get().subtitles.cues.some((c) => by.has(c.id) || cleared(c))) return;
      push();
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: s.subtitles.cues.map((c) =>
            (by.get(c.id) ?? []).reduce(
              (cur, e) => toggleEmphasis(cur, e.indices, e.on),
              cleared(c) ? withEmphasis(c, []) : c
            )
          ),
        },
      }));
    },

    setCuePosition: (id, pos) =>
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: s.subtitles.cues.map((c) => {
            if (c.id !== id) return c;
            const next: SubtitleCue = { ...c };
            delete next.x;
            delete next.y;
            return pos ? { ...next, x: pos.x, y: pos.y } : next;
          }),
        },
      })),

    splitCue: (id, charOffset) => {
      const s = get();
      const cue = s.subtitles.cues.find((c) => c.id === id);
      if (!cue) return;
      const before = cue.text.slice(0, charOffset).trim();
      const after = cue.text.slice(charOffset).trim();
      if (!before || !after) return;
      let leftEnd: number;
      let rightStart: number;
      let leftWords: SubtitleCue["words"];
      let rightWords: SubtitleCue["words"];
      if (cue.words && cue.words.length > 1) {
        // Word timings are intact: split on the word under the caret so both
        // halves keep real timestamps.
        let n = 0;
        let idx = cue.words.length - 1;
        for (let i = 0; i < cue.words.length; i++) {
          n += cue.words[i].w.length + 1;
          if (charOffset < n) {
            idx = Math.max(1, i + 1);
            break;
          }
        }
        leftWords = cue.words.slice(0, idx);
        rightWords = cue.words.slice(idx);
        if (rightWords.length === 0) return;
        leftEnd = leftWords[leftWords.length - 1].t1;
        rightStart = rightWords[0].t0;
      } else {
        const t = cue.start + (cue.end - cue.start) * (charOffset / Math.max(1, cue.text.length));
        leftEnd = rightStart = Math.round(t * 100) / 100;
      }
      push();
      const leftText = leftWords ? leftWords.map((w) => w.w).join(" ") : before;
      const rightText = rightWords ? rightWords.map((w) => w.w).join(" ") : after;
      // Each half keeps the emphasis of the words it took.
      const [leftMarks, rightMarks] = splitEmphasis(cue, leftText, rightText);
      const left: SubtitleCue = withEmphasis(
        { ...cue, end: leftEnd, text: leftText, words: leftWords },
        leftMarks
      );
      // The second half keeps the track and the spot the caption sat on.
      const right: SubtitleCue = withEmphasis(
        {
          id: uid(),
          start: rightStart,
          end: cue.end,
          text: rightText,
          words: rightWords,
          ...(cue.lane ? { lane: cue.lane } : {}),
          ...(cue.x !== undefined ? { x: cue.x } : {}),
          ...(cue.y !== undefined ? { y: cue.y } : {}),
        },
        rightMarks
      );
      set((cur) => ({
        subtitles: {
          ...cur.subtitles,
          cues: cur.subtitles.cues.flatMap((c) => (c.id === id ? [left, right] : [c])),
        },
      }));
    },

    mergeCueIntoPrev: (id) => {
      const all = get().subtitles.cues;
      const cue = all.find((c) => c.id === id);
      if (!cue) return;
      // "Previous" means the previous cue on the same subtitle track.
      const cues = all
        .filter((c) => (c.lane ?? 0) === (cue.lane ?? 0))
        .sort((a, b) => a.start - b.start);
      const i = cues.findIndex((c) => c.id === id);
      if (i <= 0) return;
      push();
      const prev = cues[i - 1];
      const merged: SubtitleCue = withEmphasis(
        {
          ...prev,
          end: Math.max(prev.end, cue.end),
          text: `${prev.text} ${cue.text}`.replace(/\s+/g, " ").trim(),
          words: prev.words && cue.words ? [...prev.words, ...cue.words] : undefined,
        },
        mergeEmphasis(prev, cue)
      );
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: s.subtitles.cues.flatMap((c) =>
            c.id === prev.id ? [merged] : c.id === id ? [] : [c]
          ),
        },
      }));
    },

    deleteCue: (id) => {
      if (!get().subtitles.cues.some((c) => c.id === id)) return;
      push();
      set((s) => ({
        subtitles: { ...s.subtitles, cues: s.subtitles.cues.filter((c) => c.id !== id) },
      }));
    },

    updateCueTransient: (id, patch) =>
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: s.subtitles.cues.map((c) => (c.id === id ? { ...c, ...patch } : c)),
        },
      })),

    retimeItems: ({ cues = [], overlays = [] }) => {
      if (cues.length === 0 && overlays.length === 0) return;
      const cueBy = new Map(cues.map((c) => [c.id, c]));
      const overlayBy = new Map(overlays.map((o) => [o.id, o]));
      push();
      set((s) => ({
        subtitles:
          cues.length === 0
            ? s.subtitles
            : {
                ...s.subtitles,
                cues: s.subtitles.cues
                  .map((c) => {
                    const next = cueBy.get(c.id);
                    if (!next) return c;
                    // The floor is applied before the end is measured against
                    // the start, so a negative time can never leave an item
                    // ending before it begins.
                    const start = Math.max(0, next.start);
                    return {
                      ...c,
                      start,
                      end: Math.max(start, next.end),
                      ...(next.words ? { words: next.words } : {}),
                    };
                  })
                  .sort((a, b) => a.start - b.start),
              },
        overlays:
          overlays.length === 0
            ? s.overlays
            : s.overlays.map((o) => {
                const next = overlayBy.get(o.id);
                if (!next) return o;
                const start = Math.max(0, next.start);
                return { ...o, start, end: Math.max(start, next.end) };
              }),
      }));
    },

    setLaneCues: (lane, cues) => {
      push();
      const made: SubtitleCue[] = cues
        .filter((c) => c.text.trim().length > 0 && c.end > c.start)
        .map((c) => ({
          id: uid(),
          start: Math.max(0, c.start),
          end: c.end,
          text: c.text.trim(),
          ...(c.words && c.words.length > 0 ? { words: c.words } : {}),
          ...(lane > 0 ? { lane } : {}),
        }));
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: [...s.subtitles.cues.filter((c) => (c.lane ?? 0) !== lane), ...made].sort(
            (a, b) => a.start - b.start
          ),
        },
        subtitleStatus: made.length > 0 ? "ready" : s.subtitleStatus,
      }));
    },

    setCueTiming: (id, start, end) => {
      const cue = get().subtitles.cues.find((c) => c.id === id);
      if (!cue) return;
      const len = Math.max(0.15, end - start);
      const taken = get()
        .subtitles.cues.filter((c) => c.id !== id && (c.lane ?? 0) === (cue.lane ?? 0))
        .map((c) => ({ start: c.start, end: c.end }));
      const at = nextFreeStart(taken, Math.max(0, start), len);
      push();
      get().updateCueTransient(id, { start: at, end: at + len, words: undefined });
      get().sortCues();
    },

    retimeCues: (entries) => {
      if (entries.length === 0) return;
      const byId = new Map(entries.map((e) => [e.id, e]));
      if (!get().subtitles.cues.some((c) => byId.has(c.id))) return;
      push();
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: s.subtitles.cues.map((c) => {
            const e = byId.get(c.id);
            if (!e) return c;
            const start = e.start;
            const end = Math.max(start + 0.05, e.end);
            return { ...c, start, end, words: spreadWordsEvenly(c.text, start, end) };
          }),
        },
      }));
    },

    sortCues: () =>
      set((s) => ({
        subtitles: {
          ...s.subtitles,
          cues: [...s.subtitles.cues].sort((a, b) => a.start - b.start),
        },
      })),
    setPxPerSec: (v) => {
      const pxPerSec = clampPps(v);
      set({ pxPerSec });
      const id = get().projectId;
      if (id) saveUiState(id, { pxPerSec: Math.round(pxPerSec * 100) / 100 });
    },
    setTimelineH: (h) => {
      const timelineH = Math.round(Math.max(TIMELINE_H_MIN, Math.min(timelineHMax(), h)));
      set({ timelineH });
      const id = get().projectId;
      if (id) saveUiState(id, { timelineH });
    },
    setExportOpen: (v) => set({ exportOpen: v }),
    setDropActive: (v) => set({ dropActive: v }),
    setAiOpen: (v) => {
      set({ aiOpen: v });
      try {
        localStorage.setItem("cut-ai-open", v ? "1" : "0");
      } catch {
        // View preference only.
      }
    },
    setInspectorOpen: (v) => {
      set({ inspectorOpen: v });
      try {
        localStorage.setItem("cut-inspector-open", v ? "1" : "0");
      } catch {
        // View preference only.
      }
    },
    setTimelineOpen: (v) => {
      set({ timelineOpen: v });
      try {
        localStorage.setItem("cut-timeline-open", v ? "1" : "0");
      } catch {
        // View preference only.
      }
    },

    copySelection: () => {
      const s = get();
      const sels = expandTimelineGroups(s, s.multiSelection.length ? s.multiSelection : [s.selection]);
      const items = timelineCopies(s, sels);
      if (items.length === 0) return false;
      clipboard = items;
      return true;
    },

    copiedItems: () => clipboard.map((cb) => ({ ...cb })),

    setClipboard: (items) => {
      clipboard = items.map((cb) => ({ ...cb }));
    },

    clearClipboard: () => {
      clipboard = [];
    },

    paste: (at = previewAt()) => get().pasteCopies(clipboard, at) !== null,

    pasteCopies: (items, at) => {
      const s = get();
      if (s.readOnly || !items.length || !Number.isFinite(at)) return null;
      if (items.some((cb) => clipboardItemAssetIds(cb).some((id) => !s.assets.some((a) => a.id === id)))) return null;
      push();
      const { next, selection } = pasteTimelineItems(s, items, Math.max(0, at), uid);
      set({ ...next, subtitles: { ...s.subtitles, cues: next.subtitles.cues },
        selection: selection[selection.length - 1] ?? null, multiSelection: selection, selectedKey: null });
      return selection;
    },

    undo: () => get().undoStep() !== null,

    redo: () => get().redoStep() !== null,

    undoStep: () => {
      sealStep();
      // Inside an open batch the last inner step goes back alone.
      const step = batchDepth > 0 ? steps.pop() : undefined;
      if (step) {
        const now = labelledSnapshot(step);
        stepRedos.add(now);
        future.push(now);
        restoreDoc(step);
        stepUndone = true;
        rearmStep();
        return { label: historyLabels.get(step) ?? null };
      }
      if (batchDepth > 0 && stepUndone) dropIdlePending();
      flush(); // commit any uncommitted edit before stepping back
      const prev = history.pop();
      if (!prev) return null;
      future.push(labelledSnapshot(prev));
      restoreDoc(prev);
      rearmBatch();
      return { label: historyLabels.get(prev) ?? null };
    },

    redoStep: () => {
      sealStep();
      // An open batch keeps its checkpoint: the redo is part of its run.
      if (batchDepth === 0) flush();
      const next = future.pop();
      if (!next) return null;
      const now = labelledSnapshot(next);
      const inner = batchDepth > 0 && stepRedos.has(next);
      if (inner) {
        steps.push(now);
      } else {
        history.push(now);
        if (history.length > HISTORY_CAP) history.shift();
      }
      restoreDoc(next);
      if (inner) rearmStep();
      else rearmBatch();
      return { label: historyLabels.get(next) ?? null };
    },
  };
});

/** Whether any asset's beat grid, picture box or source-colour override was rewritten
 * between two asset lists. An asset arriving or leaving is no edit; only a
 * value changing under an id that was already there counts. */
function beatsEdited(prev: MediaAsset[], next: MediaAsset[]): boolean {
  const before = new Map(prev.map((a) => [a.id, a]));
  return next.some((a) => {
    const was = before.get(a.id);
    return !!was && (was.beats !== a.beats || was.picture !== a.picture || was.colorProfile !== a.colorProfile || was.soundFrom !== a.soundFrom);
  });
}

/** The asset with one optional setting set, or cleared off it entirely: the
 * person's source profile override (the header's record in `color` is left
 * as it is) or its bound recording. */
function withAssetField<A extends StoredAsset, K extends "colorProfile" | "soundFrom">(
  asset: A,
  key: K,
  value: StoredAsset[K] | undefined
): A {
  const { [key]: _was, ...rest } = asset;
  void _was;
  return (value ? { ...rest, [key]: value } : rest) as A;
}

/** A stored asset in the current shape. Projects saved while the override
 * rode inside the header record (`color.profile`) carry it out to
 * `colorProfile` once, on load. */
export function liftColorProfile<A extends StoredAsset>(asset: A): A {
  const color = asset.color as (StoredAsset["color"] & { profile?: SourceProfile }) | undefined;
  if (!color || !("profile" in color)) return asset;
  const { profile, ...header } = color;
  const lifted = { ...asset, color: header };
  return profile && asset.colorProfile === undefined ? { ...lifted, colorProfile: profile } : lifted;
}

// Track real edits to the persistable doc so a deferred checkpoint (see push)
// knows whether an edit actually happened between capture and commit. Beat
// grids ride on the assets, and an asset list churns for reasons that are no
// edit at all (peaks, filmstrips, re-signed URLs), so that one is read by
// what actually changed.
useEditor.subscribe((s, prev) => {
  if (
    s.clips !== prev.clips ||
    s.transitions !== prev.transitions ||
    s.audioClips !== prev.audioClips ||
    s.overlays !== prev.overlays ||
    s.subtitles !== prev.subtitles ||
    s.guideLines !== prev.guideLines ||
    s.colorSpace !== prev.colorSpace ||
    s.magnet !== prev.magnet ||
    (s.assets !== prev.assets && beatsEdited(prev.assets, s.assets))
  )
    docSeq++;
});

// Hiding or showing the guides is kept with the project's view state, so a
// project opens the way it was left. A load writes it from that state and
// saves nothing.
useEditor.subscribe((s, prev) => {
  if (s.guidesHidden === prev.guidesHidden || hydrating || !s.projectId || s.projectId !== prev.projectId) {
    return;
  }
  saveUiState(s.projectId, { guidesHidden: s.guidesHidden });
});

// A drag's release settles the magnet: the gesture's writes held off while it
// ran, and the last of them may write no clips at all (a move that parted its
// neighbours and landed where it began), so the close-up runs here once.
subscribeDragActive(() => {
  if (isDragActive()) {
    return;
  }

  const s = useEditor.getState();
  if (!s.magnet || s.readOnly) {
    return;
  }

  const closed = closeTrack0({ ...s, cues: s.subtitles.cues });
  if (closed.clips === s.clips) {
    return;
  }
  useEditor.setState({
    clips: closed.clips,
    transitions: closed.transitions,
    audioClips: closed.audioClips,
    overlays: closed.overlays,
    subtitles: { ...s.subtitles, cues: closed.cues },
  });
});

/** Resolves once the cut is not playing. */
function untilStopped(): Promise<void> {
  if (!useEditor.getState().playing) return Promise.resolve();
  return new Promise((resolve) => {
    const off = useEditor.subscribe((s) => {
      if (s.playing) return;
      off();
      resolve();
    });
  });
}

/** The whole-video walk's hold: it reads only while no clip spans are being
 * read and the cut is not playing, so the link is the play's. */
export async function videoWalkGate(): Promise<void> {
  while (clipWarmBusy() || useEditor.getState().playing) {
    await clipWarmSettled();
    await untilStopped();
  }
}

// A play from a new spot reads ahead from there: the walk the open started
// may still be reading the far end of the cut, or have finished long before
// an edit put new clips under the playhead.
useEditor.subscribe((s, prev) => {
  if (s.playing && !prev.playing && s.loaded && getBackend().kind === "cloud")
    void warmClipSpans(warmOrder(s.clips, s.assets, playheadAt()));
});

// Every subtitles pass — transcription, translation, AI captions — rides
// subtitleStatus, so this one watch badges the Subtitles rail tile whenever a
// pass settles while the tab is closed (landed() no-ops while it's watched).
// A project load also drops "running", inside the same set() that clears
// `loaded` — the guard keeps that reset off the badge.
useEditor.subscribe((s, prev) => {
  if (prev.subtitleStatus === "running" && s.subtitleStatus !== "running" && s.loaded)
    useGenNotify.getState().landed("subtitles", `subs-${Date.now()}`);
});

/** An upload whose bytes exist only in this tab. One backed by the browser
 * store survives a reload, so it may reach the document like a landed file. */
const tabOnlyUpload = (a: MediaAsset) => a.upload !== undefined && !a.upload.stored;

/** Ids of the assets still uploading from tab-scoped bytes, as a comparable
 * key ("" when none). An import is on screen before its bytes are stored, and
 * nothing about it may reach the document until they are. */
function pendingKey(assets: MediaAsset[]): string {
  let key = "";
  for (const a of assets) if (tabOnlyUpload(a)) key += `${a.id},`;
  return key;
}

/** Whether any asset's bytes are still on their way from this tab: the saved
 * document leaves it out, and a render naming its file would find none. */
export const uploadsPending = (assets: MediaAsset[]): boolean => pendingKey(assets) !== "";

/** Clips are held back from the document while their asset is still uploading
 * from tab-scoped bytes: one pointing at bytes this tab never finished sending
 * would reopen broken. Memoized, so autosave's change detector can compare the
 * projection by reference and an upload in flight doesn't read as a stream of
 * edits. */
function docClipFilter<T extends { assetId: string }>() {
  let memo: { clips: T[]; key: string; out: T[] } | null = null;
  return (clips: T[], assets: MediaAsset[]): T[] => {
    const key = pendingKey(assets);
    if (memo && memo.clips === clips && memo.key === key) return memo.out;
    const out = key
      ? clips.filter((c) => !assets.some((a) => a.id === c.assetId && tabOnlyUpload(a)))
      : clips;
    memo = { clips, key, out };
    return out;
  };
}
export const docClips = docClipFilter<VideoClip>();
export const docAudioClips = docClipFilter<AudioClip>();

/** The overlay elements as the document stores them — the loader-stamped
 * `kind` dropped off text. Memoized on the live array like `docClips`, because
 * autosave tells an edit from a re-read by comparing this projection's
 * identity: rebuilding it on every read would mark the document dirty forever.
 */
export const docOverlays = (() => {
  let memo: { overlays: Overlay[]; out: Overlay[] } | null = null;
  return (overlays: Overlay[]): Overlay[] => {
    if (memo && memo.overlays === overlays) return memo.out;
    const out = stripDefaultOverlayKinds(overlays);
    memo = { overlays, out };
    return out;
  };
})();

/** The parked timelines as the document stores them: like `docClips`, a clip
 * whose asset is still uploading from this tab stays out. Memoized for the
 * same reason, so autosave compares the projection by reference. */
export const docTimelines = (() => {
  type Parked = Partial<Record<TimelineId, TimelineBody>>;
  let memo: { timelines: Parked; key: string; out: Parked } | null = null;
  return (timelines: Parked, assets: MediaAsset[]): Parked => {
    const key = pendingKey(assets);
    if (memo && memo.timelines === timelines && memo.key === key) return memo.out;
    const held = (c: { assetId: string }) => !assets.some((a) => a.id === c.assetId && tabOnlyUpload(a));
    const out: Parked = key
      ? Object.fromEntries(
          Object.entries(timelines).map(([id, body]) => [
            id,
            { ...body, clips: body.clips.filter(held), audioClips: body.audioClips.filter(held) },
          ])
        )
      : timelines;
    memo = { timelines, key, out };
    return out;
  };
})();

/** The asset fields persisted in project.json — the projection autosave
 * writes, and the one its change detector compares (runtime fields like
 * thumbs/peaks must not mark the doc dirty). Assets whose bytes live only in
 * this tab are left out entirely; they join the document when they land — or
 * straight away when the browser store holds their bytes. */
// Asset fields the editor fills in by itself: what probing, listening and
// analysing the media find, and the proxy it builds.
const ANALYSIS_FIELDS = [
  "duration",
  "sizeBytes",
  "width",
  "height",
  "language",
  "watch",
  "speech",
  "beats",
  "picture",
  "sceneCuts",
  "color",
  "proxy",
] as const satisfies readonly (keyof StoredAsset)[];

/** The stored assets as the person shaped them: which files, their names,
 * folders and settings, without what analysis filled in. Two lists that
 * match here differ only by analysis. */
export function personAssets(assets: MediaAsset[]): Partial<StoredAsset>[] {
  return storedAssets(assets).map((a) => {
    const kept: Partial<StoredAsset> = { ...a };
    for (const field of ANALYSIS_FIELDS) {
      delete kept[field];
    }
    return kept;
  });
}

export function storedAssets(assets: MediaAsset[]): StoredAsset[] {
  return assets
    .filter((a) => !tabOnlyUpload(a))
    .map(({ id, fileName, name, type, duration, sizeBytes, width, height, origin, chatId, folderId, language, watch, speech, beats, picture, sceneCuts, copiedFrom, block, color, colorProfile, proxy, soundFrom }) => ({
      id,
      fileName,
      name,
      type,
      duration,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(chatId !== undefined ? { chatId } : {}),
      ...(folderId != null ? { folderId } : {}),
      ...(language !== undefined ? { language } : {}),
      ...(watch !== undefined ? { watch } : {}),
      ...(speech !== undefined ? { speech } : {}),
      ...(beats !== undefined ? { beats } : {}),
      ...(picture !== undefined ? { picture } : {}),
      ...(sceneCuts !== undefined ? { sceneCuts } : {}),
      ...(copiedFrom !== undefined ? { copiedFrom } : {}),
      ...(block !== undefined ? { block } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(colorProfile !== undefined ? { colorProfile } : {}),
      ...(proxy !== undefined ? { proxy } : {}),
      ...(soundFrom !== undefined ? { soundFrom } : {}),
    }));
}

/** An asset's fields the document does not store: what this tab filled in. */
function omitStored(asset: MediaAsset): Partial<MediaAsset> {
  const stored = new Set(Object.keys(storedAssets([{ ...asset, upload: undefined }])[0]));
  return Object.fromEntries(Object.entries(asset).filter(([k]) => !stored.has(k))) as Partial<MediaAsset>;
}

/** The store fields one project document sets, migrated: what a hydration
 * and an adopted merge share. */
function docFields(doc: Partial<ProjectDoc>, assets: MediaAsset[]) {
  const state = normalizeDocState(doc, assets);
  const aspect = state.aspect ?? lastChosenAspect() ?? "9:16";
  return {
    projectName: doc.name ?? "",
    assets: assets.map(liftColorProfile),
    clips: state.clips,
    transitions: state.transitions,
    audioClips: state.audioClips,
    overlays: state.overlays,
    timeline: isTimelineId(doc.timeline) ? doc.timeline : "main",
    timelines: sanitizeTimelines(doc.timelines, { aspect }) ?? {},
    templates: doc.templates ?? [],
    mediaFolders: doc.mediaFolders ?? [],
    aspect,
    aspectTouched: doc.aspect !== undefined || lastChosenAspect() !== null,
    fromTemplate: typeof doc.fromTemplate === "string" ? doc.fromTemplate : null,
    guides: sanitizeGuides(doc.guides),
    guideLines: sanitizeGuideLines(doc.guideLines),
    background: state.background,
    colorSpace: state.colorSpace,
    magnet: doc.magnet === true,
    publish: {
      caption: doc.publish?.caption ?? "",
      tags: doc.publish?.tags ?? "",
      soundTitle: doc.publish?.soundTitle ?? "",
      handle: doc.publish?.handle ?? "",
    },
    notes: {
      text: doc.notes?.text ?? "",
      publishedAt: doc.notes?.publishedAt ?? "",
      links: doc.notes?.links ?? [],
    },
    subtitles: state.subtitles,
    subtitleStatus: state.subtitles.cues.length > 0 ? ("ready" as const) : ("idle" as const),
    genvideo: doc.genvideo ?? undefined,
    renders: Array.isArray(doc.renders) ? doc.renders : [],
    firstOpen: doc.firstOpen,
  };
}

/** The persistable slice of the editor state, for autosave. */
export function serializeDoc(s: {
  projectName: string;
  assets: MediaAsset[];
  clips: VideoClip[];
  transitions: TimelineTransition[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  timeline: TimelineId;
  timelines: Partial<Record<TimelineId, TimelineBody>>;
  templates: LibraryTemplate[];
  mediaFolders: MediaFolder[];
  aspect: Aspect;
  guides: GuideId[];
  guideLines: GuideLines;
  background: string;
  colorSpace: OutputSpace;
  magnet: boolean;
  fromTemplate: string | null;
  publish: { caption: string; tags: string; soundTitle: string; handle: string };
  notes: { text: string; publishedAt: string; links: string[] };
  subtitles: SubtitlesBlock;
  genvideo?: VideoProject;
  renders: RenderRecord[];
  firstOpen?: ProjectDoc["firstOpen"];
}): Partial<ProjectDoc> {
  return {
    name: s.projectName,
    assets: storedAssets(s.assets),
    clips: docClips(s.clips, s.assets),
    transitions: s.transitions.map((t) => ({ ...t })),
    audioClips: docAudioClips(s.audioClips, s.assets),
    // Text elements drop the loader-stamped `kind`, so title-only projects
    // serialize byte-identical to the pre-union shape.
    overlays: docOverlays(s.overlays),
    // Always sent: the save keeps a field the body leaves out, so going back
    // to Main has to say so.
    timeline: s.timeline,
    timelines: docTimelines(s.timelines, s.assets),
    templates: s.templates,
    mediaFolders: s.mediaFolders,
    aspect: s.aspect,
    guides: s.guides,
    guideLines: s.guideLines,
    background: s.background,
    colorSpace: s.colorSpace,
    magnet: s.magnet,
    fromTemplate: s.fromTemplate,
    subtitles: s.subtitles,
    publish: { ...s.publish },
    notes: { ...s.notes, links: [...s.notes.links] },
    // Explicit null when there is no run: absence means "keep what you have"
    // to the PUT handler, so a dismissed plan could otherwise never be cleared.
    genvideo: s.genvideo ?? null,
    renders: s.renders,
    firstOpen: s.firstOpen,
  };
}

export type DocKey = (typeof DOC_KEYS)[number];

/** The autosave's edit test, one comparator per document field. Keyed by
 * DOC_KEYS, so a field added there without a comparator is a type error.
 * `saveState` is status, and `assets` compares by its stored projection in
 * the caller, which keeps a baseline across ticks. */
const DOC_FIELD_EDITED: {
  [K in Exclude<DocKey, "saveState" | "assets">]: (
    s: EditorState,
    last: Partial<ProjectDoc>,
    lastBars: TimelineTransition[]
  ) => boolean;
} = {
  projectName: (s, last) => s.projectName !== last.name,
  // The projections, not the raw arrays: clips waiting on an upload are held
  // out of the document, and holding one is not an edit.
  clips: (s, last) => docClips(s.clips, s.assets) !== (last.clips as unknown),
  audioClips: (s, last) => docAudioClips(s.audioClips, s.assets) !== (last.audioClips as unknown),
  overlays: (s, last) => docOverlays(s.overlays) !== (last.overlays as unknown),
  timeline: (s, last) => s.timeline !== last.timeline,
  timelines: (s, last) => docTimelines(s.timelines, s.assets) !== (last.timelines as unknown),
  transitions: (s, _last, lastBars) => s.transitions !== lastBars,
  templates: (s, last) => s.templates !== (last.templates as unknown),
  mediaFolders: (s, last) => s.mediaFolders !== (last.mediaFolders as unknown),
  subtitles: (s, last) => s.subtitles !== (last.subtitles as unknown),
  aspect: (s, last) => s.aspect !== last.aspect,
  guides: (s, last) => s.guides !== last.guides,
  guideLines: (s, last) => s.guideLines !== last.guideLines,
  background: (s, last) => s.background !== last.background,
  colorSpace: (s, last) => s.colorSpace !== last.colorSpace,
  magnet: (s, last) => s.magnet !== (last.magnet === true),
  fromTemplate: (s, last) => s.fromTemplate !== (last.fromTemplate ?? null),
  publish: (s, last) =>
    s.publish.caption !== last.publish?.caption ||
    s.publish.tags !== last.publish?.tags ||
    s.publish.soundTitle !== last.publish?.soundTitle ||
    s.publish.handle !== last.publish?.handle,
  notes: (s, last) =>
    s.notes.text !== last.notes?.text ||
    s.notes.publishedAt !== last.notes?.publishedAt ||
    s.notes.links.join("") !== (last.notes?.links ?? []).join(""),
  // Normalized like serializeDoc stores it (?? null): a project with no run
  // holds undefined in state and null in the doc, which is no change.
  genvideo: (s, last) => (s.genvideo ?? null) !== ((last.genvideo ?? null) as unknown),
  renders: (s, last) => s.renders !== (last.renders as unknown),
};
const DOC_FIELD_TESTS = Object.values(DOC_FIELD_EDITED);

/** Whether the live state differs from the last serialized doc on any
 * document field other than assets. */
export function docFieldsEdited(
  s: EditorState,
  last: Partial<ProjectDoc>,
  lastBars: TimelineTransition[]
): boolean {
  return DOC_FIELD_TESTS.some((edited) => edited(s, last, lastBars));
}

/** A clip's uniform playback rate (>0, default 1). A clip carrying a speed
 * curve has no single rate; read `retimeOf(c)` for its map. */
export function clipSpeed(c: VideoClip) {
  const s = c.speed ?? 1;
  return s > 0 ? s : 1;
}

export { clipLen };

/** The longest fade a clip takes: half its footprint, so a fade in and a
 * fade out never overlap. Tenths of a second, like the controls that set it. */
export function maxClipFade(c: VideoClip | AudioClip) {
  return Math.max(0.1, Math.round((clipLen(c) / 2) * 10) / 10);
}

/** How closely two starts/ends must agree to count as the same cut. */
const TOUCH_EPS = 0.02;

/**
 * The live blend length (timeline seconds) of `a`'s transition into `b`.
 *
 * A transition is a render-time blend at the cut: during the last blend
 * seconds of `a`, the incoming clip's first frame arrives over `a`'s live
 * tail, and at the cut `b` plays from its head. Clips never intersect in
 * time — the blend claims no layout, moves nothing, and resizes nothing.
 * It is live only while the pair actually touches; clips dragged apart
 * keep the declared length and the blend comes back when they meet again.
 * Clamped so it can never swallow either clip whole.
 */
export function transitionOverlap(a: VideoClip, b: VideoClip | undefined): number {
  const d = a.transition ?? 0;
  if (!b || d <= 0) return 0;
  if (Math.abs(a.start + clipLen(a) - b.start) > TOUCH_EPS) return 0;
  return Math.min(d, clipLen(a) * 0.9, clipLen(b) * 0.9);
}

/** Clamp a bar's blend length to the range every consumer expects. */
const clampBarSeconds = (s: number) => Math.max(0.1, Math.min(TRANSITION_MAX, s));

/** The place a transition bar is playing at: the cut it ends on (`clipId` is
 * the outgoing clip), or the open head/tail it rides. */
export type TransitionRole = { kind: TransitionBoundaryKind; clipId: string };

type TransitionBoundary = TransitionRole & { at: number };

/** Every place on every video track with a handover to make: a cut where one
 * clip touches the next, and the open edges — a head with nothing before it,
 * a tail with nothing after. */
function transitionBoundaries(clips: VideoClip[]): TransitionBoundary[] {
  const out: TransitionBoundary[] = [];
  const tracks = [...new Set(clips.map((c) => c.track))].sort((a, b) => a - b);
  for (const track of tracks) {
    const row = clips.filter((c) => c.track === track).sort((a, b) => a.start - b.start);
    row.forEach((c, i) => {
      const end = c.start + clipLen(c);
      const prev = row[i - 1];
      const next = row[i + 1];
      if (!prev || prev.start + clipLen(prev) < c.start - TOUCH_EPS)
        out.push({ kind: "in", clipId: c.id, at: c.start });
      if (next && next.start <= end + TOUCH_EPS) out.push({ kind: "cut", clipId: c.id, at: end });
      else out.push({ kind: "out", clipId: c.id, at: end });
    });
  }
  return out;
}

/** Whether a bar's style has anything to play at this kind of boundary. A
 * cut hands one clip's sound and picture to the next, so every style plays
 * one. An open head or tail has only the single clip's edge to ramp, which is
 * a picture ramp — a cross dissolve has nothing to blend there, so it never
 * claims the boundary: it reads as parked, which is what it is, and the AI's
 * debris report names it. */
const playsBoundary = (style: TransitionStyle, kind: TransitionRole["kind"]): boolean =>
  kind === "cut" || animStyleOfTransition(style) !== null;

/**
 * Match each transition bar to the boundaries it lines up with, by time
 * alone: a bar plays every cut or open tail its end sits on and every open
 * head its start sits on — several tracks cutting at the same instant share
 * the one bar, so a simultaneous multi-track handover never needs a stack of
 * identical bars. A bar aligned with nothing is inert — it stays on the row,
 * does nothing, and starts playing the moment a boundary lines up with it.
 * One bar per boundary; when two claim the same one, the newest wins. A
 * bar's list is rank-ordered, so its first role (cut before in before out)
 * is the one that names it.
 */
export function resolveTransitions(
  clips: VideoClip[],
  transitions: TimelineTransition[]
): Map<string, TransitionRole[]> {
  const bounds = transitionBoundaries(clips);
  const rank = { cut: 0, in: 1, out: 2 } as const;
  const taken = new Set<TransitionBoundary>();
  const roles = new Map<string, TransitionRole[]>();
  for (let i = transitions.length - 1; i >= 0; i--) {
    const t = transitions[i];
    const fits = bounds
      .filter(
        (b) =>
          !taken.has(b) &&
          playsBoundary(t.style, b.kind) &&
          Math.abs(transitionBarAt(t, b.kind) - b.at) <= TOUCH_EPS
      )
      .sort((a, b) => rank[a.kind] - rank[b.kind]);
    if (fits.length === 0) continue;
    for (const b of fits) taken.add(b);
    roles.set(
      t.id,
      fits.map((b) => ({ kind: b.kind, clipId: b.clipId }))
    );
  }
  return roles;
}

/**
 * The bars lining up with nothing: on the row, playing no cut and no clip
 * edge. A user who drags a clip away sees the bar it left and can drag it
 * back; an assistant edit has no such eye, so the tool layer reports these
 * after every timeline mutation and the model clears or reattaches them.
 */
export function parkedTransitions(
  clips: VideoClip[],
  transitions: TimelineTransition[]
): TimelineTransition[] {
  if (transitions.length === 0) return [];
  const roles = resolveTransitions(clips, transitions);
  // A hidden bar plays nothing on purpose; only a bar that lost its boundary
  // is debris.
  return transitions.filter((t) => !t.hidden && !(roles.get(t.id) ?? []).length);
}

/**
 * Carry the bars through a retime: every bar keeps playing the boundary it
 * played, at wherever that boundary moved to.
 *
 * A bar is a free object — dragging a clip somewhere else leaves it where it
 * is, and it plays again when something lines up with it. A retime is the
 * other thing: closing a hole, pushing a run, growing a footprint all move
 * footage the user never aimed at, so the blends riding those cuts travel with
 * them. The retiming edits call this with the row as it stood before; bars
 * playing nothing, and bars whose clip is gone, stay put.
 */
export function reanchorTransitions(
  before: VideoClip[],
  after: VideoClip[],
  transitions: TimelineTransition[]
): TimelineTransition[] {
  if (transitions.length === 0) return transitions;
  const roles = resolveTransitions(before, transitions);
  if (roles.size === 0) return transitions;
  const byId = new Map(after.map((c) => [c.id, c]));
  let changed = false;
  const out = transitions.map((t) => {
    // The primary role decides where a multi-boundary bar travels to; the
    // other tracks' boundaries moved with the same retime.
    const role = roles.get(t.id)?.[0];
    const clip = role && byId.get(role.clipId);
    if (!clip) return t;
    const at = role.kind === "in" ? clip.start : clip.start + clipLen(clip);
    const start = transitionBarStart(t.style, role.kind, at, t.seconds);
    if (Math.abs(start - t.start) <= TOUCH_EPS) return t;
    changed = true;
    return { ...t, start };
  });
  return changed ? out : transitions;
}

const sameAnim = (a: ClipAnim | undefined, b: ClipAnim | undefined) =>
  a === b || (!!a && !!b && a.style === b.style && a.seconds === b.seconds);

/**
 * A clip's `transition`/`animIn`/`animOut` fields are caches of the bars:
 * whichever bar plays a clip's cut, head, or tail writes the matching field,
 * and a clip no bar plays goes plain. Runs inside the store's set wrapper on
 * every clips/transitions write, so the fields can never disagree with the
 * bars. Same array back when nothing changes.
 */
export function deriveTransitionFields(
  clips: VideoClip[],
  transitions: TimelineTransition[]
): VideoClip[] {
  const roles = resolveTransitions(clips, transitions);
  const byBoundary = new Map<string, TimelineTransition>();
  for (const t of transitions) {
    // A hidden bar still holds its boundary — nothing else may claim it — and
    // renders nothing, so the clip fields it would have written stay empty and
    // the cut plays hard everywhere.
    if (t.hidden) continue;
    for (const r of roles.get(t.id) ?? []) byBoundary.set(`${r.kind}:${r.clipId}`, t);
  }
  let changed = false;
  const next = clips.map((c) => {
    const cut = byBoundary.get(`cut:${c.id}`);
    const transition = cut ? clampBarSeconds(cut.seconds) : undefined;
    const transitionStyle = cut && cut.style !== "crossfade" ? cut.style : undefined;
    // Only a style with a reveal edge has anything to soften.
    const transitionFeather =
      cut && takesFeather(cut.style) && clampFeather(cut.feather) > 0 ? clampFeather(cut.feather) : undefined;
    const transitionBand = cut && takesBand(cut.style) && clampBand(cut.band) > 0 ? clampBand(cut.band) : undefined;
    const animOf = (t: TimelineTransition | undefined): ClipAnim | undefined => {
      if (!t) return undefined;
      // Only a style with an edge ramp reaches an open edge — a sound
      // dissolve never takes one (`playsBoundary`).
      const style = animStyleOfTransition(t.style)!;
      return {
        // Upper tracks composite through alpha, so their edges render the
        // ramps alpha can express.
        style: c.track > 0 ? overlayAnimStyle(style) : style,
        seconds: clampBarSeconds(t.seconds),
      };
    };
    const animIn = animOf(byBoundary.get(`in:${c.id}`));
    const animOut = animOf(byBoundary.get(`out:${c.id}`));
    if (
      c.transition === transition &&
      c.transitionStyle === transitionStyle &&
      c.transitionFeather === transitionFeather &&
      c.transitionBand === transitionBand &&
      sameAnim(c.animIn, animIn) &&
      sameAnim(c.animOut, animOut)
    )
      return c;
    changed = true;
    return { ...c, transition, transitionStyle, transitionFeather, transitionBand, animIn, animOut };
  });
  return changed ? next : clips;
}

/** Bring a stored bar list back to the shape the editor expects. Exact twins
 * — same footprint, same style — collapse to one: at most one bar can play a
 * boundary, so the copies stack invisibly under it and read as a bar that
 * refuses to delete. */
function sanitizeTransitions(raw: TimelineTransition[] | undefined): TimelineTransition[] {
  const bars = (raw ?? [])
    .filter((t) => t && typeof t.start === "number" && typeof t.seconds === "number")
    .map((t) => ({
      id: t.id || uid(),
      ...(t.groupId ? { groupId: t.groupId } : {}),
      start: t.start,
      seconds: clampBarSeconds(t.seconds),
      style: TRANSITION_STYLE_IDS.includes(t.style) ? t.style : "crossfade",
      ...(clampFeather(t.feather) > 0 ? { feather: clampFeather(t.feather) } : {}),
      ...(clampBand(t.band) > 0 ? { band: clampBand(t.band) } : {}),
      ...(t.hidden ? { hidden: true as const } : {}),
    }));
  return bars.filter(
    (t, i) =>
      bars.findIndex(
        (u) =>
          u.style === t.style &&
          Math.abs(u.start - t.start) < 0.001 &&
          Math.abs(u.seconds - t.seconds) < 0.001
      ) === i
  );
}

/**
 * Docs saved when transitions and edge animations lived on clips: each stored
 * field becomes a bar at its natural window, unless a bar already plays that
 * boundary. Runs at load only — live edits write bars directly, and the
 * derived fields always have a bar behind them.
 */
export function adoptTransitionFields(
  clips: VideoClip[],
  transitions: TimelineTransition[]
): TimelineTransition[] {
  const roles = resolveTransitions(clips, transitions);
  const claimed = new Set([...roles.values()].flat().map((r) => `${r.kind}:${r.clipId}`));
  const out = [...transitions];
  const add = (key: string, bar: Omit<TimelineTransition, "id">) => {
    claimed.add(key);
    out.push({ id: uid(), ...bar });
  };
  // The clip each head touches, when one does. A joint carries exactly one
  // blend, so an entrance stored on a clip arriving at one becomes that blend
  // rather than a bar with nothing to play.
  const joints = new Map<string, VideoClip>();
  for (const track of new Set(clips.map((c) => c.track))) {
    const row = clips.filter((c) => c.track === track).sort((a, b) => a.start - b.start);
    row.forEach((c, i) => {
      const prev = row[i - 1];
      if (prev && prev.start + clipLen(prev) >= c.start - TOUCH_EPS) joints.set(c.id, prev);
    });
  }
  // Tails first, so a clip's own blend takes its joint before the clip
  // arriving there offers an entrance for it.
  for (const c of clips) {
    const end = c.start + clipLen(c);
    const d = Math.min(c.transition ?? 0, TRANSITION_MAX);
    const tailFree = !claimed.has(`cut:${c.id}`) && !claimed.has(`out:${c.id}`);
    if (d > 0 && tailFree) {
      const style = TRANSITION_STYLE_IDS.includes(c.transitionStyle as TransitionStyle)
        ? (c.transitionStyle as TransitionStyle)
        : "crossfade";
      const seconds = clampBarSeconds(d);
      add(`cut:${c.id}`, {
        start: transitionBarStart(style, "cut", end, seconds),
        seconds,
        style,
      });
    } else if (c.animOut && tailFree) {
      const seconds = clampBarSeconds(c.animOut.seconds);
      const style = transitionStyleOfAnim(c.animOut.style);
      add(`cut:${c.id}`, {
        start: transitionBarStart(style, "cut", end, seconds),
        seconds,
        style,
      });
    }
  }
  for (const c of clips) {
    if (!c.animIn) continue;
    const seconds = clampBarSeconds(c.animIn.seconds);
    const style = transitionStyleOfAnim(c.animIn.style);
    const joint = joints.get(c.id);
    if (!joint) {
      if (!claimed.has(`in:${c.id}`)) add(`in:${c.id}`, { start: c.start, seconds, style });
    } else if (!claimed.has(`cut:${joint.id}`) && !claimed.has(`out:${joint.id}`)) {
      // The entrance played against the clip before it; at a joint that is the
      // blend at the cut, and it keeps the length and look it was saved with.
      add(`cut:${joint.id}`, {
        start: transitionBarStart(style, "cut", c.start, seconds),
        seconds,
        style,
      });
    }
  }
  return out.length === transitions.length ? transitions : out;
}

/**
 * The invariant every video track keeps: clips never overlap in time.
 *
 * Docs saved when a transition was a physical overlap stored the incoming
 * clip inside the outgoing one's footprint. On load, each intruding clip —
 * and everything after it on its track, gaps preserved — moves right until
 * the pair abuts, so the transition still sits on a cut and nothing plays
 * differently twice.
 *
 * Pulling the picture apart makes the cut longer, so everything timed against
 * it comes along: track 0 is the spine, and each title, caption and soundtrack
 * clip moves by whatever the footage under it moved. The same document back
 * when nothing intrudes.
 */
export function separateOverlaps<
  T extends {
    clips: VideoClip[];
    audioClips: AudioClip[];
    overlays: Overlay[];
    cues: SubtitleCue[];
  },
>(doc: T): T {
  const tracks = new Set(doc.clips.map((c) => c.track));
  let out = doc.clips;
  // Where the spine moved, as (old time, shift) steps in play order.
  let spine: { at: number; shift: number }[] = [];
  for (const track of tracks) {
    const row = out
      .filter((c) => c.track === track)
      .sort((a, b) => a.start - b.start);
    let shift = 0;
    const moved = new Map<string, number>();
    const steps: { at: number; shift: number }[] = [];
    for (let i = 0; i < row.length; i++) {
      const start = row[i].start + shift;
      if (i > 0) {
        const prevEnd = moved.get(row[i - 1].id)! + clipLen(row[i - 1]);
        if (start < prevEnd - 1e-3) shift += prevEnd - start;
      }
      moved.set(row[i].id, row[i].start + shift);
      steps.push({ at: row[i].start, shift });
    }
    if (shift > 0) {
      out = out.map((c) =>
        c.track === track && moved.get(c.id) !== c.start
          ? { ...c, start: moved.get(c.id)! }
          : c
      );
      if (track === 0) spine = steps;
    }
  }
  if (out === doc.clips) return doc;
  if (spine.length === 0) return { ...doc, clips: out };
  const at = (t: number) => {
    let shift = 0;
    for (const step of spine) {
      if (step.at > t + 1e-3) break;
      shift = step.shift;
    }
    return t + shift;
  };
  return {
    ...doc,
    clips: out,
    audioClips: doc.audioClips.map((a) => ({ ...a, start: at(a.start) })),
    overlays: doc.overlays.map((o) => ({ ...o, start: at(o.start), end: at(o.end) })),
    cues: doc.cues.map((c) => ({
      ...c,
      start: at(c.start),
      end: at(c.end),
      words: c.words?.map((w) => ({ ...w, t0: at(w.t0), t1: at(w.t1) })),
    })),
  };
}

/** Push every item on a row right of the one before it, so a row the
 * magnet pulled left never intersects itself. `lane` names the row. */
function unstack<T extends { start: number }>(
  items: T[],
  lane: (x: T) => number,
  len: (x: T) => number,
  moveTo: (x: T, start: number) => T
): T[] {
  const ends = new Map<number, number>();
  const placed = new Map<T, T>();
  for (const x of [...items].sort((a, b) => a.start - b.start)) {
    const end = ends.get(lane(x)) ?? -Infinity;
    const y = x.start < end - 1e-6 ? moveTo(x, end) : x;
    placed.set(x, y);
    ends.set(lane(x), y.start + len(y));
  }
  return items.map((x) => placed.get(x)!);
}

/**
 * The magnet's close-up: every gap on track 0 — at the head or between two
 * clips — shuts, and everything timed against the picture comes along. A clip
 * on another track, an element, a caption or a soundtrack clip moves by
 * whatever the track-0 footage under its start moved and keeps its length;
 * one over a gap lands on the join. Nothing is stretched. A row the move
 * crowds pushes its later items right, so no row intersects, and transition
 * bars re-anchor to the cuts they sat on. The same document back when track
 * 0 has no gap.
 *
 *   before  t1        [broll]          [pip]
 *           t0  [A 0–5 ]       [C 9–15      ]
 *   after   t1        [broll]   [pip]
 *           t0  [A 0–5 ][C 5–11      ]
 */
export function closeTrack0<
  T extends {
    clips: VideoClip[];
    transitions: TimelineTransition[];
    audioClips: AudioClip[];
    overlays: Overlay[];
    cues: SubtitleCue[];
  },
>(doc: T): T {
  const row = track0Clips(doc.clips).sort((a, b) => a.start - b.start);

  // Each track-0 clip's packed start: one after another from 0.
  let cursor = 0;
  const steps = row.map((c) => {
    const step = { from: c.start, to: cursor, len: clipLen(c) };
    cursor += step.len;
    return step;
  });
  if (steps.every((st) => Math.abs(st.from - st.to) <= 1e-6)) {
    return doc;
  }

  // Where a time on the old timeline lands: inside a clip it rides that clip,
  // inside a gap it lands on the join, past the end it rides the last clip.
  const at = (t: number) => {
    for (const st of steps) {
      if (t < st.from) {
        return st.to;
      }
      if (t < st.from + st.len) {
        return st.to + (t - st.from);
      }
    }
    const last = steps[steps.length - 1];
    return last.to + last.len + (t - (last.from + last.len));
  };

  const packed = new Map(row.map((c, i) => [c.id, steps[i].to]));
  const clips = unstack(
    doc.clips.map((c) => ({ ...c, start: packed.get(c.id) ?? at(c.start) })),
    (c) => (c.track === 0 ? -1 : c.track),
    clipLen,
    (c, start) => ({ ...c, start })
  ).sort((a, b) => a.start - b.start);

  const overlays = unstack(
    doc.overlays.map((o) => {
      const d = at(o.start) - o.start;
      return { ...o, start: o.start + d, end: o.end + d };
    }),
    laneOf,
    (o) => o.end - o.start,
    (o, start) => ({ ...o, start, end: start + (o.end - o.start) })
  );

  const audioClips = unstack(
    doc.audioClips.map((a) => ({ ...a, start: at(a.start) })),
    laneOf,
    clipLen,
    (a, start) => ({ ...a, start })
  );

  const shiftCue = (c: SubtitleCue, d: number): SubtitleCue => ({
    ...c,
    start: c.start + d,
    end: c.end + d,
    words: c.words?.map((w) => ({ ...w, t0: w.t0 + d, t1: w.t1 + d })),
  });
  const cues = unstack(
    doc.cues.map((c) => shiftCue(c, at(c.start) - c.start)),
    laneOf,
    (c) => c.end - c.start,
    (c, start) => shiftCue(c, start - c.start)
  );

  return {
    ...doc,
    clips,
    transitions: reanchorTransitions(doc.clips, clips, doc.transitions),
    audioClips,
    overlays,
    cues,
  };
}

/**
 * Spans for one track, cached until the document moves.
 *
 * Every frame of playback and every pixel of a scrub asks for these, and some
 * of the askers are React selectors that run on every store write. Rebuilding
 * the list each time meant an asset `Map`, a filter/map/sort and a `ClipSpan`
 * per clip — several times a frame, discarded. Clips and assets are replaced
 * wholesale on an edit, so identity is a sound cache key: same arrays, same
 * answer.
 *
 * Callers treat the result as read-only. Nothing sorts or pushes into it, and
 * anything that wants to would be handing the next caller a different timeline.
 */
let spansClips: VideoClip[] | null = null;
let spansAssets: MediaAsset[] | null = null;
const spansByTrack = new Map<number, ClipSpan[]>();

export function getClipSpans(clips: VideoClip[], assets: MediaAsset[], track = 0): ClipSpan[] {
  if (clips !== spansClips || assets !== spansAssets) {
    spansClips = clips;
    spansAssets = assets;
    spansByTrack.clear();
  }
  const hit = spansByTrack.get(track);
  if (hit) return hit;
  const built = buildClipSpans(clips, assets, track);
  spansByTrack.set(track, built);
  return built;
}

function buildClipSpans(clips: VideoClip[], assets: MediaAsset[], track: number): ClipSpan[] {
  // One track's clips in sequence, each with its live dissolve overlap into
  // the next. Track 0 is the spine that drives playback; upper tracks carry
  // their own transitions between their own clips.
  // Map lookup, not a per-clip assets.find — this runs every playback frame.
  const byId = new Map(assets.map((a) => [a.id, a]));
  const present = clips
    .filter((clip) => clip.track === track)
    .map((clip) => ({ clip, asset: byId.get(clip.assetId) }))
    .filter((x): x is { clip: VideoClip; asset: MediaAsset } => !!x.asset)
    .sort((a, b) => a.clip.start - b.clip.start);
  const spans: ClipSpan[] = [];
  for (let i = 0; i < present.length; i++) {
    const { clip, asset } = present[i];
    const len = clipLen(clip);
    const next = present[i + 1]?.clip;
    // The blend into the next clip, live only at a cut the pair actually
    // makes; clips dragged apart dissolve into nothing. A sound style hands
    // over on the audio alone, so its window lands on the other field and
    // every reader of the picture blend sees a plain cut. It also crosses the
    // cut instead of ending on it, so the declared handover splits in half:
    // one half before the cut and one after.
    const overlap = transitionOverlap(clip, next);
    const onSound = isAudioTransition(clip.transitionStyle);
    const soundOut = onSound ? overlap / 2 : 0;
    // What each side can reach into to make that a real crossing: the source
    // this clip still has past its out point, and the source the next clip
    // has before its in point. Both are trimmed-away media — the handles —
    // and they are what lets the two clips be audible at once over a cut
    // their pictures hard-join.
    const prevSound = spans[spans.length - 1]?.soundOut ?? 0;
    // The handles are measured on the file the sound reads: a recording
    // bound to the video holds its own stretch on either side of the trim.
    const src = soundSourceOf(asset, byId);
    const room = soundRoom(clip, src);
    // A split edit carries the sound past an edge the picture cuts on. A
    // transition at that cut owns the handover, so the edge keeps none; the
    // lead never reaches before the timeline's start.
    const prevJoin = present[i - 1] ? transitionOverlap(present[i - 1].clip, clip) > 0 : false;
    const lead = prevJoin
      ? 0
      : Math.min(clip.start, handleSeconds(Math.min(SPLIT_EDIT_MAX_S, clip.audioLead ?? 0), room.head, clip, "head"));
    const tail = overlap > 0 ? 0 : handleSeconds(Math.min(SPLIT_EDIT_MAX_S, clip.audioTail ?? 0), room.tail, clip, "tail");
    spans.push({
      clip,
      asset,
      start: clip.start,
      len,
      transitionOut: onSound ? 0 : overlap,
      soundOut,
      // A reversed clip's head faces the source's end and its tail its start.
      soundAhead: Math.max(tail, handleSeconds(soundOut, room.tail, clip, "tail")),
      soundBack: Math.max(lead, handleSeconds(prevSound, room.head, clip, "head")),
      ...(lead > 0 || tail > 0
        ? { soundLead: lead, soundTail: tail, splitFade: CUT_SOUND.splitFadeSeconds }
        : {}),
      ...(src.bound ? { sound: { asset: src.asset, offset: src.offset, limit: src.limit } } : {}),
    });
  }
  return spans;
}

/** How far a cross dissolve reaches into a clip's handle: the ramp half it
 * wants, capped by the source seconds actually there, in timeline seconds. */
function handleSeconds(
  want: number,
  sourceLeft: number,
  clip: VideoClip,
  edge: "head" | "tail"
): number {
  if (want <= 0.01) return 0;
  // The handle plays at the pace of the footage beside the edge: a source
  // second past `out` lasts as long as the last source second inside it.
  const rt = retimeOf(clip);
  const edgeRate = rt.rateAtSrc(edge === "head" ? headSrc(clip) : tailSrc(clip));
  return Math.max(0, Math.min(want, Math.max(0, sourceLeft) / edgeRate));
}

/** One row of the timeline, whichever kind of thing sits on it. Video rows are
 * `track`; audio and title rows are the item's `lane`. */
export type LaneRef =
  | { kind: "video"; index: number }
  | { kind: "audio"; index: number }
  | { kind: "overlay"; index: number };

export const sameLane = (a: LaneRef, b: LaneRef) => a.kind === b.kind && a.index === b.index;

/** Every footprint on one row, in play order. */
function laneSpans(
  doc: { clips: VideoClip[]; audioClips: AudioClip[]; overlays: Overlay[] },
  lane: LaneRef
): { start: number; end: number }[] {
  const spans =
    lane.kind === "video"
      ? doc.clips
          .filter((c) => c.track === lane.index)
          .map((c) => ({ start: c.start, end: c.start + clipLen(c) }))
      : lane.kind === "audio"
        ? doc.audioClips
            .filter((a) => (a.lane ?? 0) === lane.index)
            .map((a) => ({ start: a.start, end: a.start + clipLen(a) }))
        : doc.overlays
            .filter((o) => (o.lane ?? 0) === lane.index)
            .map((o) => ({ start: o.start, end: o.end }));
  return spans.sort((a, b) => a.start - b.start);
}

/** The empty span on `lane` containing time `t` — the stretch between two
 * footprints (or before the first one). Null when `t` sits on an item or past
 * the last one (there is nothing after trailing space to pull left). */
export function laneGapAt(
  doc: { clips: VideoClip[]; audioClips: AudioClip[]; overlays: Overlay[] },
  lane: LaneRef,
  t: number
): { start: number; len: number } | null {
  let prevEnd = 0;
  for (const s of laneSpans(doc, lane)) {
    if (s.start - prevEnd > MICRO_GAP_S && t >= prevEnd && t < s.start) {
      return { start: prevEnd, len: s.start - prevEnd };
    }
    prevEnd = Math.max(prevEnd, s.end);
  }
  return null;
}

/** One video clip's timeline window with its asset, wherever the clip lives:
 * track-0 clips read theirs off the span fold, layer clips straight from their
 * own placement. Null when the clip or its asset is gone. */
export function clipWindow(
  clips: VideoClip[],
  assets: MediaAsset[],
  clipId: string
): { clip: VideoClip; asset: MediaAsset; start: number; len: number } | null {
  const clip = clips.find((c) => c.id === clipId);
  if (!clip) return null;
  if (clip.track === 0) {
    const sp = getClipSpans(clips, assets).find((x) => x.clip.id === clipId);
    return sp ? { clip: sp.clip, asset: sp.asset, start: sp.start, len: sp.len } : null;
  }
  const asset = assets.find((a) => a.id === clip.assetId);
  return asset ? { clip, asset, start: clip.start, len: clipLen(clip) } : null;
}

/** End of video track 0: where its last clip runs out (clips are free-placed,
 * so gaps count toward this, they just play black). */
export function totalDuration(clips: VideoClip[]) {
  let end = 0;
  for (const c of clips) if (c.track === 0) end = Math.max(end, c.start + clipLen(c));
  return end;
}

/** A track-0 clip as older docs stored it: packed by array order, no `start`. */
type LegacyClip = Omit<VideoClip, "start"> & { start?: number };

/** The timeline a stored document describes, in the shape the store holds
 * it: every migration a project made under an older rule goes through here,
 * so a doc reads the same whether it is opened into the editor, described
 * to the assistant, or turned into a template. */
export function normalizeDocState(
  doc: Partial<ProjectDoc>,
  assets: MediaAsset[]
): {
  clips: VideoClip[];
  transitions: TimelineTransition[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  subtitles: SubtitlesBlock;
  aspect: Aspect | null;
  background: string;
  colorSpace: OutputSpace;
} {
  const docClips = doc.clips ?? [];
  // Older docs stored video track 0 packed (array order implied the
  // position); bake explicit starts in once so every clip is free-placed.
  const legacy = (docClips as LegacyClip[]).some((c) => typeof c.start !== "number");
  const folded = (legacy ? packStarts(docClips as LegacyClip[]) : docClips).map((c) => ({
    ...c,
    track: c.track ?? 0,
  }));
  // Older docs kept tracks other than 0 in a separate `overlayClips` array;
  // fold them into the one clip list (each already carries its `track`).
  // Entries whose id already sits in `clips` are the same clip persisted
  // twice by a version-skewed save (an older engine keeps overlayClips
  // after a merged client writes the folded list) — keep the folded copy.
  // Entries with track 0 were unreachable dead data under the split shape
  // (never rendered, never played); promoting them would insert them into
  // track 0's sequence, so they stay dropped.
  const seen = new Set(folded.map((c) => c.id));
  const legacyLayers = (doc.overlayClips ?? []).filter(
    (c) => c.track !== 0 && !seen.has(c.id)
  );
  // Tracks number 0..N bottom-up. Docs saved when tracks could go
  // negative (backdrop rows below the spine) lift wholesale so the
  // lowest row becomes track 0 — the bottom row is the spine now.
  const joined = [...folded, ...legacyLayers];
  const lift = Math.max(0, ...joined.map((c) => -c.track));
  const lifted = lift ? joined.map((c) => ({ ...c, track: c.track + lift })) : joined;
  // Stamp `kind: "text"` on pre-union titles so every in-memory element
  // carries its discriminant; the serializer strips it back. Effects
  // saved onto a shared row move to one of their own, and a clip graded
  // back when a look was a clip property gets that grade as an element
  // over it — so a project made before either rule reads like a new one.
  // The behind-speaker boolean becomes an inverted subject mask on load,
  // so one mask model covers it everywhere in memory and on save. Key
  // tracks written by the retired move picker lift into the move slot,
  // leaving `kf` to the keys users set themselves.
  const stamped = liftMoveTracks(
    normalizeElementLanes(migrateBehindSubject(stampOverlayKinds(doc.overlays ?? [])))
  );
  const subtitles = doc.subtitles ?? emptySubtitles();
  // Docs saved when edge transition styles existed convert them into the
  // equivalent clip animations, and docs saved when a transition was a
  // physical overlap pull their intruding clips apart — clips never
  // overlap, whatever wrote the file. Pulling them apart lengthens the
  // cut, so the whole document goes through it together.
  const merged = separateOverlaps({
    clips: migrateLegacyTransitions(lifted),
    audioClips: doc.audioClips ?? [],
    overlays: stamped,
    cues: subtitles.cues,
  });
  const withLooks =
    liftClipLooks(merged.clips, merged.overlays, getClipSpans(merged.clips, assets)) ?? {
      clips: merged.clips,
      overlays: merged.overlays,
    };
  return {
    clips: withLooks.clips,
    // Bars from the doc, plus one adopted for each transition/animation
    // a pre-bar doc stored as a clip field.
    transitions: adoptTransitionFields(withLooks.clips, sanitizeTransitions(doc.transitions)),
    audioClips: merged.audioClips,
    overlays: withLooks.overlays,
    subtitles: { ...subtitles, cues: merged.cues },
    aspect: normalizeAspect(doc.aspect) ?? null,
    background: projectBackground(doc.background),
    colorSpace: OUTPUT_SPACES.some((o) => o.id === doc.colorSpace) ? doc.colorSpace! : "sdr",
  };
}

/** A parked timeline's content in the shape the store holds an open one:
 * what a render of a timeline that is not on screen draws from. */
export function openedTimeline(body: Partial<TimelineBody>, assets: MediaAsset[]) {
  const st = normalizeDocState(body, assets);
  return {
    clips: deriveTransitionFields(closeMicroGaps(groundTracks(st.clips)), st.transitions),
    audioClips: st.audioClips,
    overlays: st.overlays,
    subtitles: st.subtitles,
  };
}

/** Assign packed sequential starts (each clip abutting the previous): the
 * layout older docs implied by array order. */
function packStarts(clips: LegacyClip[]): VideoClip[] {
  let t = 0;
  const out: VideoClip[] = [];
  for (const c of clips) {
    const clip = { ...c, start: t } as VideoClip;
    t += clipLen(clip);
    out.push(clip);
  }
  return out;
}

/** Video track 0 as a gapless sequence for the sequential render graphs
 * (export, transcription): each span in start order, with the length of the
 * black/silent spacer that precedes it wherever the free-placed clips leave
 * the track empty. Sub-50ms gaps are treated as abutting. */
export function spanSequence(spans: ClipSpan[]): { gapBefore: number; span: ClipSpan }[] {
  const out: { gapBefore: number; span: ClipSpan }[] = [];
  let cursor = 0;
  for (const sp of spans) {
    const gap = sp.start - cursor;
    out.push({ gapBefore: gap > MICRO_GAP_S ? gap : 0, span: sp });
    cursor = sp.start + sp.len;
  }
  return out;
}

/**
 * Display order of the overlay rows, top row first.
 *
 * The lane number is the order: row 0 is the top row, and used lanes compact
 * to contiguous rows so an emptied one disappears. Nothing about a kind moves
 * a row, which is what lets a drag put any element on any row and have it
 * stay — new effects open a row at the top (`elementPlacement`), and from
 * there the user decides.
 *
 * Rendering and lane drags both order rows through here. If they disagreed, a
 * row index would mean one thing on screen and another to the drop, and an
 * item would land a row away from where it was aimed.
 */
export function overlayLaneOrder(overlays: Overlay[]): number[] {
  return [...new Set(overlays.map((o) => o.lane ?? 0))].sort((a, b) => a - b);
}

/**
 * Move effects off rows they share with titles, shapes or stickers, onto an
 * effect row where their stretch of the timeline is free.
 *
 * Docs written before effects claimed their own rows put every element on
 * lane 0. `normalizeElementLanes` runs this on load, then numbers the rows.
 */
function splitEffectLanes(overlays: Overlay[]): Overlay[] {
  const laneOf = (o: Overlay) => o.lane ?? 0;
  const shared = new Set(
    overlays
      .map(laneOf)
      .filter((l) =>
        overlays.some((o) => laneOf(o) === l && isEffectOverlay(o)) &&
        overlays.some((o) => laneOf(o) === l && !isEffectOverlay(o))
      )
  );
  if (shared.size === 0) return overlays;
  // Placed items decide where the next one fits, so each moved effect sees
  // the ones already moved.
  const placed = overlays.filter((o) => !(isEffectOverlay(o) && shared.has(laneOf(o))));
  return overlays.map((o) => {
    if (!isEffectOverlay(o) || !shared.has(laneOf(o))) return o;
    const lanes = [...new Set(placed.map(laneOf))].sort((a, b) => a - b);
    const free = lanes.find((l) =>
      placed.every(
        (p) => laneOf(p) !== l || (isEffectOverlay(p) && (p.end <= o.start || p.start >= o.end))
      )
    );
    const moved = { ...o, lane: free ?? (lanes.length ? Math.max(...lanes) + 1 : 0) };
    placed.push(moved);
    return moved;
  });
}

/**
 * Repair the element rows of a doc written before effects had rows of their
 * own: every element sat on lane 0 there. The effects lift onto rows of their
 * own, and the rows renumber so those come first — the stack a new project
 * builds.
 *
 * A doc with no shared row comes back untouched, whatever order its rows are
 * in. That order is the user's: they can drag any element to any row, and a
 * load that re-sorted by kind would take it back on the next open.
 */
/**
 * Turn a clip's saved look into an effect element over that clip.
 *
 * A look used to be a property of one clip. It is an effect now — a stretch of
 * the timeline you can trim, move, or run across several clips — so a doc
 * written before that opens with its grades as elements, covering exactly the
 * clips they graded.
 *
 * An element grades the whole frame for its stretch, which is the spine's
 * grade and nothing else, so only track 0 lifts. A layer clip keeps the look
 * on the clip, where it still renders over that layer alone.
 */
export function liftClipLooks(
  clips: VideoClip[],
  overlays: Overlay[],
  spans: { clip: VideoClip; start: number; len: number }[]
): { clips: VideoClip[]; overlays: Overlay[] } | null {
  const graded = clips.filter((c) => c.look);
  if (graded.length === 0) return null;
  const lifted: Overlay[] = [];
  const done = new Set<string>();

  // An element grades every track beneath it, so a spine clip with a layer
  // clip over any of its stretch keeps its look on the clip, grading itself
  // alone: a noir backdrop under a full-color pane leaves the pane in color.
  const layers = clips.filter((c) => (c.track ?? 0) > 0);
  const layered = (start: number, end: number) =>
    layers.some((l) => l.start < end && l.start + clipLen(l) > start);
  for (const c of graded) {
    const sp = spans.find((x) => x.clip.id === c.id);
    if (!sp) {
      continue;
    }
    if (layered(sp.start, sp.start + sp.len)) {
      continue;
    }
    done.add(c.id);
    // One row per overlapping grade, so two clips graded back to back share a
    // row and a layered pair does not.
    let lane = 0;
    while (lifted.some((o) => (o.lane ?? 0) === lane && o.start < sp.start + sp.len && o.end > sp.start))
      lane += 1;
    lifted.push({
      id: uid(),
      kind: "effect",
      effect: c.look as EffectId,
      // A look with no stored strength is full strength; an effect with none
      // is half, so the lift has to say what the grade was set to.
      amount: c.lookAmount ?? 1,
      start: sp.start,
      end: sp.start + sp.len,
      x: 0.5,
      y: 0.5,
      lane,
    });
  }
  if (lifted.length === 0) return null;
  // The grades take the bottom rows, under every element, so they grade the
  // picture alone as the clip's look did: a title over a noir clip keeps its
  // color. The elements keep their rows.
  const base = overlays.length ? Math.max(...overlays.map((o) => o.lane ?? 0)) + 1 : 0;
  return {
    clips: clips.map((c) =>
      done.has(c.id) ? { ...c, look: undefined, lookAmount: undefined } : c
    ),
    overlays: [...overlays, ...lifted.map((o) => ({ ...o, lane: (o.lane ?? 0) + base }))],
  };
}

export function normalizeElementLanes(overlays: Overlay[]): Overlay[] {
  const split = splitEffectLanes(overlays);
  if (split === overlays) return overlays;
  const laneOf = (o: Overlay) => o.lane ?? 0;
  const effectRow = (l: number) => split.every((o) => laneOf(o) !== l || isEffectOverlay(o));
  const order = [...new Set(split.map(laneOf))].sort(
    (a, b) => Number(effectRow(b)) - Number(effectRow(a)) || a - b
  );
  const row = new Map(order.map((l, i) => [l, i]));
  return split.map((o) => ({ ...o, lane: row.get(laneOf(o))! }));
}

/**
 * Where a new element's row is: the lowest row already holding its side —
 * effects with effects, everything else with everything else.
 *
 * With no such row yet, a title, shape or sticker takes a fresh row at the
 * bottom, while an effect opens one at the top and the rest shift down a row,
 * since an effect filters what plays under it. A drag can move it afterwards;
 * this only decides where it starts.
 */
export function elementPlacement(
  overlays: Overlay[],
  kind: OverlayKind
): { lane: number; shiftDown: boolean } {
  const laneOf = (o: Overlay) => o.lane ?? 0;
  const effect = kind === "effect";
  const lanes = [...new Set(overlays.map(laneOf))].sort((a, b) => a - b);
  const home = lanes.find((l) =>
    overlays.every((o) => laneOf(o) !== l || isEffectOverlay(o) === effect)
  );
  if (home !== undefined) return { lane: home, shiftDown: false };
  if (effect) return { lane: 0, shiftDown: lanes.length > 0 };
  return { lane: lanes.length ? Math.max(...lanes) + 1 : 0, shiftDown: false };
}

/** The playable length of the whole project: video track 0 plus anything that
 * runs past it on another video track, the soundtrack, or an element row.
 * Drives the timeline extent, the seek clamp, and export length so content
 * past track 0's end is reachable. */
let durClips: VideoClip[] | null = null;
let durAudio: AudioClip[] | null = null;
let durOverlays: Overlay[] | null = null;
let durValue = 0;

/**
 * Every asset the document points at.
 *
 * A clip names one, and so do the places that are easy to miss: a removal
 * clip's baked matte and its backdrop, a sticker element's picture, and the
 * uploaded font behind a title or a caption, which a text element names
 * through the font registry instead of by asset. Anything reading this to
 * decide what an asset is still needed for has to see all of them — dropping
 * what a sticker draws from is as visible as dropping a clip's.
 */
/** The parked timelines with an asset's clips taken out; the same object when
 * none of them used it. */
function timelinesWithout(
  timelines: Partial<Record<TimelineId, TimelineBody>>,
  assetId: string
): Partial<Record<TimelineId, TimelineBody>> {
  const uses = (c: { assetId: string }) => c.assetId === assetId;
  if (!Object.values(timelines).some((b) => b.clips.some(uses) || b.audioClips.some(uses))) return timelines;
  return Object.fromEntries(
    Object.entries(timelines).map(([id, b]) => [
      id,
      { ...b, clips: b.clips.filter((c) => !uses(c)), audioClips: b.audioClips.filter((c) => !uses(c)) },
    ])
  );
}

/** How many clips on any timeline, open or parked, play one of these assets:
 * what deleting them takes with it. */
export function assetClipUses(
  s: { clips: VideoClip[]; audioClips: AudioClip[]; timelines: Partial<Record<TimelineId, TimelineBody>> },
  assetIds: ReadonlySet<string>
): number {
  let n = 0;
  for (const body of [s, ...Object.values(s.timelines)]) {
    for (const c of body.clips) if (assetIds.has(c.assetId)) n++;
    for (const c of body.audioClips) if (assetIds.has(c.assetId)) n++;
  }
  return n;
}

/** Every asset any timeline points at, open or parked. */
export function assetIdsOnAnyTimeline(s: {
  clips: VideoClip[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  transitions?: TimelineTransition[];
  subtitles?: SubtitlesBlock;
  timelines?: Partial<Record<TimelineId, TimelineBody>>;
  assets?: readonly StoredAsset[];
}): Set<string> {
  const used = assetIdsInUse(s);
  for (const body of Object.values(s.timelines ?? {})) for (const id of assetIdsInUse(body)) used.add(id);
  return withBoundSound(used, s.assets);
}

/** `used` plus the recordings bound to the videos in it: a bound recording
 * plays wherever its video does. */
function withBoundSound(used: Set<string>, assets: readonly StoredAsset[] | undefined): Set<string> {
  for (const a of assets ?? []) if (a.soundFrom && used.has(a.id)) used.add(a.soundFrom.assetId);
  return used;
}

export function assetIdsInUse(s: {
  clips: VideoClip[];
  audioClips: AudioClip[];
  overlays: Overlay[];
  transitions?: TimelineTransition[];
  subtitles?: { font?: string; cues?: SubtitleCue[] } | null;
  assets?: readonly StoredAsset[];
}): Set<string> {
  // Every item kind says where its asset ids sit; the caption track's font
  // is the one project-level reference beside them.
  const used = listedAssetIds({
    clips: s.clips,
    audioClips: s.audioClips,
    overlays: s.overlays,
    transitions: s.transitions ?? [],
    subtitles: { cues: s.subtitles?.cues ?? [] },
  });
  const captionFont = s.subtitles?.font ? fontAssetId(s.subtitles.font) : null;
  if (captionFont) used.add(captionFont);
  return withBoundSound(used, s.assets);
}

export function projectDuration(s: {
  clips: VideoClip[];
  audioClips: AudioClip[];
  overlays: Overlay[];
}): number {
  // Cached on the same identity rule as the spans above: every seek clamps
  // against this, so a drag used to walk all three lists per pointer move.
  if (s.clips === durClips && s.audioClips === durAudio && s.overlays === durOverlays) {
    return durValue;
  }
  durClips = s.clips;
  durAudio = s.audioClips;
  durOverlays = s.overlays;
  durValue = timelineEnd(s);
  return durValue;
}


export const useTotalDuration = () => useEditor((s) => totalDuration(s.clips));
