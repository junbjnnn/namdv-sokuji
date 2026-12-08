import { afterEach, describe, expect, it, vi } from 'vitest';
import { chromeTranslatorAvailability, chromeTranslatorSupported, createDraftTranslator } from './chromeTranslator';

/** A stand-in for Chrome's Translator API: each pair's availability, and a translation that tags its input. */
function installTranslator(availability: Record<string, string>) {
  const destroy = vi.fn();
  const create = vi.fn(async ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) => ({
    translate: async (text: string) => `[${sourceLanguage}>${targetLanguage}] ${text}`,
    destroy,
  }));
  (globalThis as Record<string, unknown>).Translator = {
    availability: async ({ sourceLanguage, targetLanguage }: { sourceLanguage: string; targetLanguage: string }) =>
      availability[`${sourceLanguage}>${targetLanguage}`] ?? 'unavailable',
    create,
  };
  return { create, destroy };
}

afterEach(() => { delete (globalThis as Record<string, unknown>).Translator; });

describe("Chrome's on-device translator for the quick draft", () => {
  it('is unsupported where the browser has no Translator API (Electron, older Chrome)', async () => {
    expect(chromeTranslatorSupported()).toBe(false);
    expect(await chromeTranslatorAvailability('ja', 'vi')).toBe('unsupported');
    const draft = createDraftTranslator();
    expect(await draft.prepare('ja', 'vi')).toBe(false);
    expect(await draft.translate('こんにちは', 'ja', 'vi')).toBeNull();
  });

  it('drafts a direction whose pack is downloaded, without asking for a download', async () => {
    const { create } = installTranslator({ 'ja>vi': 'available' });
    const draft = createDraftTranslator();
    expect(await draft.prepare('ja', 'vi')).toBe(true);
    expect(await draft.translate('会議を始めます', 'ja', 'vi')).toBe('[ja>vi] 会議を始めます');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('makes no draft for a pack still to download: that needs a click in the settings', async () => {
    const { create } = installTranslator({ 'ja>vi': 'downloadable' });
    const draft = createDraftTranslator();
    expect(await draft.prepare('ja', 'vi')).toBe(false);
    expect(await draft.translate('会議', 'ja', 'vi')).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it('frees its translators when the session ends', async () => {
    const { destroy } = installTranslator({ 'ja>vi': 'available', 'vi>ja': 'available' });
    const draft = createDraftTranslator();
    await draft.prepare('ja', 'vi');
    await draft.prepare('vi', 'ja');
    draft.dispose();
    expect(destroy).toHaveBeenCalledTimes(2);
    expect(await draft.translate('会議', 'ja', 'vi')).toBeNull();
  });
});
