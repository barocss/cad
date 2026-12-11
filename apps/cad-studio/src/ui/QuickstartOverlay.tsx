// First-60s Canvas Quickstart Overlay (#929):
// Floating prompt bar + 4 one-click starter cards anchored cleanly over the lower viewport on initial load,
// keeping the live 3D WebGPU solid visible above and allowing instant zero-CLI modeling or file drop.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { QUICKSTART_CARDS, type QuickstartCardId } from '../app/quickstartTemplates';
import type { ResolvedAiRuntime, StoredAiRuntimeSettings } from '../chat/aiRuntime';
import { AiRuntimePopover } from './AiRuntimePopover';
import { Icon } from './atoms';
import './quickstart.css';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface QuickstartOverlayProps {
  runtimeSettings: StoredAiRuntimeSettings;
  resolvedRuntime: ResolvedAiRuntime;
  probingLocal?: boolean;
  onUpdateRuntime(next: StoredAiRuntimeSettings): void;
  onRefreshLocal(): void;
  onSubmitPrompt(prompt: string): void;
  onSelectCard(cardId: QuickstartCardId): void;
  onDropFiles(files: FileList): void;
  onDismiss(): void;
}

export function QuickstartOverlay({
  runtimeSettings,
  resolvedRuntime,
  probingLocal = false,
  onUpdateRuntime,
  onRefreshLocal,
  onSubmitPrompt,
  onSelectCard,
  onDropFiles,
  onDismiss,
}: QuickstartOverlayProps) {
  const [prompt, setPrompt] = useState('');
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !runtimeOpen) onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDismiss, runtimeOpen]);

  const handleSubmit = () => {
    if (!resolvedRuntime.enabled) {
      setRuntimeOpen(true);
      return;
    }
    const trimmed = prompt.trim();
    if (!trimmed) return;
    onSubmitPrompt(trimmed);
    setPrompt('');
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    setDragging(false);
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    onDropFiles(event.dataTransfer.files);
  };

  return (
    <section
      className="quickstart-layer"
      aria-label="Quickstart"
      onDragOver={handleDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <div className={'card quickstart-card' + (dragging ? ' dragging' : '')}>
        <div className="quickstart-header">
          <div className="quickstart-title-row">
            <span className="quickstart-eyebrow">Quickstart</span>
            <span className="muted small">Generate a parametric B-Rep solid or pick a starter below</span>
          </div>
          <div className="quickstart-header-actions">
            <AiRuntimePopover
              settings={runtimeSettings}
              resolved={resolvedRuntime}
              probingLocal={probingLocal}
              placement="above-right"
              open={runtimeOpen}
              onOpenChange={setRuntimeOpen}
              onUpdateSettings={onUpdateRuntime}
              onRefreshLocal={onRefreshLocal}
            />
            <ToolIconButton
              type="button"
              size="tiny"
              aria-label="Dismiss quickstart"
              title="Dismiss quickstart (Esc)"
              onClick={onDismiss}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>
        </div>

        <form
          className="quickstart-prompt-bar"
          onSubmit={e => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <Icon name="chat" small className="quickstart-prompt-icon" />
          <input
            type="text"
            className="quickstart-prompt-input"
            aria-label="Quickstart AI prompt"
            placeholder={resolvedRuntime.enabled
              ? 'Describe a part or edit (e.g. “60×40×6 mounting plate with four M4 corner holes”)…'
              : 'Describe a part — click Connect AI or the runtime pill to add a BYOK key or Cloud Trial…'}
            value={prompt}
            onChange={e => setPrompt(e.currentTarget.value)}
            onKeyDown={e => e.stopPropagation()}
          />
          <button
            type="submit"
            className="primary quickstart-submit"
            disabled={resolvedRuntime.enabled && !prompt.trim()}
          >
            {resolvedRuntime.enabled ? 'Generate' : 'Connect AI'}
          </button>
        </form>

        <input
          ref={importInputRef}
          type="file"
          accept=".bcad,.step,.stp,.stl,.3mf,.obj,.igs,.iges,.dxf,.kicad_pcb,image/*"
          hidden
          aria-label="Quickstart import file"
          onChange={e => {
            if (e.target.files?.length) onDropFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="quickstart-grid" role="list" aria-label="Starter templates">
          {QUICKSTART_CARDS.map(card => (
            <button
              key={card.id}
              type="button"
              role="listitem"
              className="quickstart-starter"
              data-quickstart-card={card.id}
              onClick={() => {
                if (card.id === 'import') {
                  importInputRef.current?.click();
                  return;
                }
                onSelectCard(card.id);
              }}
            >
              <div className="quickstart-starter-top">
                <Icon name={card.icon} small className="quickstart-starter-icon" />
                <span className="quickstart-starter-badge">{card.badge}</span>
              </div>
              <div className="quickstart-starter-title">{card.title}</div>
              <div className="quickstart-starter-sub">{card.subtitle}</div>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
