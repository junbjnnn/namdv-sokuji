import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MEETING_PROFILES_KEY, useWordList } from './list';
import { formatGlossaryPrompt } from './forService';
import { parsePasted } from '../../components/SettingsPage/WordsCategory';

const memoryStore = new Map<string, unknown>();

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: vi.fn(async (key: string, fallback: unknown) => (memoryStore.has(key) ? memoryStore.get(key) : fallback)),
      setSetting: vi.fn(async (key: string, value: unknown) => {
        memoryStore.set(key, value);
      }),
    }),
  },
}));

describe('per-meeting glossary profiles', () => {
  beforeEach(async () => {
    memoryStore.clear();
    useWordList.setState({
      profiles: [{ id: 'default', name: 'Default', background: '', entries: [], updatedAt: 0 }],
      activeProfileId: 'default',
      entries: [],
      background: '',
      loaded: false,
    });
    await useWordList.getState().load();
  });

  it('creates, switches, renames, duplicates, and deletes meeting profiles independently', async () => {
    await useWordList.getState().setBackground('General company sync');
    await useWordList.getState().setEntries([{ written: 'namdv-trans', translation: 'namdv-trans' }]);

    const jpMeeting = await useWordList.getState().createProfile('Client JP Weekly', {
      background: 'Weekly technical review in Japanese',
      entries: [{ written: 'マイナビテクタス', translation: 'Mynavi TechTus', heardAs: 'マイナビてくたす' }],
    });

    expect(useWordList.getState().activeProfileId).toBe(jpMeeting.id);
    expect(useWordList.getState().background).toBe('Weekly technical review in Japanese');
    expect(useWordList.getState().entries).toHaveLength(1);

    // Switch back to Default and verify isolation
    await useWordList.getState().selectProfile('default');
    expect(useWordList.getState().background).toBe('General company sync');
    expect(useWordList.getState().entries[0].written).toBe('namdv-trans');

    // Rename & duplicate
    await useWordList.getState().renameProfile(jpMeeting.id, 'Mynavi JP Sync');
    const copy = await useWordList.getState().duplicateProfile(jpMeeting.id);
    expect(copy?.name).toBe('Mynavi JP Sync (Copy)');
    expect(useWordList.getState().profiles).toHaveLength(3);

    // Delete copy
    expect(await useWordList.getState().deleteProfile(copy!.id)).toBe(true);
    expect(useWordList.getState().profiles).toHaveLength(2);
    expect(memoryStore.has(MEETING_PROFILES_KEY)).toBe(true);
  });

  it('formats meeting context and glossary with mishearing hints for LLM instructions', () => {
    const prompt = formatGlossaryPrompt({
      background: 'Japanese sprint planning for MyPortal',
      entries: [
        { written: 'マイナビテクタス', translation: 'Mynavi TechTus', heardAs: 'マイナビてくたす, まいなび' },
        { written: 'リリース判定', translation: 'Release Go/No-Go' },
      ],
    });
    expect(prompt).toContain('# MEETING CONTEXT');
    expect(prompt).toContain('Japanese sprint planning for MyPortal');
    expect(prompt).toContain('# GLOSSARY & SPEECH RECOGNITION CORRECTIONS');
    expect(prompt).toContain('- マイナビテクタス → Mynavi TechTus (often misheard as: マイナビてくたす, まいなび)');
    expect(prompt).toContain('- リリース判定 → Release Go/No-Go');
  });

  it('parses bulk pasted lines with optional translation and heardAs', () => {
    const parsed = parsePasted([
      'マイナビテクタス = Mynavi TechTus | マイナビてくたす, まいなび',
      '要件定義 = Requirement Definition',
      'スプリント | スプリット',
    ].join('\n'));
    expect(parsed).toEqual([
      { written: 'マイナビテクタス', translation: 'Mynavi TechTus', heardAs: 'マイナビてくたす, まいなび' },
      { written: '要件定義', translation: 'Requirement Definition' },
      { written: 'スプリント', heardAs: 'スプリット' },
    ]);
  });
});
