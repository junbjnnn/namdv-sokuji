// src/lib/llm-translation/context.ts
//
// Session memory for BYOK LLM translation:
//   1. Sliding context window — keeps the last N completed turns as native
//      user/assistant chat messages so Pass 1 resolves omitted subjects,
//      pronouns and terminology without waiting for a second pass or rewriting
//      already-displayed subtitles.
//   2. Rolling meeting summary — updated asynchronously in the background every
//      M turns to preserve long-range topic context beyond the sliding window.
//      Background summary failures are isolated and never trip Pass 1 fallback.

import { englishLanguageName } from '../language/label';
import { LANG_NAMES } from '../local-inference/prompts';
import { collapseAsrRepetition } from '../local-inference/workers/_shared/asr-hallucination-guard';
import { translateWithLlm, type ChatMessage } from './client';
import type { LlmConnection } from './connection';

export { collapseAsrRepetition };

export interface ContextTurn {
  source: string;
  translation: string;
  sourceLang: string;
  targetLang: string;
}

export interface SessionContextOptions {
  /** Number of recent same-direction turns passed as multi-turn chat history (0 disables sliding window). */
  windowTurns?: number;
  /** Number of recent source utterances scanned alongside the current utterance for active glossary terms. */
  termHistoryTurns?: number;
  /** Max characters kept per stored source or translation turn so monologues do not bloat requests. */
  maxTurnChars?: number;
  /** Trigger a background rolling-summary refresh after this many new turns (0 disables rolling summary). */
  summaryEveryNTurns?: number;
  /** Max new turns handed to one rolling-summary refresh. */
  summaryMaxBatchTurns?: number;
  /** Max characters retained for the normalized rolling summary. */
  summaryMaxChars?: number;
}

/** Minimum non-punctuation characters for a turn to enter sliding context (skips trivial backchannels like "はい。", "OKです。"). */
export const MIN_CONTEXT_TURN_CHARS = 9;
/** Recent turns sent as native user/assistant messages: 2 turns give subject/pronoun continuity without biasing long utterances to truncate. */
export const DEFAULT_SLIDING_WINDOW_TURNS = 2;
/** Recent source utterances kept in scope when filtering per-sentence glossary terms. */
export const DEFAULT_TERM_HISTORY_TURNS = 2;
/** Cap per stored utterance so an unusually long ASR monologue cannot crowd out the window without chopping normal turns. */
export const DEFAULT_MAX_TURN_CHARS = 360;
/** Background rolling summary cadence: every ~8 substantive utterances (~45–60 s of live meeting speech). */
export const DEFAULT_SUMMARY_EVERY_N_TURNS = 8;
/** Max turns sent in a single rolling-summary update batch. */
export const DEFAULT_SUMMARY_MAX_BATCH_TURNS = 12;
/** Cap on the rolling summary injected into the Pass 1 system prompt. */
export const DEFAULT_SUMMARY_MAX_CHARS = 360;
/** Background summary requests never block live subtitles, so they get a more generous time limit than Pass 1. */
export const LLM_SUMMARY_TIMEOUT_MS = 12_000;
/** Bounds for dynamic background-summary reasoning budget (tokens), scaled by summary input length. */
export const SUMMARY_THINKING_BUDGET_MIN = 96;
export const SUMMARY_THINKING_BUDGET_MAX = 256;
/** Backward-compatible alias for the baseline summary budget floor. */
export const DEFAULT_SUMMARY_THINKING_BUDGET = 128;

const name = (code: string) => LANG_NAMES[code] || englishLanguageName(code);
const PUNCT_AND_SPACE = /[\s\p{P}\p{S}]+/gu;

function normalizeSkeleton(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(PUNCT_AND_SPACE, '');
}

/**
 * Detects when the LLM ignored `<translate>` (typically on garbled ASR) and copied a prior
 * translation verbatim out of `<context>`. Returns false when the speaker genuinely repeated
 * the same source utterance.
 */
