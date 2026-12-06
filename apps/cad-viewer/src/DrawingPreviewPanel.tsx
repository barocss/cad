import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CadDrawing,
  type CadDrawingEdgeHit,
  type CadDrawingEdgeKind,
  type CadDrawingFaceHit,
  type CadDrawingItemHit,
  type ProjectionItem,
  type ViewId,
} from '@barocss/cad-react/sdk';
import type { ViewerState } from '@barocss/viewer';
import { Button } from './components/ui/button';
import { NativeSelect } from './components/ui/native-select';
import { viewerStateToProjectionItems } from './drawing-projection';

type DrawingMode = ViewId | 'four';

interface ProjectedDrawing {
  readonly items: readonly ProjectionItem[];
  readonly mode: DrawingMode;
  readonly hiddenLines: boolean;
  readonly svg: string;
}

export interface DrawingEntitySelection {
  readonly item: string | null;
  readonly face: string | null;
  readonly edge: string | null;
  readonly edgeKind?: CadDrawingEdgeKind;
  readonly visible?: boolean;
  readonly view?: string;
  readonly source: 'face' | 'edge' | 'item';
}

export interface DrawingPreviewPanelProps {
  readonly state: ViewerState | null;
  readonly disabled: boolean;
  readonly label?: string;
  /** Optional direct projection items (e.g. evaluated `.bcad` Studio B-Reps). */
  readonly items?: readonly ProjectionItem[];
  /** Called whenever a user clicks a projected 2D face, edge, or item (or clears selection). */
  readonly onEntitySelect?: (selection: DrawingEntitySelection | null) => void;
  /** Optional external entity id currently highlighted in the inspector. */
  readonly selectedEntityId?: string | null;
}

