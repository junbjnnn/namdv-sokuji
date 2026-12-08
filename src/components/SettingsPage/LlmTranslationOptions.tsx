// src/components/SettingsPage/LlmTranslationOptions.tsx
//
// The translation card's options when the line-up gives translation to the
// user's own LLM API: base URL, model and key, saved together, and a test
// that translates one sentence through them. In the extension, Save also asks
// for access to the URL's host (an optional host permission), so the request
// is not held to the service's CORS answer.
import { useEffect, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { translateWithLlm, LlmTranslateError } from '../../lib/llm-translation/client';
import { LLM_REQUEST_TIMEOUT_MS, normalizeBaseUrl, originPattern, type LlmConnection } from '../../lib/llm-translation/connection';
import { buildMeetingPrompt } from '../../lib/llm-translation/prompt';
import { useLlmTranslationStore } from '../../stores/llmTranslationStore';
import { useProviderStore } from '../../stores/providerStore';
import { isExtension } from '../../utils/environment';
import { QuickDraftOptions } from './QuickDraftOptions';

/** The sentence the test translates: short, ordinary meeting speech. */
const SAMPLE = 'Good morning, everyone. Shall we start the meeting?';

type Status =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'ok'; text: string }
  | { state: 'error'; text: string };

interface ChromePermissions {
  request(p: { origins: string[] }): Promise<boolean>;
}

/** The extension's permissions API, where there is one. */
function chromePermissions(): ChromePermissions | null {
  if (!isExtension()) return null;
  const api = (globalThis as { chrome?: { permissions?: ChromePermissions } }).chrome?.permissions;
  return api && typeof api.request === 'function' ? api : null;
}

