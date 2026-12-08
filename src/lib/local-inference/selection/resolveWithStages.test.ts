import { describe, expect, it } from 'vitest';
import { resolveWasmDirection } from './resolveWithStages';
import { wasmCandidates } from './candidates.wasm';
import { LLM_TRANSLATOR_MODEL_ID } from '../../llm-translation/connection';

const ctx = { modelStatuses: {}, webgpuAvailable: false, deviceFeatures: [] as string[] };

describe("the user's LLM API in a direction's resolution", () => {
  it('translates every pair when the stored line-up gives it translation', () => {
    for (const [src, tgt] of [['ja', 'vi'], ['vi', 'ja'], ['km', 'en']]) {
      const out = resolveWasmDirection(src, tgt, {}, ctx, { translation: 'llm', speech: 'local' });
      expect(out.translation?.modelId).toBe(LLM_TRANSLATOR_MODEL_ID);
    }
  });

  it('is never a candidate: not with Bing in the pool, not as an automatic pick, not in a slot', () => {
    const source = wasmCandidates(ctx);
    expect(source.pool('translation', 'ja', 'vi').map((c) => c.id)).not.toContain(LLM_TRANSLATOR_MODEL_ID);
    expect(source.has('translation', LLM_TRANSLATOR_MODEL_ID)).toBe(false);
    const auto = resolveWasmDirection('ja', 'vi', {}, ctx, null);
    expect(auto.translation?.modelId).not.toBe(LLM_TRANSLATOR_MODEL_ID);
    const bing = resolveWasmDirection('ja', 'vi', {}, ctx, { translation: 'bing', speech: 'local' });
    expect(bing.translation?.modelId).toBe('bing-translator');
  });
});
