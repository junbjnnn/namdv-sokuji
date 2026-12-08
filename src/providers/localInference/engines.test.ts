import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockWorker, installMockWorker } from '../../lib/local-inference/engine/testing/mockWorker';
import { ModelManager } from '../../lib/local-inference/ModelManager';
import { AsrEngine } from '../../lib/local-inference/engine/AsrEngine';
import { StreamingAsrEngine } from '../../lib/local-inference/engine/StreamingAsrEngine';
import { TranslationEngine } from '../../lib/local-inference/engine/TranslationEngine';
import { TtsEngine } from '../../lib/local-inference/engine/TtsEngine';
import * as voiceStorage from '../../lib/local-inference/voiceStorage';
import { defaultEngines, createSharedTranslationPair, createSharedTtsPair, type AsrLike, type TranslationLike, type TtsLike } from './engines';

const vad = { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, maxSpeechDuration: 30 };

/** The init message the (only) worker was sent. */
const initMessage = (worker: MockWorker) => worker.postMessage.mock.calls.find((call) => (call[0] as { type?: string } | undefined)?.type === 'init')![0];

async function ready<T>(initP: Promise<T>, extra: Record<string, unknown> = {}): Promise<MockWorker> {
  await vi.waitFor(() => expect(MockWorker.instances.length).toBe(1));
  const worker = MockWorker.last();
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled());
  worker.emit({ type: 'ready', loadTimeMs: 1, ...extra });
  await initP;
  return worker;
}

function listen(asr: AsrLike) {
  const heard = { errors: [] as string[], fatal: [] as string[], partials: [] as string[], finals: [] as string[] };
  asr.onError = (e) => heard.errors.push(e);
  asr.onFatal = (e) => heard.fatal.push(e);
  asr.onPartialResult = (t) => heard.partials.push(t);
  asr.onResult = (r) => heard.finals.push(r.text);
  return heard;
}

