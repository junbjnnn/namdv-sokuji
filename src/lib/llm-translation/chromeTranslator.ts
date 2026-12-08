// src/lib/llm-translation/chromeTranslator.ts
//
// Chrome's built-in Translator API (on-device, Chrome 138+): the quick draft
// shown while the user's LLM API translates, then replaced by its answer.
// Window-only (not in workers), so it runs beside the local adapter on the page.
// A language pack the browser has not downloaded needs a user gesture to fetch
// (`prepareChromeTranslator`, from the settings card); a session only uses a
// pair that is already `available`, and goes without a draft otherwise.

export type ChromeTranslatorAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';

interface TranslatorInstance {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}
interface TranslatorStatic {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(o: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
    signal?: AbortSignal;
  }): Promise<TranslatorInstance>;
}

function api(): TranslatorStatic | null {
  const t = (globalThis as { Translator?: TranslatorStatic }).Translator;
  return t && typeof t.availability === 'function' && typeof t.create === 'function' ? t : null;
}

/** Whether this browser has the API at all (Chrome desktop 138+; not Electron). */
export function chromeTranslatorSupported(): boolean {
  return api() !== null;
}

/** Whether a pair can be translated on this device now, after a download, or not at all. */
export async function chromeTranslatorAvailability(source: string, target: string): Promise<ChromeTranslatorAvailability> {
  const t = api();
  if (!t) return 'unsupported';
  try {
    const a = await t.availability({ sourceLanguage: source, targetLanguage: target });
    return a === 'available' || a === 'downloadable' || a === 'downloading' ? a : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Downloads a pair's language pack (when it is not there yet) and checks it translates. Call it from a click: the
 * browser refuses a download without a user gesture. `onProgress` gets 0…1.
 */
export async function prepareChromeTranslator(source: string, target: string, onProgress?: (loaded: number) => void): Promise<boolean> {
  const t = api();
  if (!t) return false;
  try {
    const translator = await t.create({
      sourceLanguage: source,
      targetLanguage: target,
      monitor: (m) => m.addEventListener('downloadprogress', (e) => onProgress?.((e as unknown as { loaded: number }).loaded)),
    });
    translator.destroy?.();
    return true;
  } catch {
    return false;
  }
}

/** The draft translator a session holds: one Translator per direction, made once the pair is available. */
export interface DraftTranslator {
  /** Whether drafts can be made for this direction now (the pack is downloaded); makes its Translator. */
  prepare(source: string, target: string): Promise<boolean>;
  /** The draft, or null when the direction was not prepared or the browser failed. */
  translate(text: string, source: string, target: string): Promise<string | null>;
  dispose(): void;
}

export function createDraftTranslator(): DraftTranslator {
  const ready = new Map<string, TranslatorInstance>();
  const key = (s: string, t: string) => `${s}>${t}`;
  let disposed = false;
  return {
    async prepare(source, target) {
      const t = api();
      if (!t || disposed) return false;
      if (ready.has(key(source, target))) return true;
      if (await chromeTranslatorAvailability(source, target) !== 'available') return false;
      try {
        const translator = await t.create({ sourceLanguage: source, targetLanguage: target });
        if (disposed) { translator.destroy?.(); return false; }
        ready.set(key(source, target), translator);
        return true;
      } catch {
        return false;
      }
    },
    async translate(text, source, target) {
      const translator = ready.get(key(source, target));
      if (!translator || disposed) return null;
      try {
        const out = (await translator.translate(text)).trim();
        return out || null;
      } catch {
        return null;
      }
    },
    dispose() {
      disposed = true;
      for (const t of ready.values()) t.destroy?.();
      ready.clear();
    },
  };
}
