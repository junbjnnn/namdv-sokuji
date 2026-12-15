// src/lib/llm-translation/client.ts
//
// One translation through the user's OpenAI-compatible LLM API. Runs in the
// translation worker and in the settings card's "Test" button; it reads no
// store and reports nothing: a failure is thrown as an `LlmTranslateError`
// whose `kind` the caller puts into words.
import { chatCompletionsUrl, type LlmConnection } from './connection';
import { withoutRemark } from './prompt';

export type LlmErrorKind = 'auth' | 'rate_limit' | 'model' | 'network' | 'timeout' | 'empty' | 'unknown';

export class LlmTranslateError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    /** True when the model intentionally replied with a noise/inaudible meta-remark rather than failing. */
    readonly isRemarkDrop = false,
  ) {
    super(message);
    this.name = 'LlmTranslateError';
  }
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmTranslateRequest {
  systemPrompt: string;
  /** Optional prior turns (user/assistant pairs) giving the model sliding conversation context. */
  history?: readonly ChatMessage[];
  /** The user message: the transcript, wrapped or not as the prompt expects. */
  userContent: string;
  signal?: AbortSignal;
  /** Give up after this long (the whole request, body included) with a `timeout` error. */
  timeoutMs?: number;
  /** Cap the model's reasoning (vLLM `thinking_token_budget`, `reasoning_effort: none`, temperature 0). */
  thinkingBudget?: number;
  /** Called when the service refused those reasoning fields (HTTP 400) and the request went again without them. */
  onReasoningFieldsRefused?: () => void;
}

interface ChatCompletionBody {
  choices?: Array<{ message?: { content?: unknown } }>;
  error?: { message?: unknown } | string;
}

/** Reasoning budget used on the single retry when a capped-reasoning model stops with empty content. */
const EMPTY_RETRY_MIN_BUDGET = 128;
/** Minimum non-whitespace length of a real utterance worth retrying after an empty capped-reasoning reply. */
const EMPTY_RETRY_MIN_CHARS = 8;

/** Extracts the actual utterance text (unwrapping `<translate>…</translate>` when context tags are present). */
function extractUtterance(userContent: string): string {
  const match = userContent.match(/<translate>\s*([\s\S]*?)\s*<\/translate>/);
  return match ? match[1] : userContent;
}

/** Counts non-whitespace chars of the actual utterance (unwrapping `<translate>…</translate>` when context tags are present). */
function utteranceChars(userContent: string): number {
  return extractUtterance(userContent).replace(/\s+/g, '').length;
}

class EmptyContentError extends LlmTranslateError {
  constructor(readonly retryable: boolean) {
    super('empty', 'The LLM API answered without a translation.', !retryable);
  }
}
/** A reasoning model's thoughts, when the service leaves them in the content. */
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi;

/** The service's own error text, when its body carries one. */
function errorText(body: ChatCompletionBody | null): string | null {
  if (!body?.error) return null;
  if (typeof body.error === 'string') return body.error;
  return typeof body.error.message === 'string' ? body.error.message : null;
}

function kindOfStatus(status: number): LlmErrorKind {
  if (status === 400) return 'unknown';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status === 404) return 'model';
  return 'unknown';
}

/** The translated text, or an `LlmTranslateError` saying why there is none. */
export async function translateWithLlm(
  connection: LlmConnection,
  request: LlmTranslateRequest,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = connection.apiKey.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  // One signal for the caller's abort and the time limit, told apart afterwards.
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (request.signal?.aborted) controller.abort();
  request.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = request.timeoutMs !== undefined
    ? setTimeout(() => { timedOut = true; controller.abort(); }, request.timeoutMs)
    : undefined;
  const late = () => new LlmTranslateError('timeout', `The LLM API did not answer within ${request.timeoutMs} ms.`);
  try {
    try {
      return await send(connection, request, headers, controller.signal, fetchImpl, request.thinkingBudget);
    } catch (err) {
      // A service that does not know the reasoning fields (OpenAI's own API) answers 400: once more without them.
      if (request.thinkingBudget !== undefined && err instanceof LlmTranslateError && err.message.startsWith('HTTP 400')) {
        request.onReasoningFieldsRefused?.();
        return await send(connection, request, headers, controller.signal, fetchImpl, undefined);
      }
      // A reasoning model capped at a small thinking budget (e.g. 64 tokens on vLLM/Gemma-4) occasionally hits the cap
      // and stops with `content: null` on a real utterance: retry once within the same timeout with a wider budget.
      if (
        request.thinkingBudget !== undefined
        && err instanceof EmptyContentError
        && err.retryable
        && utteranceChars(request.userContent) >= EMPTY_RETRY_MIN_CHARS
        && !controller.signal.aborted
      ) {
        const widerBudget = Math.max(request.thinkingBudget * 2, EMPTY_RETRY_MIN_BUDGET);
        return await send(connection, request, headers, controller.signal, fetchImpl, widerBudget);
      }
      throw err;
    }
  } catch (err) {
    if (timedOut) throw late();
    throw err;
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', onAbort);
  }
}

async function send(
  connection: LlmConnection,
  request: LlmTranslateRequest,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  thinkingBudget: number | undefined,
): Promise<string> {
  const reasoning = thinkingBudget !== undefined
    ? { temperature: 0, reasoning_effort: 'none', thinking_token_budget: thinkingBudget }
    : { temperature: 0.2 };
  let response: Response;
  try {
    response = await fetchImpl(chatCompletionsUrl(connection.baseUrl), {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: connection.model.trim(),
        ...reasoning,
        stream: false,
        messages: [
          { role: 'system', content: request.systemPrompt },
          ...(request.history ?? []),
          { role: 'user', content: request.userContent },
        ],
      }),
    });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'AbortError') throw err;
    // A refused connection, a CORS refusal and a host the extension may not reach all land here.
    const detail = err instanceof Error ? err.message : String(err);
    throw new LlmTranslateError('network', `Could not reach the LLM API: ${detail}`);
  }
  const body = (await response.json().catch((err) => {
    if (signal.aborted) throw err;
    return null;
  })) as ChatCompletionBody | null;
  if (!response.ok) {
    const said = errorText(body);
    throw new LlmTranslateError(kindOfStatus(response.status), `HTTP ${response.status}${said ? `: ${said}` : ''}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  const raw = typeof content === 'string' ? content.replace(THINK_BLOCK, '').trim() : '';
  if (!raw) throw new EmptyContentError(true);
  const text = withoutRemark(raw, extractUtterance(request.userContent));
  if (!text) throw new EmptyContentError(false);
  return text;
}
