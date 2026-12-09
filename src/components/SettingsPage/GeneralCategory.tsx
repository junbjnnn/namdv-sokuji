// src/components/SettingsPage/GeneralCategory.tsx
//
// "General" as mock v19 draws it (the owner approved it, 2026-11-15): two groups of plain rows —
// the basics (interface language, appearance), then maintenance and help (diagnostic logs, updates, the setup
// wizard, the guide) — each with its name and a line about it on the left and a real control on the right; the
// support address and the discussion board last, as two quiet links. What each control does is today's help
// section's, through the same helpers.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isElectron, isExtension } from '../../utils/environment';
import { isAnalyticsEnabled } from '../../config/analytics';
import { useStartBasicsTour } from '../Tour/useStartBasicsTour';
import { useSetSetupWizardOpen } from '../../stores/layoutStore';
import {
  useDiagnosticLogs,
  useLiveNotesSetting,
  useSetDiagnosticLogs,
  useSetLiveNotes,
  useSetShareUsageData,
  useSetThemeSetting,
  useShareUsageData,
  useThemeSetting,
} from '../../stores/settingsStore';
import { useAnalytics } from '../../lib/analytics';
import type { ThemeSetting } from '../../lib/theme/theme';
import ToggleSwitch from '../Settings/shared/ToggleSwitch';
import { INTERFACE_LANGUAGES } from '../Settings/sections/interfaceLanguages';
import { openExternalUrl, useInterfaceLanguageChange, useUpdateCheck } from '../Settings/sections/helpActions';
import type { CategoryBodyProps } from './SettingsPage';

// Focused interface languages for Vietnamese ↔ Japanese (+ English) users.
const FOCUSED_UI_ORDER = ['vi', 'en', 'ja'] as const;