describe('defaultEngines over the real engine classes', () => {
  let restore: () => void;
  const createObjectURL = URL.createObjectURL;

  beforeEach(() => {
    restore = installMockWorker();
    vi.spyOn(ModelManager.prototype, 'isModelReady').mockResolvedValue(true);
    vi.spyOn(ModelManager.prototype, 'getModelVariantInfo').mockResolvedValue({ dtype: 'q4' } as any);
    vi.spyOn(ModelManager.prototype, 'getModelBlobUrls').mockResolvedValue({ 'package-metadata.json': 'blob:meta', 'model.onnx': 'blob:m' });
    vi.spyOn(ModelManager.prototype, 'revokeBlobUrls').mockImplementation(() => {});
    vi.spyOn(voiceStorage, 'listVoices').mockResolvedValue([]);
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({}) }) as any));
    URL.createObjectURL = vi.fn(() => 'blob:x');
  });
  afterEach(() => { restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); URL.createObjectURL = createObjectURL; });

  it('ASR: an error message from the ready worker is recoverable; the worker dying is fatal, and not also an error', async () => {
    const asr = defaultEngines.asr({ modelId: 'sensevoice-int8', streaming: false });
    const heard = listen(asr);
    const worker = await ready(asr.init('sensevoice-int8', { vadConfig: vad, language: 'ja' }));
    worker.emit({ type: 'partial', text: 'こん' });
    worker.emit({ type: 'result', text: 'こんにちは', durationMs: 1, recognitionTimeMs: 1 });
    worker.emit({ type: 'error', error: 'decode failed' });
    worker.emitError('RuntimeError: unreachable');
    expect(heard).toEqual({ errors: ['decode failed'], fatal: ['RuntimeError: unreachable'], partials: ['こん'], finals: ['こんにちは'] });
    expect(initMessage(worker).vadConfig).toEqual(vad);
  });

  it('ASR: the streaming engine for a streaming model, its worker told the language, the VAD and to keep its own endpoint', async () => {
    const asr = defaultEngines.asr({ modelId: 'voxtral-mini-4b-webgpu', streaming: true });
    const heard = listen(asr);
    const worker = await ready(asr.init('voxtral-mini-4b-webgpu', { vadConfig: vad, language: 'en' }));
    expect(initMessage(worker)).toMatchObject({ language: 'en', vadConfig: vad, punctuationEndpoint: true });
    worker.emitError('device hung');
    expect(heard.fatal).toEqual(['device hung']);
    expect(heard.errors).toEqual([]);
    const samples = new Int16Array([1, 2]);
    asr.feedAudio(samples, 24000);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'audio', samples, sampleRate: 24000 }, [samples.buffer]);
  });

  it('ASR: an explicit punctuationEndpoint: false reaches the streaming worker as false (the adapter sealing its own stream)', async () => {
    const asr = defaultEngines.asr({ modelId: 'voxtral-mini-4b-webgpu', streaming: true });
    const worker = await ready(asr.init('voxtral-mini-4b-webgpu', { vadConfig: vad, language: 'en', punctuationEndpoint: false }));
    expect(initMessage(worker)).toMatchObject({ punctuationEndpoint: false });
  });

  it('ASR: AST asks the offline engine to translate into the target', async () => {
    const asr = defaultEngines.asr({ modelId: 'granite-speech', streaming: false });
    const worker = await ready(asr.init('granite-speech', { vadConfig: vad, language: 'ja', translateTo: 'en' }));
    expect(initMessage(worker)).toMatchObject({ task: 'translate', targetLanguage: 'en', language: 'ja' });
  });

  it('TTS: the ready worker dying is fatal', async () => {
    const tts = defaultEngines.tts();
    const fatal: string[] = [];
    tts.onFatal = (e) => fatal.push(e);
    const initP = tts.init('supertonic-3');
    await ready(initP, { numSpeakers: 1, sampleRate: 44100, voices: [{ sid: 0 }] });
    await expect(initP).resolves.toMatchObject({ sampleRate: 44100, voices: [{ sid: 0 }] });
    MockWorker.last().emitError('tts crashed');
    expect(fatal).toEqual(['tts crashed']);
  });

  it('translation is the engine class itself', () => {
    expect(defaultEngines.translation()).toBeInstanceOf(TranslationEngine);
  });

  describe("the engines' public onFatal hook", () => {
    type Engine = { onError: ((e: string) => void) | null; onFatal: ((e: string) => void) | null };
    const cases: Array<[string, () => Engine & { load: () => Promise<unknown> }]> = [
      ['AsrEngine', () => { const e = new AsrEngine(); return Object.assign(e, { load: () => e.init('sensevoice-int8', vad, 'ja') }); }],
      ['StreamingAsrEngine', () => { const e = new StreamingAsrEngine(); return Object.assign(e, { load: () => e.init('voxtral-mini-4b-webgpu') }); }],
      ['TtsEngine', () => { const e = new TtsEngine(); return Object.assign(e, { load: () => e.init('supertonic-3') }); }],
    ];

    for (const [name, make] of cases) {
      it(`${name}: a ready worker dying goes to onFatal alone; its error messages still go to onError`, async () => {
        const engine = make();
        const heard = { errors: [] as string[], fatal: [] as string[] };
        engine.onError = (e) => heard.errors.push(e);
        engine.onFatal = (e) => heard.fatal.push(e);
        const worker = await ready(engine.load(), { numSpeakers: 1, sampleRate: 24000 });
        worker.emit({ type: 'error', error: 'one chunk failed' });
        worker.emitError('RuntimeError: unreachable');
        expect(heard).toEqual({ errors: ['one chunk failed'], fatal: ['RuntimeError: unreachable'] });
      });

      it(`${name}: without onFatal, a dying worker still reaches onError, as today`, async () => {
        const engine = make();
        const errors: string[] = [];
        engine.onError = (e) => errors.push(e);
        const worker = await ready(engine.load(), { numSpeakers: 1, sampleRate: 24000 });
        worker.emitError('RuntimeError: unreachable');
        expect(errors).toEqual(['RuntimeError: unreachable']);
      });
    }

    it('TtsEngine: a death reported to onFatal still rejects the generation in flight', async () => {
      const engine = new TtsEngine();
      engine.onFatal = () => {};
      const worker = await ready(engine.init('supertonic-3'), { numSpeakers: 1, sampleRate: 24000 });
      const generating = engine.generate('hello');
      worker.emitError('tts crashed');
      await expect(generating).rejects.toThrow('tts crashed');
    });
  });

  it('ASR: a Smart Turn port reaches the vad-web worker in its init message, transferred', async () => {
    const asr = defaultEngines.asr({ modelId: 'granite-speech', streaming: false });
    const { port1, port2 } = new MessageChannel();
    const worker = await ready(asr.init('granite-speech', { vadConfig: vad, language: 'ja', turnPort: port1 }));
    const call = worker.postMessage.mock.calls.find((c) => (c[0] as { type?: string }).type === 'init')!;
    expect((call[0] as { turnPort?: MessagePort }).turnPort).toBe(port1);
    expect(call[1]).toEqual([port1]);
    port1.close();
    port2.close();
  });
});

