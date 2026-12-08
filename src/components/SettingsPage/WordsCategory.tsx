// src/components/SettingsPage/WordsCategory.tsx
//
// Per-meeting Glossary & Context manager for namdv-trans.
// Users can create, switch, rename, duplicate, delete, import, and export
// separate glossary + meeting context profiles for each meeting.
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import {
  addWords,
  normaliseEntries,
  useWordList,
  type WordEntry,
} from '../../lib/words/list';
import { WORD_LIMITS } from '../../lib/words/forService';
import FormInput from '../Settings/shared/FormInput';
import type { CategoryBodyProps } from './SettingsPage';
import './WordsCategory.scss';

/** The services' own names: brands, not words to translate. "This device" is the local engines. */
const SERVICE_NAMES: Readonly<Record<string, string>> = {
  soniox: 'Soniox',
  openai: 'OpenAI Realtime',
  qwen_livetranslate: 'Qwen LiveTranslate',
  volcengine_ast2: 'Doubao AST 2.0',
  gemini: 'Gemini Live',
  // The user's own LLM API, chosen for translation in the line-up.
  llm_api: 'LLM API',
};

interface Draft { written: string; translation: string; heardAs: string }
const toDraft = (e: WordEntry): Draft => ({
  written: e.written,
  translation: e.translation ?? '',
  heardAs: e.heardAs ?? '',
});

/**
 * Pasted lines, one entry each:
 * - `written`
 * - `written = translation`
 * - `written = translation | heardAs1, heardAs2`
 * - `written | heardAs1, heardAs2`
 */
export function parsePasted(text: string): WordEntry[] {
  return normaliseEntries(text.split('\n').map((rawLine) => {
    const line = rawLine.trim();
    if (!line) return { written: '' };
    const pipe = line.indexOf('|');
    const main = pipe < 0 ? line : line.slice(0, pipe);
    const heardAs = pipe < 0 ? undefined : line.slice(pipe + 1);
    const eq = main.indexOf('=');
    if (eq < 0) return { written: main, ...(heardAs ? { heardAs } : {}) };
    return {
      written: main.slice(0, eq),
      translation: main.slice(eq + 1),
      ...(heardAs ? { heardAs } : {}),
    };
  }));
}

