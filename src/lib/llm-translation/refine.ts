// src/lib/llm-translation/refine.ts
//
// Pass 2 — Background sliding-window translation refinement.
//
// Pass 1 translates each utterance immediately so subtitles stay low-latency.
// Pass 2 runs asynchronously in the background over the last N finalized turns
// (default 4) so the LLM can see full multi-sentence context (crucial for
// Japanese SOV clauses split by VAD, ASR homophones clarified by later turns,
// and rescuing turns that fell back to Chrome Quick Draft / Bing).
//
// Design guardrails:
//   - Strict minimal-edit prompt: only revise turns with genuine meaning,
//     terminology, or fallback errors; never paraphrase already-accurate lines.
//   - Bounded edit window: at most REFINE_WINDOW_TURNS recent turns.
//   - Never blocks Pass 1 and never triggers Pass 1 cooldown on failure.

import { englishLanguageName } from '../language/label';
import { LANG_NAMES } from '../local-inference/prompts';
import { translateWithLlm } from './client';
import type { LlmConnection } from './connection';
import { summaryNote, termsNote, type PromptWords } from './prompt';

/** Number of recent finalized turns inspected together in one Pass 2 window. */
export const REFINE_WINDOW_TURNS = 4;
/** Minimum finalized turns required before Pass 2 runs (1 turn alone has no new context). */
export const REFINE_MIN_TURNS = 2;
/** Trigger Pass 2 automatically after this many new finalized turns. */
export const REFINE_TRIGGER_EVERY = 2;
/** Idle pause (ms) after the last turn before running a trailing Pass 2 check. */
export const REFINE_IDLE_DEBOUNCE_MS = 2_800;
/** Timeout (ms) for background Pass 2 calls (isolated from Pass 1). */
export const REFINE_TIMEOUT_MS = 10_000;
/** Reasoning budget for cross-sentence review on capped-reasoning models (e.g. Gemma-4 / vLLM). */
export const REFINE_THINKING_BUDGET = 128;
/** Cap per turn text sent to Pass 2 so long monologues never bloat the review prompt. */
const REFINE_MAX_TURN_CHARS = 420;

export interface RefineTurnInput {
  /** Segment ref on the conversation leg, used to apply revisions back to the exact row. */
  id: number;
  source: string;
  translation: string;
  /** True when the current translation came from Quick Draft or Bing fallback rather than LLM. */
  isFallback: boolean;
}

export interface RefineEdit {
  id: number;
  text: string;
}

const name = (code: string) => LANG_NAMES[code] || englishLanguageName(code);
const PUNCT_AND_SPACE = /[\s\p{P}\p{S}]+/gu;
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi;

function clip(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Normalized skeleton used to reject pointless punctuation/whitespace-only "edits". */
function skeleton(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(PUNCT_AND_SPACE, '');
}

/** Builds the strict minimal-edit system prompt for Pass 2 contextual review. */
export function buildRefineSystemPrompt(
  sourceLang: string,
  targetLang: string,
  turns: readonly RefineTurnInput[],
  words?: PromptWords,
  summary?: string,
): string {
  const srcName = name(sourceLang);
  const tgtName = name(targetLang);
  const combinedSources = turns.map((t) => t.source).join(' ');
  const parts = [
    `You review recent consecutive live-meeting translations into ${tgtName} (primary source: ${srcName}, may include bilingual utterances).`,
    'Your job is STRICT minimal-edit contextual correction across the whole window:',
    '- ONLY edit a turn if later context reveals a genuine meaning error, wrong subject/negation (e.g. split Japanese sentence), misheard ASR homophone/term, or if the turn is marked [fallback] and needs natural LLM translation.',
    '- NEVER paraphrase, restyle, or make minor wording tweaks to a turn whose meaning is already accurate and natural.',
    '- Keep each edited turn aligned strictly to its own source utterance (do not merge multiple turns into one).',
    '- Output ONLY valid JSON of the form {"edits":[{"id":<number>,"text":"<corrected translation>"}]}. If no turn genuinely needs correction, output {"edits":[]}.',
  ];
  const sum = summaryNote(summary);
  if (sum) parts.push(sum);
  const terms = termsNote(combinedSources, targetLang, words);
  if (terms) parts.push(terms);
  return parts.join('\n');
}

/** Formats the sliding window of turns as compact, ID-tagged XML-like lines. */
export function formatRefineUserContent(turns: readonly RefineTurnInput[]): string {
  const lines = turns.map((t) => {
    const tag = t.isFallback ? ' [fallback]' : '';
    return `[${t.id}]${tag}\nSRC: ${clip(t.source, REFINE_MAX_TURN_CHARS)}\nTR: ${clip(t.translation, REFINE_MAX_TURN_CHARS)}`;
  });
  return `Review these consecutive meeting turns and return ONLY genuinely needed corrections as JSON:\n\n${lines.join('\n\n')}`;
}

/**
 * Parses and validates Pass 2 JSON output against the submitted turns,
 * rejecting malformed JSON, unknown IDs, trivial punctuation-only churn,
 * and runaway multi-turn hallucinations.
 */
export function parseRefineResponse(raw: string, turns: readonly RefineTurnInput[]): RefineEdit[] {
  let cleaned = raw.replace(THINK_BLOCK, '').trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(cleaned);
  if (fenced) cleaned = fenced[1].trim();
  // If the model wrapped JSON with brief prose, extract the outermost object.
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { edits?: unknown }).edits)) {
    return [];
  }

  const byId = new Map(turns.map((t) => [t.id, t]));
  const seen = new Set<number>();
  const out: RefineEdit[] = [];

  for (const item of (parsed as { edits: unknown[] }).edits) {
    if (!item || typeof item !== 'object') continue;
    const id = Number((item as { id?: unknown }).id);
    const rawText = (item as { text?: unknown }).text;
    if (!Number.isInteger(id) || typeof rawText !== 'string') continue;
    if (seen.has(id)) continue;
    const orig = byId.get(id);
    if (!orig) continue;

    const text = rawText.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // Reject exact duplicates and (for non-fallback turns) trivial punctuation-only edits.
    if (text === orig.translation.trim()) continue;
    if (!orig.isFallback && skeleton(text) === skeleton(orig.translation)) continue;
    // Guard against accidentally merging multiple turns into one row.
    const maxAllowed = Math.max(orig.translation.length * 2.8 + 40, orig.source.length * 3.5 + 40);
    if (text.length > maxAllowed) continue;

    seen.add(id);
    out.push({ id, text });
  }

  return out;
}

