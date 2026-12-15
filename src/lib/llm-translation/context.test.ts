import { describe, expect, it, vi } from 'vitest';
import {
  buildSummaryPrompt,
  collapseAsrRepetition,
  formatSummaryInput,
  formatTranslationInput,
  isContextCopyLeak,
  isSubstantiveTurn,
  LlmSessionContext,
  maybeRefreshRollingSummary,
  normalizeSummary,
  summaryThinkingBudget,
} from './context';

const conn = { baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-test' };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('ASR loop guard and backchannel filter', () => {
  it('collapses runaway ASR repetition loops while keeping real speech before the loop', () => {
    const loop = 'これなんか申請しなきゃいけないんですか?あ、多分、設定、設定、設定、設定、設定、設定、設定';
    expect(collapseAsrRepetition(loop)).toBe('これなんか申請しなきゃいけないんですか?あ、多分、設定');
    expect(collapseAsrRepetition('えっと, sổn, sổn, sổn, sổn, sổn, sổn')).toBe('えっと, sổn');
    expect(collapseAsrRepetition('あっあっあっあっあっあっ')).toBe('あっ');
    // Normal doubles/triples stay untouched.
    expect(collapseAsrRepetition('はい、はい、わかりました。')).toBe('はい、はい、わかりました。');
  });

  it('collapses multi-word phrase loops, truncated loop tails, and monotonic counting hallucinations', () => {
    // 2-word Vietnamese phrase loop with truncated tail ("cái")
    expect(
      collapseAsrRepetition('Tôi không lấy cũng không ra, cái gì, cái gì, cái gì, cái gì, cái gì, cái gì, cái'),
    ).toBe('Tôi không lấy cũng không ra, cái gì');
    // 5-word Vietnamese phrase loop with spaces and truncated tail ("không có")
    expect(
      collapseAsrRepetition('chưa có gì cả lắm, không có gì cả, không có gì cả lắm, không có gì cả lắm, không có gì cả lắm, không có gì cả lắm, không có'),
    ).toBe('chưa có gì cả lắm, không có gì cả, không có gì cả lắm');
    // Space-only multi-word loop (4-word "cái gì đó là" repeated 5x)
    expect(
      collapseAsrRepetition('so với cái gì đó là cái gì đó là cái gì đó là cái gì đó là cái gì đó là'),
    ).toBe('so với cái gì đó là');
    // Real meeting loop: 5-word cycle "cái gì đó đó là" repeated 5x
    expect(
      collapseAsrRepetition('so với cái gì đó đó là cái gì đó đó là cái gì đó đó là cái gì đó đó là cái gì đó đó là'),
    ).toBe('so với cái gì đó đó là');
    // Monotonic counting hallucination (6..25)
    expect(
      collapseAsrRepetition('tháng 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,'),
    ).toBe('tháng 6');
    // Short legitimate counts and non-consecutive numbers stay untouched.
    expect(collapseAsrRepetition('1, 2, 3, 4, 5')).toBe('1, 2, 3, 4, 5');
    expect(collapseAsrRepetition('100, 1000, 1200, 1500, 1800, 1900, 1010')).toBe('100, 1000, 1200, 1500, 1800, 1900, 1010');
    // Legitimate 2x phrase repetition stays untouched.
    expect(collapseAsrRepetition('chúng tôi sẽ kiểm tra lại, kiểm tra lại trong tuần sau')).toBe('chúng tôi sẽ kiểm tra lại, kiểm tra lại trong tuần sau');
  });

  it('detects verbatim <context> copy leaks without flagging genuine repeated utterances', () => {
    const recent = [
      {
        source: 'giúy giúp dịch, dịch ma cổ dịch',
        translation: 'ごめんなさい、翻訳を手伝ってください。翻訳、マコジ。',
        sourceLang: 'vi',
        targetLang: 'ja',
      },
      {
        source: 'có sự phát sinh biểu thị, có sự phân cực',
        translation: '表現の発生、分極、逆、逆、逆。',
        sourceLang: 'vi',
        targetLang: 'ja',
      },
    ];
    // Model echoes previous turns verbatim on unrelated garbled source -> leak.
    expect(
      isContextCopyLeak(
        'tức bị nhuyễn xả và đi mua tập không biết cửa đâu',
        'ごめんなさい、翻訳を手伝ってください。翻訳、マコジ。表現の発生、分極、逆、逆、逆。',
        recent,
      ),
    ).toBe(true);
    // Model copies only the opening clause of a previous turn -> leak.
    expect(
      isContextCopyLeak(
        'điệp điệp cho nên bị mất ám',
        '表現の発生、分極',
        recent,
      ),
    ).toBe(true);
    // Speaker genuinely repeats the exact same sentence -> NOT a leak.
    expect(
      isContextCopyLeak(
        'có sự phát sinh biểu thị, có sự phân cực',
        '表現の発生、分極、逆、逆、逆。',
        recent,
      ),
    ).toBe(false);
    // Unrelated normal translation -> NOT a leak.
    expect(
      isContextCopyLeak(
        'tuần sau sẽ phát hành phiên bản mới',
        '来週、新しいバージョンをリリースします。',
        recent,
      ),
    ).toBe(false);
  });

  it('filters trivial backchannels out of context while keeping substantive short turns', () => {
    expect(isSubstantiveTurn('はい。')).toBe(false);
    expect(isSubstantiveTurn('OKです。')).toBe(false);
    expect(isSubstantiveTurn('なるほど。')).toBe(false);
    expect(isSubstantiveTurn('作ったほうがいいです。')).toBe(true);
    expect(isSubstantiveTurn('ジェバニーの移行スケジュールについて')).toBe(true);
  });

  it('scales rolling-summary thinking budget dynamically by input length and respects disabled reasoning', () => {
    expect(summaryThinkingBudget(800, undefined)).toBeUndefined();
    expect(summaryThinkingBudget(150, 64)).toBe(96);
    expect(summaryThinkingBudget(450, 64)).toBe(128);
    expect(summaryThinkingBudget(1200, 64)).toBe(192);
    expect(summaryThinkingBudget(3000, 64)).toBe(256);
    // Respects a higher user-configured base budget.
    expect(summaryThinkingBudget(150, 160)).toBe(160);
  });
});

