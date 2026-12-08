# BYOK LLM translation (OpenAI-compatible API) for the local line-up

Status: implemented (uncommitted), 2026-12-08

## Outcome
The line-up's "Translation" card offers **LLM API** next to Bing and this device's models. The user enters a base URL,
a model and an optional API key; a session using local transcription translates every segment through
`POST {baseUrl}/chat/completions` of any OpenAI-compatible service (OpenAI, OpenRouter, Groq, DeepSeek, Ollama,
LM Studio…).

## Decisions
- Base URL is free-form (user choice, 2026-12-08). Extension: CSP `connect-src` gains `https:` plus
  `http://localhost:*` / `http://127.0.0.1:*`; `optional_host_permissions` lists `https://*/*` and `http://*/*`,
  and Save asks for the one origin entered (removes CORS from the equation).
- Line-up provider id `llm_api` (family `local_inference`, translation only), like `bing`.
- Manifest entry `llm-api-translator` (`isCloudModel`, `lineUpOnly`): never an automatic or engine-slot choice,
  only reached through the line-up.
- Settings and key live in their own store (`settings.llmTranslation.*`), read by the readiness check and the
  session build; the key reaches the worker in the init message only.
- Prompt: the local provider's translation instructions (default prompt with `<transcript>` wrapping).

## Non-goals
- Electron CORS bypass (services without CORS such as Ollama need `OLLAMA_ORIGINS`).
- Streaming partial translations; per-direction connections; LAN `http://` hosts in the extension.

## Acceptance
- Choosing LLM API with nothing set: card says "Needs setup", Start is refused with a notice pointing to the card.
- Configured: "Test" translates a sample; a session translates through the API; errors (401, 429, 404, network) are
  worded per cause.
- Existing tests for line-up, selection, translation engine, local provider, manifest and locales pass.

## Files
- new: `src/lib/llm-translation/{connection,client}.ts`, `src/stores/llmTranslationStore.ts`,
  `src/lib/local-inference/workers/llm-api-translation.worker.ts`, `src/components/SettingsPage/LlmTranslationOptions.tsx`
- edit: line-up catalog/localStages, `resolveWithStages`, `candidates.wasm`, manifest, `TranslationEngine`,
  local provider `check`/`config`/`adapter`/`engines`/`LocalInferenceSettings`, `LineUpCategory`, `ProviderOption`,
  notices, 30 locale catalogs, `extension/manifest.json`

## Follow-ups landed (2026-12-08, uncommitted)
- Word list at the LLM API's own limits (`WORD_LIMITS.llm_api`: 500 entries, 4,000 background chars).
- 10 s request timeout (`LLM_REQUEST_TIMEOUT_MS`); a missed sentence falls back, then 30 s of skipping the LLM API
  (`LLM_FALLBACK_COOLDOWN_MS`). Notice `translation_fallback`.
- Quick draft (extension, Chrome 138+ Translator API, `src/lib/llm-translation/chromeTranslator.ts`): each sentence's
  translation segment opens at once with Chrome's on-device translation, outside the serial queue; the LLM API's answer
  replaces its text (`segmentText` snapshot); a slow or failed LLM API keeps the draft (worker `fallback: 'none'`).
  Bing remains the fallback only when no draft can be made (pack not downloaded, unsupported browser, setting off).
  Setting `settings.llmTranslation.quickDraft` (default on); packs downloaded from the card's button (user gesture).

## Benchmark notes (40 real segments, project glossary 110 entries)
- Bing 1.9 s mean, 9/27 terms; inkling-2-mini 3.8–5.0 s mean, p90 7.9–9.1 s, 21–23/27 terms.
- inkling-2-mini always reasons (thinking cannot be turned off server-side); a compact prompt with a per-sentence
  glossary (incl. `heardAs`) cuts reasoning ~23% and prompt tokens ~93% — not yet applied to the app.

## Reasoning budget and meeting prompt (2026-12-08, uncommitted)
- Each request sends `reasoning_effort: none`, `thinking_token_budget` (default 64, setting
  `settings.llmTranslation.thinkingBudget`, empty = not sent) and temperature 0; an HTTP 400 is retried once without
  them and the session stops sending them (services that do not know the fields).
- Per-sentence prompt (`src/lib/llm-translation/prompt.ts`): short instruction, meeting context (background's first
  sentence), rules for register, numbers and garbled speech (no notes or apologies), and only the word-list entries the
  sentence mentions, by written form, `heardAs` or translation. A reply that is only a bracketed remark counts as empty.
  The user's own Advanced prompt is kept, with the terms line appended.
- Timeout 5 s (`LLM_REQUEST_TIMEOUT_MS`).
- Measured on 40 real segments through the app's own code: mean 0.70 s, p90 0.9 s, max 1.3 s, no timeout; 26/27 terms.
  Blind judging (Claude) vs full reasoning: 24 ties, 8 full better, 2 budget better (before the rules: 17 / 12 / 6).
