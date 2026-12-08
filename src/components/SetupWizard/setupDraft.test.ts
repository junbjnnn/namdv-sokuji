import { describe, it, expect } from 'vitest';
import { initialDraft, draftFromRecord, canAdvance, setupReducer } from './setupDraft';
import type { SetupDraft } from './setupDraft';
import { Provider } from '../../types/Provider';

const env = { isSignedIn: false };
const run = (d: SetupDraft, ...actions: Parameters<typeof setupReducer>[1][]) =>
  actions.reduce((acc, a) => setupReducer(acc, a), d);

describe('setupReducer — stepping', () => {
  it('starts on step 0 (scenario) with vi ↔ ja pre-filled and requires a scenario to advance', () => {
    const d = initialDraft();
    expect(d.step).toBe(0);
    expect(d.sourceLanguage).toBe('vi');
    expect(d.targetLanguage).toBe('ja');
    expect(canAdvance(d, env)).toBe(false);
    const withScenario = run(d, { type: 'setScenario', scenario: 'be-heard', keepProvider: true });
    expect(canAdvance(withScenario, env)).toBe(true);
    expect(run(withScenario, { type: 'next' }).step).toBe(1);
  });

  it('never goes below 0 and never above the last step', () => {
    expect(run(initialDraft(), { type: 'back' }).step).toBe(0);
    const full = run(initialDraft(),
      { type: 'setScenario', scenario: 'be-heard', keepProvider: true }, { type: 'next' },
      { type: 'setPath', path: 'offline', provider: Provider.LOCAL_INFERENCE }, { type: 'next' },
      { type: 'next' },                                       // step 2 offline: nothing required
    );
    expect(full.step).toBe(3);
    expect(run(full, { type: 'next' }).step).toBe(3);
  });

  it('back never clears anything', () => {
    const d = run(initialDraft(),
      { type: 'setScenario', scenario: 'two-way-text', keepProvider: true }, { type: 'next' },
      { type: 'setPath', path: 'own-key', provider: null }, { type: 'setProvider', provider: Provider.OPENAI },
      { type: 'setCredential', key: 'apiKey', value: 'sk-1' }, { type: 'next' },
    );
    const back = run(d, { type: 'back' }, { type: 'back' });
    expect(back).toMatchObject({ step: 0, scenario: 'two-way-text', providerPath: 'own-key', provider: Provider.OPENAI, credentials: { apiKey: 'sk-1' } });
  });
});

