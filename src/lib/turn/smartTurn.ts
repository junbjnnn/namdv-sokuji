import type { ModelManifestEntry } from '../local-inference/modelManifest';

export const SMART_TURN_MODEL_ID = 'smart-turn-v3.2';

export type VadEndOfTurn = 'normal' | 'smart';

/** The vad-web workers that wire the gate (workers/turnGate.consistency.test.ts). */
export const SMART_TURN_WORKER_TYPES = [
  'whisper-webgpu',
  'granite-speech-webgpu',
  'qwen3-asr-webgpu',
  'cohere-transcribe-webgpu',
  'cohere-transcribe-v2-webgpu',
  'voxtral-3b-webgpu',
] as const satisfies readonly NonNullable<ModelManifestEntry['asrWorkerType']>[];

/**
 * Turn Check After, in seconds. Down to 0.03 s (one 32 ms VAD frame): with sentences only ~0.2 s apart, a check after
 * 0.1 s comes once speech has resumed and the sentence end is missed. Steps of 0.01 s keep the 0.3 s default on it.
 */
export const SMART_TURN_CHECK_AFTER_RANGE = { min: 0.03, max: 0.5, step: 0.01 } as const;

/**
 * Turn Threshold. Up to 0.98: Smart Turn is often 0.9 or more sure at a pause inside a sentence, so a top of 0.9 could
 * not hold those back. Steps of 0.01 put 0.98 on the slider.
 */
export const SMART_TURN_THRESHOLD_RANGE = { min: 0.3, max: 0.98, step: 0.01 } as const;

/** The room under Max Wait (less 0.2 s) that Smart needs to run at all: Max Wait of 0.3 s or more. */
const SMART_TURN_MIN_ROOM = 0.1;

/** The lowest Max Wait that still leaves Smart its room (see `effectiveCheckAfter`). */
export const SMART_TURN_MAX_WAIT_MIN = 0.3;

export function supportsSmartTurn(entry: { asrWorkerType?: string } | undefined): boolean {
  return (SMART_TURN_WORKER_TYPES as readonly string[]).includes(entry?.asrWorkerType ?? '');
}

/** At most 0.2 s under Max Wait; null when that leaves under 0.10 s. */
export function effectiveCheckAfter(checkAfter: number, maxWait: number): number | null {
  const cap = Math.round((maxWait - 0.2) * 100) / 100;
  return cap < SMART_TURN_MIN_ROOM ? null : Math.min(checkAfter, cap);
}