describe('LlmSessionContext sliding window', () => {
  it('keeps the last N same-direction substantive turns and ignores backchannels that would evict them', () => {
    const ctx = new LlmSessionContext({ windowTurns: 2, summaryEveryNTurns: 0 });
    ctx.record({ source: 'ジェバニーの移行スケジュールを共有します。', translation: 'Chia sẻ lịch chuyển đổi Gevanni.', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: 'xin chào mọi người trong buổi họp hôm nay', translation: '本日の会議の皆さんこんにちは', sourceLang: 'vi', targetLang: 'ja' });
    ctx.record({ source: '来週の水曜日から結合テストを始めます。', translation: 'Tuần sau thứ Tư bắt đầu kiểm thử tích hợp.', sourceLang: 'ja', targetLang: 'vi' });
    // Two backchannels arrive — must NOT evict the substantive turns above!
    ctx.record({ source: 'はい。', translation: 'Vâng.', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: 'なるほど。', translation: 'Ra vậy.', sourceLang: 'ja', targetLang: 'vi' });

    expect(ctx.historyFor('ja', 'vi')).toEqual([
      { role: 'user', content: 'ジェバニーの移行スケジュールを共有します。' },
      { role: 'assistant', content: 'Chia sẻ lịch chuyển đổi Gevanni.' },
      { role: 'user', content: '来週の水曜日から結合テストを始めます。' },
      { role: 'assistant', content: 'Tuần sau thứ Tư bắt đầu kiểm thử tích hợp.' },
    ]);
    expect(ctx.historyFor('vi', 'ja')).toEqual([
      { role: 'user', content: 'xin chào mọi người trong buổi họp hôm nay' },
      { role: 'assistant', content: '本日の会議の皆さんこんにちは' },
    ]);
    expect(formatTranslationInput('テストです', [])).toBe('テストです');
    expect(formatTranslationInput('それは水曜です', ctx.recentTurns('ja', 'vi'))).toBe(
      '<context>\n- ジェバニーの移行スケジュールを共有します。 → Chia sẻ lịch chuyển đổi Gevanni.\n- 来週の水曜日から結合テストを始めます。 → Tuần sau thứ Tư bắt đầu kiểm thử tích hợp.\n</context>\n<translate>\nそれは水曜です\n</translate>',
    );
  });

  it('trims overly long turns and exposes recent sources for glossary carry-over', () => {
    const ctx = new LlmSessionContext({ windowTurns: 3, termHistoryTurns: 2, maxTurnChars: 40, summaryEveryNTurns: 0 });
    const longText = 'ジェバニーの移行と認証基盤の設定について詳しく確認しています。来週水曜日から結合テストを開始予定です。';
    ctx.record({ source: longText, translation: 'short', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: 'ジェバニーの認証基盤の件について', translation: 'Về hệ thống xác thực Gevanni', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: '来週水曜日から結合テストします', translation: 'Thứ Tư tuần sau kiểm thử tích hợp', sourceLang: 'ja', targetLang: 'vi' });

    const history = ctx.historyFor('ja', 'vi');
    expect(history[0].content.length).toBeLessThanOrEqual(40);
    expect(history[0].content.endsWith('…')).toBe(true);
    expect(ctx.recentSources('ja', 'vi')).toEqual(['ジェバニーの認証基盤の件について', '来週水曜日から結合テストします']);
  });

  it('ignores blank turns and clears everything on reset', () => {
    const ctx = new LlmSessionContext({ windowTurns: 3, summaryEveryNTurns: 2 });
    ctx.record({ source: '   ', translation: 'ignored', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: 'ジェバニーの移行スケジュールです。', translation: 'Lịch chuyển đổi Gevanni.', sourceLang: 'ja', targetLang: 'vi' });
    expect(ctx.historyFor('ja', 'vi')).toHaveLength(2);
    ctx.reset();
    expect(ctx.historyFor('ja', 'vi')).toEqual([]);
    expect(ctx.summary).toBe('');
  });
});

