import { describe, expect, it } from 'vitest';
import { getManifestEntry, MODEL_MANIFEST } from '../modelManifest';
import { isModelInPickerCatalog } from './catalogFilter';

describe('simplified curated model picker catalog', () => {
  it('keeps only Cohere Transcribe 2 Nano and Cohere Transcribe 2 for ASR', () => {
    const keptAsr = MODEL_MANIFEST
      .filter((m) => (m.type === 'asr' || m.type === 'asr-stream') && isModelInPickerCatalog(m))
      .map((m) => m.id)
      .sort();
    expect(keptAsr).toEqual([
      'cohere-transcribe-2-nano-webgpu',
      'cohere-transcribe-2-webgpu',
    ]);
  });

  it('excludes Opus-MT, Qwen 2.5 0.5B, Qwen 3 0.6B, and Qwen 3.5 2B from translation while keeping HY-MT 1.5, Qwen 3.5 0.8B, and cloud options', () => {
    for (const removed of [
      'opus-mt-ja-en',
      'opus-mt-en-jap',
      'opus-mt-en-vi',
      'opus-mt-jap-en',
      'opus-mt-vi-en',
      'qwen2.5-0.5b-translation',
      'qwen3-0.6b-translation',
      'qwen3.5-2b-translation',
      'translategemma-4b-translation',
    ]) {
      const entry = getManifestEntry(removed);
      if (entry) expect(isModelInPickerCatalog(entry), `${removed} should be excluded`).toBe(false);
    }

    const keptTranslation = MODEL_MANIFEST
      .filter((m) => m.type === 'translation' && isModelInPickerCatalog(m))
      .map((m) => m.id)
      .sort();
    expect(keptTranslation).toEqual([
      'bing-translator',
      'hy-mt15-1.8b-translation',
      'llm-api-translator',
      'qwen3.5-0.8b-translation',
    ]);
  });

  it('keeps only Supertonic 3, Piper Vivos X low, and Mimic3 Vietnamese female for local TTS (plus cloud Edge TTS)', () => {
    const keptLocalTts = MODEL_MANIFEST
      .filter((m) => m.type === 'tts' && !m.isCloudModel && isModelInPickerCatalog(m))
      .map((m) => m.id)
      .sort();
    expect(keptLocalTts).toEqual([
      'mimic3-vi-vais1000-low',
      'piper-vi-vivos-x_low',
      'supertonic-3',
    ]);
  });
});
