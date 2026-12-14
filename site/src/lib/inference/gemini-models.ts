// Central registry of Gemini model IDs used by the inference gateway.
//
// Model selection lives in code (see docs/guides/backend-apis.md), so this is
// the single source of truth for which Gemini models we run and what each one
// is for. Adapters and schemas should import these constants instead of
// hardcoding version strings, so bumping a model is a one-line change here.

// Canonical, dated-or-versioned model IDs. Add a new constant when adopting a
// new model; do not inline raw version strings at call sites.
export const geminiModels = {
  flash: "gemini-3.8-flash",
  flashLite: "gemini-3.1-flash-lite",
  // Generative image editing/generation ("Nano Banana 3"): takes an
  // aspectRatio + imageSize via imageConfig and up to 14 reference images.
  // Served only on Vertex's global endpoint, which our client targets. Bump
  // here when adopting a newer image model.
  image: "gemini-nano-banana-3",
} as const;

export type GeminiModel = (typeof geminiModels)[keyof typeof geminiModels];

// Unified video generation (Gemini Omni 1.2 Flash): one Interactions API call
// takes text plus optional seed/reference images and renders a clip with audio.
// The request names the resolution and may name the length; with no length the
// model renders its default length. Image output is not enabled for this model.
// Bump here when adopting a newer Omni.
export const geminiOmniModels = {
  flashVideo: "gemini-omni-1.2-flash",
} as const;

export type GeminiOmniModel = (typeof geminiOmniModels)[keyof typeof geminiOmniModels];

// The most reference images an Omni render accepts; the adapter clamps and the
// client registry (videoModels.ts) reads the same number.
export const geminiOmniMaxReferenceImages = 3;

// Output sizes an Omni render can be asked for. 720p is native; 1080p and 4k
// are upscaled by the model. The panel, the chat tool schema, and the adapter
// all read this list.
export const geminiOmniResolutions = ["360p", "720p", "1080p", "4k"] as const;

export type GeminiOmniResolution = (typeof geminiOmniResolutions)[number];

export const geminiOmniDefaultResolution: GeminiOmniResolution = "720p";

// Clip lengths an Omni render can be asked for, in whole seconds.
export const geminiOmniDurationSeconds = { min: 3, max: 15 } as const;

// The length the model renders when a request names none.
export const geminiOmniDefaultSeconds = 10;

// Output tokens per rendered second of video with audio, by resolution — the
// unit Omni bills in. A render is charged at submit from the length and
// resolution it asked for (provider-pricing.ts), since the async submit
// returns no counts of its own.
export const geminiOmniTokensPerSecond: Record<GeminiOmniResolution, number> = {
  "360p": 1_931,
  "720p": 5_792,
  "1080p": 8_688,
  "4k": 17_376,
};

/** The billing unit for a video render: one second of 360p output. Every other
 * size bills as its multiple of this, so the credit preflight and the charge
 * count the same thing. */
export const geminiOmniUnitTokens = geminiOmniTokensPerSecond["360p"];

/** Billing units for a render: seconds of 360p-equivalent output, from the
 * length (the model's default when unset) times the resolution's tokens per
 * second. A 10s 720p clip is 30 units. The submit bills this count and the
 * price on the Generate button reads it. */
export function geminiOmniRenderUnits(
  resolution: GeminiOmniResolution,
  durationSeconds: number | undefined,
): number {
  const seconds = durationSeconds ?? geminiOmniDefaultSeconds;
  return Math.max(1, Math.ceil((seconds * geminiOmniTokensPerSecond[resolution]) / geminiOmniUnitTokens));
}

// Image sizes a generation can be asked for. The image panel, the chat tool
// schema, and the adapter all read this list; 1K is the model's default.
export const geminiImageSizes = ["1K", "2K", "4K"] as const;

export type GeminiImageSize = (typeof geminiImageSizes)[number];

export const geminiImageDefaultSize: GeminiImageSize = "1K";

// Output tokens per generated image, by size — the unit the image model
// bills in. Example: a 4K image is 3,780 tokens, 3.4x a 1K one.
const geminiImageTokensPerSize: Record<GeminiImageSize, number> = {
  "1K": 1_120,
  "2K": 1_680,
  "4K": 3_780,
};

/** The billing unit for an image: 140 output tokens, the largest count every
 * size is a whole multiple of. */
export const geminiImageUnitTokens = 140;

