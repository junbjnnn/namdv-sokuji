/**
 * Cohere Transcribe 2 / 2 Nano WebGPU ASR Worker (direct onnxruntime-web WebGPU)
 *
 * Streaming audio input (Int16@24kHz) → Silero VAD v5 → Cohere Transcribe 2 (WebGPU)
 *
 * Uses `@huggingface/transformers`'s `CohereAsrFeatureExtractor` and `PreTrainedTokenizer`
 * initialized purely from IndexedDB blob URLs (zero network calls after download) together
 * with direct `onnxruntime-web` WebGPU encoder + merged-decoder sessions so both
 * `onnx-community/cohere-transcribe-2.0-nano-ONNX` (456M) and
 * `onnx-community/cohere-transcribe-2.0-ONNX` (2.1B) run natively in the browser/extension
 * with:
 * - Explicit language OR automatic language detection (`<|unklang|>`)
 * - Clean transcript mode (`<|clean|>`, removes filler words/disfluencies) by default
 * - Real-time token-by-token partial streaming (`{ type: 'partial', text }`)
 * - Smart Turn v3.2 gate, quiet-pause max-speech splitting, and repetition/hallucination guards
 *
 * Input messages:  CohereTranscribeV2AsrInitMessage | AsrAudioMessage | AsrDisposeMessage | { type: 'flush' }
 * Output messages: StreamingAsrWorkerOutMessage (ready, status, speech_start, partial, result, error, disposed)
 */

import { CohereAsrFeatureExtractor, PreTrainedTokenizer } from '@huggingface/transformers';
import { InferenceSession, Tensor, env as ortEnv } from './_shared/onnxruntime-webgpu';
import { InferenceSession as VadInferenceSession, Tensor as VadTensor, env as vadOrtEnv } from './_shared/onnxruntime-all';
import { FrameProcessor, Message } from '@ricky0123/vad-web';
import type { FrameProcessorEvent } from '@ricky0123/vad-web/dist/frame-processor';
import { resolveVadThresholds } from './_shared/vad-thresholds';
import { resolveMaxSpeechFrames } from './_shared/max-speech-frames';
import { CapPauseTracker } from './_shared/vad-cap-cut';
import { collapseAsrRepetition, computeAudioEnergy, isAsrHallucination, isSilentAudio, shouldKeepAsrPartial } from './_shared/asr-hallucination-guard';
import { SileroInput, SILERO_INPUT_SAMPLES } from './_shared/silero-input';
import { openTurnLink, type TurnLink } from './_shared/turn-gate';
import {
  buildExternalDataEntries,
  cohereV2GreedyDecode,
  decoderPreferredOutputLocation,
  joinChunks,
  resolvePromptTokens,
  stripTrailingIncompleteChars,
  type CohereAsrV2Config,
  type CohereAsrV2ProcessorConfig,
  type CohereV2KvDtype,
  type CohereV2TranscriptMode,
} from './_shared/cohere-asr-v2-decode';
import type { RunnableSession, RunnableTensor } from './_shared/qwen3-asr-decode';
import { acquireWebGpuAdapter, bindCheckedWebGpuAdapter } from './shaderF16Gate';
import { segmentStartSample } from './_shared/segmentStart';

import type {
  CohereTranscribeV2AsrInitMessage,
  AsrAudioMessage,
  AsrDisposeMessage,
  AsrWorkerOutMessage,
  StreamingAsrWorkerOutMessage,
  SegmentEnd,
} from '../types';

// ─── Types ───────────────────────────────────────────────────────────────────

type WorkerMessage = CohereTranscribeV2AsrInitMessage | AsrAudioMessage | AsrDisposeMessage | { type: 'flush' };

function post(msg: AsrWorkerOutMessage | StreamingAsrWorkerOutMessage) {
  self.postMessage(msg);
}

// ─── Silero VAD v5 ──────────────────────────────────────────────────────────

const VAD_SAMPLE_RATE = 16000;
const VAD_FRAME_SAMPLES = 512; // 32ms @ 16kHz
const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / VAD_SAMPLE_RATE) * 1000;
const MAX_NEW_TOKENS = 448;
/** Minimum interval between partial transcript messages to avoid flooding the main thread. */
const PARTIAL_MIN_INTERVAL_MS = 150;

interface VadSession {
  session: VadInferenceSession;
  state: VadTensor;
  input: SileroInput;
}

let vadSession: VadSession | null = null;
let frameProcessor: FrameProcessor | null = null;
let turnLink: TurnLink | null = null;

