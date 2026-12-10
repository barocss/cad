// Plugin registration bridge from `@barocss/cad-parts` into `@barocss/cad`'s `PartOperationRegistry` (#2821 Stage 2).
import {
  registerPartOperation,
  unregisterPartOperation,
  type CadPartDim,
  type CadPartPoint2,
  type PartOperationHandler,
} from '@barocss/cad';
import { buildHexStandoff, type HexStandoffStyle } from './hex-standoff.js';

export const CAD_PARTS_REGISTERED_KINDS = ['hex-standoff'] as const;

const hexStandoffHandler: PartOperationHandler = (feature, ctx) => {
  const style = (feature.style ?? 'female-female') as HexStandoffStyle;
  if (style !== 'female-female' && style !== 'male-female') {
    ctx.fail('PARAMETER', `hex-standoff style must be female-female or male-female (got ${String(style)})`);
  }
  const acrossFlats = ctx.dim(feature.acrossFlats as CadPartDim, 'acrossFlats', true);
  const bodyHeight = ctx.dim(feature.bodyHeight as CadPartDim, 'bodyHeight', true);
  const boreDiameter = ctx.dim(feature.boreDiameter as CadPartDim, 'boreDiameter', true);
  const boreDepth = feature.boreDepth === undefined ? undefined : ctx.dim(feature.boreDepth as CadPartDim, 'boreDepth', true);
  const studDiameter = feature.studDiameter === undefined ? undefined : ctx.dim(feature.studDiameter as CadPartDim, 'studDiameter', true);
  const studLength = feature.studLength === undefined ? undefined : ctx.dim(feature.studLength as CadPartDim, 'studLength', true);
  const center = feature.center === undefined ? undefined : ctx.xy(feature.center as CadPartPoint2, 'center');
  const from = feature.from === undefined ? undefined : ctx.dim(feature.from as CadPartDim, 'from');

  return () => {
    try {
      const built = buildHexStandoff({
        id: ctx.at,
        style,
        acrossFlats,
        bodyHeight,
        boreDiameter,
        ...(boreDepth !== undefined ? { boreDepth } : {}),
        ...(studDiameter !== undefined ? { studDiameter } : {}),
        ...(studLength !== undefined ? { studLength } : {}),
        ...(center !== undefined ? { center } : {}),
        ...(from !== undefined ? { from } : {}),
      });
      return { kind: 'solid', brep: built.brep };
    } catch (cause) {
      if (cause instanceof RangeError) {
        ctx.fail('PARAMETER', cause.message);
      }
      throw cause;
    }
  };
};

/**
 * Register `@barocss/cad-parts` domain operations (`hex-standoff`, etc.) into `@barocss/cad`'s
 * `PartOperationRegistry`. Returns a disposer function that cleanly unregisters them.
 */
export function registerCadPartsOperations(options: { readonly replace?: boolean } = {}): () => void {
  const disposers = [
    registerPartOperation('hex-standoff', hexStandoffHandler, {
      domain: 'parts',
      replace: options.replace,
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Unregister all operations installed by `@barocss/cad-parts`. */
export function unregisterCadPartsOperations(): void {
  for (const kind of CAD_PARTS_REGISTERED_KINDS) {
    unregisterPartOperation(kind);
  }
}
