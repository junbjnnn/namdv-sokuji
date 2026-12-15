// src/lib/llm-translation/prompt.ts
//
// The meeting prompt for the user's LLM API, built per sentence: a short
// instruction, three rules for what a small reasoning budget gets wrong
// (register, numbers, garbled speech), and only the word-list entries this
// sentence mentions — by written form, a known mishearing ("heard as") or its
// translation. Measured on real meeting transcripts (2026-12-08): ~93% fewer
// prompt tokens than the whole list, and better term keeping.
import { HEARD_AS_SEPARATOR } from '../words/forService';
import type { WordEntry } from '../words/list';
import { englishLanguageName } from '../language/label';
import { LANG_NAMES } from '../local-inference/prompts';

/** The word list as the worker holds it for a session: entries within the LLM API's limit, and the session background. */
export interface PromptWords {
  entries: readonly WordEntry[];
  background: string;
}

/** Optional session context folded into a sentence's meeting prompt. */
export interface MeetingPromptOptions {
  /** Compact background rolling summary of what the meeting has covered so far. */
  summary?: string;
  /** Recent source utterances (from the sliding window) so active glossary terms stay in scope. */
  recentSources?: readonly string[];
  /** Whether `<context>…</context><translate>…</translate>` tags wrap the user message. */
  hasContext?: boolean;
  /** @deprecated Alias for `hasContext`. */
  hasHistory?: boolean;
}

const name = (code: string) => LANG_NAMES[code] || englishLanguageName(code);
/** A translation's head, without the explanation in parentheses some entries carry ("Gevanni (hạ tầng chung…)"). */
const head = (t: string) => t.replace(/\s*[(（].*[)）]\s*$/, '').trim();
const formsOf = (e: WordEntry) => [e.written, ...(e.heardAs ? e.heardAs.split(HEARD_AS_SEPARATOR).map((x) => x.trim()).filter(Boolean) : [])];

/** The term lines for the entries this sentence (or recent context sentences) mentions, each with the form to write in the target language. */
export function relevantTerms(
  text: string,
  target: string,
  entries: readonly WordEntry[],
  recentSources?: readonly string[],
): string[] {
  const combined = recentSources?.length ? `${recentSources.join('\n')}\n${text}` : text;
  const low = combined.toLowerCase();
  const has = (form: string) => form.length > 1 && low.includes(form.toLowerCase());
  const lines: string[] = [];
  for (const e of entries) {
    const heard = formsOf(e).slice(1).filter(has);
    const translated = e.translation ? head(e.translation) : '';
    if (!has(e.written) && heard.length === 0 && !(translated.length > 3 && has(translated))) continue;
    const want = target === 'ja' || !translated ? e.written : translated;
    lines.push(`${heard.length ? `${heard.join('/')} (= ${e.written})` : e.written} → ${want}`);
  }
  return lines;
}

/** The session background's first sentence, short: enough to say what the meeting is about. */
function context(background: string): string {
  const first = background.trim().split(/(?<=[.。!?！？])\s*|\n/)[0] ?? '';
  return first.length > 160 ? `${first.slice(0, 160)}…` : first;
}

/** The rolling summary line, appended after static instructions (for prefix-cache stability) when present. */
export function summaryNote(summary?: string): string {
  const clean = summary?.replace(/\s+/g, ' ').trim() ?? '';
  return clean ? `Topic so far: ${clean}` : '';
}

/** Instruction line telling the model to read `<context>` for reference only and translate `<translate>`. */
export const CONTEXT_TAGS_RULE = 'Use <context> for reference only; translate only <translate> and never copy <context>.';

/** The system prompt for one sentence of a live meeting. */
export function buildMeetingPrompt(
  source: string,
  target: string,
  text: string,
  words?: PromptWords,
  options?: MeetingPromptOptions,
): string {
  const ctx = words?.background ? context(words.background) : '';
  const register = target === 'vi' ? ' Use a polite, neutral business register (tôi/chúng tôi, never tớ/mình).'
    : target === 'ja' ? ' Use polite business Japanese (です/ます).' : '';
  const contextHint = (options?.hasContext ?? options?.hasHistory) ? ` ${CONTEXT_TAGS_RULE}` : '';
  const topic = summaryNote(options?.summary);
  const terms = words ? relevantTerms(text, target, words.entries, options?.recentSources) : [];
  return `Live meeting subtitles${ctx ? ` (${ctx})` : ''}, ${name(source)}→${name(target)}. `
    + 'The text is raw speech recognition: translate its meaning naturally, drop fillers and repeats.'
    + ` If the input is already in ${name(target)}, keep its meaning and only clean punctuation/ASR errors; if it mixes languages, output everything naturally in ${name(target)}.`
    + `${register} Write numbers and units the way ${name(target)} writes them (20万円 → 200.000 yên).`
    + ' If part of the speech is garbled or repeated noise, translate only what is clear and never add meaning;'
    + ' if nothing is clear, reply with nothing. Never add notes, apologies or comments.'
    + `${contextHint} Reply with the ${name(target)} text only.`
    + (topic ? `\n${topic}` : '')
    + (terms.length ? `\nTerms: ${terms.join('; ')}.` : '');
}

