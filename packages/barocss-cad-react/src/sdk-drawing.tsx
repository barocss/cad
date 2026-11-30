/**
 * `<CadDrawing />` — Embeddable 2D hidden-line-removal (HLR) SVG drawing component
 * backed by `@barocss/cad-projection` (`projectGeometry` + `renderSvg`).
 */
import * as React from 'react';
import type { Brep, CadPartSnapshot, HiddenLineView } from '@barocss/cad';
import {
  projectGeometry,
  projectGeometryFourViews,
  renderSvg,
  type FaceGuideStyle,
  type GeometryProjectionDocument,
  type Orientation,
  type ProjectionCamera,
  type ProjectionItem,
  type RenderOptions,
  type SceneFillSelection,
  type SceneProjectionOptions,
  type ViewId,
} from '@barocss/cad-projection';

export interface CadDrawingRenderInput {
  readonly snapshot?: CadPartSnapshot | null;
  readonly brep?: Brep | null;
  readonly breps?: readonly Brep[];
  readonly items?: readonly ProjectionItem[];
  readonly view?: ViewId | HiddenLineView;
  readonly fourViews?: boolean;
  readonly camera?: ProjectionCamera;
  readonly orientation?: Orientation;
  readonly hiddenLines?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly padding?: number;
  readonly faceGuideStyle?: FaceGuideStyle;
  readonly compactFills?: boolean;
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

/**
 * Pure helper that projects B-rep / scene geometry via `@barocss/cad-projection`
 * (`projectGeometry` / `projectGeometryFourViews`) and renders crisp SVG via `renderSvg`.
 * Returns `null` when no geometry items are supplied.
 */
export function renderCadDrawingSvg(input: CadDrawingRenderInput): CadDrawingRenderResult | null {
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

  const document = input.fourViews
    ? projectGeometryFourViews(items, sharedProjectionOptions)
    : projectGeometry(items, {
      ...sharedProjectionOptions,
      ...(input.view !== undefined ? { view: input.view } : {}),
      ...(input.camera !== undefined ? { camera: input.camera } : {}),
    });

  const renderOptions: RenderOptions = {
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.padding !== undefined ? { padding: input.padding } : {}),
    ...(input.hiddenLines !== undefined ? { hiddenLines: input.hiddenLines } : {}),
    ...(input.faceGuideStyle !== undefined ? { faceGuideStyle: input.faceGuideStyle } : {}),
    ...(input.compactFills !== undefined ? { compactFills: input.compactFills } : {}),
  };

  const svg = renderSvg(document, renderOptions);
  return { document, svg };
}

/**
 * Embeds a precision 2D HLR engineering drawing SVG rendered by `@barocss/cad-projection`.
 */
export function CadDrawing({
  snapshot,
  brep,
  breps,
  items,
  view,
  fourViews,
  camera,
  orientation,
  hiddenLines,
  width,
  height,
  padding,
  faceGuideStyle,
  compactFills,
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
}: CadDrawingProps): React.ReactElement | null {
  const computed = React.useMemo<
    | { readonly status: 'empty' }
    | { readonly status: 'ready'; readonly result: CadDrawingRenderResult }
    | { readonly status: 'error'; readonly error: Error }
  >(() => {
    try {
      const result = renderCadDrawingSvg({
        snapshot,
        brep,
        breps,
        items,
        view,
        fourViews,
        camera,
        orientation,
        hiddenLines,
        width,
        height,
        padding,
        faceGuideStyle,
        compactFills,
        fills,
        segmentsPerQuarter,
        chordTolerance,
        surfaceSegments,
        strict,
      });
      return result === null ? { status: 'empty' } : { status: 'ready', result };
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
    camera,
    orientation,
    hiddenLines,
    width,
    height,
    padding,
    faceGuideStyle,
    compactFills,
    fills,
    segmentsPerQuarter,
    chordTolerance,
    surfaceSegments,
    strict,
  ]);

  const onProjectedRef = React.useRef(onProjected);
  onProjectedRef.current = onProjected;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;

  React.useEffect(() => {
    if (computed.status === 'ready') {
      onProjectedRef.current?.(computed.result.document, computed.result.svg);
    } else if (computed.status === 'error') {
      onErrorRef.current?.(computed.error);
    }
  }, [computed]);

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
      dangerouslySetInnerHTML={{ __html: computed.result.svg }}
    />
  );
}
