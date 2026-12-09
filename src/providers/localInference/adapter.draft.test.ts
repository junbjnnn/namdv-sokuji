// The quick draft (the LLM API, drafts on): Chrome's on-device translation opens each translation segment at once,
// outside the serial queue, and the LLM API's answer replaces its text; a slow or failed LLM API leaves the draft.
import { describe, expect, it } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { SessionContext } from '../../lib/contract/adapter';
import { checkConformance, recordConformance, type ConformanceLog } from '../../lib/contract/conformance';
import type { AdapterEvent } from '../../lib/contract/events';
import type { DraftTranslator } from '../../lib/llm-translation/chromeTranslator';
import { createLocalInferenceAdapter } from './adapter';
import { createFakeEngines } from './fakeEngines';
import type { LocalInferenceConfig } from './config';

const context: SessionContext = { direction: { source: 'ja', target: 'vi' }, speech: false, turns: 'auto' };
const llm = { baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'k' };
const config = (draft: boolean): LocalInferenceConfig => ({
  asr: { modelId: 'asr-model', streaming: true },
  vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, maxSpeechDuration: 30, preSpeechPadDuration: 0.8 },
  translation: { kind: 'engine', modelId: 'llm-api-translator', instructions: 'Translate.', wrapTranscript: false, llm, ...(draft ? { draft: true } : {}) },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A draft translator whose pack is there (or not), answering `draft:<text>`. */
function fakeDraft(available: boolean): DraftTranslator & { disposed: number } {
  return {
    disposed: 0,
    prepare: async () => available,
    translate: async (text) => (available ? `draft:${text}` : null),
    dispose() { this.disposed++; },
  };
}

async function open(draftOn: boolean, available = true) {
  const fakes = createFakeEngines();
  const draft = fakeDraft(available);
  const recorder = recordConformance();
  const starting = createLocalInferenceAdapter({ ...fakes.engines, draft: () => draft }).start(
    { context, config: config(draftOn), credentials: {}, clock: createVirtualClock(), signal: new AbortController().signal },
    recorder.events,
  );
  fakes.asr.ready();
  fakes.translation.ready();
  const session = await starting;
  return { ...fakes, ...recorder, draft, session };
}

const events = (log: ConformanceLog) => log.filter((e): e is AdapterEvent => e.kind !== 'marker');
const translations = (log: ConformanceLog) => {
  const refs = new Map<number, string[]>();
  for (const e of events(log)) {
    if (e.kind === 'segmentOpened' && e.payload.side === 'translation') refs.set(e.payload.ref, []);
    if (e.kind === 'segmentText' && refs.has(e.payload.ref)) refs.get(e.payload.ref)!.push(e.payload.text);
  }
  return [...refs.values()];
};
const degraded = (log: ConformanceLog) => events(log).filter((e) => e.kind === 'degraded').map((e) => (e.payload as { code: string }).code);

describe('the quick draft before the LLM API translation', () => {
  it('shows the draft at once, and the LLM API answer replaces it in the same segment', async () => {
    const t = await open(true);
    expect(t.translation.inits[0].llm?.fallback).toBe('none');
    t.asr.final('会議を始めます');
    await settle();
    expect(translations(t.log)).toEqual([['draft:会議を始めます']]);
    t.translation.answer('Bắt đầu cuộc họp.');
    await settle();
    expect(translations(t.log)).toEqual([['draft:会議を始めます', 'Bắt đầu cuộc họp.']]);
    expect(checkConformance(t.log, context)).toEqual([]);
  });

  it('drafts the next sentence while the LLM API is still on the previous one', async () => {
    const t = await open(true);
    t.asr.final('一つ目');
    t.asr.final('二つ目');
    await settle();
    expect(translations(t.log)).toEqual([['draft:一つ目'], ['draft:二つ目']]);
    t.translation.answer('Một.');
    await settle();
    t.translation.answer('Hai.');
    await settle();
    expect(translations(t.log)).toEqual([['draft:一つ目', 'Một.'], ['draft:二つ目', 'Hai.']]);
  });

  it('keeps the draft when the LLM API fails or is too slow, said as a fallback', async () => {
    const t = await open(true);
    t.asr.final('結合テスト');
    await settle();
    t.translation.reject(new Error('[llm:timeout] The LLM API did not answer within 10000 ms.'));
    await settle();
    expect(translations(t.log)).toEqual([['draft:結合テスト']]);
    expect(degraded(t.log)).toEqual(['translation_fallback']);
    expect(checkConformance(t.log, context)).toEqual([]);
  });

  it('without a downloaded pack there is no draft, and the worker falls back to Bing as before', async () => {
    const t = await open(true, false);
    expect(t.translation.inits[0].llm?.fallback).toBe('bing');
    t.asr.final('会議');
    await settle();
    expect(translations(t.log)).toEqual([]);
    t.translation.answer('Cuộc họp.');
    await settle();
    expect(translations(t.log)).toEqual([['Cuộc họp.']]);
  });

  it('makes no draft when the setting is off', async () => {
    const t = await open(false);
    expect(t.translation.inits[0].llm?.fallback).toBe('bing');
    t.asr.final('会議');
    await settle();
    expect(translations(t.log)).toEqual([]);
  });

  it('frees the draft translator when the session stops', async () => {
    const t = await open(true);
    await t.session.stop();
    expect(t.draft.disposed).toBeGreaterThan(0);
  });

  it('routes an utterance already detected in the target language through LLM cleanup without a vi→vi quick draft', async () => {
    const t = await open(true);
    t.asr.onResult?.({ text: 'Anh em kiểm tra gê van ni giúp nhé.', durationMs: 1200, recognitionTimeMs: 100, detectedLanguage: 'vi' });
    await settle();
    // Skips Chrome Translator (vi→vi draft), but still sends to the LLM for ASR/glossary cleanup.
    expect(translations(t.log)).toEqual([]);
    expect(t.translation.calls).toHaveLength(1);
    t.translation.answer('Anh em kiểm tra Gevanni giúp nhé.');
    await settle();
    expect(translations(t.log)).toEqual([['Anh em kiểm tra Gevanni giúp nhé.']]);
    expect(checkConformance(t.log, context)).toEqual([]);
  });

  it('tags translationSource as draft -> llm on success, and bing on LLM fallback', async () => {
    const t = await open(true);
    t.asr.final('結合テスト');
    await settle();
    const trEvents = () => t.log.filter((e) => e.kind === 'segmentText' && e.payload.translationSource !== undefined)
      .map((e) => (e.kind === 'segmentText' ? { text: e.payload.text, src: e.payload.translationSource } : null));
    expect(trEvents()).toEqual([{ text: 'draft:結合テスト', src: 'draft' }]);

    t.translation.answer('Kiểm thử tích hợp.');
    await settle();
    expect(trEvents()).toEqual([
      { text: 'draft:結合テスト', src: 'draft' },
      { text: 'Kiểm thử tích hợp.', src: 'llm' },
    ]);

    t.asr.final('会議');
    await settle();
    t.translation.answer('Cuộc họp.', { fallback: { reason: 'timeout' } });
    await settle();
    expect(trEvents().slice(-2)).toEqual([
      { text: 'draft:会議', src: 'draft' },
      { text: 'Cuộc họp.', src: 'bing' },
    ]);
  });

  it('runs background Pass 2 sliding-window refinement and retroactively updates earlier rows with llm-refined', async () => {
    const t = await open(false);
    t.translation.onRefine = async (turns) => [
      { id: turns[0].id, text: 'Về bản release tuần sau (đã tạm hoãn).' },
    ];

    t.asr.final('来週のリリースについてですが');
    await settle();
    t.translation.answer('Về bản release tuần sau.');
    await settle();
    expect(t.translation.refineCalls).toHaveLength(0); // 1 turn is not enough

    t.asr.final('一旦延期することになりました');
    await settle();
    t.translation.answer('Chúng ta sẽ tạm hoãn lại.');
    await settle();

    // After 2 finalized turns, Pass 2 fires automatically in the background and updates turn 1's segment in place.
    expect(t.translation.refineCalls).toHaveLength(1);
    const refined = t.log.filter((e) => e.kind === 'segmentText' && e.payload.translationSource === 'llm-refined');
    expect(refined).toHaveLength(1);
    expect(refined[0].kind === 'segmentText' && refined[0].payload.text).toBe('Về bản release tuần sau (đã tạm hoãn).');
    expect(checkConformance(t.log, context)).toEqual([]);
  });
});