let maxSpeechFrames = 625; // ~20s at 32ms/frame
let speechFramesSinceStart = 0;
let vadNegativeThreshold = 0.15;
let capPauseTracker: CapPauseTracker | null = null;
let totalSamplesFed = 0;

async function vadInfer(frame: Float32Array): Promise<{ isSpeech: number; notSpeech: number }> {
  if (!vadSession) return { isSpeech: 0, notSpeech: 1 };

  const input = new VadTensor('float32', vadSession.input.next(frame), [1, SILERO_INPUT_SAMPLES]);
  const sr = new VadTensor('int64', BigInt64Array.from([BigInt(VAD_SAMPLE_RATE)]), []);

  const result = await vadSession.session.run({
    input,
    sr,
    state: vadSession.state,
  });

  vadSession.state = result.stateN as VadTensor;
  const prob = (result.output as VadTensor).data[0] as number;
  return { isSpeech: prob, notSpeech: 1 - prob };
}

function vadResetStates() {
  if (!vadSession) return;
  vadSession.state = new VadTensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  vadSession.input.reset();
}

async function initVad(
  vadConfig?: CohereTranscribeV2AsrInitMessage['vadConfig'],
  vadModelUrl?: string,
): Promise<void> {
  const session = await VadInferenceSession.create(vadModelUrl || './wasm/vad/silero_vad_v5.onnx', {
    executionProviders: ['wasm'],
  });

  vadSession = {
    session,
    state: new VadTensor('float32', new Float32Array(2 * 128), [2, 1, 128]),
    input: new SileroInput(),
  };

  const { positive: positiveSpeechThreshold, negative: negativeSpeechThreshold } = resolveVadThresholds(vadConfig);
  vadNegativeThreshold = negativeSpeechThreshold;
  const redemptionMs = (vadConfig?.minSilenceDuration ?? 1.4) * 1000;
  const minSpeechMs = (vadConfig?.minSpeechDuration ?? 0.4) * 1000;
  const preSpeechPadMs = (vadConfig?.preSpeechPadDuration ?? 0.8) * 1000;

  maxSpeechFrames = resolveMaxSpeechFrames(vadConfig?.maxSpeechDuration, preSpeechPadMs);
  capPauseTracker = new CapPauseTracker(maxSpeechFrames);

  frameProcessor = new FrameProcessor(
    vadInfer,
    vadResetStates,
    {
      positiveSpeechThreshold,
      negativeSpeechThreshold,
      redemptionMs,
      minSpeechMs,
      preSpeechPadMs,
      submitUserSpeechOnPause: false,
    },
    VAD_FRAME_MS,
  );
  frameProcessor.resume();

  totalSamplesFed = 0;
  speechFramesSinceStart = 0;
}

// ─── Audio Buffer & Resampling ──────────────────────────────────────────────

let audioBuffer = new Float32Array(0);

function resampleInt16ToFloat32_16k(samples: Int16Array, inputRate: number): Float32Array {
  const ratio = inputRate / VAD_SAMPLE_RATE;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Float32Array(outLen);

  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(lo + 1, samples.length - 1);
    const frac = srcIdx - lo;
    const vLo = samples[lo] / 32768;
    const vHi = samples[hi] / 32768;
    out[i] = vLo + (vHi - vLo) * frac;
  }

  return out;
}

// ─── Cohere Transcribe 2 Model State ────────────────────────────────────────

interface LoadedModel {
  cfg: CohereAsrV2Config;
  featureExtractor: CohereAsrFeatureExtractor;
  tokenizer: PreTrainedTokenizer;
  encoder: InferenceSession;
  decoder: InferenceSession;
  promptIds: number[];
  kvDtype: CohereV2KvDtype;
  language: string | undefined;
  hopLength: number;
  featureSize: number;
}

let model: LoadedModel | null = null;
let processingVad = false;
let currentDecodePromise: Promise<void> | null = null;

async function hasWebGPU(): Promise<boolean> {
  return !!(await acquireWebGpuAdapter(ortEnv));
}

// ─── Speech Segment Processing ──────────────────────────────────────────────

