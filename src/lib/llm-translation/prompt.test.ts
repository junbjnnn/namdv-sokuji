import { describe, expect, it } from 'vitest';
import { buildMeetingPrompt, relevantTerms, summaryNote, termsNote, withoutRemark } from './prompt';

const entries = [
  { written: 'Gevanni', translation: 'Gevanni (hạ tầng chung của Mynavi)', heardAs: 'ジェバンニ, ジェバニー, gê van ni' },
  { written: '結合テスト', translation: 'kiểm thử tích hợp' },
  { written: 'TechTus', heardAs: 'テクタス' },
  { written: 'Figma' },
];
const words = { entries, background: 'Cuộc họp giữa Mynavi (Nhật) và TechTus (Việt Nam) về nền tảng app di động chung myppli. Họp hằng tuần.' };

describe('the per-sentence meeting prompt', () => {
  it('names only the entries a sentence mentions, a mishearing pointing at the written form', () => {
    expect(relevantTerms('ジェバニーの結合テストは来週です', 'vi', entries)).toEqual([
      'ジェバニー (= Gevanni) → Gevanni',
      '結合テスト → kiểm thử tích hợp',
    ]);
    expect(relevantTerms('今日はいい天気ですね', 'vi', entries)).toEqual([]);
  });

  it('writes the written form when translating into Japanese, and finds an entry by its translation', () => {
    expect(relevantTerms('tuần sau bắt đầu kiểm thử tích hợp với テクタス', 'ja', entries)).toEqual([
      '結合テスト → 結合テスト',
      'テクタス (= TechTus) → TechTus',
    ]);
  });

  it('carries the register, number and garbled-speech rules, the meeting context and the terms', () => {
    const prompt = buildMeetingPrompt('ja', 'vi', 'ジェバンニの件です', words);
    expect(prompt).toContain('Japanese→Vietnamese');
    expect(prompt).toContain('never tớ/mình');
    expect(prompt).toContain('20万円 → 200.000 yên');
    expect(prompt).toContain('Never add notes, apologies or comments');
    expect(prompt).toContain('(Cuộc họp giữa Mynavi (Nhật) và TechTus (Việt Nam) về nền tảng app di động chung myppli.)');
    expect(prompt).toContain('\nTerms: ジェバンニ (= Gevanni) → Gevanni.');
    expect(buildMeetingPrompt('vi', 'ja', 'xin chào')).toContain('です/ます');
  });

  it("gives the user's own prompt the terms line alone", () => {
    expect(termsNote('Figmaで作ります', 'vi', words)).toBe('Terms: Figma → Figma.');
    expect(termsNote('こんにちは', 'vi', words)).toBe('');
  });

  it('keeps recently mentioned glossary terms active and appends rolling summary before terms', () => {
    const prompt = buildMeetingPrompt('ja', 'vi', 'それは来週でお願いします', words, {
      summary: 'Đang chốt lịch kiểm thử Gevanni cho sprint tới.',
      recentSources: ['ジェバニーの結合テストについて確認します'],
      hasHistory: true,
    });
    expect(prompt).toContain('Use <context> for reference only; translate only <translate> and never copy <context>.');
    expect(prompt).toContain('If the input is already in Vietnamese');
    expect(prompt).toContain('\nTopic so far: Đang chốt lịch kiểm thử Gevanni cho sprint tới.');
    expect(prompt).toContain('\nTerms: ジェバニー (= Gevanni) → Gevanni; 結合テスト → kiểm thử tích hợp.');
    expect(prompt.indexOf('Topic so far:')).toBeLessThan(prompt.indexOf('Terms:'));
    expect(summaryNote('  Line 1\nLine 2  ')).toBe('Topic so far: Line 1 Line 2');
    expect(summaryNote('   ')).toBe('');
  });

  it('takes a reply that is only a bracketed remark on noise as no translation', () => {
    expect(withoutRemark('（無音・フィラーのみ）')).toBe('');
    expect(withoutRemark('(inaudible)')).toBe('');
    expect(withoutRemark('Gevanni (hạ tầng chung) sẽ được dùng.')).toBe('Gevanni (hạ tầng chung) sẽ được dùng.');
  });

  it('strips inline/trailing translator meta-notes and hallucinated apologies while keeping real speaker apologies', () => {
    expect(withoutRemark('その車、その車…（内容がはっきりしません）')).toBe('その車、その車…');
    expect(withoutRemark('計画は何を見るのか…（内容が不明瞭で確定できません）')).toBe('計画は何を見るのか…');
    expect(withoutRemark('私たちはその項目に戻る…（途中で切れています）')).toBe('私たちはその項目に戻る…');
    expect(withoutRemark('あの、ボンボンさんが言ったのは…\n\nすみません、聞き取れない部分もあります。')).toBe('あの、ボンボンさんが言ったのは…');
    // Hallucinated meta-apology when source has no apology/hearing words -> dropped.
    expect(withoutRemark('申し訳ありませんが、内容がはっきり聞き取れませんでした。', 'chúng ông như là tất anh asas')).toBe('');
    expect(
      withoutRemark(
        'すみません、今の発言は少し聞き取りにくいのですが、「今、この件については…」という趣旨でしょうか。もう一度お願いできますか。',
        'thông, cái này là, bây giờ, chúng nam cảnh để đi, ạ.',
      ),
    ).toBe('');
    // Real speaker apologizing that they could not hear -> preserved!
    expect(
      withoutRemark('申し訳ありませんが、内容がはっきり聞き取れませんでした。', 'Xin lỗi, tôi không nghe rõ nội dung lắm.'),
    ).toBe('申し訳ありませんが、内容がはっきり聞き取れませんでした。');
    expect(
      withoutRemark('すみません、もう一度お願いできますか。', 'Sorry, could you repeat that?'),
    ).toBe('すみません、もう一度お願いできますか。');
  });
});
