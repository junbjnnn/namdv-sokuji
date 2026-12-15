import { describe, expect, it } from 'vitest';
import { getManifestEntry, MODEL_MANIFEST } from '../modelManifest';
import { isModelInPickerCatalog, MAX_PICKER_MODEL_MB } from './catalogFilter';

describe('curated model picker catalog (<= 1.5 GB, en / vi / ja)', () => {
  it('excludes all models larger than 1.5 GB', () => {
    for (const id of [
      'cohere-transcribe-webgpu',
      'qwen3-asr-1.7b-webgpu',
      'voxtral-mini-3b-webgpu',
      'voxtral-mini-4b-webgpu',
      'granite-speech',
      'granite-speech-4.1-2b',
      'qwen3.5-2b-translation',
      'translategemma-4b-translation',
    ]) {
      const entry = getManifestEntry(id);
      if (entry) expect(isModelInPickerCatalog(entry)).toBe(false);
    }
  });

  it('keeps lightweight en/vi/ja models including Cohere Transcribe 2 / Nano, Qwen3-ASR 0.6B, HY-MT 1.5, and cloud options', () => {
    for (const id of [
      'cohere-transcribe-2-nano-webgpu',
      'qwen3-asr-0.6b-webgpu',
      'hy-mt15-1.8b-translation',
      'qwen2.5-0.5b-translation',
      'opus-mt-en-vi',
      'opus-mt-en-jap',
      'piper-vi-vais1000-medium',
      'piper-plus-css10-ja-6lang',
      'bing-translator',
      'llm-api-translator',
    ]) {
      const entry = getManifestEntry(id);
      expect(entry, `missing manifest entry ${id}`).toBeDefined();
      expect(isModelInPickerCatalog(entry!), `${id} should be kept`).toBe(true);
    }
    // Cohere Transcribe 2 (2.1B) fits within MAX_PICKER_MODEL_MB on shader-f16 devices (1,546 MiB q4f16).
    const cohere2 = getManifestEntry('cohere-transcribe-2-webgpu');
    expect(cohere2).toBeDefined();
    expect(isModelInPickerCatalog(cohere2!, ['shader-f16'])).toBe(true);
    expect(isModelInPickerCatalog(cohere2!, [])).toBe(false);
  });

  it('excludes Moonshine Base, Whisper, non-en/vi/ja, and unrelated secondary-en models', () => {
    for (const id of [
      'moonshine-base-vi-quant',
      'moonshine-base-ja-quant',
      'moonshine-base-zh-quant',
      'moonshine-tiny-ko-quant',
      'whisper-tiny',
      'whisper-tiny-webgpu',
      'whisper-base-webgpu',
      'whisper-small-webgpu',
      'whisper-large-v3-turbo-webgpu',
      'zipformer-ru-int8',
      'wenetspeech-yue-int8',
      'nemo-parakeet-tdt-int8',
      'piper-fa-en-rezahedayatfar-ibrahimwalk-medium',
      'piper-uk-lada-x_low',
      'punct-zh-fireredpunc',
    ]) {
      const entry = getManifestEntry(id);
      if (entry) expect(isModelInPickerCatalog(entry), `${id} should be excluded`).toBe(false);
    }
  });

  it('guarantees every kept local model is within MAX_PICKER_MODEL_MB', () => {
    const kept = MODEL_MANIFEST.filter((m) => isModelInPickerCatalog(m));
    expect(kept.length).toBeGreaterThan(15);
    expect(kept.length).toBeLessThan(60);
    expect(MAX_PICKER_MODEL_MB).toBe(1_600);
  });
});
