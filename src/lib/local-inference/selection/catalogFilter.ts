// src/lib/local-inference/selection/catalogFilter.ts
//
// Curated local-model catalog filter for the model pickers (Settings → Models
// and the engine quick-picker): keeps only models <= 1.5 GB that serve the
// en / vi / ja use case, dropping oversized models (> 1.5 GB) and unrelated
// language models while preserving cloud options and already-downloaded models
// (handled by callers so users can still delete previously downloaded entries).

import { getModelSizeMb, type ModelManifestEntry } from '../modelManifest';

/** Maximum local model size (in MiB) shown in model pickers (1.6 GiB — fits Cohere Transcribe 2 q4f16 at 1,546 MiB). */
export const MAX_PICKER_MODEL_MB = 1_600;

/** Target languages for the curated catalog (`jap` is Opus-MT's alias for `ja`). */
const USECASE_LANGS = new Set(['en', 'vi', 'ja', 'jap']);

/**
 * Models that list `en` only as a secondary/code-switch language beside an
 * unrelated primary language (Cantonese, Farsi, European-only sets, Chinese-only).
 */
const EXCLUDED_MODEL_IDS = new Set([
  'wenetspeech-yue-int8',
  'nemo-canary-int8',
  'nemo-fastconf-multi-int8',
  'nemo-parakeet-tdt-int8',
  'piper-fa-en-rezahedayatfar-ibrahimwalk-medium',
  'matcha-fa-en-khadijah',
  'punct-zh-fireredpunc',
]);

/** Model families excluded from the curated picker (Moonshine Base & Whisper). */
const EXCLUDED_MODEL_PREFIXES = ['moonshine-base-', 'whisper-'] as const;

/** Whether a manifest entry belongs in the curated `<= 1.5 GB`, `en / vi / ja` picker catalog. */
export function isModelInPickerCatalog(entry: ModelManifestEntry, deviceFeatures: string[] = []): boolean {
  if (entry.isCloudModel) return true;
  if (EXCLUDED_MODEL_IDS.has(entry.id)) return false;
  if (EXCLUDED_MODEL_PREFIXES.some((prefix) => entry.id.startsWith(prefix))) return false;

  const sizeMb = getModelSizeMb(entry, deviceFeatures);
  if (sizeMb > MAX_PICKER_MODEL_MB) return false;

  if (entry.type === 'turn') return true;
  if (entry.type === 'punctuation') {
    return Boolean(entry.multilingual) || entry.languages.some((l) => USECASE_LANGS.has(l));
  }
  if (entry.type === 'translation') {
    if (entry.multilingual) return true;
    return Boolean(entry.sourceLang && entry.targetLang && USECASE_LANGS.has(entry.sourceLang) && USECASE_LANGS.has(entry.targetLang));
  }
  // ASR, streaming ASR, and TTS
  return Boolean(entry.multilingual) || entry.languages.some((l) => USECASE_LANGS.has(l));
}
