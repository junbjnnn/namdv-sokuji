import { AsrEngine, type AsrResult } from '../../lib/local-inference/engine/AsrEngine';
import { StreamingAsrEngine } from '../../lib/local-inference/engine/StreamingAsrEngine';
import { TranslationEngine, type TranslationResult } from '../../lib/local-inference/engine/TranslationEngine';
import { TtsEngine, type AudioChunkCallback, type TtsResult } from '../../lib/local-inference/engine/TtsEngine';
import { turnRuntime, type TurnConnection } from '../../lib/turn/TurnRuntime';
import type { VadWebConfig } from '../../lib/local-inference/types';
import type { LocalInferenceConfig } from './config';
import type { LlmWorkerOptions } from '../../lib/llm-translation/connection';
import type { RefineEdit, RefineTurnInput } from '../../lib/llm-translation/refine';
import { createDraftTranslator, type DraftTranslator } from '../../lib/llm-translation/chromeTranslator';

/**
 * The narrow shapes the LocalInference adapter drives, declared from today's
 * engine classes (`src/lib/local-inference/engine/`), whose only changes are
 * ruling 6's: a `disposed` check in `init()` and a public `onFatal` hook.
 * `defaultEngines` puts the real classes behind them; tests pass fakes.
 */

export interface AsrInit {
  vadConfig: VadWebConfig;
  /** The source language hint. */
  language: string;
  /** AST: the model itself translates into this language (Granite Speech). */
  translateTo?: string;
  /** The voxtral worker's own sentence endpoint (default on): off only while the adapter's stream shape seals — exactly one layer may cut. */
  punctuationEndpoint?: boolean;
  /** Smart Turn's port: the vad-web worker asks it whether a pause ends the turn. */
  turnPort?: MessagePort;
  /** Optional 2+ candidate languages for constrained bilingual auto-detect (Qwen3-ASR). */
  candidateLanguages?: string[];
}

/** An utterance the ASR finished: the engine's own shape. */
export type { AsrResult };

/** `AsrEngine` or `StreamingAsrEngine` behind one shape. */
export interface AsrLike {
  init(modelId: string, options: AsrInit): Promise<void>;
  feedAudio(samples: Int16Array, sampleRate: number): void;
  flush(): void;
  dispose(): void;
  /** The cumulative hypothesis for the utterance so far, never a delta. */
  onPartialResult: ((text: string) => void) | null;
  /** `startSample`: where the utterance began in the audio fed since `init`, at 16 kHz, when the recognizer says. */
  onResult: ((result: AsrResult) => void) | null;
  onSpeechStart: (() => void) | null;
  /** An error message from the ready worker: one utterance failed, the engine goes on. */
  onError: ((error: string) => void) | null;
  /** The ready worker died: nothing more will be transcribed. */
  onFatal: ((error: string) => void) | null;
}

/** `TranslationEngine`, as it is: its `onError` carries only fatal failures. */
export interface TranslationLike {
  init(sourceLang: string, targetLang: string, modelId?: string, llm?: LlmWorkerOptions): Promise<unknown>;
  translate(
    text: string,
    systemPrompt: string,
    wrapTranscript: boolean,
    direction?: { source: string; target: string },
  ): Promise<TranslationResult>;
  /** Optional background Pass 2 sliding-window refinement (LLM API worker). */
  refine?(
    turns: RefineTurnInput[],
    direction?: { source: string; target: string },
  ): Promise<RefineEdit[]>;
  dispose(): void;
  /** A failure no request carries — the worker died, or erred without an id: no translation will complete. */
  onError: ((error: string) => void) | null;
}

/** What a TTS load reports that the adapter reads. */
export interface TtsReady {
  sampleRate: number;
  voices?: Array<{ sid: number }>;
}

/** `TtsEngine`, as it is. */
export interface TtsLike {
  init(modelId: string): Promise<TtsReady>;
  generate(text: string, sid?: number, speed?: number, lang?: string): Promise<TtsResult>;
  generateStream(text: string, sid: number, speed: number, lang?: string, onChunk?: AudioChunkCallback, voice?: string): Promise<{ generationTimeMs: number }>;
  dispose(): void;
  /** The ready worker died: nothing more will be spoken. */
  onFatal: ((error: string) => void) | null;
}

/** What the adapter drives: today's engine classes by default, fakes in tests. */
export interface LocalEngines {
  asr(config: LocalInferenceConfig['asr']): AsrLike;
  translation(): TranslationLike;
  tts(): TtsLike;
  /** A connection to the Smart Turn worker; null when it cannot run. */
  turn?: () => Promise<TurnConnection | null>;
  /** Chrome's on-device translator, for the quick draft shown before the LLM API's translation. */
  draft?: () => DraftTranslator;
}

function asrOver(engine: AsrEngine | StreamingAsrEngine): AsrLike {
  const asr: AsrLike = {
    onPartialResult: null,
    onResult: null,
    onSpeechStart: null,
    onError: null,
    onFatal: null,
    async init(modelId, { vadConfig, language, translateTo, punctuationEndpoint, turnPort, candidateLanguages }) {
      if (engine instanceof StreamingAsrEngine) {
        await engine.init(modelId, { language, vadConfig, punctuationEndpoint: punctuationEndpoint ?? true });
      } else {
        await engine.init(modelId, vadConfig, language, translateTo ? { task: 'translate', targetLanguage: translateTo } : undefined, turnPort, candidateLanguages);
      }
    },
    feedAudio: (samples, sampleRate) => engine.feedAudio(samples, sampleRate),
    flush: () => engine.flush(),
    dispose: () => engine.dispose(),
  };
  engine.onPartialResult = (text) => asr.onPartialResult?.(text);
  engine.onResult = (result: AsrResult) => asr.onResult?.(result);
  engine.onSpeechStart = () => asr.onSpeechStart?.();
  // Two failures, kept apart by the engine's own hook: a ready worker's
  // `error` message is one chunk (the streaming worker resets and goes on);
  // the worker dying is the end of it.
  engine.onError = (error) => asr.onError?.(error);
  engine.onFatal = (error) => asr.onFatal?.(error);
  return asr;
}

