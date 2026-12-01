import { useCallback, useEffect, useMemo, useState } from 'react';
import { CadDrawing, type ProjectionItem, type ViewId } from '@barocss/cad-react/sdk';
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

export interface DrawingPreviewPanelProps {
  readonly state: ViewerState | null;
  readonly disabled: boolean;
  readonly label?: string;
}

export function DrawingPreviewPanel({ state, disabled, label }: DrawingPreviewPanelProps) {
  const [mode, setMode] = useState<DrawingMode>('iso');
  const [hiddenLines, setHiddenLines] = useState(true);
  const [projected, setProjected] = useState<ProjectedDrawing | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const items = useMemo(() => viewerStateToProjectionItems(state), [state]);
  const hasGeometry = !disabled && items.length > 0;
  const fourViews = mode === 'four';
  const view: ViewId | undefined = fourViews ? undefined : mode;

  useEffect(() => {
    if (!hasGeometry) {
      setProjected(null);
      setErrorMessage('');
    }
  }, [hasGeometry]);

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
        <div className="drawing-preview-frame">
          <CadDrawing
            items={items}
            view={view}
            fourViews={fourViews}
            hiddenLines={hiddenLines}
            width={fourViews ? 480 : 320}
            height={fourViews ? 480 : 240}
            padding={18}
            title={`${label ?? 'Model'} 2D ${mode} drawing`}
            onProjected={handleProjected}
            onError={handleError}
          />
        </div>
      ) : (
        <p className="context-note">Load visible geometry to generate a 2D HLR drawing.</p>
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
}