export function isContextCopyLeak(
  source: string,
  translation: string,
  recentTurns: readonly ContextTurn[],
): boolean {
  if (recentTurns.length === 0) return false;
  const trNorm = normalizeSkeleton(translation);
  if (trNorm.length < 6) return false;
  const srcNorm = normalizeSkeleton(source);

  for (const turn of recentTurns) {
    const prevTr = normalizeSkeleton(turn.translation);
    if (prevTr.length < 8) continue;
    const prevSrc = normalizeSkeleton(turn.source);
    const sameSource = prevSrc.length > 0 && (srcNorm === prevSrc || srcNorm.includes(prevSrc) || prevSrc.includes(srcNorm));
    if (sameSource) continue;

    // Exact copy or verbatim embedding of a previous turn's translation (e.g. echoing 1–2 turns from <context>).
    if (trNorm === prevTr || trNorm.includes(prevTr)) return true;
    // Short truncated copy of the start of a previous turn's translation (e.g. "何も取れない…" copied from "何も取れない、何も出ない…").
    if (prevTr.startsWith(trNorm)) return true;
  }

  return false;
}

/** Whether an utterance carries enough substance to keep in sliding context (filters out backchannels like "はい。", "なるほど。"). */
export function isSubstantiveTurn(text: string): boolean {
  return text.replace(PUNCT_AND_SPACE, '').length >= MIN_CONTEXT_TURN_CHARS;
}

/**
 * Computes a dynamic reasoning budget for the background rolling summary based on input character length.
 * Light batches stay fast (~112–128 tokens); dense technical batches get up to 256 tokens so new topics are not dropped.
 * Returns `undefined` when the session has reasoning fields disabled.
 */
export function summaryThinkingBudget(inputChars: number, baseThinkingBudget?: number): number | undefined {
  if (baseThinkingBudget === undefined) return undefined;
  const scaled = SUMMARY_THINKING_BUDGET_MIN + Math.floor(Math.max(0, inputChars) / 200) * 16;
  const rounded = Math.ceil(scaled / 16) * 16;
  const floor = Math.max(SUMMARY_THINKING_BUDGET_MIN, baseThinkingBudget);
  return Math.min(SUMMARY_THINKING_BUDGET_MAX, Math.max(floor, rounded));
}

