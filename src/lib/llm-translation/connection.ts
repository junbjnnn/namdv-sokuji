// src/lib/llm-translation/connection.ts
//
// The user's own LLM API for the translation stage (BYOK): any service that
// speaks OpenAI's `POST /chat/completions` — OpenAI, OpenRouter, Groq,
// DeepSeek, Ollama, LM Studio… Pure: the store keeps the values, the worker
// and the settings card read them through these helpers.

/** What a translation through the user's LLM API needs. The key may be empty (a local server takes none). */
export interface LlmConnection {
  baseUrl: string;
  model: string;
  apiKey: string;
}

/**
 * What the translation worker does with a sentence the LLM API did not translate: Bing translates it, or nothing does
 * (a quick draft is already on screen and stays — `chromeTranslator.ts`).
 */
export type LlmFallback = 'bing' | 'none';
/** The worker's init: the connection, and its fallback. */
export type LlmWorkerOptions = LlmConnection & {
  fallback?: LlmFallback;
  /** vLLM's `thinking_token_budget` (with `reasoning_effort: none`, temperature 0); absent: the service's own reasoning. */
  thinkingBudget?: number;
  /** The session's word list, filtered per sentence into the prompt (`prompt.ts`). */
  words?: import('./prompt').PromptWords;
};

export const EMPTY_LLM_CONNECTION: LlmConnection = { baseUrl: '', model: '', apiKey: '' };

/** The line-up's id for this translation service, beside `bing`. */
export const LLM_LINEUP_ID = 'llm_api';
/** The model-manifest entry the translation engine loads for it. */
export const LLM_TRANSLATOR_MODEL_ID = 'llm-api-translator';

/**
 * How long one sentence waits for the LLM API before its fallback (the quick draft, or Bing): a meeting cannot wait
 * longer. With a 64-token reasoning budget a sentence takes ~0.7 s (p90 ~1 s) on the measured self-hosted server.
 */
export const LLM_REQUEST_TIMEOUT_MS = 5_000;
/** The reasoning budget a new setup starts with: measured on real meetings as the speed/quality balance for translation. */
export const DEFAULT_THINKING_BUDGET = 64;
/** After a failure, how long sentences go straight to Bing before the LLM API is tried again. */
export const LLM_FALLBACK_COOLDOWN_MS = 30_000;

/** The base URL as typed, trimmed and without trailing slashes; null when it is not an http(s) URL. */
export function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.search || url.hash) return null;
  return trimmed;
}

/** Whether a session could start on it: a usable base URL and a model name. */
export function isLlmConnectionComplete(c: LlmConnection): boolean {
  return normalizeBaseUrl(c.baseUrl) !== null && c.model.trim() !== '';
}

/** The chat-completions endpoint under a base URL; a base URL that already names it is taken as it is. */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error('The LLM API base URL is not an http(s) URL.');
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
}

/** The extension host-permission pattern covering the base URL's origin (`https://api.openai.com/*`). */
export function originPattern(baseUrl: string): string | null {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return null;
  const url = new URL(base);
  // Match patterns take no port: the host covers every port on it.
  return `${url.protocol}//${url.hostname}/*`;
}

/** Whether the connection would send a non-empty API key over plain http:// to a non-localhost host. */
export function isCleartextRemoteKey(c: LlmConnection): boolean {
  if (!c.apiKey.trim()) return false;
  const base = normalizeBaseUrl(c.baseUrl);
  if (!base) return false;
  const url = new URL(base);
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.toLowerCase();
  return host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1';
}
