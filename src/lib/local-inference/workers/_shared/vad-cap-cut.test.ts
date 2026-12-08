import { describe, it, expect } from 'vitest';
import { CapPauseTracker, VAD_FRAME_SAMPLES } from './vad-cap-cut';

function makeAudio(frames: number): Float32Array {
  const out = new Float32Array(frames * VAD_FRAME_SAMPLES);
  for (let f = 0; f < frames; f++) {
    out.fill(f + 1, f * VAD_FRAME_SAMPLES, (f + 1) * VAD_FRAME_SAMPLES);
  }
  return out;
}

describe('CapPauseTracker (#893)', () => {
  it('cuts after the last silence frame in the lookback window and preserves all samples', () => {
    const tracker = new CapPauseTracker(40); // lookback = min(93, 10) = 10
    const audio = makeAudio(12);
    // Push 10 trailing frame probs: frame index 2 (audio frame 4) and frame index 6 (audio frame 8) are silence (< 0.25)
    const probs = [0.9, 0.8, 0.1, 0.9, 0.9, 0.9, 0.12, 0.85, 0.9, 0.95];
    for (const p of probs) tracker.push(p);

    const { head, tail } = tracker.splitAtPause(audio, 0.25);
    // Last silence is index 6 (out of 0..9) -> tail has 9 - 6 = 3 frames, head has 9 frames
    expect(head.length).toBe(9 * VAD_FRAME_SAMPLES);
    expect(tail.length).toBe(3 * VAD_FRAME_SAMPLES);
    expect(head[head.length - 1]).toBe(9);
    expect(tail[0]).toBe(10);
    expect(tail[tail.length - 1]).toBe(12);
  });

  it('falls back to the quietest frame when no frame dips below negativeSpeechThreshold', () => {
    const tracker = new CapPauseTracker(40); // lookback = 10
    const audio = makeAudio(10);
    const probs = [0.9, 0.85, 0.7, 0.4, 0.8, 0.4, 0.9, 0.95, 0.88, 0.92];
    for (const p of probs) tracker.push(p);

    const { head, tail } = tracker.splitAtPause(audio, 0.2);
    // Tie at 0.4 between idx 3 and idx 5 -> prefers later frame (idx 5) -> tail has 9 - 5 = 4 frames
    expect(head.length).toBe(6 * VAD_FRAME_SAMPLES);
    expect(tail.length).toBe(4 * VAD_FRAME_SAMPLES);
    expect(head[head.length - 1]).toBe(6);
    expect(tail[0]).toBe(7);
  });

  it('returns the full audio as head when the very last frame is already the quietest pause', () => {
    const tracker = new CapPauseTracker(40);
    const audio = makeAudio(8);
    for (const p of [0.9, 0.9, 0.8, 0.85, 0.9, 0.8, 0.7, 0.05]) tracker.push(p);

    const { head, tail } = tracker.splitAtPause(audio, 0.25);
    expect(head.length).toBe(8 * VAD_FRAME_SAMPLES);
    expect(tail.length).toBe(0);
  });

  it('always keeps at least one frame in head for forward progress', () => {
    const tracker = new CapPauseTracker(40);
    const audio = makeAudio(2);
    tracker.push(0.05);
    tracker.push(0.95);

    const { head, tail } = tracker.splitAtPause(audio, 0.25);
    expect(head.length).toBe(VAD_FRAME_SAMPLES);
    expect(tail.length).toBe(VAD_FRAME_SAMPLES);
  });

  it('resets tracked probabilities cleanly between turns', () => {
    const tracker = new CapPauseTracker(40);
    tracker.push(0.01);
    tracker.push(0.9);
    tracker.reset();

    const audio = makeAudio(4);
    const { head, tail } = tracker.splitAtPause(audio, 0.25);
    expect(head.length).toBe(audio.length);
    expect(tail.length).toBe(0);
  });
});
