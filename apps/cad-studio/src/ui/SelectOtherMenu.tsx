import { useEffect, useRef, useState } from 'react';
import type { SelectOtherCandidate } from '../viewport/selectOther';
import { Icon, Kbd } from './atoms';

export interface SelectOtherMenuState {
  at: { x: number; y: number };
  candidates: SelectOtherCandidate[];
  additive: boolean;
}

function rowIcon(kind: SelectOtherCandidate['kind']): string {
  switch (kind) {
    case 'vertex': return 'line_end_circle';
    case 'edge': return 'cad-edge-loop';
    case 'body': return 'view_in_ar';
    default: return 'crop_square';
  }
}

export function SelectOtherMenu({
  menu,
  onPick,
  onHover,
  onClose,
}: {
  menu: SelectOtherMenuState | null;
  onPick(candidate: SelectOtherCandidate, additive: boolean): void;
  onHover(candidate: SelectOtherCandidate | null): void;
  onClose(): void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!menu || !menu.candidates.length) {
      onHover(null);
      return;
    }
    const defaultIdx = menu.candidates.findIndex(c => c.occluded || c.hidden);
    const initial = defaultIdx >= 0 ? defaultIdx : 0;
    setActiveIndex(initial);
    onHover(menu.candidates[initial] ?? null);
    return () => onHover(null);
  }, [menu, onHover]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!menu.candidates.length) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        const next = (activeIndex + 1) % menu.candidates.length;
        setActiveIndex(next);
        onHover(menu.candidates[next] ?? null);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        const next = (activeIndex - 1 + menu.candidates.length) % menu.candidates.length;
        setActiveIndex(next);
        onHover(menu.candidates[next] ?? null);
        return;
      }
      if (event.key === 'Enter') {
        const current = menu.candidates[activeIndex];
        if (current) {
          event.preventDefault();
          event.stopPropagation();
          onPick(current, event.shiftKey || menu.additive);
          onClose();
        }
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu, activeIndex, onPick, onHover, onClose]);

  if (!menu || menu.candidates.length === 0) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = 264;
  const approxHeight = Math.min(320, 44 + menu.candidates.length * 40);
  const left = Math.max(8, Math.min(menu.at.x + 6, vw - width - 8));
  const top = Math.max(8, Math.min(menu.at.y + 6, vh - approxHeight - 8));

  const rows = menu.candidates.map(candidate => ({
    candidate,
    icon: rowIcon(candidate.kind),
  }));

  return (
    <div
      ref={rootRef}
      className="card select-other-menu"
      role="menu"
      aria-label="Select Other"
      style={{ left, top, width }}
      onPointerDown={event => event.stopPropagation()}
    >
      <div className="select-other-head">
        <span className="cap">Select Other</span>
        <span className="muted small mono">{rows.length} under cursor</span>
      </div>
      <div className="select-other-list">
        {rows.map((row, index) => {
          const { candidate } = row;
          const active = index === activeIndex;
          const badge = candidate.hidden
            ? 'hidden'
            : candidate.ghost
              ? 'ghost'
              : candidate.occluded
                ? 'occluded'
                : null;
          return (
            <button
              key={candidate.id}
              type="button"
              role="menuitem"
              className={`select-other-item${active ? ' hot' : ''}`}
              data-entity-kind={candidate.kind}
              data-occluded={candidate.occluded ? 'true' : 'false'}
              data-hidden-target={candidate.hidden ? 'true' : 'false'}
              onMouseEnter={() => {
                setActiveIndex(index);
                onHover(candidate);
              }}
              onFocus={() => {
                setActiveIndex(index);
                onHover(candidate);
              }}
              onClick={event => {
                onPick(candidate, event.shiftKey || menu.additive);
                onClose();
              }}
            >
              <Icon name={row.icon} small />
              <span className="select-other-text">
                <span className="select-other-label">{candidate.label}</span>
                <span className="select-other-meta mono">{candidate.detail}</span>
              </span>
              {badge && <span className={`select-other-badge is-${badge}`}>{badge}</span>}
            </button>
          );
        })}
      </div>
      <div className="select-other-foot muted small">
        <span>Hover to preview</span>
        <span><Kbd>↑↓</Kbd> <Kbd>Enter</Kbd></span>
      </div>
    </div>
  );
}
