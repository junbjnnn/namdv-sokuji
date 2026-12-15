/// <reference lib="webworker" />
// Translation through the user's own OpenAI-compatible LLM API (BYOK). Speaks
// the protocol TranslationEngine uses with every translation worker:
//   in:  'init' { sourceLang, targetLang, llm } · 'translate' { id, text, sourceLang?, targetLang?, systemPrompt, wrapTranscript } · 'dispose'
//   out: 'ready' · 'result' (with `fallback` when Bing translated it) · 'error' (tagged `[llm:<kind>]`, read by the
//        local adapter) · 'disposed'
//
// A meeting cannot wait: a sentence the LLM API has not translated within LLM_REQUEST_TIMEOUT_MS, or that it failed,
// is translated by Bing instead, and for LLM_FALLBACK_COOLDOWN_MS after that every sentence goes to Bing directly, so a
// server that is down costs one sentence ten seconds, not every sentence.

import { translateWithLlm, LlmTranslateError, type LlmErrorKind } from '../../llm-translation/client';
import {
  DEFAULT_THINKING_BUDGET, isLlmConnectionComplete, LLM_FALLBACK_COOLDOWN_MS, LLM_REQUEST_TIMEOUT_MS, type LlmConnection, type LlmFallback,
  type LlmWorkerOptions,
} from '../../llm-translation/connection';
import { BingTranslatorClient } from '../../bing-translator';
import { isSupportedByBing } from '../../bing-translator/languageMap';
import { buildMeetingPrompt, CONTEXT_TAGS_RULE, summaryNote, termsNote, type PromptWords } from '../../llm-translation/prompt';
import { collapseAsrRepetition, formatTranslationInput, isContextCopyLeak, LlmSessionContext, maybeRefreshRollingSummary } from '../../llm-translation/context';
import { refineWindowWithLlm, type RefineEdit, type RefineTurnInput } from '../../llm-translation/refine';

type InMessage =
  | { type: 'init'; sourceLang: string; targetLang: string; llm?: LlmWorkerOptions }
  | {
      type: 'translate';
      id: string;
      text: string;
      sourceLang?: string;
      targetLang?: string;
      systemPrompt?: string;
      wrapTranscript?: boolean;
    }
  | {
      type: 'refine';
      id: string;
      turns: RefineTurnInput[];
      sourceLang?: string;
      targetLang?: string;
    }
  | { type: 'dispose' };

type OutMessage =
  | { type: 'ready'; device: string; loadTimeMs: number }
  | {
      type: 'result'; id: string; sourceText: string; translatedText: string; inferenceTimeMs: number; systemPrompt: string;
      /** Bing translated this sentence: why the LLM API did not ('cooldown': it failed moments ago and was not asked). */
      fallback?: { to: 'bing'; reason: LlmErrorKind | 'cooldown' };
    }
  | { type: 'refine_result'; id: string; edits: RefineEdit[] }
  | { type: 'error'; id?: string; error: string }
  | { type: 'disposed' };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let connection: LlmConnection | null = null;
/** 'none' while the page shows a quick draft for every sentence: a failure then keeps the draft, and costs no Bing call. */
let fallback: LlmFallback = 'bing';
/** The reasoning budget sent with each request; dropped for the session once the service refuses the fields. */
let thinkingBudget: number | undefined;
/** The session's word list, filtered into each sentence's prompt. */
let words: PromptWords | undefined;
let sourceLang = '';
let targetLang = '';
/** Aborted on dispose, so a request still in flight does not answer a disposed engine. */
let inflight = new AbortController();
/** Bing, made on the first fallback; its token is kept between sentences. */
let bing: BingTranslatorClient | null = null;
/** Until when sentences skip the LLM API after a failure (performance.now() time). */
let llmSkippedUntil = 0;
/** Session-scoped sliding window + background rolling summary; cleared on init and dispose. */
const sessionContext = new LlmSessionContext();

