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
  isLlmConnectionComplete, LLM_FALLBACK_COOLDOWN_MS, LLM_REQUEST_TIMEOUT_MS, type LlmConnection, type LlmFallback,
  type LlmWorkerOptions,
} from '../../llm-translation/connection';
import { BingTranslatorClient } from '../../bing-translator';
import { isSupportedByBing } from '../../bing-translator/languageMap';
import { buildMeetingPrompt, termsNote, type PromptWords } from '../../llm-translation/prompt';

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
  | { type: 'dispose' };

type OutMessage =
  | { type: 'ready'; device: string; loadTimeMs: number }
  | {
      type: 'result'; id: string; sourceText: string; translatedText: string; inferenceTimeMs: number; systemPrompt: string;
      /** Bing translated this sentence: why the LLM API did not ('cooldown': it failed moments ago and was not asked). */
      fallback?: { to: 'bing'; reason: LlmErrorKind | 'cooldown' };
    }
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
      thinkingBudget = msg.llm.thinkingBudget;
      words = msg.llm.words;
      sourceLang = msg.sourceLang;
      targetLang = msg.targetLang;
      inflight = new AbortController();
      llmSkippedUntil = 0;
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
      // The default prompt (Simple mode: `wrapTranscript`) gives way to the meeting prompt, built for this sentence with
      // the terms it mentions; the user's own prompt (Advanced mode) is kept, with those terms after it.
      const own = !msg.wrapTranscript && msg.systemPrompt?.trim() ? msg.systemPrompt : null;
      const terms = own ? termsNote(msg.text, tgt, words) : '';
      const systemPrompt = own ? (terms ? `${own}\n\n${terms}` : own) : buildMeetingPrompt(src, tgt, msg.text, words);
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
        const text = await viaBing(msg.text, src, tgt);
        if (signal.aborted) return;
        if (text) { done(text, { to: 'bing', reason: 'cooldown' }); return; }
      }
      try {
        const translatedText = await translateWithLlm(connection, {
          systemPrompt,
          userContent: msg.text,
          signal,
          timeoutMs: LLM_REQUEST_TIMEOUT_MS,
          thinkingBudget,
          onReasoningFieldsRefused: () => { thinkingBudget = undefined; },
        });
        llmSkippedUntil = 0;
        done(translatedText);
      } catch (err) {
        if (signal.aborted) return;
        const kind: LlmErrorKind = err instanceof LlmTranslateError ? err.kind : 'unknown';
        llmSkippedUntil = performance.now() + LLM_FALLBACK_COOLDOWN_MS;
        const text = fallback === 'bing' ? await viaBing(msg.text, src, tgt) : null;
        if (signal.aborted) return;
        if (text) { done(text, { to: 'bing', reason: kind }); return; }
        const raw = err instanceof Error ? err.message : String(err);
        post({ type: 'error', id: msg.id, error: `[llm:${kind}] ${raw}` });
      }
      break;
    }

    case 'dispose': {
      inflight.abort();
      connection = null;
      post({ type: 'disposed' });
      break;
    }
  }
};
