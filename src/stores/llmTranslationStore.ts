/**
 * The user's own LLM API for the line-up's translation stage (BYOK): base URL,
 * model and key, under `settings.llmTranslation.*`. The local provider's
 * readiness check and session build read it; the translation card writes it.
 * The key never enters a session config the runner logs: `build` hands it to
 * the translation engine's init message only.
 */
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { EMPTY_LLM_CONNECTION, isLlmConnectionComplete, type LlmConnection } from '../lib/llm-translation/connection';
import { ServiceFactory } from '../services/ServiceFactory';
import { persistSetting } from '../services/persistSetting';

const KEYS: Record<keyof LlmConnection, string> = {
  baseUrl: 'settings.llmTranslation.baseUrl',
  model: 'settings.llmTranslation.model',
  apiKey: 'settings.llmTranslation.apiKey',
};

const QUICK_DRAFT_KEY = 'settings.llmTranslation.quickDraft';

interface LlmTranslationStore {
  connection: LlmConnection;
  /** Show Chrome's on-device translation at once, replaced by the LLM API's when it arrives (extension only). */
  quickDraft: boolean;
  loaded: boolean;
  setQuickDraft(on: boolean): void;
  load(): Promise<void>;
  /** Writes the fields given, in memory and in storage. */
  save(patch: Partial<LlmConnection>): Promise<void>;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

export const useLlmTranslationStore = create<LlmTranslationStore>()(subscribeWithSelector((set, get) => ({
  connection: EMPTY_LLM_CONNECTION,
  quickDraft: true,
  loaded: false,

  setQuickDraft(on) {
    set({ quickDraft: on });
    void persistSetting(QUICK_DRAFT_KEY, on);
  },

  async load() {
    const settings = ServiceFactory.getSettingsService();
    const [baseUrl, model, apiKey, quickDraft] = await Promise.all([
      settings.getSetting<unknown>(KEYS.baseUrl, ''),
      settings.getSetting<unknown>(KEYS.model, ''),
      settings.getSetting<unknown>(KEYS.apiKey, ''),
      settings.getSetting<unknown>(QUICK_DRAFT_KEY, true),
    ]);
    set({
      connection: { baseUrl: asString(baseUrl), model: asString(model), apiKey: asString(apiKey) },
      quickDraft: quickDraft !== false,
      loaded: true,
    });
  },

  async save(patch) {
    const connection = { ...get().connection, ...patch };
    set({ connection });
    await Promise.all((Object.keys(patch) as Array<keyof LlmConnection>).map((k) => persistSetting(KEYS[k], connection[k])));
  },
})));

/** The connection a session would use now, loading it first when nothing has read it yet. */
export async function currentLlmConnection(): Promise<LlmConnection> {
  if (!useLlmTranslationStore.getState().loaded) await useLlmTranslationStore.getState().load();
  return useLlmTranslationStore.getState().connection;
}

export const useLlmConnection = () => useLlmTranslationStore((s) => s.connection);
export const useLlmConnectionComplete = () => useLlmTranslationStore((s) => isLlmConnectionComplete(s.connection));