/** Billing units for one image at a size: 1K is 8, 2K 12, 4K 27. */
export function geminiImageUnits(size: GeminiImageSize = geminiImageDefaultSize): number {
  return geminiImageTokensPerSize[size] / geminiImageUnitTokens;
}

// Generative speech (Gemini TTS): text in, spoken audio out. The text is read
// verbatim; delivery rides a separate style field and momentary sounds are
// angle-bracket tags like <laugh>. Bump here when adopting a newer TTS model.
export const geminiTtsModels = {
  flash: "gemini-3.8-flash-tts",
} as const;

export type GeminiTtsModel = (typeof geminiTtsModels)[keyof typeof geminiTtsModels];

// Speech-to-text (Gemini Transcribe): a recorded audio file in, the transcript
// with per-word timings out, the language detected by the model. Runs through
// generateContent with an audio transcription config; it takes no prompt,
// system instruction, or output schema. Bump here when adopting a newer one.
export const geminiTranscribeModels = {
  file: "gemini-3.5-transcribe",
} as const;

export type GeminiTranscribeModel =
  (typeof geminiTranscribeModels)[keyof typeof geminiTranscribeModels];

// Generative music (Gemini/Lyria) over the Interactions API: a text prompt in,
// an instrumental clip out — the background bed for a cut. `clip` renders a
// fixed ~30s clip; `pro` a full-length (~2min) track. These are the legacy
// Lyria interaction models, which run on our Vertex path (unlike Lyria RealTime,
// the live WebSocket API, which Vertex rejects). Bump here to adopt a newer Lyria.
export const geminiMusicModels = {
  clip: "lyria-3-clip-preview",
  pro: "lyria-3-pro-preview",
} as const;

export type GeminiMusicModel = (typeof geminiMusicModels)[keyof typeof geminiMusicModels];

// Semantic roles map a job to the model we run for it. Prefer referencing a
// role over a bare constant so intent stays explicit at the call site.
export const geminiModelRoles = {
  // General chat and non-decision Responses calls — the latest full flash.
  chat: geminiModels.flash,
  // Chat turns the gate judges simple — one self-contained ask runs on the
  // light chat model; complex turns stay on `chat`.
  chatSimple: geminiModels.flashLite,
  // Fast structured task-intent and follow-up decisions.
  fastDecision: geminiModels.flashLite,
  // Generative image editing and generation.
  imageGeneration: geminiModels.image,
  // Production review: the director judging rendered takes and minted frames
  // against the plan, sheets, and benchmarks. Runs the strongest multimodal
  // judge we serve — bump here to upgrade every review gate at once.
  review: geminiModels.flash,
  // Hosted speech-to-text: the recorded mix in, word-timed cues out.
  transcription: geminiTranscribeModels.file,
  // Checking a video's factual claims against Google Search: one grounded
  // call per claim, sources taken from the search the model ran.
  factCheck: geminiModels.flash,
} as const;

/** The role names, for a caller that says what it needs and lets the server
 * pick the id. The page and the turn worker ship separately from the site, so
 * an id baked into their bundles outlives a registry bump; a role name never
 * goes stale. */
export type GeminiModelRole = keyof typeof geminiModelRoles;
export const geminiModelRoleNames = Object.fromEntries(
  Object.keys(geminiModelRoles).map((role) => [role, role]),
) as { [K in GeminiModelRole]: K };

// The name the chat picker shows for each model it offers.
const geminiChatModelNames: Record<(typeof geminiModelRoles)["chat"], string> = {
  [geminiModels.flash]: "Gemini 3.8 Flash",
};

/** The Gemini models the chat picker offers, as role names with their display
 * names, strongest first. Pages carry the role, never the id. */
export const geminiChatPicks = (["chat"] as const).map((role) => ({
  role,
  label: geminiChatModelNames[geminiModelRoles[role]],
}));

/** Roles that left the registry, each mapped to the role that took over.
 * A page or worker bundle built before the retirement still sends the old
 * name. */
export const RETIRED_GEMINI_ROLES: Record<string, GeminiModelRole> = {
  chatPro: "chat",
  chatMax: "chat",
};

/** A role name becomes its registry id; anything else is an id already. */
export function resolveGeminiModel(value: string): string {
  const role = Object.hasOwn(RETIRED_GEMINI_ROLES, value) ? RETIRED_GEMINI_ROLES[value] : value;
  return Object.hasOwn(geminiModelRoles, role)
    ? geminiModelRoles[role as GeminiModelRole]
    : role;
}