describe('setupReducer — clearing rules (spec §1.4)', () => {
  const base = run(initialDraft(),
    { type: 'setScenario', scenario: 'be-heard', keepProvider: true }, { type: 'next' },
    { type: 'setPath', path: 'own-key', provider: null }, { type: 'setProvider', provider: Provider.OPENAI },
    { type: 'setCredential', key: 'apiKey', value: 'sk-1' }, { type: 'credentialsValidated' },
    { type: 'setLanguages', source: 'en', target: 'ja' },
  );

  it('changing the scenario keeps a still-compatible provider and everything after it', () => {
    const d = run(base, { type: 'setScenario', scenario: 'two-way-voice', keepProvider: true });
    expect(d).toMatchObject({ providerPath: 'own-key', provider: Provider.OPENAI, credentialsValidated: true, sourceLanguage: 'en' });
  });

  it('changing the scenario to one the provider cannot serve clears the path onward and restores vi ↔ ja', () => {
    const d = run(base, { type: 'setScenario', scenario: 'subtitle-myself', keepProvider: false });
    expect(d).toMatchObject({ scenario: 'subtitle-myself', providerPath: null, provider: null, credentials: {}, credentialsValidated: false, credentialsPending: false, sourceLanguage: 'vi', targetLanguage: 'ja' });
  });

  it('changing the path or provider clears credentials and resets the language pair to vi ↔ ja', () => {
    const viaPath = run(base, { type: 'setPath', path: 'offline', provider: Provider.LOCAL_INFERENCE });
    expect(viaPath).toMatchObject({ provider: Provider.LOCAL_INFERENCE, credentials: {}, credentialsValidated: false, credentialsPending: false, sourceLanguage: 'vi', targetLanguage: 'ja' });
    const viaProvider = run(base, { type: 'setProvider', provider: Provider.GEMINI });
    expect(viaProvider).toMatchObject({ provider: Provider.GEMINI, credentials: {}, credentialsValidated: false, sourceLanguage: 'vi', targetLanguage: 'ja' });
  });

  it('prefills only the slots the user has not touched, leaving the flags alone', () => {
    const validated = run(base, { type: 'credentialsValidated' }, { type: 'setCredential', key: 'apiKey', value: 'typed' });
    const filled = run(validated, { type: 'prefillCredentials', credentials: { apiKey: 'saved', apiKeyEu: 'saved-eu' } });
    expect(filled.credentials).toEqual({ apiKey: 'typed', apiKeyEu: 'saved-eu' });
    // setCredential above already cleared it; prefilling must not flip it back.
    expect(filled.credentialsValidated).toBe(false);

    // A re-run arrives validated (the record says so) with an empty draft.
    const seeded = run({ ...base, credentials: {} }, { type: 'prefillCredentials', credentials: { apiKey: 'saved' } });
    expect(seeded).toMatchObject({ credentials: { apiKey: 'saved' }, credentialsValidated: true });
  });

  it('skipping over a saved key keeps it valid and reports nothing pending', () => {
    const validated = run(base, { type: 'credentialsValidated' });
    const kept = run(validated, { type: 'skipCredentials', keepExisting: true });
    expect(kept).toMatchObject({ credentialsValidated: true, credentialsPending: false, credentials: {} });

    const dropped = run(validated, { type: 'skipCredentials', keepExisting: false });
    expect(dropped).toMatchObject({ credentialsValidated: false, credentialsPending: true, credentials: {} });
  });

  it('picking a credential choice keeps it, keeps what was typed, and invalidates a validation (Stage 2 Volcengine AST2, I2)', () => {
    const validated = run(base, { type: 'credentialsValidated' }, { type: 'setCredential', key: 'appId', value: 'a1' });
    const picked = run(validated, { type: 'setCredentialChoice', setting: 'authMode', value: 'apiKey' });
    expect(picked).toMatchObject({ credentialChoice: { setting: 'authMode', value: 'apiKey' }, credentials: { appId: 'a1' }, credentialsValidated: false, credentialsPending: false });
    // Another path or provider forgets it with the credentials.
    expect(run(picked, { type: 'setProvider', provider: Provider.GEMINI }).credentialChoice).toBeNull();
    expect(run(picked, { type: 'setPath', path: 'offline', provider: Provider.LOCAL_INFERENCE }).credentialChoice).toBeNull();
    expect(initialDraft().credentialChoice).toBeNull();
  });

  it('editing a credential invalidates a previous validation and un-skips', () => {
    const skipped = run(base, { type: 'skipCredentials' });
    expect(skipped).toMatchObject({ credentialsPending: true, credentials: {} });
    const edited = run(base, { type: 'setCredential', key: 'apiKey', value: 'sk-2' });
    expect(edited).toMatchObject({ credentialsValidated: false, credentialsPending: false, credentials: { apiKey: 'sk-2' } });
  });
});

describe('canAdvance — step 2 per path', () => {
  const at2 = (path: 'managed' | 'own-key' | 'offline', provider: Provider) => run(initialDraft(),
    { type: 'setScenario', scenario: 'understand-others', keepProvider: true }, { type: 'next' },
    { type: 'setPath', path, provider }, { type: 'next' });

  it('managed needs sign-in, or skip', () => {
    const d = at2('managed', Provider.KIZUNA_AI_SONIOX);
    expect(d.step).toBe(2);
    expect(canAdvance(d, { isSignedIn: false })).toBe(false);
    expect(canAdvance(d, { isSignedIn: true })).toBe(true);
    expect(canAdvance(run(d, { type: 'skipCredentials' }), { isSignedIn: false })).toBe(true);
  });

  it('own-key needs a validated key, or skip', () => {
    const d = at2('own-key', Provider.OPENAI);
    expect(canAdvance(d, env)).toBe(false);
    expect(canAdvance(run(d, { type: 'credentialsValidated' }), env)).toBe(true);
    expect(canAdvance(run(d, { type: 'skipCredentials' }), env)).toBe(true);
  });

  it('offline needs nothing', () => {
    expect(canAdvance(at2('offline', Provider.LOCAL_INFERENCE), env)).toBe(true);
  });

  it('own-key cannot leave step 1 without a provider', () => {
    const d = run(initialDraft(), { type: 'setScenario', scenario: 'be-heard', keepProvider: true }, { type: 'next' },
      { type: 'setPath', path: 'own-key', provider: null });
    expect(canAdvance(d, env)).toBe(false);
  });
});

describe('draftFromRecord (Help re-run)', () => {
  it('prefills scenario, path and provider, and treats an already-valid key as validated', () => {
    const d = draftFromRecord({ scenario: 'be-heard', providerPath: 'own-key', provider: 'openai' }, { credentialsAlreadyValid: true });
    expect(d).toMatchObject({ step: 0, scenario: 'be-heard', providerPath: 'own-key', provider: 'openai', credentialsValidated: true });
  });

  it('leaves a migrated record (nulls) as a blank draft', () => {
    const d = draftFromRecord({ scenario: null, providerPath: null, provider: 'openai' }, { credentialsAlreadyValid: false });
    expect(d).toEqual(initialDraft());
  });
});