async function transcribeSegment(
  audio: Float32Array,
  startSample: number,
  end: SegmentEnd | null,
  warmup = false,
): Promise<void> {
  const m = model;
  if (!m) return;
  if (!warmup && isSilentAudio(computeAudioEnergy(audio))) return;

  const durationMs = Math.round((audio.length / VAD_SAMPLE_RATE) * 1000);
  const startTime = performance.now();

  try {
    const audioChunks = m.featureExtractor.split_audio(audio);
    const chunkTexts: string[] = [];

    for (const chunk of audioChunks) {
      if (chunk.length < m.hopLength) continue;

      const { input_features, attention_mask } = await m.featureExtractor(chunk);
      const validFrames = Number(attention_mask.sum().item());
      if (validFrames <= 0) continue;

      const rawData = input_features.data as Float32Array;
      const melSlice = rawData.slice(0, validFrames * m.featureSize);
      const inputFeaturesTensor = new Tensor('float32', melSlice, [1, validFrames, m.featureSize]);

      const encOut = await m.encoder.run({ input_features: inputFeaturesTensor });
      const lastHiddenState = encOut.last_hidden_state as unknown as RunnableTensor;
      // Release unused timing head outputs immediately so GPU/host memory never accumulates.
      for (const [key, tensor] of Object.entries(encOut)) {
        if (key !== 'last_hidden_state') (tensor as unknown as RunnableTensor).dispose?.();
      }

      try {
        const prefixText = chunkTexts.length > 0 ? joinChunks(chunkTexts, m.language) : '';
        let lastPartialAt = 0;
        const gen = await cohereV2GreedyDecode(
          {
            decoder: m.decoder as unknown as RunnableSession,
            makeTensor: (type, data, dims) => new Tensor(type as never, data as never, dims) as unknown as RunnableTensor,
          },
          lastHiddenState,
          m.promptIds,
          m.cfg.decoder_config,
          m.kvDtype,
          warmup ? 4 : MAX_NEW_TOKENS,
          warmup
            ? undefined
            : (generatedIds) => {
                const now = performance.now();
                if (now - lastPartialAt < PARTIAL_MIN_INTERVAL_MS) return;
                const partialChunk = stripTrailingIncompleteChars(
                  m.tokenizer.decode(generatedIds as number[], { skip_special_tokens: true }).trim(),
                );
                const partial = prefixText ? joinChunks([prefixText, partialChunk], m.language) : partialChunk;
                if (partial && shouldKeepAsrPartial(partial, true)) {
                  lastPartialAt = now;
                  post({ type: 'partial', text: partial });
                }
              },
        );
        const decoded = m.tokenizer.decode(gen.ids, { skip_special_tokens: true }).trim();
        if (decoded) chunkTexts.push(decoded);
      } finally {
        lastHiddenState.dispose?.();
      }
    }

    const rawText = joinChunks(chunkTexts, m.language);
    const text = collapseAsrRepetition(rawText);
    const recognitionTimeMs = Math.round(performance.now() - startTime);

    if (!warmup && text && !isAsrHallucination(text)) {
      post({
        type: 'result',
        text,
        startSample,
        durationMs,
        recognitionTimeMs,
        ...end,
      });
    }
  } catch (err) {
    if (warmup) throw err;
    post({ type: 'error', error: `Cohere Transcribe 2 inference failed: ${(err as Error)?.message || err}` });
  }
}

function transcribe(audio: Float32Array, startSample: number, end: SegmentEnd | null, warmup = false): Promise<void> {
  const prev = currentDecodePromise;
  const next = (async () => {
    if (prev) {
      try { await prev; } catch { /* already reported */ }
    }
    await transcribeSegment(audio, startSample, end, warmup);
  })();
  currentDecodePromise = next;
  return next;
}

// ─── VAD + Audio Feed Pipeline ──────────────────────────────────────────────

