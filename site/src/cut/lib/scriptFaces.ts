import { holdFontLoads } from "@donkeycut/effects-kit";

/**
 * The CJK families' faces, declared on first use.
 *
 * Each script family comes as hundreds of subset faces, so the page declares
 * them only once a title needs the family: `fontStack` asks here, the page's
 * loader (googleFonts.ts) fetches the family's ranges and declares its faces,
 * and font loads wait on that so a paint never measures the fallback. A
 * headless render installs whole faces at startup and never sets a loader.
 */

type Loader = (family: string) => Promise<void>;

let loader: Loader | null = null;
const started = new Set<string>();
const pending = new Set<string>();
const declaredListeners = new Set<() => void>();

/** Set how the page declares a script family's faces. */
export function setScriptFaceLoader(load: Loader): void {
  loader = load;
}

/** Declare `family`'s faces if no one has yet. */
export function needScriptFamily(family: string): void {
  if (!loader || started.has(family)) {
    return;
  }
  started.add(family);
  pending.add(family);

  // Loads wait for the declaration; a failed fetch leaves the fallback face.
  const done = loader(family)
    .catch(() => {})
    .finally(() => {
      pending.delete(family);
      for (const cb of declaredListeners) {
        cb();
      }
    });
  holdFontLoads(done);
}

/** Whether a family's faces are still being declared. */
export const scriptFacesPending = (): boolean => pending.size > 0;

/** Call `cb` each time a family's faces are declared. */
export function onScriptFacesDeclared(cb: () => void): () => void {
  declaredListeners.add(cb);
  return () => declaredListeners.delete(cb);
}
