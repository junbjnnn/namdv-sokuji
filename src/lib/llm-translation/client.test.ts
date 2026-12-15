import { describe, expect, it, vi } from 'vitest';
import { LlmTranslateError, translateWithLlm } from './client';

const conn = { baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', apiKey: 'test-key-123456' };
const req = { systemPrompt: 'Translate.', userContent: '<transcript>Hello</transcript>' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('a translation through the user\'s LLM API', () => {
  it('posts the prompt and the transcript to /chat/completions with the key, and answers the content', async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: '  Xin chào  ' } }] }));
    await expect(translateWithLlm(conn, req, fetchImpl as unknown as typeof fetch)).resolves.toBe('Xin chào');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key-123456');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.messages).toEqual([
      { role: 'system', content: 'Translate.' },
      { role: 'user', content: '<transcript>Hello</transcript>' },
    ]);
  });

  it('prepends sliding-window history messages between system and the latest user utterance', async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: 'Vấn đề đó đổi sang thứ Ba.' } }] }));
    await translateWithLlm(conn, {
      systemPrompt: 'Translate.',
      history: [
        { role: 'user', content: 'ジェバニーのリリースについてです。' },
        { role: 'assistant', content: 'Về việc phát hành Gevanni.' },
      ],
      userContent: 'それは火曜日に変わりました。',
    }, fetchImpl as unknown as typeof fetch);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.messages).toEqual([
      { role: 'system', content: 'Translate.' },
      { role: 'user', content: 'ジェバニーのリリースについてです。' },
      { role: 'assistant', content: 'Về việc phát hành Gevanni.' },
      { role: 'user', content: 'それは火曜日に変わりました。' },
    ]);
  });

  it('sends no Authorization header without a key (a local server)', async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: 'ok' } }] }));
    await translateWithLlm({ ...conn, apiKey: '' }, req, fetchImpl as unknown as typeof fetch);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("drops a reasoning model's <think> block", async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: '<think>hmm</think>\nBonjour' } }] }));
    await expect(translateWithLlm(conn, req, fetchImpl as unknown as typeof fetch)).resolves.toBe('Bonjour');
  });

  it.each([
    [401, 'auth'], [403, 'auth'], [429, 'rate_limit'], [404, 'model'], [500, 'unknown'],
  ] as const)('HTTP %i is a %s failure, with the service\'s words', async (status, kind) => {
    const fetchImpl = vi.fn(async () => json(status, { error: { message: 'said so' } }));
    const err = await translateWithLlm(conn, req, fetchImpl as unknown as typeof fetch).catch((e) => e);
    expect(err).toBeInstanceOf(LlmTranslateError);
    expect(err.kind).toBe(kind);
    expect(err.message).toBe(`HTTP ${status}: said so`);
  });

  it('a failed fetch is a network failure; an answer without content is an empty one', async () => {
    const down = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect((await translateWithLlm(conn, req, down as unknown as typeof fetch).catch((e) => e)).kind).toBe('network');
    const empty = vi.fn(async () => json(200, { choices: [] }));
    expect((await translateWithLlm(conn, req, empty as unknown as typeof fetch).catch((e) => e)).kind).toBe('empty');
  });
});

