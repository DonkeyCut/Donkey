"use client";

/**
 * Which files the preview decodes in software, and until when.
 *
 * A machine's hardware decoder can refuse a stream its software decoder
 * plays, and it can lose one for a moment: a laptop waking, a GPU process
 * starting over. Every walk opens its own decoder, so the choice is made per
 * walk. The first loss is tried again on hardware. A second one close behind
 * moves the file to software for a spell, and the first walk after the spell
 * tries hardware again. A file hardware loses once more goes straight back,
 * for twice as long, so a stream it never plays is hardly ever asked about.
 *
 * Kept per file, since forty segments of one recording meet one decoder: the
 * clip after the cut starts on what the clip before it learned.
 */

/** Two losses this close together are one trouble. */
export const LOSS_WINDOW_MS = 10_000;
/** The first spell in software, and the longest one. */
export const SOFTWARE_SPELL_MS = 30_000;
export const SOFTWARE_SPELL_MAX_MS = 600_000;

interface Loss {
  /** When hardware last lost the file. */
  at: number;
  /** When the spell in software ends; 0 while the file reads in hardware. */
  until: number;
  /** How long the next spell lasts. */
  spell: number;
}

/** One small entry per file hardware has lost this session. */
const losses = new Map<string, Loss>();

export function readsInSoftware(file: string, now = performance.now()): boolean {
  const loss = losses.get(file);
  return loss !== undefined && now < loss.until;
}

/** A hardware decoder died under a walk over `file`. */
export function hardwareLost(file: string, now = performance.now()): void {
  const loss = losses.get(file);
  if (!loss) {
    losses.set(file, { at: now, until: 0, spell: SOFTWARE_SPELL_MS });
    return;
  }
  // Walks that were already open when the spell began die inside it, and say
  // nothing new.
  if (now < loss.until) return;

  const again = loss.until > 0 || now - loss.at < LOSS_WINDOW_MS;
  loss.at = now;
  if (!again) return;

  loss.until = now + loss.spell;
  loss.spell = Math.min(loss.spell * 2, SOFTWARE_SPELL_MAX_MS);
}

/** A hardware walk over `file` landed a frame. After a spell, that is the
 * trouble over. */
export function hardwareLanded(file: string, now = performance.now()): void {
  const loss = losses.get(file);
  if (!loss || loss.until === 0 || now < loss.until) return;

  loss.until = 0;
  loss.spell = SOFTWARE_SPELL_MS;
}
