import { describe, it, expect } from 'vitest';
import { computeAudioEnergy, isAsrHallucination, isIncompleteNonSpeechCue, isSilentAudio, shouldKeepAsrPartial } from './asr-hallucination-guard';

describe('ASR audio energy gate', () => {
  it('flags near-silent ambient hum as silent audio', () => {
    const hum = new Float32Array(16000);
    for (let i = 0; i < hum.length; i++) hum[i] = 0.0015 * Math.sin(i * 0.1);
    const energy = computeAudioEnergy(hum);
    expect(isSilentAudio(energy)).toBe(true);
  });

  it('preserves quiet real speech (-40 dBFS RMS with speech peaks)', () => {
    const speech = new Float32Array(16000);
    for (let i = 0; i < speech.length; i++) speech[i] = 0.015 * Math.sin(i * 0.05);
    const energy = computeAudioEnergy(speech);
    expect(isSilentAudio(energy)).toBe(false);
  });

  it('handles empty buffers safely', () => {
    expect(isSilentAudio(computeAudioEnergy(new Float32Array(0)))).toBe(true);
  });
});

describe('ASR text hallucination filter', () => {
  it('drops stock Vietnamese, Japanese, and English YouTube outro hallucinations', () => {
    const hallucinations = [
      'Hẹn gặp lại các bạn trong những video tiếp theo.',
      'Cảm ơn các bạn đã theo dõi và hẹn gặp lại.',
      'Cảm ơn các bạn đã theo dõi! Hẹn gặp lại các bạn trong những video tiếp theo.',
      'ご視聴ありがとうございました。次回の動画でお会いしましょう。',
      '次回の動画でお会いしましょう。',
      'チャンネル登録よろしくお願いします！',
      'Thank you for watching. See you in the next video!',
      'Phụ đề được thực hiện bởi cộng đồng',
      '[音楽]',
      '♪ music ♪',
      'ああああああ',
      '...',
    ];
    for (const sample of hallucinations) {
      expect(isAsrHallucination(sample), `should drop: ${sample}`).toBe(true);
    }
  });

  it('never drops genuine Japanese, Vietnamese, or English meeting utterances', () => {
    const realMeetingSpeech = [
      'お疲れ様でした。',
      'よろしくお願いします。',
      'Hôm nay, chúng tôi muốn bắt đầu cuộc thảo luận với một tình huống cụ thể.',
      'Vâng, để tôi kiểm tra lại lịch trình triển khai nhé.',
      '次回のミーティングで確認しましょう。',
      'ビデオ通話の音声が少し小さいですね。',
      'Sounds good, let us review the pull request.',
    ];
    for (const sample of realMeetingSpeech) {
      expect(isAsrHallucination(sample), `should keep: ${sample}`).toBe(false);
    }
  });

  it('preserves lyrics in musical notes and parenthetical speech, while dropping unfinished stage cues in partials', () => {
    expect(isAsrHallucination('♪ 愛してる ♪')).toBe(false);
    expect(isAsrHallucination('(see section 2)')).toBe(false);
    expect(isAsrHallucination('♪ music is my life ♪')).toBe(false);

    const unfinishedCues = [
      '[music', '[mus', '[MUSIC', '(appl', '(L', '(laugh', '（笑', '【拍', '♪ mus', '♪ MUSIC',
      '[blank_audio', '[music] (appl', '[music] [mus', '(applause) ♪ mus', '♪♪ (laugh',
    ];
    for (const sample of unfinishedCues) {
      expect(isIncompleteNonSpeechCue(sample), `incomplete cue: ${sample}`).toBe(true);
      expect(shouldKeepAsrPartial(sample, true), `partial should drop: ${sample}`).toBe(false);
    }

    const realPartials = ['(Let me explain', '[music] Welcome back', '[music] (Let me', '♪ 愛してる', '♪ la la'];
    for (const sample of realPartials) {
      expect(shouldKeepAsrPartial(sample, true), `partial should keep: ${sample}`).toBe(true);
    }
  });
});
