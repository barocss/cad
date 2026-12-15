/**
 * Turnkey embeddable React CAD components (`<CadParameterPanel />`, `<CadEmbed />`)
 * unifying `@barocss/cad-react/dsl`, `useCadDocument`, `useCadParameters`, `<CadViewport />`,
 * `<CadDrawing />`, and `<CadErrorBoundary />` (#1702 Phase 3).
 */
import * as React from 'react';
import type { CadPartDocument, CadPartEvaluationOptions, CadPartSnapshot } from '@barocss/cad';
import type { SceneFillSelection, ViewId } from '@barocss/cad-projection';
import { compileCadElement } from './dsl-compiler.js';
import { deriveCadParameterDefinitions } from './dsl-binding.js';
import { useCadDocument, type CadDocumentEvaluator } from './sdk-hooks.js';
import {
  useCadParameters,
  type CadParameterDefinition,
} from './sdk-controls.js';
import {
  CadDrawing,
  type CadDrawingEdgeHit,
  type CadDrawingFaceHit,
  type CadDrawingItemHit,
} from './sdk-drawing.js';
import { CadViewport, resolvePreferredRendererBackend, type ViewerBackendPreference, type ViewerFactory } from './sdk-viewport.js';
import { CadErrorBoundary } from './sdk-error-boundary.js';
import { CadParameterPanel, type CadParameterPanelProps } from './sdk-parameter-panel.js';

export { CadParameterPanel, type CadParameterPanelProps };

// ---------------------------------------------------------------------------
// CadEmbed
// ---------------------------------------------------------------------------

export type CadEmbedMode = 'auto' | '3d' | '2d' | 'split';
export type CadEmbedDrawingView = ViewId | 'four';