/** The terms line alone, appended to the user's own prompt (Advanced mode) instead of the meeting prompt. */
export function termsNote(
  text: string,
  target: string,
  words?: PromptWords,
  recentSources?: readonly string[],
): string {
  const terms = words ? relevantTerms(text, target, words.entries, recentSources) : [];
  return terms.length ? `Terms: ${terms.join('; ')}.` : '';
}

/** Keywords inside bracketed remarks that indicate translator meta-commentary rather than meeting content. */
const META_REMARK_CONTENT_RE = /(?:はっきりしません|不明瞭|聞き取れ|聞き取りにく|途中で切れて|確定できません|省略|無音|フィラー|ノイズ|判別不能|inaudible|unintelligible|unclear|garbled|cut off|noise only|silence|không nghe rõ|không rõ nghĩa|bị cắt|nhiễu)/i;

/** Inline or trailing bracketed translator remark (e.g. `（内容がはっきりしません）`, `(inaudible)`). */
const BRACKETED_META_REMARK_RE = /\s*[(（[［【][^()（）[\]［］【】]{1,80}[)）\]］】]/gu;

/** Trailing paragraph where the model appends an apology about audio quality after the translation. */
const TRAILING_APOLOGY_PARA_RE = /\n{2,}\s*(?:すみません|申し訳ありません|ごめんなさい|sorry|xin lỗi)[^\n]*(?:聞き取れ|聞き取りにく|不明瞭|はっきりしません|hear|understand|unclear|nghe rõ)[^\n]*$/iu;

/** Whole-reply translator apology/refusal claiming the input could not be heard or asking to repeat. */
const WHOLE_META_APOLOGY_RE = /^(?:(?:すみません|申し訳ありません|ごめんなさい|sorry|apologies|xin lỗi)[^.。!！?？\n]{0,40}[、,，]?\s*)?(?:.*(?:内容がはっきり聞き取れませんでした|はっきり聞き取れませんでした|聞き取れない部分|少し聞き取りにくい|発言は.*聞き取りにく|もう一度お願いできますか|could not (?:hear|understand)|unable to (?:hear|understand)|inaudible|không thể nghe rõ|không nghe rõ để dịch).*)$/is;

/** Words in the source utterance that mean the speaker themselves genuinely apologized or asked to repeat. */
const SOURCE_HEARING_OR_APOLOGY_RE = /(?:xin lỗi|nghe|rõ|nói lại|nhắc lại|sorry|pardon|repeat|hear|catch that|clear|すみません|申し訳|ごめん|聞き|聞こえ|もう一度|もう一回)/i;

/**
 * Strips translator meta-remarks from an LLM reply:
 * - Replies wrapped entirely in brackets (`（無音）`, `(inaudible)`) become `''`.
 * - Inline/trailing bracketed meta-notes (`（内容がはっきりしません）`, `（途中で切れています）`)
 *   are removed while preserving legitimate parentheticals (`Gevanni (hạ tầng chung)`).
 * - Trailing apology paragraphs (`\n\nすみません、聞き取れない部分もあります。`) are stripped.
 * - Whole-reply apologies/refusals (`申し訳ありませんが、内容がはっきり聞き取れませんでした。`)
 *   become `''` unless `sourceText` itself contains apology/hearing vocabulary.
 */
export function withoutRemark(reply: string, sourceText?: string): string {
  const trimmed = reply.trim();
  if (!trimmed) return '';
  if (/^[(（[［【].*[)）\]］】]$/s.test(trimmed)) return '';

  let cleaned = trimmed.replace(TRAILING_APOLOGY_PARA_RE, '').trim();
  cleaned = cleaned.replace(BRACKETED_META_REMARK_RE, (match) => (META_REMARK_CONTENT_RE.test(match) ? '' : match)).trim();
  // Drop leftover punctuation-only shells (e.g. "…" or "...") after stripping a trailing remark.
  if (!cleaned || /^[\s.。…・,、!！?？\-—–]+$/u.test(cleaned)) return '';

  if (WHOLE_META_APOLOGY_RE.test(cleaned)) {
    const speakerAskedToRepeat = sourceText ? SOURCE_HEARING_OR_APOLOGY_RE.test(sourceText) : false;
    if (!speakerAskedToRepeat) return '';
  }

  return cleaned;
}