function trimText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Normalizes a model's rolling-summary reply into one compact paragraph capped at `maxChars`. */
export function normalizeSummary(raw: string, maxChars = DEFAULT_SUMMARY_MAX_CHARS): string {
  const collapsed = raw
    .replace(/^[-*•\d.)\s]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  const slice = collapsed.slice(0, maxChars);
  const lastSentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('。'), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastSentence >= Math.floor(maxChars * 0.5)) {
    return slice.slice(0, lastSentence + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice.slice(0, maxChars - 1);
  return `${cut.trimEnd()}…`;
}

/**
 * Formats the single-turn Pass 1 user message.
 * Using `<context>…</context><translate>…</translate>` inside one user message keeps the request single-turn
 * (`[system, user]`), which avoids vLLM/Gemma-4 multi-turn `thinking_token_budget` runaway timeouts and prevents
 * few-shot truncation bias from prior incomplete turns.
 */
export function formatTranslationInput(text: string, recentTurns: readonly ContextTurn[]): string {
  if (recentTurns.length === 0) return text;
  const lines = recentTurns.map((t) => `- ${t.source} → ${t.translation}`);
  return `<context>\n${lines.join('\n')}\n</context>\n<translate>\n${text}\n</translate>`;
}

/** System prompt for the background rolling-summary updater. */
export function buildSummaryPrompt(sourceLang: string, targetLang: string, background?: string): string {
  const bg = background?.trim() ? ` Known background (already known, do NOT repeat it): ${trimText(background, 180)}` : '';
  return `You maintain a compact running topic summary of a live ${name(sourceLang)}→${name(targetLang)} meeting`
    + ' to help a real-time subtitle translator resolve references, pronouns and domain terms.'
    + `${bg}`
    + ` Merge the previous summary with the new translated utterances into 2–3 short sentences in ${name(targetLang)} (under 65 words).`
    + ' Focus mainly on the CURRENT active topic, entities and open questions; compress or drop already-closed topics once the agenda moves on.'
    + ' Reply with one plain paragraph only — no bullets, headers, or notes.';
}

/**
 * Formats the previous summary and new translated turns for the rolling-summary request.
 * Uses the already-cleaned target-language translations (not raw ASR) to halve input tokens and remove ASR noise.
 */
export function formatSummaryInput(previousSummary: string, turns: readonly ContextTurn[]): string {
  const lines: string[] = [];
  if (previousSummary.trim()) {
    lines.push(`Previous summary: ${previousSummary.trim()}`);
  }
  lines.push('New utterances:');
  for (const t of turns) {
    lines.push(`- ${t.translation}`);
  }
  lines.push('Updated summary:');
  return lines.join('\n');
}

export interface SummaryBatch {
  previousSummary: string;
  turns: ContextTurn[];
  sourceLang: string;
  targetLang: string;
}

/**
 * Pure per-session context state shared by the worker and the offline benchmark:
 * sliding window buffer + background rolling-summary scheduler.
 */
export class LlmSessionContext {
  private readonly windowTurns: number;
  private readonly termHistoryTurns: number;
  private readonly maxTurnChars: number;
  private readonly summaryEveryNTurns: number;
  private readonly summaryMaxBatchTurns: number;
  private readonly summaryMaxChars: number;

  private recent: ContextTurn[] = [];
  private pendingForSummary: ContextTurn[] = [];
  private turnsSinceSummaryAttempt = 0;
  private summarizing = false;
  private generation = 0;
  private _summary = '';

  constructor(options: SessionContextOptions = {}) {
    this.windowTurns = Math.max(0, options.windowTurns ?? DEFAULT_SLIDING_WINDOW_TURNS);
    this.termHistoryTurns = Math.max(0, options.termHistoryTurns ?? DEFAULT_TERM_HISTORY_TURNS);
    this.maxTurnChars = Math.max(40, options.maxTurnChars ?? DEFAULT_MAX_TURN_CHARS);
    this.summaryEveryNTurns = Math.max(0, options.summaryEveryNTurns ?? DEFAULT_SUMMARY_EVERY_N_TURNS);
    this.summaryMaxBatchTurns = Math.max(1, options.summaryMaxBatchTurns ?? DEFAULT_SUMMARY_MAX_BATCH_TURNS);
    this.summaryMaxChars = Math.max(80, options.summaryMaxChars ?? DEFAULT_SUMMARY_MAX_CHARS);
  }

  get summary(): string {
    return this._summary;
  }

  get isSummarizing(): boolean {
    return this.summarizing;
  }

  /** Recent same-direction substantive turns for single-turn `<context>` injection. */
  recentTurns(sourceLang: string, targetLang: string): ContextTurn[] {
    if (this.windowTurns === 0) return [];
    return this.recent
      .filter((t) => t.sourceLang === sourceLang && t.targetLang === targetLang)
      .slice(-this.windowTurns);
  }

  /** Native user/assistant turns for Pass 1, restricted to the current translation direction. */
  historyFor(sourceLang: string, targetLang: string): ChatMessage[] {
    const slice = this.recentTurns(sourceLang, targetLang);
    const messages: ChatMessage[] = [];
    for (const turn of slice) {
      messages.push({ role: 'user', content: turn.source });
      messages.push({ role: 'assistant', content: turn.translation });
    }
    return messages;
  }

  /** Recent source utterances (same direction) so active glossary terms stay in scope for follow-up utterances. */
  recentSources(sourceLang: string, targetLang: string): string[] {
    if (this.termHistoryTurns === 0) return [];
    return this.recent
      .filter((t) => t.sourceLang === sourceLang && t.targetLang === targetLang)
      .slice(-this.termHistoryTurns)
      .map((t) => t.source);
  }

  /** Records a completed substantive utterance translation into the sliding window and summary queue. */
  record(turn: ContextTurn): void {
    const source = trimText(collapseAsrRepetition(turn.source), this.maxTurnChars);
    const translation = trimText(collapseAsrRepetition(turn.translation), this.maxTurnChars);
    if (!source || !translation) return;
    // Skip short backchannels ("はい。", "OKです。", "なるほど。") so they never evict real topic context.
    if (!isSubstantiveTurn(source)) return;
    const entry: ContextTurn = {
      source,
      translation,
      sourceLang: turn.sourceLang,
      targetLang: turn.targetLang,
    };
    const keep = Math.max(this.windowTurns, this.termHistoryTurns) * 2;
    if (keep > 0) {
      this.recent.push(entry);
      if (this.recent.length > keep) this.recent.splice(0, this.recent.length - keep);
    }
    if (this.summaryEveryNTurns > 0) {
      this.pendingForSummary.push(entry);
      if (this.pendingForSummary.length > this.summaryMaxBatchTurns) {
        this.pendingForSummary.splice(0, this.pendingForSummary.length - this.summaryMaxBatchTurns);
      }
      this.turnsSinceSummaryAttempt += 1;
    }
  }

  /**
   * Claims a batch for a background rolling-summary refresh when cadence is reached and no refresh is already running.
   * Returns a generation token along with the batch so stale completions after `reset()` are ignored.
   */
  takeSummaryBatch(sourceLang: string, targetLang: string): { batch: SummaryBatch; token: number } | null {
    if (this.summaryEveryNTurns === 0 || this.summarizing) return null;
    if (this.turnsSinceSummaryAttempt < this.summaryEveryNTurns) return null;
    if (this.pendingForSummary.length === 0) return null;

    const turns = this.pendingForSummary.slice(-this.summaryMaxBatchTurns);
    this.pendingForSummary = [];
    this.turnsSinceSummaryAttempt = 0;
    this.summarizing = true;
    return {
      token: this.generation,
      batch: {
        previousSummary: this._summary,
        turns,
        sourceLang,
        targetLang,
      },
    };
  }

  /** Commits a completed background summary if the session has not been reset since `takeSummaryBatch`. */
  commitSummary(rawSummary: string, token: number): boolean {
    if (token !== this.generation) return false;
    this.summarizing = false;
    const clean = normalizeSummary(rawSummary, this.summaryMaxChars);
    if (!clean) return false;
    this._summary = clean;
    return true;
  }

  /** Releases the in-flight summary lock after an error/timeout without disturbing the existing summary. */
  abortSummary(token: number): void {
    if (token !== this.generation) return;
    this.summarizing = false;
  }

  /** Clears all session memory (called on worker `init` and `dispose`). */
  reset(): void {
    this.generation += 1;
    this.recent = [];
    this.pendingForSummary = [];
    this.turnsSinceSummaryAttempt = 0;
    this.summarizing = false;
    this._summary = '';
  }
}

export interface RefreshSummaryOptions {
  connection: LlmConnection;
  context: LlmSessionContext;
  sourceLang: string;
  targetLang: string;
  background?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  thinkingBudget?: number;
  onReasoningFieldsRefused?: () => void;
  fetchImpl?: typeof fetch;
}

/**
 * Triggers a non-blocking rolling-summary refresh if `context` is due.
 * Resolves to the updated summary when refreshed, or `null` when skipped/failed.
 * Never throws, so callers can safely fire-and-forget without affecting Pass 1.
 */
export async function maybeRefreshRollingSummary(options: RefreshSummaryOptions): Promise<string | null> {
  const claimed = options.context.takeSummaryBatch(options.sourceLang, options.targetLang);
  if (!claimed) return null;
  const { batch, token } = claimed;
  const userContent = formatSummaryInput(batch.previousSummary, batch.turns);
  const summaryBudget = summaryThinkingBudget(userContent.length, options.thinkingBudget);
  try {
    const reply = await translateWithLlm(
      options.connection,
      {
        systemPrompt: buildSummaryPrompt(batch.sourceLang, batch.targetLang, options.background),
        userContent,
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? LLM_SUMMARY_TIMEOUT_MS,
        thinkingBudget: summaryBudget,
        onReasoningFieldsRefused: options.onReasoningFieldsRefused,
      },
      options.fetchImpl,
    );
    return options.context.commitSummary(reply, token) ? options.context.summary : null;
  } catch {
    options.context.abortSummary(token);
    return null;
  }
}
