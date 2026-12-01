// First-60s Canvas Quickstart Overlay (#929):
// Non-intrusive floating launcher over `.stage` with 4 one-click starter cards and an inline AI prompt bar.
// Never traps focus or pointer events across the viewport; dismisses on ×, Esc, any edit, or persisted toggle.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  QUICKSTART_CARDS,
  isQuickstartDismissedOnStartup,
  setQuickstartDismissedOnStartup,
  type QuickstartCardSpec,
} from '../app/quickstartPresets';
import { Icon, Kbd } from './atoms';

export interface QuickstartOverlayProps {
  open: boolean;
  aiReady: boolean;
  runtimeLabel: string;
  shortcutsDisabled?: boolean;
  onDismiss(): void;
  onSelectCard(card: QuickstartCardSpec): void;
  onSubmitPrompt(prompt: string): void;
  onImportFile(file: File): void;
  onOpenRuntimeSetup(): void;
}

const IMPORT_ACCEPT = '.step,.stp,.bcad,.stl,.obj,.igs,.iges,.json,image/png,image/jpeg,image/webp';

export function QuickstartOverlay({
  open,
  aiReady,
  runtimeLabel,
  shortcutsDisabled = false,
  onDismiss,
  onSelectCard,
  onSubmitPrompt,
  onImportFile,
  onOpenRuntimeSetup,
}: QuickstartOverlayProps) {
  const [prompt, setPrompt] = useState('');
  const [dontShow, setDontShow] = useState(() => isQuickstartDismissedOnStartup());
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || shortcutsDisabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, shortcutsDisabled, onDismiss]);

  if (!open) return null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      if (!aiReady) onOpenRuntimeSetup();
      return;
    }
    onSubmitPrompt(trimmed);
    setPrompt('');
  };

  const handleCardClick = (card: QuickstartCardSpec) => {
    if (card.kind === 'import') {
      fileInputRef.current?.click();
      return;
    }
    onSelectCard(card);
  };

  const handleToggleDontShow = (checked: boolean) => {
    setDontShow(checked);
    setQuickstartDismissedOnStartup(checked);
  };

  return (
    <section
      className="card quickstart-overlay"
      aria-label="Quickstart"
      data-quickstart-open="true"
    >
      <div className="quickstart-head">
        <div className="quickstart-title-group">
          <Icon name="lightbulb" small className="accent" />
          <span className="quickstart-title">Start in 60 seconds</span>
          <span className="muted quickstart-subtitle">Pick a parametric starter or describe a part</span>
        </div>
        <div className="quickstart-head-actions">
          <button
            type="button"
            className={'quickstart-runtime-badge ' + (aiReady ? 'ready' : 'idle')}
            aria-label={`AI runtime: ${runtimeLabel}`}
            title={aiReady ? `AI ready (${runtimeLabel})` : 'Configure Trial, BYOK API key, or Local MCP'}
            onClick={onOpenRuntimeSetup}
          >
            <span className={'runtime-dot ' + (aiReady ? 'ready' : 'idle')} aria-hidden="true" />
            <span>{runtimeLabel}</span>
          </button>
          <button
            type="button"
            className="tool small"
            aria-label="Close quickstart"
            title="Dismiss Quickstart (Esc)"
            onClick={onDismiss}
          >
            <Icon name="close" small />
          </button>
        </div>
      </div>

      <form className="quickstart-prompt-bar" onSubmit={handleSubmit}>
        <Icon name="chat" small className="muted" />
        <input
          type="text"
          className="quickstart-prompt-input"
          aria-label="Quickstart AI prompt"
          placeholder="Describe a part to build (e.g. 64×32×8 mounting plate with 4× M4 holes)…"
          value={prompt}
          onChange={e => setPrompt(e.currentTarget.value)}
          onKeyDown={e => e.stopPropagation()}
        />
        <Button
          type="submit"
          size="sm"
          variant={aiReady || prompt.trim() ? 'default' : 'outline'}
          className="quickstart-prompt-submit"
        >
          <span>{aiReady ? 'Build' : prompt.trim() ? 'Open AI' : 'Set up AI'}</span>
          <Icon name="arrow_forward" small />
        </Button>
      </form>

      <div className="quickstart-grid" role="group" aria-label="Starter presets">
        {QUICKSTART_CARDS.map(card => (
          <button
            key={card.id}
            type="button"
            className="quickstart-card"
            data-quickstart-card={card.id}
            onClick={() => handleCardClick(card)}
          >
            <div className="quickstart-card-top">
              <span className="quickstart-card-icon">
                <Icon name={card.icon} small />
              </span>
              <span className="quickstart-card-badge">
                {card.kind === 'prompt-or-template' ? (aiReady ? 'AI Prompt' : 'Parametric') : card.badge}
              </span>
            </div>
            <span className="quickstart-card-title">{card.title}</span>
            <span className="quickstart-card-desc muted">{card.description}</span>
          </button>
        ))}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept={IMPORT_ACCEPT}
        hidden
        aria-label="Quickstart import file"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) onImportFile(file);
          e.target.value = '';
        }}
      />

      <div className="quickstart-footer">
        <label className="quickstart-startup-toggle">
          <input
            type="checkbox"
            checked={dontShow}
            onChange={e => handleToggleDontShow(e.currentTarget.checked)}
          />
          <span>Don’t show on startup</span>
        </label>
        <span className="muted quickstart-dismiss-hint">
          <Kbd>Esc</Kbd> to dismiss
        </span>
      </div>
    </section>
  );
}
