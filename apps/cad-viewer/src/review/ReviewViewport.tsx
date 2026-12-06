import { memo, useCallback, useState } from 'react';
import {
  CadDrawing,
  CadViewport,
  type CadDrawingEdgeHit,
  type CadDrawingFaceHit,
  type CadDrawingItemHit,
  type ProjectionItem,
  type ViewerFactory,
  type ViewId,
} from '@barocss/cad-react/sdk';
import type { ViewerDisplayMeshInputV0 } from '@barocss/viewer';
import type { DrawingEntitySelection } from '../DrawingPreviewPanel';

type FallbackViewMode = ViewId | 'four';

export interface ReviewViewportProps {
  readonly displayMeshes: ViewerDisplayMeshInputV0 | null;
  readonly projectionItems: readonly ProjectionItem[];
  readonly label: string;
  readonly createViewer?: ViewerFactory;
  readonly onStatus?: (message: string) => void;
  readonly onDrawingEntitySelect?: (selection: DrawingEntitySelection | null) => void;
}

const VIEW_MODES: readonly { readonly id: FallbackViewMode; readonly label: string }[] = [
  { id: 'iso', label: 'Iso' },
  { id: 'front', label: 'Front' },
  { id: 'top', label: 'Top' },
  { id: 'right', label: 'Right' },
  { id: 'four', label: '4-View' },
];

function detectMissingWebGpu(): string | null {
  if (typeof navigator !== 'undefined' && !('gpu' in navigator)) {
    return 'WebGPU is not supported in this browser';
  }
  return null;
}

export const ReviewViewport = memo(function ReviewViewport({
  displayMeshes,
  projectionItems,
  label,
  createViewer,
  onStatus,
  onDrawingEntitySelect,
}: ReviewViewportProps) {
  const [fallbackReason, setFallbackReason] = useState<string | null>(() =>
    createViewer ? null : detectMissingWebGpu(),
  );
  const [viewMode, setViewMode] = useState<FallbackViewMode>('iso');
  const [hiddenLines, setHiddenLines] = useState(true);

  const handleViewportError = useCallback(
    (error: Error) => {
      const reason = error.message || 'WebGPU adapter unavailable';
      setFallbackReason(reason);
      onStatus?.(`2D HLR fallback active (${reason})`);
    },
    [onStatus],
  );

  const handleEdgeClick = useCallback(
    (hit: CadDrawingEdgeHit) => {
      onDrawingEntitySelect?.({
        item: hit.item ?? null,
        face: hit.faces[0] ?? null,
        edge: hit.edge || null,
        ...(hit.edgeKind !== undefined ? { edgeKind: hit.edgeKind } : {}),
        ...(hit.visible !== undefined ? { visible: hit.visible } : {}),
        ...(hit.view !== undefined ? { view: hit.view } : {}),
        source: 'edge',
      });
    },
    [onDrawingEntitySelect],
  );

  const handleFaceClick = useCallback(
    (hit: CadDrawingFaceHit) => {
      if (hit.source === 'fill') {
        onDrawingEntitySelect?.({
          item: hit.item ?? null,
          face: hit.face || null,
          edge: null,
          ...(hit.view !== undefined ? { view: hit.view } : {}),
          source: 'face',
        });
      }
    },
    [onDrawingEntitySelect],
  );

  const handleItemClick = useCallback(
    (hit: CadDrawingItemHit) => {
      if (hit.kind === 'fill' && hit.faces.length === 0) {
        onDrawingEntitySelect?.({
          item: hit.item || null,
          face: null,
          edge: null,
          ...(hit.view !== undefined ? { view: hit.view } : {}),
          source: 'item',
        });
      }
    },
    [onDrawingEntitySelect],
  );

  if (fallbackReason) {
    const fourViews = viewMode === 'four';
    const view: ViewId | undefined = fourViews ? undefined : viewMode;
    return (
      <div
        className="review-hlr-fallback"
        data-review-viewport-mode="2d-hlr-fallback"
        aria-label={`${label} 2D HLR fallback preview`}
      >
        <div
          className="review-hlr-badge"
          role="status"
          title={`${fallbackReason}. Proposal diffs, Quick-Fit sliders, and approval evidence remain live in exact 2D HLR mode.`}
        >
          <span className="review-hlr-dot" aria-hidden="true" />
          <span>2D HLR Preview · WebGPU unavailable</span>
        </div>

        <div className="review-hlr-sheet" data-interactive-drawing="true">
          {projectionItems.length > 0 ? (
            <CadDrawing
              items={projectionItems}
              view={view}
              fourViews={fourViews}
              hiddenLines={hiddenLines}
              semanticMetadata={true}
              width={640}
              height={fourViews ? 500 : 440}
              padding={28}
              title={`${label} 2D ${viewMode} HLR drawing`}
              onEdgeClick={handleEdgeClick}
              onFaceClick={handleFaceClick}
              onItemClick={handleItemClick}
            />
          ) : (
            <p className="review-hlr-empty">No B-Rep bodies available for 2D projection.</p>
          )}
        </div>

        <div className="review-hlr-controls" role="toolbar" aria-label="2D HLR view controls">
          <div className="review-hlr-views" role="group" aria-label="Projection angle">
            {VIEW_MODES.map(mode => (
              <button
                key={mode.id}
                type="button"
                className={`review-hlr-view-btn${viewMode === mode.id ? ' is-active' : ''}`}
                aria-pressed={viewMode === mode.id}
                onClick={() => setViewMode(mode.id)}
              >
                {mode.label}
              </button>
            ))}
          </div>
          <label className="review-hlr-toggle">
            <input
              type="checkbox"
              checked={hiddenLines}
              onChange={event => setHiddenLines(event.target.checked)}
            />
            <span>Hidden lines</span>
          </label>
        </div>
      </div>
    );
  }

  return (
    <CadViewport
      meshes={displayMeshes}
      background={[0.026, 0.033, 0.045]}
      mmToSceneUnit={0.02}
      interactive={true}
      createViewer={createViewer}
      onError={handleViewportError}
    />
  );
});
