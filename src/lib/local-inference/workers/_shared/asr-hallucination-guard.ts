/**
 * Two-layer ASR hallucination guard for local WebGPU & WASM speech recognizers:
 *
 *   1. Audio-level energy floor (`computeAudioEnergy` / `isSilentAudio`):
 *      Silero VAD can occasionally trigger on ambient fan hum, mic clicks, or
 *      near-silent tails. Skipping segments below the silence floor before
 *      running the ASR encoder saves GPU cycles and prevents silence-induced
 *      hallucinations.
 *
 *   2. Text-level phantom-outro filter (`isAsrHallucination`):
 *      Models trained heavily on YouTube / broadcast audio (Qwen3-ASR, Whisper,
 *      Moonshine) frequently hallucinate stock video outros ("Hẹn gặp lại các
 *      bạn trong những video tiếp theo.", "ご視聴ありがとうございました。",
 *      "Thank you for watching.") on quiet or noisy segments. Matching per
 *      sentence against normalized phantom phrases drops stock hallucinations
 *      without ever discarding real meeting utterances.
 */

/** Hard RMS floor below which an audio segment is treated as silence (~ -50.5 dBFS). */
export const MIN_SPEECH_RMS = 0.003;
/** Hard peak floor below which an audio segment is treated as silence (~ -38.4 dBFS). */
export const MIN_SPEECH_PEAK = 0.012;

export interface AudioEnergy {
  rms: number;
  peak: number;
}