/** Runs one background Pass 2 refinement call. Never throws: returns [] on any error/abort. */
export async function refineWindowWithLlm(
  connection: LlmConnection,
  args: {
    turns: readonly RefineTurnInput[];
    sourceLang: string;
    targetLang: string;
    words?: PromptWords;
    summary?: string;
    thinkingBudget?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
    onReasoningFieldsRefused?: () => void;
    fetchImpl?: typeof fetch;
  },
): Promise<RefineEdit[]> {
  if (args.turns.length < REFINE_MIN_TURNS) return [];
  const systemPrompt = buildRefineSystemPrompt(args.sourceLang, args.targetLang, args.turns, args.words, args.summary);
  const userContent = formatRefineUserContent(args.turns);
  try {
    const raw = await translateWithLlm(
      connection,
      {
        systemPrompt,
        userContent,
        signal: args.signal,
        timeoutMs: args.timeoutMs ?? REFINE_TIMEOUT_MS,
        thinkingBudget: args.thinkingBudget !== undefined ? Math.max(args.thinkingBudget, REFINE_THINKING_BUDGET) : undefined,
        onReasoningFieldsRefused: args.onReasoningFieldsRefused,
      },
      args.fetchImpl,
    );
    return parseRefineResponse(raw, args.turns);
  } catch {
    return [];
  }
}

/**
 * Per-leg state machine coordinating when Pass 2 runs and tracking the bounded
 * sliding window of recent finalized turns.
 */
export class SlidingRefiner {
  private readonly windowSize: number;
  private readonly triggerEvery: number;
  private turns: RefineTurnInput[] = [];
  private newSinceRun = 0;
  private inFlight = false;

  constructor(options: { windowSize?: number; triggerEvery?: number } = {}) {
    this.windowSize = options.windowSize ?? REFINE_WINDOW_TURNS;
    this.triggerEvery = options.triggerEvery ?? REFINE_TRIGGER_EVERY;
  }

  /** Record a finalized translation turn in the sliding window. */
  record(turn: RefineTurnInput): void {
    const cleanSource = turn.source.trim();
    const cleanTrans = turn.translation.trim();
    if (!cleanSource || !cleanTrans) return;
    this.turns.push({ ...turn, source: cleanSource, translation: cleanTrans });
    if (this.turns.length > this.windowSize) {
      this.turns.splice(0, this.turns.length - this.windowSize);
    }
    this.newSinceRun += 1;
  }

  /** Whether Pass 2 should fire now for either a newly arrived turn or an idle pause. */
  shouldTrigger(reason: 'turn' | 'idle'): boolean {
    if (this.inFlight || this.turns.length < REFINE_MIN_TURNS) return false;
    if (this.newSinceRun <= 0) return false;
    if (reason === 'idle') return true;
    const hasFallback = this.turns.some((t) => t.isFallback);
    return this.newSinceRun >= this.triggerEvery || hasFallback;
  }

  /** Marks a Pass 2 call in flight and returns a frozen snapshot of the current window. */
  beginRun(): RefineTurnInput[] | null {
    if (this.inFlight || this.turns.length < REFINE_MIN_TURNS) return null;
    this.inFlight = true;
    this.newSinceRun = 0;
    return this.turns.map((t) => ({ ...t }));
  }

  /** Completes the in-flight Pass 2 call and updates stored turns for any accepted edits. */
  finishRun(edits: readonly RefineEdit[]): RefineEdit[] {
    this.inFlight = false;
    const applied: RefineEdit[] = [];
    if (edits.length === 0) return applied;
    const byId = new Map(this.turns.map((t) => [t.id, t]));
    for (const edit of edits) {
      const target = byId.get(edit.id);
      if (!target) continue;
      if (target.translation === edit.text && !target.isFallback) continue;
      target.translation = edit.text;
      target.isFallback = false;
      applied.push(edit);
    }
    return applied;
  }

  /** True if another turn arrived while Pass 2 was running (for follow-up scheduling). */
  hasPendingTurns(): boolean {
    return this.newSinceRun > 0;
  }

  /** Clear state on session end/reset. */
  reset(): void {
    this.turns = [];
    this.newSinceRun = 0;
    this.inFlight = false;
  }
}
