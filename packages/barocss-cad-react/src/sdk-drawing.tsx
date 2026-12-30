/**
 * `<CadDrawing />` — Embeddable 2D hidden-line-removal (HLR) SVG drawing component
 * backed by `@barocss/cad-projection` (`projectGeometry` + `renderSvg`), with
 * optional semantic metadata (`data-item`, `data-face`, `data-edge-kind`, `data-visible`)
 * and interactive click/hover event delegation.
 */
import * as React from 'react';
import type { Brep, CadPartSnapshot, HiddenLineView } from '@barocss/cad';
import type {
  DrawingDimension,
  DrawingDisplayUnit,
} from '@barocss/cad-projection/pdf';
import {
  applyBreakViewToDocument,
  type BreakViewOptions,
} from '@barocss/cad-projection/break-view';
import {
  projectGeometry,
  projectGeometryFourViews,
  projectGeometrySixViews,
  renderSvg,
  type DetailRenderSpec,
  type ExtendedViewId,
  type FaceGuideStyle,
  type GeometryProjectionDocument,
  type Orientation,
  type ProjectionCamera,
  type ProjectionItem,
  type RenderOptions,
  type SceneFillSelection,
  type SceneProjectionOptions,
} from '@barocss/cad-projection';

export type CadDrawingEdgeKind = 'line' | 'circle' | 'curve' | 'silhouette' | 'tangent' | 'face-guide' | 'break-line';

export type CadDrawingBreakViewSpec = BreakViewOptions & {
  /** Target view id to break (defaults to `'front'` when present, otherwise the first view). */
  readonly viewId?: string;
};

export interface CadDrawingEdgeHit {
  readonly edge: string;
  readonly item?: string;
  readonly faces: readonly string[];
  readonly edgeKind?: CadDrawingEdgeKind;
  readonly visible?: boolean;
  readonly view?: string;
}

export interface CadDrawingItemHit {
  readonly item: string;
  readonly kind: 'edge' | 'fill';
  readonly edge?: string;
  readonly faces: readonly string[];
  readonly view?: string;
}

export interface CadDrawingFaceHit {
  readonly face: string;
  readonly item?: string;
  readonly source: 'fill' | 'edge';
  readonly view?: string;
}

export interface CadDrawingHit {
  readonly edge: CadDrawingEdgeHit | null;
  readonly item: CadDrawingItemHit | null;
  readonly face: CadDrawingFaceHit | null;
}

export interface CadDrawingRenderInput {
  readonly snapshot?: CadPartSnapshot | null;
  readonly brep?: Brep | null;
  readonly breps?: readonly Brep[];
  readonly items?: readonly ProjectionItem[];
  readonly view?: ExtendedViewId | HiddenLineView;
  readonly fourViews?: boolean;
  readonly sixViews?: boolean;
  readonly camera?: ProjectionCamera;
  readonly orientation?: Orientation;
  readonly hiddenLines?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly padding?: number;
  readonly faceGuideStyle?: FaceGuideStyle;
  readonly compactFills?: boolean;
  /** Emit semantic `data-item`, `data-face`, `data-edge-kind`, `data-visible` attributes in SVG. */
  readonly semanticMetadata?: boolean;
  /** Optional magnified detail callouts appended alongside the drawing view(s). */
  readonly details?: readonly DetailRenderSpec[];
  /** Optional ISO/ASME break view applied to shorten long parts (supports curved edges & multi-breaks). */
  readonly breakView?: CadDrawingBreakViewSpec;
  /** Optional engineering dimensions overlaid on SVG view(s). */
  readonly dimensions?: readonly DrawingDimension[];
  /** Default dimension text height in mm (clamped `[1, 50]`, default `3.5`). */
  readonly dimensionTextHeightMm?: number;
  /** Display unit for SVG dimension labels (`'mm'` default, or `'in'`). */
  readonly displayUnit?: DrawingDisplayUnit;
  readonly fills?: readonly SceneFillSelection[];
  readonly segmentsPerQuarter?: number;
  readonly chordTolerance?: number;
  readonly surfaceSegments?: number;
  readonly strict?: boolean;
}

export interface CadDrawingRenderResult {
  readonly document: GeometryProjectionDocument;
  readonly svg: string;
}