describe('shared engine pairs for Both mode', () => {
  it('createSharedTranslationPair initializes once, passes per-leg direction, serializes translate(), fans out onError, and ref-counts dispose()', async () => {
    let initCalls = 0;
    let disposeCalls = 0;
    const activeDirections: Array<{ source: string; target: string } | undefined> = [];
    const resolvers: Array<(v: any) => void> = [];

    const base: TranslationLike = {
      onError: null,
      init: vi.fn(async () => { initCalls += 1; return { loadTimeMs: 5, device: 'webgpu' }; }),
      translate: vi.fn((text: string, _sys: string, _wrap: boolean, dir?: { source: string; target: string }) => {
        activeDirections.push(dir);
        return new Promise<{ sourceText: string; translatedText: string; inferenceTimeMs: number }>((resolve) => {
          resolvers.push((translatedText: string) => resolve({ sourceText: text, translatedText, inferenceTimeMs: 1 }));
        });
      }),
      dispose: vi.fn(() => { disposeCalls += 1; }),
    };

    const [speaker, participant] = createSharedTranslationPair(base);
    await Promise.all([
      speaker.init('vi', 'ja', 'hy-mt15-1.8b-translation'),
      participant.init('ja', 'vi', 'hy-mt15-1.8b-translation'),
    ]);
    expect(initCalls).toBe(1);

    const p1 = speaker.translate('Xin chào', 'sys1', true);
    const p2 = participant.translate('こんにちは', 'sys2', true);
    // Serialized: second translate has not started yet while first is in flight.
    await vi.waitFor(() => expect(resolvers.length).toBe(1));
    expect(activeDirections).toEqual([{ source: 'vi', target: 'ja' }]);

    resolvers[0]('こんにちは');
    await expect(p1).resolves.toMatchObject({ translatedText: 'こんにちは' });
    await vi.waitFor(() => expect(resolvers.length).toBe(2));
    expect(activeDirections).toEqual([{ source: 'vi', target: 'ja' }, { source: 'ja', target: 'vi' }]);
    resolvers[1]('Xin chào');
    await expect(p2).resolves.toMatchObject({ translatedText: 'Xin chào' });

    const errors: string[] = [];
    speaker.onError = (e) => errors.push(`s:${e}`);
    participant.onError = (e) => errors.push(`p:${e}`);
    base.onError?.('gpu lost');
    expect(errors).toEqual(['s:gpu lost', 'p:gpu lost']);

    speaker.dispose();
    expect(disposeCalls).toBe(0);
    participant.dispose();
    expect(disposeCalls).toBe(1);
  });

  it('createSharedTtsPair initializes once, serializes generate(), and ref-counts dispose()', async () => {
    let initCalls = 0;
    let disposeCalls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const base: TtsLike = {
      onFatal: null,
      init: vi.fn(async () => { initCalls += 1; return { sampleRate: 24000, voices: [{ sid: 0 }] }; }),
      generate: vi.fn(() => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<{ samples: Float32Array; sampleRate: number; generationTimeMs: number }>((resolve) => {
          resolvers.push(() => {
            inFlight -= 1;
            resolve({ samples: new Float32Array([0.1]), sampleRate: 24000, generationTimeMs: 1 });
          });
        });
      }),
      generateStream: vi.fn(async () => ({ generationTimeMs: 1 })),
      dispose: vi.fn(() => { disposeCalls += 1; }),
    };

    const [speaker, participant] = createSharedTtsPair(base);
    await Promise.all([speaker.init('supertonic-3'), participant.init('supertonic-3')]);
    expect(initCalls).toBe(1);

    const g1 = speaker.generate('hi', 0, 1.0, 'ja');
    const g2 = participant.generate('xin chao', 1, 1.0, 'vi');
    await vi.waitFor(() => expect(resolvers.length).toBe(1));
    resolvers[0]();
    await g1;
    await vi.waitFor(() => expect(resolvers.length).toBe(2));
    resolvers[1]();
    await g2;
    expect(maxInFlight).toBe(1);

    speaker.dispose();
    expect(disposeCalls).toBe(0);
    participant.dispose();
    expect(disposeCalls).toBe(1);
  });
});
