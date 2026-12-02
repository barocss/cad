import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Command, Ctx, Selection } from '@barocss/cad-model/app/commands';
import { emptySel } from '../app/studioConstants';
import type { PickFilter } from '../app/useStudioPreferences';
import type { DragSelectMode } from '../viewport/lassoSelection';
import { Icon, Kbd } from './atoms';

export interface SelectMenuProps {
  open: boolean;
  onClose(): void;
  dragSelectMode: DragSelectMode;
  onChangeDragSelectMode(mode: DragSelectMode): void;
  pickFilter: PickFilter;
  onChangePickFilter(filter: PickFilter): void;
  sharpEdgeAngle: number;
  onChangeSharpEdgeAngle(angle: number): void;
  onSelectSharpEdges(angle: number): void;
  sharpEdgesAvailable: boolean;
  sharpEdgesReason?: string;
  selectionCommands: readonly Command[];
  ctx: Ctx;
  onRunSelectCommand(command: Command): void;
  hasSelection: boolean;
  onClearSelection(selection: Selection): void;
}

const PICK_FILTER_CHOICES: readonly { value: PickFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'face', label: 'Faces' },
  { value: 'edge', label: 'Edges' },
  { value: 'body', label: 'Bodies' },
];

export function SelectMenu({
  open,
  onClose,
  dragSelectMode,
  onChangeDragSelectMode,
  pickFilter,
  onChangePickFilter,
  sharpEdgeAngle,
  onChangeSharpEdgeAngle,
  onSelectSharpEdges,
  sharpEdgesAvailable,
  sharpEdgesReason,
  selectionCommands,
  ctx,
  onRunSelectCommand,
  hasSelection,
  onClearSelection,
}: SelectMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [angleDraft, setAngleDraft] = useState(() => String(sharpEdgeAngle));
  useEffect(() => { setAngleDraft(String(sharpEdgeAngle)); }, [sharpEdgeAngle]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-select-menu-trigger]')) return;
      if (rootRef.current && !rootRef.current.contains(target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  const commitAngle = (raw: string): number => {
    const parsed = Number(raw);
    const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(180, parsed)) : sharpEdgeAngle;
    onChangeSharpEdgeAngle(clamped);
    setAngleDraft(String(clamped));
    return clamped;
  };

  return (
    <div ref={rootRef} className="card select-menu" role="dialog" aria-label="Select menu">
      <div className="select-menu-section">
        <div className="cap">Drag selection</div>
        <div className="select-menu-row">
          <Button
            size="sm"
            variant={dragSelectMode === 'box' ? 'default' : 'ghost'}
            className={dragSelectMode === 'box' ? 'on' : ''}
            aria-label="Box select mode"
            aria-pressed={dragSelectMode === 'box'}
            onClick={() => onChangeDragSelectMode('box')}
          >
            <Icon name="select_box" small />Box
          </Button>
          <Button
            size="sm"
            variant={dragSelectMode === 'lasso' ? 'default' : 'ghost'}
            className={dragSelectMode === 'lasso' ? 'on' : ''}
            aria-label="Freehand Lasso"
            aria-pressed={dragSelectMode === 'lasso'}
            onClick={() => onChangeDragSelectMode('lasso')}
          >
            <Icon name="lasso_select" small />Lasso
          </Button>
        </div>
        <div className="muted small">
          {dragSelectMode === 'lasso'
            ? 'Drag to draw loop · Shift adds · Alt removes'
            : 'Drag rectangle (Shift adds); switch to Lasso for freehand'}
        </div>
      </div>

      <div className="select-menu-section">
        <div className="cap">Pick filter</div>
        <div className="select-menu-pills">
          {PICK_FILTER_CHOICES.map(item => (
            <Button
              key={item.value}
              size="sm"
              variant={pickFilter === item.value ? 'default' : 'ghost'}
              className={pickFilter === item.value ? 'on' : ''}
              aria-pressed={pickFilter === item.value}
              onClick={() => onChangePickFilter(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="select-menu-section">
        <div className="cap">Sharp edges</div>
        <div className="select-menu-sharp">
          <label className="select-angle-field">
            <span className="muted small">Angle &gt;</span>
            <input
              type="number"
              aria-label="Sharp edge dihedral angle threshold"
              min={0}
              max={180}
              step={5}
              value={angleDraft}
              onChange={event => {
                const next = event.target.value;
                setAngleDraft(next);
                const parsed = Number(next);
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 180) {
                  onChangeSharpEdgeAngle(parsed);
                }
              }}
              onBlur={() => { commitAngle(angleDraft); }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  const threshold = commitAngle(angleDraft);
                  if (sharpEdgesAvailable) onSelectSharpEdges(threshold);
                }
              }}
            />
            <span className="muted small">°</span>
          </label>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Select Sharp Edges"
            disabled={!sharpEdgesAvailable}
            title={sharpEdgesAvailable ? 'Select sharp edges above threshold' : sharpEdgesReason}
            onClick={() => onSelectSharpEdges(commitAngle(angleDraft))}
          >
            <Icon name="cad-sharp-edges" small />Select Sharp Edges
          </Button>
        </div>
      </div>

      <div className="select-menu-section">
        <div className="cap">Topology &amp; selection</div>
        <div className="select-menu-actions">
          {selectionCommands.map(cmd => {
            const avail = cmd.available(ctx);
            return (
              <button
                key={cmd.id}
                type="button"
                className="ctx-item select-menu-cmd"
                disabled={!avail.ok}
                title={avail.ok ? cmd.hint : avail.reason}
                onClick={() => onRunSelectCommand(cmd)}
              >
                <Icon name={cmd.icon} small />
                <span>{cmd.label}</span>
                <span className="grow" />
                {cmd.shortcut && <Kbd>{cmd.shortcut}</Kbd>}
              </button>
            );
          })}
          <button
            type="button"
            className="ctx-item select-menu-cmd"
            disabled={!hasSelection}
            onClick={() => onClearSelection(emptySel)}
          >
            <Icon name="deselect" small />
            <span>Clear selection</span>
            <span className="grow" />
            <Kbd>Esc</Kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