describe('LlmSessionContext rolling summary', () => {
  it('triggers on cadence, stays single-flight, uses dynamic budget, and commits normalized summary', async () => {
    const ctx = new LlmSessionContext({ windowTurns: 2, summaryEveryNTurns: 2, summaryMaxChars: 200 });
    let resolveFetch!: (res: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((r) => { resolveFetch = r; }));

    ctx.record({ source: 'ジェバニーのリリースについて共有します', translation: 'Về việc phát hành Gevanni', sourceLang: 'ja', targetLang: 'vi' });
    // Backchannel does not advance cadence.
    ctx.record({ source: 'はい。', translation: 'Vâng.', sourceLang: 'ja', targetLang: 'vi' });
    expect(await maybeRefreshRollingSummary({ connection: conn, context: ctx, sourceLang: 'ja', targetLang: 'vi', fetchImpl: fetchImpl as unknown as typeof fetch })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    ctx.record({ source: '来週の火曜日に変更します予定通り', translation: 'Sẽ đổi sang thứ Ba tuần sau', sourceLang: 'ja', targetLang: 'vi' });
    const inFlight = maybeRefreshRollingSummary({
      connection: conn,
      context: ctx,
      sourceLang: 'ja',
      targetLang: 'vi',
      background: 'Weekly myppli sync',
      thinkingBudget: 64,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(ctx.isSummarizing).toBe(true);

    // Concurrent calls while one is already in flight are skipped (single-flight).
    ctx.record({ source: '承知しました、では準備しておきます。', translation: 'Tôi đã rõ, sẽ chuẩn bị.', sourceLang: 'ja', targetLang: 'vi' });
    ctx.record({ source: '次はFigmaの文言確認に移ります。', translation: 'Tiếp theo chuyển sang xác nhận chữ trên Figma.', sourceLang: 'ja', targetLang: 'vi' });
    expect(await maybeRefreshRollingSummary({ connection: conn, context: ctx, sourceLang: 'ja', targetLang: 'vi', fetchImpl: fetchImpl as unknown as typeof fetch })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    resolveFetch(json(200, { choices: [{ message: { content: '- Đang thảo luận lịch phát hành Gevanni.\n- Lịch đã đổi sang thứ Ba tuần sau.' } }] }));
    const updated = await inFlight;
    expect(ctx.isSummarizing).toBe(false);
    expect(updated).toBe('Đang thảo luận lịch phát hành Gevanni. Lịch đã đổi sang thứ Ba tuần sau.');
    expect(ctx.summary).toBe(updated);
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.thinking_token_budget).toBeGreaterThanOrEqual(96);
    expect(body.thinking_token_budget).toBeLessThanOrEqual(256);
  });

  it('isolates summary failures without throwing or wiping previous summary', async () => {
    const ctx = new LlmSessionContext({ summaryEveryNTurns: 1 });
    const okFetch = vi.fn(async () => json(200, { choices: [{ message: { content: 'Đang bàn về kiểm thử tích hợp.' } }] }));
    ctx.record({ source: '結合テストの件について共有します', translation: 'Về kiểm thử tích hợp', sourceLang: 'ja', targetLang: 'vi' });
    await maybeRefreshRollingSummary({ connection: conn, context: ctx, sourceLang: 'ja', targetLang: 'vi', fetchImpl: okFetch as unknown as typeof fetch });
    expect(ctx.summary).toBe('Đang bàn về kiểm thử tích hợp.');

    const failFetch = vi.fn(async () => json(500, { error: { message: 'server busy' } }));
    ctx.record({ source: '次の議題に移りたいと思います。', translation: 'Chuyển sang chủ đề tiếp theo', sourceLang: 'ja', targetLang: 'vi' });
    const res = await maybeRefreshRollingSummary({ connection: conn, context: ctx, sourceLang: 'ja', targetLang: 'vi', fetchImpl: failFetch as unknown as typeof fetch });
    expect(res).toBeNull();
    expect(ctx.isSummarizing).toBe(false);
    expect(ctx.summary).toBe('Đang bàn về kiểm thử tích hợp.');
  });

  it('ignores stale summary completions after reset()', async () => {
    const ctx = new LlmSessionContext({ summaryEveryNTurns: 1 });
    let resolveFetch!: (res: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>((r) => { resolveFetch = r; }));

    ctx.record({ source: '古い会議の議題について説明します', translation: 'Chủ đề cuộc họp cũ', sourceLang: 'ja', targetLang: 'vi' });
    const pending = maybeRefreshRollingSummary({ connection: conn, context: ctx, sourceLang: 'ja', targetLang: 'vi', fetchImpl: fetchImpl as unknown as typeof fetch });
    ctx.reset();
    resolveFetch(json(200, { choices: [{ message: { content: 'Tóm tắt cũ' } }] }));

    expect(await pending).toBeNull();
    expect(ctx.summary).toBe('');
  });

  it('builds compact summary prompts with clean translated turns and normalizes long replies at sentence boundaries', () => {
    const sys = buildSummaryPrompt('ja', 'vi', 'Weekly myppli sync');
    expect(sys).toContain('Japanese→Vietnamese');
    expect(sys).toContain('Weekly myppli sync');
    const user = formatSummaryInput('Tóm tắt cũ.', [{ source: 'テスト実施します', translation: 'Sẽ thực hiện kiểm thử', sourceLang: 'ja', targetLang: 'vi' }]);
    expect(user).toContain('Previous summary: Tóm tắt cũ.');
    expect(user).toContain('- Sẽ thực hiện kiểm thử');
    expect(user).not.toContain('テスト実施します');

    const long = 'Câu một rất rõ ràng về Gevanni. Câu hai nói về lịch phát hành thứ Ba tuần sau. Câu ba cực kỳ dài thêm rất nhiều chi tiết phụ không cần thiết vào đây.';
    const clipped = normalizeSummary(long, 90);
    expect(clipped).toBe('Câu một rất rõ ràng về Gevanni. Câu hai nói về lịch phát hành thứ Ba tuần sau.');
  });
});