export interface CadDrawingProps extends CadDrawingRenderInput {
  readonly className?: string;
  readonly style?: React.CSSProperties;
  readonly title?: string;
  readonly fallback?: React.ReactNode;
  readonly onProjected?: (document: GeometryProjectionDocument, svg: string) => void;
  readonly onError?: (error: Error) => void;
  readonly onEdgeClick?: (hit: CadDrawingEdgeHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onEdgeHover?: (hit: CadDrawingEdgeHit | null, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onItemClick?: (hit: CadDrawingItemHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onItemHover?: (hit: CadDrawingItemHit | null, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onFaceClick?: (hit: CadDrawingFaceHit, event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onFaceHover?: (hit: CadDrawingFaceHit | null, event: React.MouseEvent<HTMLDivElement>) => void;
}

const VALID_EDGE_KINDS = /*#__PURE__*/ new Set<string>(['line', 'circle', 'curve', 'silhouette', 'tangent', 'face-guide', 'break-line']);

function splitCsv(value: string | null): string[] {
  if (!value) return [];
  return value.split(',').map(v => v.trim()).filter(Boolean);
}

function decodeEdgeItemFallback(edgeName: string): string | undefined {
  const slash = edgeName.indexOf('/');
  if (slash <= 0) return undefined;
  const raw = edgeName.slice(0, slash);
  try { return decodeURIComponent(raw); }
  catch { return raw; }
}

interface AttrElement {
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  readonly parentElement: AttrElement | null;
}

function isAttrElement(node: unknown): node is AttrElement {
  return Boolean(
    node
    && typeof node === 'object'
    && typeof (node as AttrElement).hasAttribute === 'function'
    && typeof (node as AttrElement).getAttribute === 'function',
  );
}

function findAncestorWithAttr(node: EventTarget | null, attr: string, stopAt?: Element | null): AttrElement | null {
  let current: AttrElement | null = isAttrElement(node) ? node : null;
  while (current && current !== (stopAt as unknown as AttrElement | null)) {
    if (current.hasAttribute(attr)) return current;
    current = current.parentElement;
  }
  return null;
}

/**
 * Extracts semantic edge, item, and face hit metadata from an SVG DOM event target
 * rendered with `semanticMetadata: true` (or any `data-edge` stroke group).
 */
export function extractDrawingHit(target: EventTarget | null, stopAt?: Element | null): CadDrawingHit {
  const viewEl = findAncestorWithAttr(target, 'data-view', stopAt);
  const view = viewEl?.getAttribute('data-view') ?? undefined;

  const edgeEl = findAncestorWithAttr(target, 'data-edge', stopAt);
  if (edgeEl) {
    const edge = edgeEl.getAttribute('data-edge') ?? '';
    const item = edgeEl.getAttribute('data-item') ?? decodeEdgeItemFallback(edge);
    const faces = splitCsv(edgeEl.getAttribute('data-face'));
    const rawKind = edgeEl.getAttribute('data-edge-kind');
    const edgeKind = rawKind && VALID_EDGE_KINDS.has(rawKind) ? (rawKind as CadDrawingEdgeKind) : undefined;
    const rawVisible = edgeEl.getAttribute('data-visible');
    const visible = rawVisible === 'true' ? true : rawVisible === 'false' ? false : undefined;

    const edgeHit: CadDrawingEdgeHit = {
      edge,
      ...(item !== undefined ? { item } : {}),
      faces,
      ...(edgeKind !== undefined ? { edgeKind } : {}),
      ...(visible !== undefined ? { visible } : {}),
      ...(view !== undefined ? { view } : {}),
    };
    const itemHit: CadDrawingItemHit | null = item !== undefined
      ? {
        item,
        kind: 'edge',
        edge,
        faces,
        ...(view !== undefined ? { view } : {}),
      }
      : null;
    const faceHit: CadDrawingFaceHit | null = faces.length > 0
      ? {
        face: faces[0],
        ...(item !== undefined ? { item } : {}),
        source: 'edge',
        ...(view !== undefined ? { view } : {}),
      }
      : null;
    return { edge: edgeHit, item: itemHit, face: faceHit };
  }

  const faceEl = findAncestorWithAttr(target, 'data-face', stopAt);
  const itemEl = findAncestorWithAttr(target, 'data-item', stopAt);
  const fillEl = faceEl ?? itemEl;
  if (fillEl) {
    const item = fillEl.getAttribute('data-item') ?? itemEl?.getAttribute('data-item') ?? undefined;
    const faces = splitCsv(fillEl.getAttribute('data-face'));
    const itemHit: CadDrawingItemHit | null = item !== undefined
      ? {
        item,
        kind: 'fill',
        faces,
        ...(view !== undefined ? { view } : {}),
      }
      : null;
    const faceHit: CadDrawingFaceHit | null = faces.length > 0
      ? {
        face: faces[0],
        ...(item !== undefined ? { item } : {}),
        source: 'fill',
        ...(view !== undefined ? { view } : {}),
      }
      : null;
    return { edge: null, item: itemHit, face: faceHit };
  }

  return { edge: null, item: null, face: null };
}

function collectProjectionItems(input: CadDrawingRenderInput): ProjectionItem[] {
  if (input.items !== undefined) {
    return [...input.items];
  }
  const items: ProjectionItem[] = [];
  if (input.snapshot) {
    for (const output of input.snapshot.outputs) {
      items.push({ kind: 'brep', id: output.id, brep: output.brep });
    }
  }
  if (input.brep) {
    items.push({ kind: 'brep', id: input.brep.bodies[0]?.id ?? 'body', brep: input.brep });
  }
  if (input.breps) {
    input.breps.forEach((brep, index) => {
      items.push({ kind: 'brep', id: brep.bodies[0]?.id ?? `body_${index}`, brep });
    });
  }
  return items;
}

function projectCadDrawingDocument(input: CadDrawingRenderInput): GeometryProjectionDocument | null {
  const items = collectProjectionItems(input);
  if (items.length === 0) return null;

  const sharedProjectionOptions: Omit<SceneProjectionOptions, 'view' | 'camera'> = {
    ...(input.orientation !== undefined ? { orientation: input.orientation } : {}),
    ...(input.fills !== undefined ? { fills: input.fills } : {}),
    ...(input.segmentsPerQuarter !== undefined ? { segmentsPerQuarter: input.segmentsPerQuarter } : {}),
    ...(input.chordTolerance !== undefined ? { chordTolerance: input.chordTolerance } : {}),
    ...(input.surfaceSegments !== undefined ? { surfaceSegments: input.surfaceSegments } : {}),
    ...(input.strict !== undefined ? { strict: input.strict } : {}),
  };

  if (input.sixViews) {
    return projectGeometrySixViews(items, sharedProjectionOptions);
  }
  return input.fourViews
    ? projectGeometryFourViews(items, sharedProjectionOptions)
    : projectGeometry(items, {
      ...sharedProjectionOptions,
      ...(input.view !== undefined ? { view: input.view } : {}),
      ...(input.camera !== undefined ? { camera: input.camera } : {}),
    });
}

function buildRenderOptions(input: Pick<
  CadDrawingRenderInput,
  'width' | 'height' | 'padding' | 'hiddenLines' | 'faceGuideStyle' | 'compactFills' | 'semanticMetadata' | 'details' | 'dimensions' | 'dimensionTextHeightMm' | 'displayUnit'
>): RenderOptions {
  return {
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.padding !== undefined ? { padding: input.padding } : {}),
    ...(input.hiddenLines !== undefined ? { hiddenLines: input.hiddenLines } : {}),
    ...(input.faceGuideStyle !== undefined ? { faceGuideStyle: input.faceGuideStyle } : {}),
    ...(input.compactFills !== undefined ? { compactFills: input.compactFills } : {}),
    ...(input.semanticMetadata !== undefined ? { semanticMetadata: input.semanticMetadata } : {}),
    ...(input.details !== undefined ? { details: input.details } : {}),
    ...(input.dimensions !== undefined ? { dimensions: input.dimensions } : {}),
    ...(input.dimensionTextHeightMm !== undefined ? { dimensionTextHeightMm: input.dimensionTextHeightMm } : {}),
    ...(input.displayUnit !== undefined ? { displayUnit: input.displayUnit } : {}),
  };
}

function applyBreakViewIfRequested(
  document: GeometryProjectionDocument,
  breakView: CadDrawingBreakViewSpec | undefined,
): GeometryProjectionDocument {
  if (!breakView || document.views.length === 0) return document;
  const targetId = breakView.viewId
    ?? (document.views.find(v => v.id === 'front')?.id ?? document.views[0].id);
  const broken = applyBreakViewToDocument(document, targetId, breakView);
  return { ...document, views: broken.views };
}

/**
 * Pure helper that projects B-rep / scene geometry via `@barocss/cad-projection`
 * (`projectGeometry` / `projectGeometryFourViews`) and renders crisp SVG via `renderSvg`.
 * Returns `null` when no geometry items are supplied.
 */
export function renderCadDrawingSvg(input: CadDrawingRenderInput): CadDrawingRenderResult | null {
  const projected = projectCadDrawingDocument(input);
  if (projected === null) return null;
  const document = applyBreakViewIfRequested(projected, input.breakView);
  const svg = renderSvg(document, buildRenderOptions(input));
  return { document, svg };
}

function edgeHitKey(hit: CadDrawingEdgeHit | null): string | null {
  return hit ? `${hit.view ?? ''}\0${hit.edge}\0${hit.visible ?? ''}` : null;
}

function itemHitKey(hit: CadDrawingItemHit | null): string | null {
  return hit ? `${hit.view ?? ''}\0${hit.kind}\0${hit.item}` : null;
}

function faceHitKey(hit: CadDrawingFaceHit | null): string | null {
  return hit ? `${hit.view ?? ''}\0${hit.source}\0${hit.item ?? ''}\0${hit.face}` : null;
}

/**
 * Embeds a precision 2D HLR engineering drawing SVG rendered by `@barocss/cad-projection`,
 * with optional interactive click and hover event delegation over semantic SVG entities.
 */
export const CadDrawing: React.NamedExoticComponent<CadDrawingProps> = /*#__PURE__*/ React.memo(function CadDrawing({
  snapshot,
  brep,
  breps,
  items,
  view,
  fourViews,
  sixViews,
  camera,
  orientation,
  hiddenLines,
  width,
  height,
  padding,
  faceGuideStyle,
  compactFills,
  semanticMetadata,
  details,
  breakView,
  dimensions,
  dimensionTextHeightMm,
  displayUnit,
  fills,
  segmentsPerQuarter,
  chordTolerance,
  surfaceSegments,
  strict,
  className,
  style,
  title,
  fallback = null,
  onProjected,
  onError,
  onEdgeClick,
  onEdgeHover,
  onItemClick,
  onItemHover,
  onFaceClick,
  onFaceHover,
}: CadDrawingProps): React.ReactElement | null {
  const hasInteractive = Boolean(
    onEdgeClick || onEdgeHover || onItemClick || onItemHover || onFaceClick || onFaceHover,
  );
  const effectiveSemanticMetadata = semanticMetadata ?? (hasInteractive ? true : undefined);

  // Stage 1: expensive 3D->2D HLR projection, memoized only on geometry and projection inputs.
  const projected = React.useMemo<
    | { readonly status: 'empty' }
    | { readonly status: 'ready'; readonly document: GeometryProjectionDocument }
    | { readonly status: 'error'; readonly error: Error }
  >(() => {
    try {
      const document = projectCadDrawingDocument({
        snapshot,
        brep,
        breps,
        items,
        view,
        fourViews,
        sixViews,
        camera,
        orientation,
        fills,
        segmentsPerQuarter,
        chordTolerance,
        surfaceSegments,
        strict,
      });
      return document === null ? { status: 'empty' } : { status: 'ready', document };
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      return { status: 'error', error };
    }
  }, [
    snapshot,
    brep,
    breps,
    items,
    view,
    fourViews,
    sixViews,
    camera,
    orientation,
    fills,
    segmentsPerQuarter,
    chordTolerance,
    surfaceSegments,
    strict,
  ]);

  // Stage 2: lightweight 2D break-view + SVG formatting; render/break-only prop changes skip HLR re-projection.
  const computed = React.useMemo<
    | { readonly status: 'empty' }
    | { readonly status: 'ready'; readonly result: CadDrawingRenderResult }
    | { readonly status: 'error'; readonly error: Error }
  >(() => {
    if (projected.status !== 'ready') return projected;
    try {
      const document = applyBreakViewIfRequested(projected.document, breakView);
      const svg = renderSvg(
        document,
        buildRenderOptions({
          width,
          height,
          padding,
          hiddenLines,
          faceGuideStyle,
          compactFills,
          semanticMetadata: effectiveSemanticMetadata,
          details,
          dimensions,
          dimensionTextHeightMm,
          displayUnit,
        }),
      );
      return { status: 'ready', result: { document, svg } };
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      return { status: 'error', error };
    }
  }, [
    projected,
    breakView,
    width,
    height,
    padding,
    hiddenLines,
    faceGuideStyle,
    compactFills,
    effectiveSemanticMetadata,
    details,
    dimensions,
    dimensionTextHeightMm,
    displayUnit,
  ]);

  const onProjectedRef = React.useRef(onProjected);
  onProjectedRef.current = onProjected;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;

  const hoverKeysRef = React.useRef<{ edge: string | null; item: string | null; face: string | null }>({
    edge: null,
    item: null,
    face: null,
  });

  React.useEffect(() => {
    hoverKeysRef.current = { edge: null, item: null, face: null };
    if (computed.status === 'ready') {
      onProjectedRef.current?.(computed.result.document, computed.result.svg);
    } else if (computed.status === 'error') {
      onErrorRef.current?.(computed.error);
    }
  }, [computed]);

  const handleClick = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!onEdgeClick && !onItemClick && !onFaceClick) return;
      const hit = extractDrawingHit(event.target, event.currentTarget);
      if (hit.edge && onEdgeClick) onEdgeClick(hit.edge, event);
      if (hit.face && onFaceClick) onFaceClick(hit.face, event);
      if (hit.item && onItemClick) onItemClick(hit.item, event);
    },
    [onEdgeClick, onItemClick, onFaceClick],
  );

  const handleMouseMove = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!onEdgeHover && !onItemHover && !onFaceHover) return;
      const hit = extractDrawingHit(event.target, event.currentTarget);
      const prev = hoverKeysRef.current;

      if (onEdgeHover) {
        const nextKey = edgeHitKey(hit.edge);
        if (nextKey !== prev.edge) {
          prev.edge = nextKey;
          onEdgeHover(hit.edge, event);
        }
      }
      if (onFaceHover) {
        const nextKey = faceHitKey(hit.face);
        if (nextKey !== prev.face) {
          prev.face = nextKey;
          onFaceHover(hit.face, event);
        }
      }
      if (onItemHover) {
        const nextKey = itemHitKey(hit.item);
        if (nextKey !== prev.item) {
          prev.item = nextKey;
          onItemHover(hit.item, event);
        }
      }
    },
    [onEdgeHover, onItemHover, onFaceHover],
  );

  const handleMouseLeave = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const prev = hoverKeysRef.current;
      if (onEdgeHover && prev.edge !== null) {
        prev.edge = null;
        onEdgeHover(null, event);
      }
      if (onFaceHover && prev.face !== null) {
        prev.face = null;
        onFaceHover(null, event);
      }
      if (onItemHover && prev.item !== null) {
        prev.item = null;
        onItemHover(null, event);
      }
    },
    [onEdgeHover, onItemHover, onFaceHover],
  );

  if (computed.status === 'empty') {
    return fallback ? <>{fallback}</> : null;
  }

  if (computed.status === 'error') {
    return (
      <div
        className={className}
        style={style}
        role="alert"
        data-cad-drawing="error"
      >
        {computed.error.message}
      </div>
    );
  }

  return (
    <div
      className={className}
      style={style}
      role="img"
      aria-label={title ?? 'CAD 2D Drawing'}
      data-cad-drawing="ready"
      onClick={onEdgeClick || onItemClick || onFaceClick ? handleClick : undefined}
      onMouseMove={onEdgeHover || onItemHover || onFaceHover ? handleMouseMove : undefined}
      onMouseLeave={onEdgeHover || onItemHover || onFaceHover ? handleMouseLeave : undefined}
      dangerouslySetInnerHTML={{ __html: computed.result.svg }}
    />
  );
});