export function LlmTranslationOptions({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const stored = useLlmTranslationStore((s) => s.connection);
  const thinkingBudget = useLlmTranslationStore((s) => s.thinkingBudget);
  const [budgetDraft, setBudgetDraft] = useState(thinkingBudget === null ? '' : String(thinkingBudget));
  useEffect(() => { setBudgetDraft(thinkingBudget === null ? '' : String(thinkingBudget)); }, [thinkingBudget]);
  /** Empty: not sent (a service without the field); otherwise a whole number of tokens, at least 1. */
  const saveBudget = () => {
    const n = Math.round(Number(budgetDraft));
    useLlmTranslationStore.getState().setThinkingBudget(budgetDraft.trim() === '' || !Number.isFinite(n) || n < 1 ? null : n);
  };
  const loaded = useLlmTranslationStore((s) => s.loaded);
  const pair = useProviderStore((s) => s.entries.local_inference?.pair);
  const [draft, setDraft] = useState<LlmConnection>(stored);
  const [status, setStatus] = useState<Status>({ state: 'idle' });

  useEffect(() => {
    if (!loaded) void useLlmTranslationStore.getState().load();
  }, [loaded]);
  // The stored values, once they load (or change elsewhere), unless the user is already typing over them.
  useEffect(() => { setDraft(stored); }, [stored]);

  const baseUrl = normalizeBaseUrl(draft.baseUrl);
  const urlInvalid = draft.baseUrl.trim() !== '' && baseUrl === null;
  const complete = baseUrl !== null && draft.model.trim() !== '';
  const changed = draft.baseUrl !== stored.baseUrl || draft.model !== stored.model || draft.apiKey !== stored.apiKey;
  const edit = (field: keyof LlmConnection) => (e: ChangeEvent<HTMLInputElement>) => {
    setDraft((d) => ({ ...d, [field]: e.target.value }));
    setStatus({ state: 'idle' });
  };

  /** The extension's access to the URL's host; asked inside the click, which the browser requires. */
  const askHostAccess = (): Promise<boolean> => {
    const permissions = chromePermissions();
    const pattern = baseUrl ? originPattern(baseUrl) : null;
    if (!permissions || !pattern) return Promise.resolve(true);
    return permissions.request({ origins: [pattern] }).catch(() => false);
  };

  const save = async () => {
    if (!complete || !baseUrl) return;
    const granted = await askHostAccess();
    await useLlmTranslationStore.getState().save({ baseUrl, model: draft.model.trim(), apiKey: draft.apiKey.trim() });
    setStatus(granted ? { state: 'idle' } : {
      state: 'error',
      text: t('settingsPage.lineup.llm.accessDenied', 'Saved, but the browser did not allow access to {{host}}: translations may be refused.', { host: new URL(baseUrl).host }),
    });
  };

  const test = async () => {
    if (!complete || !baseUrl) return;
    await askHostAccess();
    setStatus({ state: 'busy' });
    const target = pair && pair.target !== 'en' ? pair.target : (pair?.source && pair.source !== 'en' ? pair.source : 'ja');
    try {
      const text = await translateWithLlm(
        { baseUrl, model: draft.model.trim(), apiKey: draft.apiKey.trim() },
        // The prompt, budget and time limit a session uses, so the test answers how a meeting would go.
        {
          systemPrompt: buildMeetingPrompt('en', target, SAMPLE),
          userContent: SAMPLE,
          timeoutMs: LLM_REQUEST_TIMEOUT_MS,
          ...(thinkingBudget !== null ? { thinkingBudget } : {}),
        },
      );
      setStatus({ state: 'ok', text: t('settingsPage.lineup.llm.testOk', 'It works: “{{sample}}”', { sample: text }) });
    } catch (err) {
      const detail = err instanceof LlmTranslateError || err instanceof Error ? err.message : String(err);
      setStatus({ state: 'error', text: t('settingsPage.lineup.llm.testFailed', 'It did not work: {{detail}}', { detail }) });
    }
  };

  return (
    <div className="lineup-stage__options-body" id="llm-translation-section">
      <p className="lineup-stage__unused">
        {t('settingsPage.lineup.llm.hint', 'Any service with an OpenAI-compatible chat completions API: OpenAI, OpenRouter, Groq, DeepSeek, Ollama, LM Studio… The key stays on this device.')}
      </p>
      <div className="api-key-input-group">
        <input
          type="url"
          className={`api-key-input${urlInvalid ? ' invalid' : ''}`}
          value={draft.baseUrl}
          onChange={edit('baseUrl')}
          placeholder="https://api.openai.com/v1"
          aria-label={t('settingsPage.lineup.llm.baseUrl', 'Base URL')}
          disabled={disabled}
          spellCheck={false}
        />
      </div>
      {urlInvalid && (
        <div className="validation-message error">{t('settingsPage.lineup.llm.invalidUrl', 'Enter a URL that starts with https:// or http://.')}</div>
      )}
      <div className="api-key-input-group">
        <input
          type="text"
          className="api-key-input"
          value={draft.model}
          onChange={edit('model')}
          placeholder={t('settingsPage.lineup.llm.modelPlaceholder', 'Model, e.g. gpt-4o-mini')}
          aria-label={t('settingsPage.lineup.llm.model', 'Model')}
          disabled={disabled}
          spellCheck={false}
        />
      </div>
      <div className="api-key-input-group">
        <input
          type="password"
          className="api-key-input"
          value={draft.apiKey}
          onChange={edit('apiKey')}
          placeholder={t('settingsPage.lineup.llm.apiKeyPlaceholder', 'API key (leave empty if the service needs none)')}
          aria-label={t('settingsPage.lineup.llm.apiKey', 'API key')}
          disabled={disabled}
          autoComplete="off"
        />
        <button type="button" className="validate-button" onClick={() => void test()} disabled={disabled || !complete || status.state === 'busy'}>
          {status.state === 'busy' ? <span className="spinner" /> : t('settingsPage.lineup.llm.test', 'Test')}
        </button>
        <button type="button" className="validate-button" onClick={() => void save()} disabled={disabled || !complete || !changed}>
          {t('settingsPage.lineup.llm.save', 'Save')}
        </button>
      </div>
      {status.state === 'ok' && <div className="validation-message success">{status.text}</div>}
      {status.state === 'error' && <div className="validation-message error">{status.text}</div>}
      <div className="api-key-input-group">
        <input
          type="number"
          min={1}
          className="api-key-input"
          value={budgetDraft}
          onChange={(e) => setBudgetDraft(e.target.value)}
          onBlur={saveBudget}
          placeholder={t('settingsPage.lineup.llm.thinkingBudgetPlaceholder', 'Thinking budget (tokens), empty to leave the model alone')}
          aria-label={t('settingsPage.lineup.llm.thinkingBudget', 'Thinking budget (tokens)')}
          disabled={disabled}
        />
      </div>
      <p className="lineup-stage__unused">
        {t('settingsPage.lineup.llm.thinkingBudgetHint', 'Caps how long a reasoning model thinks before it answers (vLLM’s thinking_token_budget). 64 keeps translation quality at about 1 s a sentence; a service that does not know the field is asked again without it.')}
      </p>
      <QuickDraftOptions disabled={disabled} />
    </div>
  );
}
