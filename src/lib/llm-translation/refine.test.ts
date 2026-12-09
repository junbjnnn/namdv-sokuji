import { describe, it, expect, vi } from 'vitest';
import {
  buildRefineSystemPrompt,
  formatRefineUserContent,
  parseRefineResponse,
  refineWindowWithLlm,
  SlidingRefiner,
  type RefineTurnInput,
} from './refine';

const sampleTurns: RefineTurnInput[] = [
  { id: 10, source: '来週のリリースについてですが', translation: 'Về bản phát hành tuần sau', isFallback: false },
  { id: 12, source: '一旦延期することになりました', translation: 'Đã quyết định tạm hoãn lại', isFallback: false },
  { id: 14, source: 'ジェバニーのAPI修正がまだ終わっていません', translation: 'Sửa API của Jevani vẫn chưa xong', isFallback: true },
];

describe('parseRefineResponse', () => {
  it('parses clean edits wrapped in reasoning tags and markdown JSON fences', () => {
    const raw = '<think>Checking term Gevanni.</think>\n```json\n{"edits":[{"id":14,"text":"Việc sửa API của Gevanni vẫn chưa xong."}]}\n```';
    expect(parseRefineResponse(raw, sampleTurns)).toEqual([
      { id: 14, text: 'Việc sửa API của Gevanni vẫn chưa xong.' },
    ]);
  });

  it('rejects trivial punctuation-only churn on non-fallback turns, unknown IDs, and runaway merges', () => {
    const raw = JSON.stringify({
      edits: [
        { id: 10, text: 'Về bản phát hành tuần sau.' }, // punctuation-only on non-fallback -> drop
        { id: 999, text: 'Unknown turn' },              // unknown ID -> drop
        { id: 12, text: 'A'.repeat(300) },              // runaway multi-turn merge -> drop
        { id: 14, text: 'Sửa API của Jevani vẫn chưa xong.' }, // fallback turn IS allowed even for minor polish
      ],
    });
    expect(parseRefineResponse(raw, sampleTurns)).toEqual([
      { id: 14, text: 'Sửa API của Jevani vẫn chưa xong.' },
    ]);
  });

  it('returns an empty list on invalid JSON or empty edits', () => {
    expect(parseRefineResponse('not json at all', sampleTurns)).toEqual([]);
    expect(parseRefineResponse('{"edits":[]}', sampleTurns)).toEqual([]);
  });
});

describe('SlidingRefiner', () => {
  it('triggers every 2 turns, immediately when a fallback is in window, and on idle pause', () => {
    const r = new SlidingRefiner({ windowSize: 4, triggerEvery: 2 });
    r.record(sampleTurns[0]);
    expect(r.shouldTrigger('turn')).toBe(false); // only 1 turn
    expect(r.shouldTrigger('idle')).toBe(false);

    r.record(sampleTurns[1]);
    expect(r.shouldTrigger('turn')).toBe(true);  // 2 new turns
    const snap = r.beginRun();
    expect(snap).toHaveLength(2);
    expect(r.shouldTrigger('turn')).toBe(false); // in flight

    r.finishRun([]);
    expect(r.shouldTrigger('idle')).toBe(false); // nothing new since run

    // Fallback turn triggers immediately on next turn
    r.record(sampleTurns[2]);
    expect(r.shouldTrigger('turn')).toBe(true);
    const snap2 = r.beginRun()!;
    expect(snap2).toHaveLength(3);
    const applied = r.finishRun([{ id: 14, text: 'Việc sửa API của Gevanni vẫn chưa xong.' }]);
    expect(applied).toEqual([{ id: 14, text: 'Việc sửa API của Gevanni vẫn chưa xong.' }]);

    // After applying edit, fallback flag is cleared so a single normal turn only triggers on idle
    r.record({ id: 16, source: '了解しました、確認します', translation: 'Đã rõ, tôi sẽ kiểm tra.', isFallback: false });
    expect(r.shouldTrigger('turn')).toBe(false);
    expect(r.shouldTrigger('idle')).toBe(true);
  });

  it('bounds the sliding window to windowSize turns', () => {
    const r = new SlidingRefiner({ windowSize: 2, triggerEvery: 2 });
    r.record(sampleTurns[0]);
    r.record(sampleTurns[1]);
    r.record(sampleTurns[2]);
    const snap = r.beginRun()!;
    expect(snap.map((t) => t.id)).toEqual([12, 14]);
  });
});

describe('refineWindowWithLlm', () => {
  it('includes glossary and summary in the prompt and returns validated edits', async () => {
    const prompt = buildRefineSystemPrompt(
      'ja',
      'vi',
      sampleTurns,
      { entries: [{ id: 'w1', written: 'Gevanni', heardAs: 'ジェバニー', translation: 'Gevanni' }], background: '' },
      'Thảo luận lịch phát hành Gevanni.',
    );
    expect(prompt).toContain('Gevanni');
    expect(prompt).toContain('Thảo luận lịch phát hành Gevanni.');
    expect(formatRefineUserContent(sampleTurns)).toContain('[14] [fallback]');

    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"edits":[{"id":14,"text":"Việc sửa API của Gevanni vẫn chưa hoàn tất."}]}' } }],
    }), { status: 200 }));

    const edits = await refineWindowWithLlm(
      { baseUrl: 'https://llm.example/v1', model: 'inkling-2-mini', apiKey: 'k' },
      { turns: sampleTurns, sourceLang: 'ja', targetLang: 'vi', fetchImpl },
    );
    expect(edits).toEqual([{ id: 14, text: 'Việc sửa API của Gevanni vẫn chưa hoàn tất.' }]);
  });

  it('swallows network/API errors silently and returns empty edits so Pass 1 is unaffected', async () => {
    const fetchImpl = vi.fn(async () => new Response('Server Error', { status: 500 }));
    const edits = await refineWindowWithLlm(
      { baseUrl: 'https://llm.example/v1', model: 'inkling-2-mini', apiKey: 'k' },
      { turns: sampleTurns, sourceLang: 'ja', targetLang: 'vi', fetchImpl },
    );
    expect(edits).toEqual([]);
  });
});