// The mock's order: the system's, then dark, then light.
const APPEARANCES: ReadonlyArray<[ThemeSetting, string]> = [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']];

function Row({ name, line, children }: { name: string; line?: string; children: ReactNode }) {
  return (
    <div className="general-row">
      <div className="general-row__text">
        <span className="general-row__name">{name}</span>
        {line && <small className="general-row__line">{line}</small>}
      </div>
      <div className="general-row__control">{children}</div>
    </div>
  );
}

export function GeneralCategory({ locked }: CategoryBodyProps) {
  const { t, i18n } = useTranslation();
  const { trackEvent } = useAnalytics();
  const changeLanguage = useInterfaceLanguageChange('GeneralCategory');
  const update = useUpdateCheck();
  const theme = useThemeSetting();
  const setTheme = useSetThemeSetting();
  const logs = useDiagnosticLogs();
  const setLogs = useSetDiagnosticLogs();
  const shareUsage = useShareUsageData();
  const setShareUsage = useSetShareUsageData();
  const liveNotes = useLiveNotesSetting();
  const setLiveNotes = useSetLiveNotes();
  const setWizardOpen = useSetSetupWizardOpen();
  const startTour = useStartBasicsTour();
  const version = `v${__APP_VERSION__}`;
  const logsName = t('settings.diagnosticLogs', 'Diagnostic logs');
  const shareName = t('settings.shareUsageData', 'Share usage data');
  const liveNotesName = t('history.liveNotes', 'Live notes during a session');
  const activeUi = i18n?.language;
  const uiLanguages = [
    ...FOCUSED_UI_ORDER
      .map((code) => INTERFACE_LANGUAGES.find((l) => l.value === code))
      .filter((l): l is (typeof INTERFACE_LANGUAGES)[number] => Boolean(l)),
    ...INTERFACE_LANGUAGES.filter((l) => l.value === activeUi && !FOCUSED_UI_ORDER.includes(l.value as (typeof FOCUSED_UI_ORDER)[number])),
  ];

  return (
    <div className="general-category" id="help-section">
      <h3 className="settings-subhead">{t('settingsPage.general.basics', 'Basics')}</h3>
      <div className="general-list">
        <Row name={t('simpleConfig.interfaceLanguage', 'Interface Language')}>
          <select className="select-dropdown general-row__select" aria-label={t('simpleConfig.interfaceLanguage', 'Interface Language')}
            value={activeUi} disabled={locked} onChange={(e) => changeLanguage(e.target.value)}>
            {uiLanguages.map((lang) => <option key={lang.value} value={lang.value}>{lang.label}</option>)}
          </select>
        </Row>
        <Row name={t('settings.appearance', 'Appearance')}>
          <span className="settings-seg" role="group" aria-label={t('settings.appearance', 'Appearance')}>
            {APPEARANCES.map(([mode, fallback]) => (
              <button key={mode} type="button" aria-pressed={theme === mode} onClick={() => {
                if (mode === theme) return;
                void setTheme(mode);
                trackEvent('theme_changed', { from: theme, to: mode });
              }}>
                {t(`settings.appearanceMode.${mode}`, fallback)}
              </button>
            ))}
          </span>
        </Row>
        {isExtension() && (
          <Row
            name={liveNotesName}
            line={t('history.liveLine', 'During a session, {{service}} writes brief notes every 20 seconds beside the conversation. They are not kept.', { service: 'LLM API' })}
          >
            <ToggleSwitch checked={liveNotes} onChange={() => void setLiveNotes(!liveNotes)} label="" ariaLabel={liveNotesName} />
          </Row>
        )}
      </div>

      <h3 className="settings-subhead">{t('settingsPage.general.maintenance', 'Maintenance and help')}</h3>
      <div className="general-list">
        <Row name={logsName} line={t('settings.diagnosticLogsTooltip', 'Record what the app does, so you can attach it to a bug report. Off by default. While on, a “Logs” button appears in the title bar, and the setting stays on after a restart.')}>
          <ToggleSwitch checked={logs} onChange={() => void setLogs(!logs)} label="" ariaLabel={logsName} />
        </Row>
        {isAnalyticsEnabled() && (
          <Row name={shareName} line={t('settings.shareUsageDataTooltip', 'Send anonymous usage counts (which screens and features are used, never audio or transcripts).')}>
            <ToggleSwitch checked={shareUsage} onChange={() => void setShareUsage(!shareUsage)} label="" ariaLabel={shareName} />
          </Row>
        )}
        {isElectron() ? (
          <Row name={t('settingsPage.general.update', 'Updates')} line={t('settingsPage.general.updateLine', 'You have {{version}}.', { version })}>
            <button type="button" className="model-row__btn" disabled={update.status === 'checking'} onClick={update.check}>
              {update.status === 'checking' ? t('update.checking', 'Checking…')
                : update.result === 'not-available' ? t('update.upToDate', 'Up to date')
                  : update.result === 'error' ? t('update.error', 'Failed to check')
                    : t('update.checkButton', 'Check for updates')}
            </button>
          </Row>
        ) : (
          <Row name={t('settingsPage.general.version', 'Version')}
            line={isExtension() ? t('settingsPage.general.storeUpdates', "The browser's store keeps the extension up to date.") : undefined}>
            <span className="general-row__value">{version}</span>
          </Row>
        )}
        <Row name={t('settingsPage.general.wizard', 'Setup wizard')} line={t('settingsPage.general.wizardLine', 'Go through the wizard again; what you have saved comes pre-selected.')}>
          <button type="button" className="model-row__btn" disabled={locked} title={locked ? t('settings.sessionActiveNotice') : undefined}
            onClick={() => setWizardOpen(true)}>
            {t('settingsPage.general.rerun', 'Run again')}
          </button>
        </Row>
        <Row name={t('settingsPage.general.guide', 'Guide')} line={t('settingsPage.general.guideLine', 'Step-by-step tips on the main screen.')}>
          <button type="button" className="model-row__btn" onClick={startTour}>{t('settingsPage.general.restart', 'Start again')}</button>
        </Row>
      </div>
    </div>
  );
}
