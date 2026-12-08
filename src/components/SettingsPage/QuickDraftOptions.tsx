// src/components/SettingsPage/QuickDraftOptions.tsx
//
// The LLM API card's quick draft: Chrome's on-device translation shown at once,
// replaced by the LLM API's answer when it arrives. A switch, each direction's
// language-pack state, and the download a pack needs — from a click, since the
// browser refuses one without a user gesture.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import {
  chromeTranslatorAvailability, chromeTranslatorSupported, prepareChromeTranslator, type ChromeTranslatorAvailability,
} from '../../lib/llm-translation/chromeTranslator';
import { languageLabel } from '../../lib/language/label';
import { useLlmTranslationStore } from '../../stores/llmTranslationStore';
import { useProviderStore } from '../../stores/providerStore';

type Direction = { source: string; target: string };

export function QuickDraftOptions({ disabled }: { disabled: boolean }) {
  const { t, i18n } = useTranslation();
  const on = useLlmTranslationStore((s) => s.quickDraft);
  const pair = useProviderStore((s) => s.entries.local_inference?.pair);
  const [states, setStates] = useState<Record<string, ChromeTranslatorAvailability>>({});
  const [progress, setProgress] = useState<number | null>(null);
  const supported = chromeTranslatorSupported();

  const directions: Direction[] = pair?.source && pair.target
    ? [{ source: pair.source, target: pair.target }, { source: pair.target, target: pair.source }]
    : [];
  const key = (d: Direction) => `${d.source}>${d.target}`;
  const refresh = useCallback(async () => {
    const next: Record<string, ChromeTranslatorAvailability> = {};
    for (const d of directions) next[key(d)] = await chromeTranslatorAvailability(d.source, d.target);
    setStates(next);
  }, [pair?.source, pair?.target]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (supported && on) void refresh(); }, [supported, on, refresh]);

  const download = async () => {
    // Every direction still to fetch, from this one click.
    for (const d of directions) {
      if (states[key(d)] !== 'downloadable' && states[key(d)] !== 'downloading') continue;
      setProgress(0);
      await prepareChromeTranslator(d.source, d.target, (loaded) => setProgress(loaded));
    }
    setProgress(null);
    await refresh();
  };

  const name = t('settingsPage.lineup.llm.quickDraft', 'Quick translation first');
  const stateWord = (a: ChromeTranslatorAvailability | undefined) => {
    if (a === 'available') return t('settingsPage.lineup.llm.draftReady', 'ready');
    if (a === 'downloadable' || a === 'downloading') return t('settingsPage.lineup.llm.draftNeedsDownload', 'needs a download');
    return t('settingsPage.lineup.llm.draftUnavailable', 'not offered by Chrome');
  };
  const needsDownload = directions.some((d) => states[key(d)] === 'downloadable' || states[key(d)] === 'downloading');

  return (
    <div className="lineup-stage__options-body">
      <div className="api-key-input-group">
        <span>{name}</span>
        <ToggleSwitch checked={on} onChange={() => useLlmTranslationStore.getState().setQuickDraft(!on)} label="" ariaLabel={name} disabled={disabled} />
      </div>
      <p className="lineup-stage__unused">
        {t('settingsPage.lineup.llm.quickDraftHint', 'Chrome translates each sentence on this device at once; the LLM API’s translation replaces it when it arrives, and stays if the LLM API is slow or fails.')}
      </p>
      {on && !supported && (
        <div className="validation-message error">{t('settingsPage.lineup.llm.draftUnsupported', 'This browser has no on-device translator (Chrome 138 or later): a sentence the LLM API misses is translated by Bing instead.')}</div>
      )}
      {on && supported && directions.length > 0 && (
        <>
          <p className="lineup-stage__unused">
            {directions.map((d) => `${languageLabel(d.source, i18n.language)} → ${languageLabel(d.target, i18n.language)}: ${stateWord(states[key(d)])}`).join(' · ')}
          </p>
          {needsDownload && (
            <button type="button" className="validate-button" onClick={() => void download()} disabled={disabled || progress !== null}>
              {progress !== null
                ? t('settingsPage.lineup.llm.draftDownloading', 'Downloading… {{percent}}%', { percent: Math.round(progress * 100) })
                : t('settingsPage.lineup.llm.draftDownload', 'Download the language packs')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
