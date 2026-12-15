// src/lib/local-inference/selection/catalogFilter.ts
//
// Curated local-model catalog filter for the model pickers (Settings → Models
// and the engine quick-picker): keeps only a minimal, focused set of models
// for ASR, translation, and TTS while preserving cloud options and
// already-downloaded models (handled by callers so users can still delete
// previously downloaded entries).

import type { ModelManifestEntry } from '../modelManifest';

/** Curated local ASR models shown in model pickers. */
export const ALLOWED_ASR_MODEL_IDS = new Set([
  'cohere-transcribe-2-nano-webgpu',
  'cohere-transcribe-2-webgpu',
]);

/** Curated local translation models shown in model pickers (excludes Opus-MT, Qwen 2.5 0.5B, Qwen 3 0.6B, Qwen 3.5 2B). */
export const ALLOWED_TRANSLATION_MODEL_IDS = new Set([
  'hy-mt15-1.8b-translation',
  'qwen3.5-0.8b-translation',
]);

/** Curated local TTS models shown in model pickers. */
export const ALLOWED_TTS_MODEL_IDS = new Set([
  'supertonic-3',
  'piper-vi-vivos-x_low',
  'mimic3-vi-vais1000-low',
]);

/** Target languages for helper punctuation models. */
const USECASE_LANGS = new Set(['en', 'vi', 'ja']);

/** Whether a manifest entry belongs in the simplified curated picker catalog. */
export function isModelInPickerCatalog(entry: ModelManifestEntry, _deviceFeatures: string[] = []): boolean {
  if (entry.isCloudModel) return true;

  switch (entry.type) {
    case 'asr':
    case 'asr-stream':
      return ALLOWED_ASR_MODEL_IDS.has(entry.id);
    case 'translation':
      return ALLOWED_TRANSLATION_MODEL_IDS.has(entry.id);
    case 'tts':
      return ALLOWED_TTS_MODEL_IDS.has(entry.id);
    case 'turn':
      return true;
    case 'punctuation':
      return entry.id !== 'punct-zh-fireredpunc'
        && (Boolean(entry.multilingual) || entry.languages.some((l) => USECASE_LANGS.has(l)));
    default:
      return false;
  }
}