async function feedAudio(samples: Int16Array, sampleRate: number): Promise<void> {
  if (!vadSession || !frameProcessor || !model || processingVad) return;
  processingVad = true;

  try {
    const float16k = resampleInt16ToFloat32_16k(samples, sampleRate);

    const combined = new Float32Array(audioBuffer.length + float16k.length);
    combined.set(audioBuffer);
    combined.set(float16k, audioBuffer.length);
    audioBuffer = combined;

    while (audioBuffer.length >= VAD_FRAME_SAMPLES) {
      const frame = audioBuffer.slice(0, VAD_FRAME_SAMPLES);
      audioBuffer = audioBuffer.slice(VAD_FRAME_SAMPLES);
      totalSamplesFed += VAD_FRAME_SAMPLES;

      const events: FrameProcessorEvent[] = [];
      await frameProcessor.process(frame, (ev) => events.push(ev));

      let speechProbability = 0;
      for (const ev of events) {
        switch (ev.msg) {
          case Message.FrameProcessed:
            speechProbability = ev.probs.isSpeech;
            break;

          case Message.SpeechStart:
            speechFramesSinceStart = 0;
            capPauseTracker?.reset();
            post({ type: 'speech_start' });
            break;

          case Message.SpeechEnd:
            speechFramesSinceStart = 0;
            capPauseTracker?.reset();
            vadResetStates();
            void transcribe(ev.audio, segmentStartSample(totalSamplesFed, ev.audio), { endedBy: 'silence' });
            break;

          case Message.VADMisfire: {
            speechFramesSinceStart = 0;
            capPauseTracker?.reset();
            vadResetStates();
            const rescued = turnLink?.rescue();
            if (rescued) void transcribe(rescued, segmentStartSample(totalSamplesFed, rescued), { endedBy: 'kept' });
            break;
          }
        }
      }

      const smartTurnProbability = turnLink?.afterFrame(frame, speechProbability, frameProcessor.speaking) ?? null;
      if (smartTurnProbability !== null) {
        const endEvents: FrameProcessorEvent[] = [];
        frameProcessor.endSegment((ev) => endEvents.push(ev));
        capPauseTracker?.reset();
        vadResetStates();
        for (const ev of endEvents) {
          if (ev.msg === Message.SpeechEnd) {
            void transcribe(ev.audio, segmentStartSample(totalSamplesFed, ev.audio), {
              endedBy: 'smart',
              smartTurnProbability,
            });
          }
        }
      }

      // Max speech duration cap: cut at the quietest pause in the trailing lookback window
      // instead of mid-word, and re-queue the tail samples for the continuation (#893).
      if (frameProcessor.speaking) {
        speechFramesSinceStart++;
        capPauseTracker?.push(speechProbability);
        if (speechFramesSinceStart >= maxSpeechFrames) {
          const endEvents: FrameProcessorEvent[] = [];
          frameProcessor.endSegment((ev) => endEvents.push(ev));
          for (const ev of endEvents) {
            if (ev.msg === Message.SpeechEnd) {
              const { head, tail } = capPauseTracker
                ? capPauseTracker.splitAtPause(ev.audio, vadNegativeThreshold)
                : { head: ev.audio, tail: new Float32Array(0) };
              if (tail.length > 0) {
                const requeued = new Float32Array(tail.length + audioBuffer.length);
                requeued.set(tail);
                requeued.set(audioBuffer, tail.length);
                audioBuffer = requeued;
                totalSamplesFed -= tail.length;
              }
              void transcribe(head, segmentStartSample(totalSamplesFed, head), { endedBy: 'cap' });
            }
          }
          capPauseTracker?.reset();
          vadResetStates();
          turnLink?.reset();
          speechFramesSinceStart = 0;
        }
      } else {
        speechFramesSinceStart = 0;
        capPauseTracker?.reset();
      }
    }
  } finally {
    processingVad = false;
  }
}

// ─── Message Handlers ───────────────────────────────────────────────────────