describe('the time limit', () => {
  /** A fetch that never answers until its signal aborts, as a stalled server. */
  const stalled = vi.fn((_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));

  it('gives up with a timeout error when the server does not answer in time', async () => {
    vi.useFakeTimers();
    try {
      const pending = translateWithLlm(conn, { ...req, timeoutMs: 10_000 }, stalled as unknown as typeof fetch).catch((e) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      const err = await pending;
      expect(err).toBeInstanceOf(LlmTranslateError);
      expect(err.kind).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it("the caller's abort stays an abort, not a timeout", async () => {
    const caller = new AbortController();
    const pending = translateWithLlm(conn, { ...req, timeoutMs: 10_000, signal: caller.signal }, stalled as unknown as typeof fetch).catch((e) => e);
    caller.abort();
    expect((await pending).name).toBe('AbortError');
  });
});

describe('the reasoning budget', () => {
  it('sends thinking_token_budget with reasoning_effort none at temperature 0', async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: 'ok' } }] }));
    await translateWithLlm(conn, { ...req, thinkingBudget: 64 }, fetchImpl as unknown as typeof fetch);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ thinking_token_budget: 64, reasoning_effort: 'none', temperature: 0 });
  });

  it('asks once more without the fields when the service refuses them (HTTP 400), and says so', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(400, { error: { message: 'Unrecognized request argument supplied: thinking_token_budget' } }))
      .mockResolvedValueOnce(json(200, { choices: [{ message: { content: 'Xin chào' } }] }));
    const refused = vi.fn();
    const out = await translateWithLlm(conn, { ...req, thinkingBudget: 64, onReasoningFieldsRefused: refused }, fetchImpl as unknown as typeof fetch);
    expect(out).toBe('Xin chào');
    expect(refused).toHaveBeenCalledTimes(1);
    const second = JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(second.thinking_token_budget).toBeUndefined();
    expect(second.reasoning_effort).toBeUndefined();
  });

  it('retries once with a wider reasoning budget when a capped model stops with empty content on a real utterance', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json(200, { choices: [{ message: { content: null } }] }))
      .mockResolvedValueOnce(json(200, { choices: [{ message: { content: 'Vâng, tôi hiểu rồi.' } }] }));
    const out = await translateWithLlm(
      conn,
      { systemPrompt: 'Translate.', userContent: 'わかりました。じゃあそちらは来週水曜までに準備します。', thinkingBudget: 64 },
      fetchImpl as unknown as typeof fetch,
    );
    expect(out).toBe('Vâng, tôi hiểu rồi.');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    const second = JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(first.thinking_token_budget).toBe(64);
    expect(second.thinking_token_budget).toBe(128);
  });

  it('does not retry when the model replied with a bracketed noise remark or on a very short utterance', async () => {
    const remarkFetch = vi.fn().mockResolvedValue(json(200, { choices: [{ message: { content: '（無音）' } }] }));
    await expect(
      translateWithLlm(
        conn,
        { systemPrompt: 'Translate.', userContent: 'これはテスト用の十分長い文章です。', thinkingBudget: 64 },
        remarkFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ kind: 'empty', isRemarkDrop: true });
    expect(remarkFetch).toHaveBeenCalledTimes(1);

    const apologyFetch = vi.fn().mockResolvedValue(
      json(200, { choices: [{ message: { content: '申し訳ありませんが、内容がはっきり聞き取れませんでした。' } }] }),
    );
    await expect(
      translateWithLlm(
        conn,
        {
          systemPrompt: 'Translate.',
          userContent: '<context>\n- テスト → test\n</context>\n<translate>\nchúng ông như là tất anh asas\n</translate>',
          thinkingBudget: 64,
        },
        apologyFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ kind: 'empty', isRemarkDrop: true });
    expect(apologyFetch).toHaveBeenCalledTimes(1);

    const shortFetch = vi.fn().mockResolvedValue(json(200, { choices: [{ message: { content: null } }] }));
    await expect(
      translateWithLlm(
        conn,
        { systemPrompt: 'Translate.', userContent: 'えーっと', thinkingBudget: 64 },
        shortFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ kind: 'empty' });
    expect(shortFetch).toHaveBeenCalledTimes(1);
    const shortWrappedFetch = vi.fn().mockResolvedValue(json(200, { choices: [{ message: { content: null } }] }));
    await expect(
      translateWithLlm(
        conn,
        {
          systemPrompt: 'Translate.',
          userContent: '<context>\n- ジェバニーの移行について → Về việc chuyển đổi Gevanni\n</context>\n<translate>\nえーっと\n</translate>',
          thinkingBudget: 64,
        },
        shortWrappedFetch as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ kind: 'empty' });
    expect(shortWrappedFetch).toHaveBeenCalledTimes(1);
  });

  it('sends no reasoning fields without a budget', async () => {
    const fetchImpl = vi.fn(async () => json(200, { choices: [{ message: { content: 'ok' } }] }));
    await translateWithLlm(conn, req, fetchImpl as unknown as typeof fetch);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.thinking_token_budget).toBeUndefined();
    expect(body.temperature).toBe(0.2);
  });
});