export const defaultEngines: LocalEngines = {
  asr: (config) => asrOver(config.streaming ? new StreamingAsrEngine() : new AsrEngine()),
  translation: () => new TranslationEngine(),
  tts: () => new TtsEngine(),
  turn: () => turnRuntime.connect(),
  draft: createDraftTranslator,
};

/**
 * Wrap one underlying multilingual `TranslationLike` instance into two
 * per-leg handles for Both mode. Both handles share a single `init()` and
 * worker thread, serialize `translate()` calls so WebGPU inference never
 * overlaps, pass each leg's own `(sourceLang, targetLang)` per call, fan out
 * fatal errors, and dispose the underlying worker once all handles dispose.
 */
export function createSharedTranslationPair(base: TranslationLike): [TranslationLike, TranslationLike] {
  let initPromise: Promise<unknown> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let active = 2;

  interface HandleState {
    sourceLang: string;
    targetLang: string;
    disposed: boolean;
    onError: ((error: string) => void) | null;
  }

  const states: [HandleState, HandleState] = [
    { sourceLang: '', targetLang: '', disposed: false, onError: null },
    { sourceLang: '', targetLang: '', disposed: false, onError: null },
  ];

  base.onError = (error) => {
    for (const s of states) {
      if (!s.disposed) s.onError?.(error);
    }
  };

  const makeHandle = (state: HandleState): TranslationLike => ({
    get onError() { return state.onError; },
    set onError(fn) { state.onError = fn; },
    init(sourceLang, targetLang, modelId) {
      if (state.disposed) return Promise.reject(new Error('TranslationEngine disposed'));
      state.sourceLang = sourceLang;
      state.targetLang = targetLang;
      if (!initPromise) {
        initPromise = base.init(sourceLang, targetLang, modelId);
      }
      return initPromise;
    },
    translate(text, systemPrompt, wrapTranscript, direction) {
      if (state.disposed) return Promise.reject(new Error('TranslationEngine disposed'));
      const dir = direction ?? { source: state.sourceLang, target: state.targetLang };
      const run = () => {
        if (state.disposed) return Promise.reject(new Error('TranslationEngine disposed'));
        return base.translate(text, systemPrompt, wrapTranscript, dir);
      };
      const result = queue.then(run, run);
      queue = result.catch(() => {});
      return result;
    },
    refine(turns, direction) {
      if (state.disposed || !base.refine) return Promise.resolve([]);
      const dir = direction ?? { source: state.sourceLang, target: state.targetLang };
      return base.refine(turns, dir);
    },
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.onError = null;
      active -= 1;
      if (active <= 0) {
        base.dispose();
      }
    },
  });

  return [makeHandle(states[0]), makeHandle(states[1])];
}

/**
 * Wrap one underlying local `TtsLike` instance into two per-leg handles for
 * Both mode. Both handles share a single `init()` and worker thread, serialize
 * `generate()` / `generateStream()` calls (preventing `TtsEngine`'s single-slot
 * concurrency error), fan out fatal errors, and dispose the underlying worker
 * once all handles dispose.
 */
export function createSharedTtsPair(base: TtsLike): [TtsLike, TtsLike] {
  let initPromise: Promise<TtsReady> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let active = 2;

  interface HandleState {
    disposed: boolean;
    onFatal: ((error: string) => void) | null;
  }

  const states: [HandleState, HandleState] = [
    { disposed: false, onFatal: null },
    { disposed: false, onFatal: null },
  ];

  base.onFatal = (error) => {
    for (const s of states) {
      if (!s.disposed) s.onFatal?.(error);
    }
  };

  const makeHandle = (state: HandleState): TtsLike => ({
    get onFatal() { return state.onFatal; },
    set onFatal(fn) { state.onFatal = fn; },
    init(modelId) {
      if (state.disposed) return Promise.reject(new Error('TTS engine disposed'));
      if (!initPromise) {
        initPromise = base.init(modelId);
      }
      return initPromise;
    },
    generate(text, sid, speed, lang) {
      if (state.disposed) return Promise.reject(new Error('TTS engine disposed'));
      const run = () => {
        if (state.disposed) return Promise.reject(new Error('TTS engine disposed'));
        return base.generate(text, sid, speed, lang);
      };
      const result = queue.then(run, run);
      queue = result.catch(() => {});
      return result;
    },
    refine(turns, direction) {
      if (state.disposed || !base.refine) return Promise.resolve([]);
      const dir = direction ?? { source: state.sourceLang, target: state.targetLang };
      return base.refine(turns, dir);
    },
    generateStream(text, sid, speed, lang, onChunk, voice) {
      if (state.disposed) return Promise.reject(new Error('TTS engine disposed'));
      const run = () => {
        if (state.disposed) return Promise.reject(new Error('TTS engine disposed'));
        return base.generateStream(text, sid, speed, lang, onChunk, voice);
      };
      const result = queue.then(run, run);
      queue = result.catch(() => {});
      return result;
    },
    refine(turns, direction) {
      if (state.disposed || !base.refine) return Promise.resolve([]);
      const dir = direction ?? { source: state.sourceLang, target: state.targetLang };
      return base.refine(turns, dir);
    },
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.onFatal = null;
      active -= 1;
      if (active <= 0) {
        base.dispose();
      }
    },
  });

  return [makeHandle(states[0]), makeHandle(states[1])];
}