async function handleInit(msg: CohereTranscribeV2AsrInitMessage): Promise<void> {
  let encoder: InferenceSession | null = null;
  let decoder: InferenceSession | null = null;
  try {
    const startTime = performance.now();

    if (msg.ortWasmBaseUrl) {
      if (vadOrtEnv?.wasm) vadOrtEnv.wasm.wasmPaths = msg.ortWasmBaseUrl;
      if (ortEnv?.wasm) ortEnv.wasm.wasmPaths = msg.ortWasmBaseUrl;
    }

    const webgpuAvailable = await hasWebGPU();
    if (!webgpuAvailable) {
      post({ type: 'error', error: 'WebGPU is not available. Cohere Transcribe 2 requires WebGPU.' });
      return;
    }

    post({ type: 'status', message: 'Loading VAD model...' });
    await initVad(msg.vadConfig, msg.vadModelUrl);
    turnLink = openTurnLink(msg.turnPort, msg.vadConfig, frameProcessor);

    const fileUrl = (name: string) => {
      const url = msg.fileUrls[name];
      if (!url) throw new Error(`Cohere Transcribe 2: model file "${name}" is missing from the download`);
      return url;
    };
    const readJson = async <T>(name: string): Promise<T> => JSON.parse(await (await fetch(fileUrl(name))).text()) as T;

    post({ type: 'status', message: 'Reading Cohere Transcribe 2 configuration...' });
    const [cfg, preCfg, procCfg, tokJson, tokCfg] = await Promise.all([
      readJson<CohereAsrV2Config>('config.json'),
      readJson<Record<string, unknown>>('preprocessor_config.json'),
      readJson<CohereAsrV2ProcessorConfig>('processor_config.json'),
      readJson<Record<string, unknown>>('tokenizer.json'),
      readJson<Record<string, unknown>>('tokenizer_config.json'),
    ]);

    const variant = typeof msg.dtype === 'string' && (msg.dtype === 'q4f16' || msg.dtype === 'q4') ? msg.dtype : 'q4';
    await bindCheckedWebGpuAdapter(ortEnv, variant, 'Cohere Transcribe 2');

    const featureExtractor = new CohereAsrFeatureExtractor(preCfg as never);
    const tokenizer = new PreTrainedTokenizer(tokJson as never, tokCfg as never);
    const transcriptMode: CohereV2TranscriptMode = msg.transcriptMode ?? 'clean';
    const promptTokens = resolvePromptTokens(procCfg, msg.language, transcriptMode);
    const promptIds = tokenizer.convert_tokens_to_ids(promptTokens);
    const kvDtype: CohereV2KvDtype =
      cfg['transformers.js_config']?.kv_cache_dtype?.[variant] === 'float16' || variant === 'q4f16'
        ? 'float16'
        : 'float32';

    const encoderRel = `onnx/encoder_model_${variant}.onnx`;
    const decoderRel = `onnx/decoder_model_merged_${variant}.onnx`;
    const extMap = cfg['transformers.js_config']?.use_external_data_format ?? {};
    const encShards = extMap[`encoder_model_${variant}.onnx`] ?? 1;
    const decShards = extMap[`decoder_model_merged_${variant}.onnx`] ?? 1;

    post({ type: 'status', message: `Loading Cohere Transcribe 2 model (WebGPU, ${variant})...` });
    encoder = await InferenceSession.create(fileUrl(encoderRel), {
      executionProviders: ['webgpu'],
      graphOptimizationLevel: 'all',
      externalData: buildExternalDataEntries(msg.fileUrls, encoderRel, encShards),
      preferredOutputLocation: { last_hidden_state: 'gpu-buffer' },
    });
    decoder = await InferenceSession.create(fileUrl(decoderRel), {
      executionProviders: ['webgpu'],
      graphOptimizationLevel: 'all',
      externalData: buildExternalDataEntries(msg.fileUrls, decoderRel, decShards),
      preferredOutputLocation: decoderPreferredOutputLocation(cfg.decoder_config.num_hidden_layers),
    });

    model = {
      cfg,
      featureExtractor,
      tokenizer,
      encoder,
      decoder,
      promptIds,
      kvDtype,
      language: msg.language,
      hopLength: procCfg.feature_extractor?.hop_length ?? 160,
      featureSize: procCfg.feature_extractor?.feature_size ?? 128,
    };

    post({ type: 'status', message: 'Warming up WebGPU shaders...' });
    await transcribe(new Float32Array(VAD_SAMPLE_RATE), 0, null, true);

    audioBuffer = new Float32Array(0);
    const loadTimeMs = Math.round(performance.now() - startTime);
    post({ type: 'ready', loadTimeMs });
  } catch (err) {
    model = null;
    await Promise.all([encoder?.release(), decoder?.release()]).catch(() => undefined);
    post({ type: 'error', error: (err as Error)?.message || String(err) });
  }
}

async function handleFlush(): Promise<void> {
  if (frameProcessor?.speaking) {
    const endEvents: FrameProcessorEvent[] = [];
    frameProcessor.endSegment((ev) => endEvents.push(ev));
    for (const ev of endEvents) {
      if (ev.msg === Message.SpeechEnd) {
        void transcribe(ev.audio, segmentStartSample(totalSamplesFed, ev.audio), { endedBy: 'flush' });
      } else if (ev.msg === Message.VADMisfire) {
        const rescued = turnLink?.rescue();
        if (rescued) void transcribe(rescued, segmentStartSample(totalSamplesFed, rescued), { endedBy: 'kept' });
      }
    }
    vadResetStates();
    turnLink?.reset();
    speechFramesSinceStart = 0;
  }
  if (currentDecodePromise) {
    try { await currentDecodePromise; } catch { /* already reported */ }
  }
}

async function handleDispose(): Promise<void> {
  const inflight = currentDecodePromise;
  const loaded = model;
  model = null;
  currentDecodePromise = null;

  turnLink?.close();
  turnLink = null;
  frameProcessor = null;

  if (inflight) {
    try { await inflight; } catch { /* already reported */ }
  }

  try { await loaded?.encoder.release(); } catch { /* ignore */ }
  try { await loaded?.decoder.release(); } catch { /* ignore */ }
  try { await vadSession?.session.release(); } catch { /* ignore */ }
  vadSession = null;

  audioBuffer = new Float32Array(0);
  totalSamplesFed = 0;
  speechFramesSinceStart = 0;
  processingVad = false;

  post({ type: 'disposed' });
}

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      await handleInit(msg);
      break;
    case 'audio':
      await feedAudio(msg.samples, msg.sampleRate);
      break;
    case 'flush':
      await handleFlush();
      break;
    case 'dispose':
      await handleDispose();
      break;
  }
};
