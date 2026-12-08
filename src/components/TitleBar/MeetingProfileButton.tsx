// src/components/TitleBar/MeetingProfileButton.tsx
//
// Quick per-meeting glossary & context switcher in the TitleBar.
import React, { useEffect, useState } from 'react';
import { BookOpen, Check, SlidersHorizontal } from 'lucide-react';
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
  useClick,
  useDismiss,
  useRole,
  useInteractions,
  FloatingPortal,
} from '@floating-ui/react';
import { useWordList } from '../../lib/words/list';
import { useRunState } from '../../app/useRun';
import { useNavigateToSettings } from '../../stores/settingsStore';
import './MeetingProfileButton.scss';

const MeetingProfileButton: React.FC = () => {
  const profiles = useWordList((s) => s.profiles);
  const activeProfileId = useWordList((s) => s.activeProfileId);
  const loaded = useWordList((s) => s.loaded);
  const run = useRunState();
  const navigateToSettings = useNavigateToSettings();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!loaded) void useWordList.getState().load();
  }, [loaded]);

  const active = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const locked = run.phase !== 'idle';

  const floating = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  });

  const interactions = useInteractions([
    useClick(floating.context),
    useDismiss(floating.context),
    useRole(floating.context, { role: 'dialog' }),
  ]);

  const handleSelect = async (id: string) => {
    if (locked || id === activeProfileId) return;
    await useWordList.getState().selectProfile(id);
    setOpen(false);
  };

  const handleManage = () => {
    setOpen(false);
    navigateToSettings('words');
  };

  const activeLabel = active ? active.name : 'Default';
  const count = active ? active.entries.length : 0;

  return (
    <>
      <button
        type="button"
        ref={floating.refs.setReference}
        {...interactions.getReferenceProps()}
        className={`title-bar__action meeting-profile-btn${open ? ' is-active' : ''}`}
        title={`Meeting glossary: ${activeLabel} (${count} terms)`}
        aria-label={`Meeting glossary: ${activeLabel}`}
      >
        <BookOpen size={14} aria-hidden="true" />
        <span className="title-bar__action-label meeting-profile-btn__label">{activeLabel}</span>
      </button>

      {open && (
        <FloatingPortal>
          <div
            ref={floating.refs.setFloating}
            style={floating.floatingStyles}
            className="meeting-profile-popover"
            aria-label="Meeting glossary profiles"
            {...interactions.getFloatingProps()}
          >
            <div className="meeting-profile-popover__header">
              <span>Meeting Glossary</span>
              {locked && <span className="meeting-profile-popover__lock">Locked in session</span>}
            </div>

            <div className="meeting-profile-popover__list" role="listbox" aria-label="Meeting profiles">
              {profiles.map((p) => {
                const isSelected = p.id === activeProfileId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={locked && !isSelected}
                    className={`meeting-profile-popover__item${isSelected ? ' is-selected' : ''}`}
                    onClick={() => void handleSelect(p.id)}
                  >
                    <span className="meeting-profile-popover__item-main">
                      <span className="meeting-profile-popover__item-name">{p.name}</span>
                      <span className="meeting-profile-popover__item-meta">
                        {p.entries.length} {p.entries.length === 1 ? 'term' : 'terms'}
                        {p.background.trim() ? ' · context' : ''}
                      </span>
                    </span>
                    {isSelected && <Check size={14} className="meeting-profile-popover__check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            {active?.background.trim() && (
              <div className="meeting-profile-popover__preview">
                {active.background.trim()}
              </div>
            )}

            <div className="meeting-profile-popover__footer">
              <button type="button" className="meeting-profile-popover__manage" onClick={handleManage}>
                <SlidersHorizontal size={13} aria-hidden="true" />
                <span>Manage glossaries…</span>
              </button>
            </div>
          </div>
        </FloatingPortal>
      )}
    </>
  );
};

export default MeetingProfileButton;
