import { useRef } from 'react';
import type { ReferenceCanvasesController } from '../state/useReferenceCanvases';
import { Icon } from './atoms';

type CanvasesProps = { controller: ReferenceCanvasesController; locked: boolean };

/** "Canvases" header with the import button (and its hidden file input). */
export function CanvasesHead({ controller, locked }: CanvasesProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const { canvases, addFromFile } = controller;
  return (
    <div className="ol-head">
      <span>Canvases <span className="muted">{canvases.length}</span></span>
      <input
        ref={fileInput}
        type="file"
        accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml"
        className="sr-only"
        aria-label="Upload reference canvas image"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void addFromFile(file);
        }}
      />
      <button
        type="button"
        className="ol-caret"
        aria-label="Add reference canvas"
        title="Import PNG, JPEG, or SVG reference canvas"
        disabled={locked}
        onClick={() => fileInput.current?.click()}
      >
        <Icon name="add" small />
      </button>
    </div>
  );
}

/** One reference canvas row. */
export function CanvasRow({ controller, locked, canvas }: CanvasesProps & { canvas: ReferenceCanvasesController['canvases'][number] }) {
  const { selectedId, setSelectedId, setHidden, remove } = controller;
  const isSelected = selectedId === canvas.id;
  const planeLabel = canvas.planeKind ? canvas.planeKind.toUpperCase() : 'XY';
  const pct = `${Math.round(canvas.opacity * 100)}%`;
  return (
    <div className={'ol-row' + (isSelected ? ' sel' : '')} data-ref-canvas={canvas.id}>
      <button
        type="button"
        className="ol-caret"
        role="switch"
        aria-checked={!canvas.hidden}
        aria-label={`Toggle reference canvas ${canvas.name}`}
        title={canvas.hidden ? 'Show reference canvas' : 'Hide reference canvas'}
        disabled={locked}
        onClick={() => setHidden(canvas.id, !canvas.hidden)}
      >
        <Icon name={canvas.hidden ? 'visibility_off' : 'visibility'} small />
      </button>
      <button
        type="button"
        className={'ol ref-canvas' + (isSelected ? ' sel' : '')}
        disabled={locked}
        aria-label={`Select reference canvas ${canvas.name}`}
        title={`${canvas.name} · ${canvas.widthPx}×${canvas.heightPx} px`}
        onClick={() => setSelectedId(isSelected ? null : canvas.id)}
      >
        <Icon name="image" small />
        <span className="truncate">{canvas.name}</span>
        <span className="muted ml-auto shrink-0 text-[11px]">{planeLabel} · {pct}</span>
      </button>
      <button
        type="button"
        className="ol-caret"
        aria-label={`Delete reference canvas ${canvas.name}`}
        title="Delete reference canvas"
        disabled={locked}
        onClick={() => remove(canvas.id)}
      >
        <Icon name="close" small />
      </button>
    </div>
  );
}

export function OutlinerCanvases({ controller, locked }: CanvasesProps) {
  return (
    <>
      <CanvasesHead controller={controller} locked={locked} />
      {controller.canvases.map(canvas => <CanvasRow key={canvas.id} canvas={canvas} controller={controller} locked={locked} />)}
    </>
  );
}
