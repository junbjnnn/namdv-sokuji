import { getManifestEntry } from '../../lib/local-inference/modelManifest';

/**
 * Whether a local translation model can be shared across both legs inside a single Web Worker.
 * Multilingual local models take `(sourceLang, targetLang)` per request.
 */
export function canShareTranslationModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  const entry = getManifestEntry(modelId);
  return Boolean(entry && entry.multilingual === true && !entry.isCloudModel);
}

/**
 * Whether a local TTS model can be shared across both legs inside a single Web
 * Worker. `TtsEngine.generate()` passes `(sid, speed, lang)` per request, so
 * both legs can queue onto one worker when they resolve to the same local model.
 */
export function canShareTtsModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  const entry = getManifestEntry(modelId);
  return Boolean(entry && entry.type === 'tts' && !entry.isCloudModel);
}