/** Bing's translation, or null when Bing cannot translate this pair or failed too. */
async function viaBing(text: string, src: string, tgt: string): Promise<string | null> {
  if (!isSupportedByBing(src) || !isSupportedByBing(tgt)) return null;
  bing ??= new BingTranslatorClient();
  try {
    return (await bing.translate(text, src, tgt)).translatedText || null;
  } catch {
    return null;
  }
}

function post(msg: OutMessage) {
  ctx.postMessage(msg);
}

ctx.onmessage = async (event: MessageEvent<InMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init': {
      const start = performance.now();
      if (!msg.llm || !isLlmConnectionComplete(msg.llm)) {
        post({ type: 'error', error: '[llm:config] The LLM API needs a base URL and a model.' });
        return;
      }
      connection = msg.llm;
      fallback = msg.llm.fallback ?? 'bing';
      thinkingBudget = msg.llm.thinkingBudget ?? DEFAULT_THINKING_BUDGET;
      words = msg.llm.words;
      sourceLang = msg.sourceLang;
      targetLang = msg.targetLang;
      inflight.abort();
      inflight = new AbortController();
      llmSkippedUntil = 0;
      sessionContext.reset();
      post({ type: 'ready', device: 'cloud', loadTimeMs: performance.now() - start });
      break;
    }

    case 'translate': {
      if (!connection) {
        post({ type: 'error', id: msg.id, error: '[llm:config] worker not initialized' });
        return;
      }
      const src = msg.sourceLang ?? sourceLang;
      const tgt = msg.targetLang ?? targetLang;
      // Collapse runaway ASR repetition loops ("設定、設定、設定…") before building prompt or sending to LLM.
      const cleanText = collapseAsrRepetition(msg.text);
      const recentTurns = sessionContext.recentTurns(src, tgt);
      const recentSources = sessionContext.recentSources(src, tgt);
      const summary = sessionContext.summary;
      const hasContext = recentTurns.length > 0;
      const userContent = formatTranslationInput(cleanText, recentTurns);
      // The default prompt (Simple mode: `wrapTranscript`) gives way to the meeting prompt, built for this sentence with
      // the rolling summary and active terms; the user's own prompt (Advanced mode) is kept, with those lines after it.
      const own = !msg.wrapTranscript && msg.systemPrompt?.trim() ? msg.systemPrompt : null;
      const buildSystemPrompt = (useContext: boolean): string => {
        const useSummary = useContext ? summary : '';
        const useSources = useContext ? recentSources : undefined;
        if (own) {
          const addendum = [useContext ? CONTEXT_TAGS_RULE : '', summaryNote(useSummary), termsNote(cleanText, tgt, words, useSources)]
            .filter(Boolean)
            .join('\n');
          return addendum ? `${own}\n\n${addendum}` : own;
        }
        return buildMeetingPrompt(src, tgt, cleanText, words, { summary: useSummary, recentSources: useSources, hasContext: useContext });
      };
      const systemPrompt = buildSystemPrompt(hasContext);
      const start = performance.now();
      const done = (translatedText: string, fallback?: { to: 'bing'; reason: LlmErrorKind | 'cooldown' }) => post({
        type: 'result', id: msg.id, sourceText: msg.text, translatedText, inferenceTimeMs: performance.now() - start, systemPrompt,
        ...(fallback ? { fallback } : {}),
      });
      const signal = inflight.signal;
      // The LLM API failed moments ago: straight to the fallback, while it recovers — or, with a draft on screen, no
      // answer at once, so the draft stays without a wait.
      if (performance.now() < llmSkippedUntil) {
        if (fallback === 'none') {
          post({ type: 'error', id: msg.id, error: '[llm:cooldown] The LLM API failed moments ago; it is tried again shortly.' });
          return;
        }
        const text = await viaBing(cleanText, src, tgt);
        if (signal.aborted) return;
        if (text) {
          sessionContext.record({ source: cleanText, translation: text, sourceLang: src, targetLang: tgt });
          done(text, { to: 'bing', reason: 'cooldown' });
          return;
        }
      }
      try {
        let translatedText = collapseAsrRepetition(await translateWithLlm(connection, {
          systemPrompt,
          userContent,
          signal,
          timeoutMs: LLM_REQUEST_TIMEOUT_MS,
          thinkingBudget,
          onReasoningFieldsRefused: () => { thinkingBudget = undefined; },
        }));
        // If the model ignored `<translate>` on garbled ASR and copied a prior turn from `<context>`,
        // retry once without `<context>` so stale context never echoes into the current subtitle.
        if (hasContext && isContextCopyLeak(cleanText, translatedText, recentTurns)) {
          translatedText = collapseAsrRepetition(await translateWithLlm(connection, {
            systemPrompt: buildSystemPrompt(false),
            userContent: cleanText,
            signal,
            timeoutMs: LLM_REQUEST_TIMEOUT_MS,
            thinkingBudget,
            onReasoningFieldsRefused: () => { thinkingBudget = undefined; },
          }));
          if (isContextCopyLeak(cleanText, translatedText, recentTurns)) {
            done('');
            break;
          }
        }
        llmSkippedUntil = 0;
        sessionContext.record({ source: cleanText, translation: translatedText, sourceLang: src, targetLang: tgt });
        done(translatedText);
        // Non-blocking background summary refresh: failures stay isolated and never trip Pass 1 fallback.
        void maybeRefreshRollingSummary({
          connection,
          context: sessionContext,
          sourceLang: src,
          targetLang: tgt,
          background: words?.background,
          signal,
          thinkingBudget,
          onReasoningFieldsRefused: () => { thinkingBudget = undefined; },
        });
      } catch (err) {
        if (signal.aborted) return;
        // When the model intentionally judged the utterance as unintelligible noise/meta-remark,
        // leave the source unpaired without triggering Bing fallback or polluting session context.
        if (err instanceof LlmTranslateError && err.isRemarkDrop) {
          done('');
          break;
        }
        const kind: LlmErrorKind = err instanceof LlmTranslateError ? err.kind : 'unknown';
        // An empty reply (noise/garbled utterance or reasoning cutoff) does not mean the server is down.
        if (kind !== 'empty') {
          llmSkippedUntil = performance.now() + LLM_FALLBACK_COOLDOWN_MS;
        }
        const text = fallback === 'bing' ? await viaBing(cleanText, src, tgt) : null;
        if (signal.aborted) return;
        if (text) {
          sessionContext.record({ source: cleanText, translation: text, sourceLang: src, targetLang: tgt });
          done(text, { to: 'bing', reason: kind });
          return;
        }
        const raw = err instanceof Error ? err.message : String(err);
        post({ type: 'error', id: msg.id, error: `[llm:${kind}] ${raw}` });
      }
      break;
    }

    case 'refine': {
      // Background Pass 2 refinement: never blocks Pass 1 translate calls and
      // never trips Pass 1 fallback cooldown on failure/timeout.
      const conn = connection;
      const signal = inflight.signal;
      const id = msg.id;
      if (!conn || signal.aborted || performance.now() < llmSkippedUntil) {
        post({ type: 'refine_result', id, edits: [] });
        break;
      }
      const src = msg.sourceLang ?? sourceLang;
      const tgt = msg.targetLang ?? targetLang;
      const summary = sessionContext.summary;
      void refineWindowWithLlm(conn, {
        turns: msg.turns,
        sourceLang: src,
        targetLang: tgt,
        words,
        summary,
        thinkingBudget,
        signal,
        onReasoningFieldsRefused: () => { thinkingBudget = undefined; },
      }).then((edits) => {
        if (!signal.aborted) post({ type: 'refine_result', id, edits });
      });
      break;
    }

    case 'dispose': {
      inflight.abort();
      connection = null;
      sessionContext.reset();
      post({ type: 'disposed' });
      break;
    }
  }
};