export interface CadEmbedProps {
  /** Authoring source as a compiled `CadPartDocument`. */
  readonly document?: CadPartDocument;
  /** Authoring source as a declarative React JSX CAD `<Part>` element (takes precedence if `document` is omitted). */
  readonly element?: React.ReactElement;
  /** Rendering mode: `'auto'` (WebGPU 3D with 2D HLR fallback), `'3d'`, `'2d'`, or `'split'` (3D + 2D). Default: `'auto'`. */
  readonly mode?: CadEmbedMode;
  /** Initial 2D drawing view when in `'2d'`, `'split'`, or fallback mode. Default: `'iso'`. */
  readonly drawingView?: CadEmbedDrawingView;
  /** Show hidden dashed lines in 2D HLR drawing views. Default: true. */
  readonly hiddenLines?: boolean;
  /** Optional multi-body vector fills for 2D HLR drawing views. */
  readonly fills?: readonly SceneFillSelection[];
  /** Show the interactive parameter slider panel when numeric parameters exist. Default: true. */
  readonly showParameters?: boolean;
  /** Optional explicit parameter metadata overrides (min/max/step/unit/label). */
  readonly parameterDefinitions?: readonly CadParameterDefinition[];
  /** Optional async worker evaluator forwarded to `useCadDocument`. */
  readonly evaluator?: CadDocumentEvaluator;
  /** Optional evaluation options forwarded to `@barocss/cad`. */
  readonly evaluationOptions?: CadPartEvaluationOptions;
  /** Optional custom `@barocss/viewer` factory for 3D WebGPU rendering. */
  readonly createViewer?: ViewerFactory;
  /** Preferred 3D render backend forwarded to `<CadViewport />` (`'auto' | 'webgpu' | 'webgl2' | 'cpu'`). */
  readonly renderer?: ViewerBackendPreference;
  /** When true, also inspects `?renderer=cpu|webgl2|webgpu|auto` in `window.location.search`. */
  readonly allowUrlRendererParam?: boolean;
  /** 2D SVG canvas width in pixels. Default: 600. */
  readonly drawingWidth?: number;
  /** 2D SVG canvas height in pixels. Default: 420. */
  readonly drawingHeight?: number;
  readonly title?: string;
  readonly onSnapshotChange?: (snapshot: CadPartSnapshot | null, parameters: Readonly<Record<string, number>>) => void;
  readonly onParametersChange?: (parameters: Readonly<Record<string, number>>) => void;
  readonly onEdgeClick?: (hit: CadDrawingEdgeHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onFaceClick?: (hit: CadDrawingFaceHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onItemClick?: (hit: CadDrawingItemHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly className?: string;
  readonly style?: React.CSSProperties;
}

const VIEW_MODES: readonly { readonly id: CadEmbedDrawingView; readonly label: string }[] = [
  { id: 'iso', label: 'Iso' },
  { id: 'front', label: 'Front' },
  { id: 'top', label: 'Top' },
  { id: 'right', label: 'Right' },
  { id: 'four', label: '4-View' },
];

function detectMissingWebGpu(): boolean {
  if (typeof navigator === 'undefined') return true;
  return !('gpu' in navigator);
}

function resolveInitialEmbedDocument(
  document?: CadPartDocument,
  element?: React.ReactElement,
): CadPartDocument | undefined {
  if (document) return document;
  if (element) return compileCadElement(element);
  return undefined;
}

function CadEmbedInner({
  document: initialDocument,
  element,
  mode = 'auto',
  drawingView: initialDrawingView = 'iso',
  hiddenLines: initialHiddenLines = true,
  fills,
  showParameters = true,
  parameterDefinitions,
  evaluator,
  evaluationOptions,
  createViewer,
  renderer,
  allowUrlRendererParam = false,
  drawingWidth = 600,
  drawingHeight = 420,
  title = 'CAD Preview',
  onSnapshotChange,
  onParametersChange,
  onEdgeClick,
  onFaceClick,
  onItemClick,
  className,
  style,
}: CadEmbedProps): React.ReactElement {
  const initialDocRef = React.useRef<CadPartDocument | null>(null);
  if (initialDocRef.current === null) {
    initialDocRef.current =
      resolveInitialEmbedDocument(initialDocument, element) ?? {
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [],
      };
  }
  const doc = useCadDocument(() => initialDocRef.current!, { evaluator, evaluationOptions });

  const initialParams = initialDocRef.current.parameters;
  const derivedDefs = React.useMemo(
    () => deriveCadParameterDefinitions(initialParams, parameterDefinitions),
    [initialParams, parameterDefinitions],
  );
  const params = useCadParameters(doc, derivedDefs);

  const [viewMode, setViewMode] = React.useState<CadEmbedDrawingView>(initialDrawingView);
  const [hiddenLines, setHiddenLines] = React.useState(initialHiddenLines);
  const resolvedRenderer = renderer !== undefined || allowUrlRendererParam
    ? resolvePreferredRendererBackend({
        explicit: renderer,
        ...(allowUrlRendererParam ? {} : { search: null }),
      })
    : undefined;
  const [fallback3dReason, setFallback3dReason] = React.useState<string | null>(() => {
    if (mode === '2d') return null;
    if (createViewer) return null;
    if (resolvedRenderer === 'auto' || resolvedRenderer === 'cpu' || resolvedRenderer === 'webgl2') {
      return null;
    }
    return detectMissingWebGpu() ? 'WebGPU unavailable' : null;
  });

  const onSnapshotChangeRef = React.useRef(onSnapshotChange);
  onSnapshotChangeRef.current = onSnapshotChange;
  React.useEffect(() => {
    onSnapshotChangeRef.current?.(doc.snapshot, params.values);
  }, [doc.snapshot, params.values]);

  const onParametersChangeRef = React.useRef(onParametersChange);
  onParametersChangeRef.current = onParametersChange;
  React.useEffect(() => {
    onParametersChangeRef.current?.(params.values);
  }, [params.values]);

  const handleViewportError = React.useCallback((err: Error) => {
    setFallback3dReason(err.message || 'WebGPU adapter unavailable');
  }, []);

  const render3d = (mode === '3d' || mode === 'split' || mode === 'auto') && !fallback3dReason;
  const render2d = mode === '2d' || mode === 'split' || (mode === 'auto' && Boolean(fallback3dReason));
  const fourViews = viewMode === 'four';
  const resolvedView: ViewId | undefined = fourViews ? undefined : viewMode;

  return (
    <div
      className={className}
      data-testid="cad-embed"
      data-cad-embed-mode={render3d && render2d ? 'split' : render3d ? '3d' : '2d'}
      style={{
        display: 'flex',
        flexDirection: 'row',
        gap: 14,
        alignItems: 'stretch',
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
        ...style,
      }}
    >
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {doc.error && (
          <div
            role="alert"
            data-testid="cad-embed-error"
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(244, 63, 94, 0.14)',
              border: '1px solid rgba(244, 63, 94, 0.45)',
              color: '#fecdd3',
              fontSize: 12,
            }}
          >
            {doc.error.message}
          </div>
        )}

        <div style={{ display: 'flex', gap: 12, flex: 1, minHeight: 0 }}>
          {render3d && (
            <div
              data-testid="cad-embed-3d"
              style={{
                flex: 1,
                minHeight: 320,
                borderRadius: 10,
                overflow: 'hidden',
                border: '1px solid rgba(148, 163, 184, 0.25)',
              }}
            >
              <CadViewport
                snapshot={doc.snapshot}
                createViewer={createViewer}
                renderer={renderer}
                allowUrlRendererParam={allowUrlRendererParam}
                onError={handleViewportError}
                width="100%"
                height="100%"
              />
            </div>
          )}

          {render2d && (
            <div
              data-testid="cad-embed-2d"
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                borderRadius: 10,
                padding: 10,
                border: '1px solid rgba(148, 163, 184, 0.25)',
                background: '#ffffff',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex', gap: 4 }} role="tablist" aria-label="2D drawing views">
                  {VIEW_MODES.map(vm => {
                    const active = vm.id === viewMode;
                    return (
                      <button
                        key={vm.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-embed-view={vm.id}
                        onClick={() => setViewMode(vm.id)}
                        style={{
                          padding: '3px 8px',
                          fontSize: 11,
                          fontWeight: 700,
                          borderRadius: 6,
                          border: active ? '1px solid #0284c7' : '1px solid #cbd5e1',
                          background: active ? '#e0f2fe' : '#f8fafc',
                          color: active ? '#0369a1' : '#334155',
                          cursor: 'pointer',
                        }}
                      >
                        {vm.label}
                      </button>
                    );
                  })}
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={hiddenLines}
                    onChange={e => setHiddenLines(e.currentTarget.checked)}
                  />
                  Hidden lines
                </label>
              </div>

              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <CadDrawing
                  snapshot={doc.snapshot}
                  view={resolvedView}
                  fourViews={fourViews}
                  hiddenLines={hiddenLines}
                  fills={fills}
                  semanticMetadata={true}
                  width={drawingWidth}
                  height={drawingHeight}
                  padding={20}
                  title={`${title} (${viewMode})`}
                  onEdgeClick={onEdgeClick}
                  onFaceClick={onFaceClick}
                  onItemClick={onItemClick}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {showParameters && params.entries.length > 0 && (
        <div style={{ width: 250, flexShrink: 0 }}>
          <CadParameterPanel parameters={params} disabled={doc.pending} />
        </div>
      )}
    </div>
  );
}

/**
 * Turnkey embeddable CAD component supporting declarative JSX `<Part>` or `CadPartDocument`
 * sources, automatic WebGPU → 2D HLR fallback, interactive view switching, live parameter
 * sliders, and built-in `<CadErrorBoundary>` isolation.
 */
export const CadEmbed: React.NamedExoticComponent<CadEmbedProps> = /*#__PURE__*/ React.memo(function CadEmbed(props: CadEmbedProps): React.ReactElement {
  return (
    <CadErrorBoundary>
      <CadEmbedInner {...props} />
    </CadErrorBoundary>
  );
});
