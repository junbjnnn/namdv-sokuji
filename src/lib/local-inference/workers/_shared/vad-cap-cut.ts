/**
 * Pause-aware max-speech cap cutting for WebGPU ASR workers (#893).
 *
 * When unbroken speech runs past a recognizer's max-speech cap, cutting blindly
 * at the cap boundary often splits a word in half. The next utterance then starts
 * on half a word and ASR models (Whisper, Qwen3-ASR) can hallucinate or terminate
 * early on that fragment.
 *
 * This helper records Silero's speech probability per 32ms (512-sample) frame
 * during an active speech turn and, when the cap fires, chooses a frame boundary
 * inside the trailing lookback window (up to CAP_LOOKBACK_MS, capped at 25% of
 * maxSpeechFrames):
 *   1. Prefer the LAST frame in the lookback window that Silero scored below
 *      `negativeSpeechThreshold` (an actual brief pause).
 *   2. Otherwise pick the QUIETEST frame (lowest speech probability, breaking
 *      ties toward the later frame so more speech stays in the head).
 *
 * Samples after the chosen cut are returned as `tail` so the worker can prepend
 * them back into its input buffer without losing a single sample.
 */

export const VAD_SAMPLE_RATE = 16000;
export const VAD_FRAME_SAMPLES = 512;
export const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / VAD_SAMPLE_RATE) * 1000;

/** Furthest back a cap looks for a pause to cut at (upstream #893: 3000 ms). */
export const CAP_LOOKBACK_MS = 3000;

export interface CapCutResult {
  /** Audio up to and including the chosen cut frame (guaranteed non-empty when input is non-empty). */
  head: Float32Array;
  /** Audio after the cut frame to re-queue for the continuation turn (may be empty). */
  tail: Float32Array;
}

export class CapPauseTracker {
  private readonly lookbackFrames: number;
  /** Speech probabilities of the most recent frames in the current turn, oldest first. */
  private probs: number[] = [];

  constructor(maxSpeechFrames: number) {
    this.lookbackFrames = Number.isFinite(maxSpeechFrames) && maxSpeechFrames > 0
      ? Math.min(Math.floor(CAP_LOOKBACK_MS / VAD_FRAME_MS), Math.floor(maxSpeechFrames / 4))
      : 0;
  }

  /** Clear tracked probabilities when a speech turn starts, ends, or resets. */
  reset(): void {
    this.probs.length = 0;
  }

  /** Record Silero's speech probability for the latest 512-sample frame. */
  push(speechProbability: number): void {
    if (this.lookbackFrames <= 0) return;
    this.probs.push(speechProbability);
    if (this.probs.length > this.lookbackFrames) {
      this.probs.shift();
    }
  }

  /**
   * Split `audio` at the best pause boundary in the trailing lookback window.
   * When no lookback frames were recorded (or `audio` is too short), returns the
   * entire `audio` as `head` with an empty `tail`.
   */
  splitAtPause(audio: Float32Array, negativeSpeechThreshold: number): CapCutResult {
    const emptyTail = new Float32Array(0);
    if (this.lookbackFrames <= 0 || this.probs.length < 2 || audio.length <= VAD_FRAME_SAMPLES) {
      return { head: audio, tail: emptyTail };
    }

    // Only consider frames that correspond to the tail of `audio`, keeping at
    // least one frame in `head` so a cap always makes forward progress.
    const maxTailFrames = Math.floor(audio.length / VAD_FRAME_SAMPLES) - 1;
    const windowLen = Math.min(this.probs.length, maxTailFrames + 1);
    if (windowLen < 2) {
      return { head: audio, tail: emptyTail };
    }

    const startOffset = this.probs.length - windowLen;

    // 1. Prefer the LAST frame in the window that Silero considers silence.
    let chosenIdx = -1;
    for (let i = windowLen - 1; i >= 0; i--) {
      if (this.probs[startOffset + i] < negativeSpeechThreshold) {
        chosenIdx = i;
        break;
      }
    }

    // 2. Otherwise pick the quietest frame (lowest probability; ties prefer later frame).
    if (chosenIdx === -1) {
      let minProb = Number.POSITIVE_INFINITY;
      for (let i = 0; i < windowLen; i++) {
        const p = this.probs[startOffset + i];
        if (p <= minProb) {
          minProb = p;
          chosenIdx = i;
        }
      }
    }

    // Cut AFTER `chosenIdx`: frames after `chosenIdx` become `tail`.
    const tailFrames = windowLen - 1 - chosenIdx;
    if (tailFrames <= 0) {
      return { head: audio, tail: emptyTail };
    }

    const tailSamples = tailFrames * VAD_FRAME_SAMPLES;
    const cutSample = audio.length - tailSamples;
    if (cutSample < VAD_FRAME_SAMPLES) {
      return { head: audio, tail: emptyTail };
    }

    return {
      head: audio.slice(0, cutSample),
      tail: audio.slice(cutSample),
    };
  }
}