export const DrawingPreviewPanel = memo(function DrawingPreviewPanel({
  state,
  disabled,
  label,
  items: externalItems,
  onEntitySelect,
  selectedEntityId,
}: DrawingPreviewPanelProps) {
  const [mode, setMode] = useState<DrawingMode>('iso');
  const [hiddenLines, setHiddenLines] = useState(true);
  const [projected, setProjected] = useState<ProjectedDrawing | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [selectedHit, setSelectedHit] = useState<DrawingEntitySelection | null>(null);
  const [hoveredHit, setHoveredHit] = useState<CadDrawingItemHit | null>(null);

  const items = useMemo(
    () => (externalItems !== undefined ? externalItems : viewerStateToProjectionItems(state)),
    [externalItems, state],
  );
  const hasGeometry = !disabled && items.length > 0;
  const fourViews = mode === 'four';
  const view: ViewId | undefined = fourViews ? undefined : mode;

  useEffect(() => {
    if (!hasGeometry) {
      setProjected(null);
      setErrorMessage('');
      setSelectedHit(null);
      setHoveredHit(null);
    }
  }, [hasGeometry]);

  useEffect(() => {
    setSelectedHit(null);
    setHoveredHit(null);
  }, [items, mode]);

  const svgMarkup =
    hasGeometry &&
    projected !== null &&
    projected.items === items &&
    projected.mode === mode &&
    projected.hiddenLines === hiddenLines
      ? projected.svg
      : '';

  const visibleError = hasGeometry ? errorMessage : '';

  const handleProjected = useCallback((_doc: unknown, svg: string) => {
    setProjected({ items, mode, hiddenLines, svg });
    setErrorMessage('');
  }, [items, mode, hiddenLines]);

  const handleError = useCallback((error: Error) => {
    setProjected(null);
    setErrorMessage(error.message);
  }, []);

  const commitSelection = useCallback((next: DrawingEntitySelection | null) => {
    setSelectedHit(next);
    onEntitySelect?.(next);
  }, [onEntitySelect]);

  const handleEdgeClick = useCallback((hit: CadDrawingEdgeHit) => {
    commitSelection({
      item: hit.item ?? null,
      face: hit.faces[0] ?? null,
      edge: hit.edge || null,
      ...(hit.edgeKind !== undefined ? { edgeKind: hit.edgeKind } : {}),
      ...(hit.visible !== undefined ? { visible: hit.visible } : {}),
      ...(hit.view !== undefined ? { view: hit.view } : {}),
      source: 'edge',
    });
  }, [commitSelection]);

  const handleFaceClick = useCallback((hit: CadDrawingFaceHit) => {
    // Only replace edge clicks when the hit originates directly from a face fill.
    if (hit.source === 'fill') {
      commitSelection({
        item: hit.item ?? null,
        face: hit.face || null,
        edge: null,
        ...(hit.view !== undefined ? { view: hit.view } : {}),
        source: 'face',
      });
    }
  }, [commitSelection]);

  const handleItemClick = useCallback((hit: CadDrawingItemHit) => {
    if (hit.kind === 'fill' && hit.faces.length === 0) {
      commitSelection({
        item: hit.item || null,
        face: null,
        edge: null,
        ...(hit.view !== undefined ? { view: hit.view } : {}),
        source: 'item',
      });
    }
  }, [commitSelection]);

  const handleItemHover = useCallback((hit: CadDrawingItemHit | null) => {
    setHoveredHit(hit);
  }, []);

  function downloadSvg() {
    if (!hasGeometry || !svgMarkup) return;
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeBase = (label ?? 'cad-drawing').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'cad-drawing';
    link.href = url;
    link.download = `${safeBase}-${mode}.svg`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="inspector-section drawing-preview-section" aria-labelledby="drawing-preview-heading">
      <div className="section-heading">
        <h3 id="drawing-preview-heading">2D Drawing</h3>
        <span className="lighting-mode">{items.length > 0 ? `${items.length} item${items.length === 1 ? '' : 's'}` : 'HLR'}</span>
      </div>
      <div className="drawing-preview-controls">
        <label className="field-label" htmlFor="drawing-view-mode">Projection</label>
        <NativeSelect
          id="drawing-view-mode"
          className="h-8 w-full rounded px-2.5 text-xs"
          disabled={!hasGeometry}
          value={mode}
          onChange={event => setMode(event.target.value as DrawingMode)}
        >
          <option value="iso">Isometric</option>
          <option value="front">Front</option>
          <option value="top">Top</option>
          <option value="right">Right</option>
          <option value="four">4-View Sheet</option>
        </NativeSelect>
        <label className="drawing-preview-toggle">
          <input
            id="drawing-hidden-lines"
            type="checkbox"
            checked={hiddenLines}
            disabled={!hasGeometry}
            onChange={event => setHiddenLines(event.target.checked)}
          />
          <span>Hidden lines</span>
        </label>
      </div>
      {hasGeometry ? (
        <div className="drawing-preview-frame" data-interactive-drawing="true">
          <CadDrawing
            items={items}
            view={view}
            fourViews={fourViews}
            hiddenLines={hiddenLines}
            semanticMetadata={true}
            width={fourViews ? 480 : 320}
            height={fourViews ? 480 : 240}
            padding={18}
            title={`${label ?? 'Model'} 2D ${mode} drawing`}
            onProjected={handleProjected}
            onError={handleError}
            onEdgeClick={handleEdgeClick}
            onFaceClick={handleFaceClick}
            onItemClick={handleItemClick}
            onItemHover={handleItemHover}
          />
        </div>
      ) : (
        <p className="context-note">Load visible geometry to generate a 2D HLR drawing.</p>
      )}
      {hasGeometry && hoveredHit && (
        <div className="drawing-hit-hover" data-drawing-hover={hoveredHit.item}>
          <span>Hover: <strong>{hoveredHit.item}</strong></span>
          {hoveredHit.faces[0] && <span> · {hoveredHit.faces[0]}</span>}
        </div>
      )}
      {hasGeometry && selectedHit && (
        <div className="drawing-hit-callout" data-drawing-hit="selected" role="status" aria-live="polite">
          <div className="drawing-hit-header">
            <span className="drawing-hit-badge">2D Pick · {selectedHit.source}</span>
            <button
              type="button"
              className="text-button"
              aria-label="Clear 2D drawing selection"
              onClick={() => commitSelection(null)}
            >
              Clear
            </button>
          </div>
          <dl className="drawing-hit-details">
            {selectedHit.item && (
              <>
                <dt>Item</dt>
                <dd>{selectedHit.item}</dd>
              </>
            )}
            {selectedHit.face && (
              <>
                <dt>Face</dt>
                <dd>{selectedHit.face}</dd>
              </>
            )}
            {selectedHit.edge && (
              <>
                <dt>Edge</dt>
                <dd>{selectedHit.edge}</dd>
              </>
            )}
            {selectedHit.edgeKind && (
              <>
                <dt>Kind</dt>
                <dd>{selectedHit.edgeKind}{selectedHit.visible === false ? ' (hidden)' : ''}</dd>
              </>
            )}
            {selectedHit.view && (
              <>
                <dt>View</dt>
                <dd>{selectedHit.view}</dd>
              </>
            )}
          </dl>
        </div>
      )}
      {hasGeometry && !selectedHit && selectedEntityId && (
        <p className="context-note drawing-hit-synced" data-drawing-synced={selectedEntityId}>
          Highlighted entity: <strong>{selectedEntityId}</strong>. Click a 2D edge or face to inspect.
        </p>
      )}
      {visibleError && <p className="lighting-error" role="alert">{visibleError}</p>}
      <Button
        id="download-drawing-svg"
        className="button-wide"
        variant="outline"
        size="sm"
        disabled={!hasGeometry || !svgMarkup}
        onClick={downloadSvg}
      >
        Export SVG
      </Button>
    </section>
  );
});