export function WordsCategory({ locked }: CategoryBodyProps) {
  const { t } = useTranslation();
  const profiles = useWordList((s) => s.profiles);
  const activeProfileId = useWordList((s) => s.activeProfileId);
  const entries = useWordList((s) => s.entries);
  const background = useWordList((s) => s.background);
  const loaded = useWordList((s) => s.loaded);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];

  const [rows, setRows] = useState<Draft[]>(() => entries.map(toDraft));
  const [backgroundDraft, setBackgroundDraft] = useState(background);
  const [pasted, setPasted] = useState('');
  const [nameModalMode, setNameModalMode] = useState<'create' | 'rename' | null>(null);
  const [profileNameInput, setProfileNameInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { if (!loaded) void useWordList.getState().load(); }, [loaded]);

  // Sync rows & background when switching profiles or when updated externally.
  useEffect(() => {
    setRows((now) => (JSON.stringify(normaliseEntries(now)) === JSON.stringify(entries) ? now : entries.map(toDraft)));
  }, [entries, activeProfileId]);

  useEffect(() => {
    setBackgroundDraft(background);
  }, [background, activeProfileId]);

  const flushCurrentEdits = async () => {
    const state = useWordList.getState();
    if (JSON.stringify(normaliseEntries(rows)) !== JSON.stringify(state.entries)) {
      await state.setEntries(rows);
    }
    if (backgroundDraft !== state.background) {
      await state.setBackground(backgroundDraft);
    }
  };

  const save = (next: Draft[]) => {
    setRows(next);
    if (JSON.stringify(normaliseEntries(next)) === JSON.stringify(useWordList.getState().entries)) return;
    void useWordList.getState().setEntries(next);
  };
  const edit = (i: number, field: keyof Draft, value: string) =>
    setRows(rows.map((r, k) => (k === i ? { ...r, [field]: value } : r)));

  const addPasted = async () => {
    await addWords(parsePasted(pasted));
    setPasted('');
  };

  const handleSelectProfile = async (nextId: string) => {
    if (nextId === activeProfileId) return;
    await flushCurrentEdits();
    await useWordList.getState().selectProfile(nextId);
    setNameModalMode(null);
    setStatusMsg(null);
  };

  const openCreateProfile = () => {
    setProfileNameInput('');
    setNameModalMode('create');
    setStatusMsg(null);
  };

  const openRenameProfile = () => {
    setProfileNameInput(activeProfile?.name ?? '');
    setNameModalMode('rename');
    setStatusMsg(null);
  };

  const submitProfileName = async () => {
    const trimmed = profileNameInput.trim();
    if (!trimmed) return;
    await flushCurrentEdits();
    if (nameModalMode === 'create') {
      await useWordList.getState().createProfile(trimmed);
      setStatusMsg({ kind: 'ok', text: `Created meeting profile "${trimmed}".` });
    } else if (nameModalMode === 'rename' && activeProfile) {
      await useWordList.getState().renameProfile(activeProfile.id, trimmed);
      setStatusMsg({ kind: 'ok', text: `Renamed to "${trimmed}".` });
    }
    setNameModalMode(null);
    setProfileNameInput('');
  };

  const handleDuplicate = async () => {
    if (!activeProfile) return;
    await flushCurrentEdits();
    const copy = await useWordList.getState().duplicateProfile(activeProfile.id);
    if (copy) setStatusMsg({ kind: 'ok', text: `Duplicated as "${copy.name}".` });
  };

  const handleDelete = async () => {
    if (!activeProfile || profiles.length <= 1) return;
    const deletedName = activeProfile.name;
    const ok = await useWordList.getState().deleteProfile(activeProfile.id);
    if (ok) setStatusMsg({ kind: 'ok', text: `Deleted "${deletedName}".` });
  };

  const handleExport = async () => {
    if (!activeProfile) return;
    await flushCurrentEdits();
    const fresh = useWordList.getState().profiles.find((p) => p.id === activeProfile.id) ?? activeProfile;
    const payload = {
      name: fresh.name,
      background: fresh.background,
      entries: fresh.entries,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = fresh.name.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, '-').replace(/^-|-$/g, '') || 'meeting-glossary';
    a.download = `${slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as { name?: string; background?: string; entries?: WordEntry[] };
      if (!parsed || typeof parsed !== 'object') throw new Error('Invalid JSON object');
      await flushCurrentEdits();
      const fallbackName = file.name.replace(/\.json$/i, '');
      const created = await useWordList.getState().importProfile({
        name: parsed.name || fallbackName,
        background: parsed.background,
        entries: parsed.entries,
      });
      setStatusMsg({ kind: 'ok', text: `Imported "${created.name}" (${created.entries.length} terms).` });
    } catch {
      setStatusMsg({ kind: 'err', text: 'Could not import file. Expected JSON with { name, background, entries }.' });
    }
  };

  const byModel = t('settingsPage.wordList.byModel', 'Depends on model');
  const columnName: Record<string, string> = {
    terms: t('settingsPage.wordList.written', 'Written as'),
    translations: t('settingsPage.wordList.translation', 'Translation'),
    heardAs: t('settingsPage.wordList.heardAs', 'Often heard as'),
    background: t('settingsPage.wordList.background', 'Meeting context'),
  };

  return (
    <div className="settings-category words-category">
      <div className="words-category__profiles">
        <div className="words-category__profiles-head">
          <label htmlFor="meeting-profile-select" className="words-category__profiles-label">
            {t('settingsPage.wordList.meetingProfile', 'Meeting glossary profile')}
          </label>
          <select
            id="meeting-profile-select"
            className="words-category__profile-select"
            value={activeProfileId}
            disabled={locked}
            onChange={(e) => void handleSelectProfile(e.target.value)}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.entries.length})
              </option>
            ))}
          </select>
        </div>

        <div className="words-category__profile-actions">
          <button type="button" className="model-row__btn" disabled={locked} onClick={openCreateProfile} title="Create new meeting profile">
            <Plus size={13} aria-hidden="true" /> New
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={openRenameProfile} title="Rename current profile">
            <Pencil size={13} aria-hidden="true" /> Rename
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={() => void handleDuplicate()} title="Duplicate current profile">
            <Copy size={13} aria-hidden="true" /> Duplicate
          </button>
          <button
            type="button"
            className="model-row__btn"
            disabled={locked || profiles.length <= 1}
            onClick={() => void handleDelete()}
            title="Delete current profile"
          >
            <Trash2 size={13} aria-hidden="true" /> Delete
          </button>
          <button type="button" className="model-row__btn" disabled={locked} onClick={() => fileInputRef.current?.click()} title="Import profile JSON">
            <Upload size={13} aria-hidden="true" /> Import
          </button>
          <button type="button" className="model-row__btn" onClick={() => void handleExport()} title="Export profile JSON">
            <Download size={13} aria-hidden="true" /> Export
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => void handleImportFile(e)}
          />
        </div>

        {nameModalMode && (
          <div className="words-category__profile-editor">
            <FormInput
              aria-label={nameModalMode === 'create' ? 'New meeting profile name' : 'Rename meeting profile'}
              placeholder="e.g. Client A - Weekly Sync (JP)"
              value={profileNameInput}
              disabled={locked}
              autoFocus
              onChange={(e) => setProfileNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitProfileName();
                if (e.key === 'Escape') setNameModalMode(null);
              }}
            />
            <button type="button" className="model-row__btn" disabled={locked || !profileNameInput.trim()} onClick={() => void submitProfileName()}>
              <Check size={13} aria-hidden="true" /> Save
            </button>
            <button type="button" className="model-row__btn" onClick={() => setNameModalMode(null)}>
              <X size={13} aria-hidden="true" /> Cancel
            </button>
          </div>
        )}

        {statusMsg && (
          <div className={`words-category__status words-category__status--${statusMsg.kind}`}>
            {statusMsg.text}
          </div>
        )}
      </div>

      <p className="words-category__hint">
        {t(
          'settingsPage.wordList.hint',
          'Configure a separate context and glossary for each meeting. Sent to your active provider at session start (including LLM system instructions for Gemini Live & OpenAI Realtime).',
        )}
      </p>

      <div className="words-category__background">
        <label htmlFor="words-background">{columnName.background}</label>
        <small>
          {t(
            'settingsPage.wordList.backgroundHint',
            'What this meeting is about: project name, agenda, participants, domain background, and preferred translation style.',
          )}
        </small>
        <textarea
          id="words-background"
          rows={4}
          value={backgroundDraft}
          disabled={locked}
          placeholder="Example: Weekly sprint review for Project X (JP <-> VI/EN). Keep technical terms in English. Speaker Tanaka-san is PM."
          onChange={(e) => setBackgroundDraft(e.target.value)}
          onBlur={() => void useWordList.getState().setBackground(backgroundDraft)}
        />
      </div>

      <table className="words-category__table">
        <thead>
          <tr>
            <th scope="col">{columnName.terms}</th>
            <th scope="col">{columnName.translations}</th>
            <th scope="col">{columnName.heardAs}</th>
            <th scope="col"><span className="visually-hidden">{t('settingsPage.wordList.remove', 'Remove')}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {(['written', 'translation', 'heardAs'] as const).map((field) => (
                <td key={field}>
                  <FormInput
                    aria-label={`${field === 'written' ? columnName.terms : field === 'translation' ? columnName.translations : columnName.heardAs} ${i + 1}`}
                    placeholder={
                      field === 'written'
                        ? 'e.g. マイナビテクタス'
                        : field === 'translation'
                          ? 'e.g. Mynavi TechTus'
                          : 'e.g. マイナビてくたす, まいなび'
                    }
                    value={r[field]}
                    disabled={locked}
                    spellCheck={false}
                    onChange={(e) => edit(i, field, e.target.value)}
                    onBlur={() => save(rows)}
                  />
                </td>
              ))}
              <td>
                <button
                  type="button"
                  className="model-row__btn"
                  disabled={locked}
                  aria-label={`${t('settingsPage.wordList.remove', 'Remove')} ${i + 1}`}
                  onClick={() => save(rows.filter((_, k) => k !== i))}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        className="model-row__btn words-category__add"
        disabled={locked}
        onClick={() => setRows([...rows, { written: '', translation: '', heardAs: '' }])}
      >
        <Plus size={14} aria-hidden="true" /> {t('settingsPage.wordList.addRow', 'Add a row')}
      </button>

      <div className="words-category__paste">
        <label htmlFor="words-paste">
          {t(
            'settingsPage.wordList.paste',
            'Paste several: one per line — "written", "written = translation", or "written = translation | heardAs1, heardAs2"',
          )}
        </label>
        <textarea
          id="words-paste"
          rows={3}
          value={pasted}
          disabled={locked}
          spellCheck={false}
          placeholder="マイナビテクタス = Mynavi TechTus | マイナビてくたす, まいなび"
          onChange={(e) => setPasted(e.target.value)}
        />
        <button type="button" className="model-row__btn" disabled={locked || !pasted.trim()} onClick={() => void addPasted()}>
          {t('settingsPage.wordList.addPasted', 'Add these')}
        </button>
      </div>

      <table className="words-category__usage">
        <caption>{t('settingsPage.wordList.usage', 'Which services use what')}</caption>
        <thead>
          <tr><th scope="col">{t('settingsPage.wordList.service', 'Service')}</th>{Object.values(columnName).map((c) => <th scope="col" key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {Object.entries(WORD_LIMITS).map(([id, limit]) => {
            const llmPrompted = id === 'gemini' || id === 'openai';
            return (
              <tr key={id}>
                <th scope="row">{SERVICE_NAMES[id] ?? t('settingsPage.wordList.thisDevice', 'This device')}</th>
                {(['terms', 'translations', 'heardAs', 'background'] as const).map((c) => {
                  const supported = llmPrompted || limit.columns.includes(c) || (id === 'soniox' && c === 'heardAs');
                  const conditional = !llmPrompted && limit.byModel?.includes(c);
                  return <td key={c}>{!supported ? '—' : conditional ? byModel : '✓'}</td>;
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <small className="words-category__others">
        {t(
          'settingsPage.wordList.byModelNote',
          'Gemini Live, OpenAI Realtime, and OpenAI Live receive your Meeting context, Glossary, and Often-heard-as corrections directly in their system instructions.',
        )}
      </small>
    </div>
  );
}