/** Computes RMS amplitude and peak absolute sample magnitude for a mono Float32 PCM buffer. */
export function computeAudioEnergy(audio: Float32Array): AudioEnergy {
  if (audio.length === 0) return { rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    const v = audio[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    sumSq += v * v;
  }
  return { rms: Math.sqrt(sumSq / audio.length), peak };
}

/**
 * True when an audio segment is effectively silence / ambient hiss: both its
 * RMS and peak fall below quiet-speaker floors (preserving real quiet speakers
 * around -40 dBFS while blocking mic noise floor / muted-mic hum).
 */
export function isSilentAudio(energy: AudioEnergy): boolean {
  return energy.rms < MIN_SPEECH_RMS && energy.peak < MIN_SPEECH_PEAK;
}

/**
 * Known stock YouTube / broadcast subtitle phantom sentences produced by ASR
 * models on silence or background noise (VI / JA / EN).
 * Never include normal meeting phrases (e.g. お疲れ様でした / よろしくお願いします alone).
 */
const PHANTOM_SENTENCES = new Set<string>([
  // Vietnamese YouTube / subtitle outros
  'hẹn gặp lại các bạn trong những video tiếp theo',
  'hẹn gặp lại các bạn ở những video tiếp theo',
  'hẹn gặp lại các bạn trong các video tiếp theo',
  'hẹn gặp lại các bạn trong video tiếp theo',
  'hẹn gặp lại các bạn ở video tiếp theo',
  'hẹn gặp lại các bạn trong những clip tiếp theo',
  'hẹn gặp lại mọi người trong những video tiếp theo',
  'cảm ơn các bạn đã theo dõi',
  'cảm ơn các bạn đã theo dõi video',
  'cảm ơn các bạn đã theo dõi và hẹn gặp lại',
  'cảm ơn các bạn đã xem video',
  'cảm ơn các bạn đã xem video này',
  'cảm ơn các bạn đã lắng nghe',
  'cảm ơn các bạn đã lắng nghe và hẹn gặp lại',
  'cảm ơn mọi người đã theo dõi',
  'cảm ơn quý vị đã theo dõi',
  'cảm ơn quý vị và các bạn đã theo dõi',
  'hãy đăng ký kênh',
  'đừng quên đăng ký kênh',
  'nhớ đăng ký kênh',
  'hãy like và đăng ký kênh',
  'hãy subscribe cho kênh',
  'đăng ký kênh để không bỏ lỡ những video tiếp theo',
  'hãy đăng ký kênh để không bỏ lỡ những video tiếp theo',
  'hãy nhấn đăng ký kênh',
  'nhấn chuông thông báo',
  'ghiền mì gõ',
  'hãy subscribe cho kênh ghiền mì gõ để không bỏ lỡ những video hấp dẫn',

  // Japanese YouTube / TV subtitle outros
  'ご視聴ありがとうございました',
  'ご視聴ありがとうございます',
  '最後までご視聴ありがとうございました',
  '最後までご視聴いただきありがとうございました',
  'ご視聴いただきありがとうございました',
  '次回の動画でお会いしましょう',
  'また次回の動画でお会いしましょう',
  '次の動画でお会いしましょう',
  'また次の動画でお会いしましょう',
  'チャンネル登録よろしくお願いします',
  'チャンネル登録お願いします',
  'チャンネル登録をお願いいたします',
  'チャンネル登録と高評価よろしくお願いします',
  '高評価とチャンネル登録よろしくお願いします',
  '高評価よろしくお願いします',
  '字幕',
  '字幕作成',

  // English YouTube / subtitle outros
  'thank you for watching',
  'thanks for watching',
  'thank you for watching this video',
  'thanks for watching this video',
  'thanks for watching and see you in the next video',
  'thank you for watching and see you in the next video',
  'see you in the next video',
  'please subscribe',
  'like and subscribe',
  'please like and subscribe',
  'dont forget to subscribe',
  'subtitles by',
  'captioned by',
]);

/** Prefix patterns for subtitle-credit hallucinations (e.g. "Phụ đề được thực hiện bởi ..."). */
const PHANTOM_PREFIXES = [
  'phụ đề được thực hiện bởi',
  'phụ đề bởi',
  'biên dịch bởi',
  'subtitles by ',
  'translated by ',
  'captioned by ',
  'amara org',
  'hãy subscribe cho kênh',
];

/** Bracketed non-speech tags like `[音楽]`, `(music)`, `(applause)`, `♪ ... ♪`. */
const NON_SPEECH_TAG_RE = /(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|♪[^♪]*♪)/g;

/** Normalizes a single sentence for exact phantom matching (Unicode NFC, lowercase, no punctuation). */
function normalizeSentence(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(NON_SPEECH_TAG_RE, ' ')
    .toLowerCase()
    .replace(/['’]/g, '')
    // Keep Unicode letters, numbers, and spaces; replace punctuation/symbols with space.
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** True when a normalized sentence matches a known YouTube/subtitle hallucination. */
function isPhantomSentence(norm: string): boolean {
  if (!norm) return true;
  if (PHANTOM_SENTENCES.has(norm)) return true;
  if (PHANTOM_PREFIXES.some((p) => norm.startsWith(p))) return true;
  // Single repeated filler vowel / kana hallucination (e.g. "あああああ", "ええええ", "eeeee")
  const compact = norm.replace(/\s+/g, '');
  if (compact.length >= 4 && /^([あいうえおんア-ンーaeiouhm])\1+$/u.test(compact)) return true;
  return false;
}

/**
 * Returns true when an ASR transcript is a known silence/noise hallucination
 * (non-speech tags only, repeated single character, or composed exclusively of
 * stock YouTube/broadcast phantom outro sentences).
 */
export function isAsrHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  // Split into sentence-like clauses so multi-sentence stock outros like
  // "Cảm ơn các bạn đã theo dõi. Hẹn gặp lại các bạn trong những video tiếp theo."
  // or "ご視聴ありがとうございました。次回の動画でお会いしましょう。" are caught cleanly.
  const sentences = trimmed
    .replace(NON_SPEECH_TAG_RE, ' ')
    .split(/[.!?。！？\n]+/)
    .map(normalizeSentence)
    .filter((s) => s.length > 0);

  if (sentences.length === 0) return true;
  return sentences.every(isPhantomSentence);
}
