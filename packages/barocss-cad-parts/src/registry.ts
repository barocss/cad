// Plugin registration bridge from `@barocss/cad-parts` into `@barocss/cad`'s `PartOperationRegistry` (#2821 Phase 2.3).
import {
  registerPartOperation,
  unregisterPartOperation,
  type CadPartDim,
  type CadPartPoint2,
  type PartOperationHandler,
} from '@barocss/cad';
import { registerKernelPartOperation } from '@barocss/cad/plugin';
import { gearOperation } from './part-gears.js';
import { machineOperation } from './part-machine.js';
import { buildHexStandoff, type HexStandoffStyle } from './hex-standoff.js';
import {
  involuteSplineHub,
  involuteSplineShaft,
  isSplineError,
  parallelSplineHub,
  parallelSplineShaft,
  type InvoluteSplineHubSpec,
  type InvoluteSplineShaftSpec,
  type ParallelSplineHubSpec,
  type ParallelSplineShaftSpec,
} from './spline.js';

export const CAD_PARTS_GEAR_KINDS = [
  'spur-gear',
  'internal-gear',
  'bevel-gear',
  'worm',
  'worm-wheel',
  'spur-rack',
] as const;

export const CAD_PARTS_MACHINE_KINDS = [
  'connector-opening',
  'connector-body',
  'oring-gland',
  'oring',
  'bearing',
  'key',
  'retaining-ring',
  'pin',
  'keyway',
  'shaft',
  'spring',
  'sprocket',
  'pulley',
  'belt',
  'coupling',
  'cam',
  'pipe-flange',
  'lobed-knob',
  'ratchet-wheel',
  'geneva-wheel',
  'handwheel',
  'eye-bolt',
  'shaft-collar',
  'bellcrank',
  't-slot-nut',
  'clevis-fork',
  'turnbuckle',
  'jaw-coupling',
  'pillow-block',
  'wing-nut',
  'rod-end',
] as const;

export const CAD_PARTS_SPLINE_KINDS = [
  'involute-spline-shaft',
  'involute-spline-hub',
  'parallel-spline-shaft',
  'parallel-spline-hub',
] as const;

export const CAD_PARTS_REGISTERED_KINDS = [
  ...CAD_PARTS_GEAR_KINDS,
  ...CAD_PARTS_MACHINE_KINDS,
  ...CAD_PARTS_SPLINE_KINDS,
  'hex-standoff',
] as const;

export const hexStandoffHandler: PartOperationHandler = (feature, ctx) => {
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

export const involuteSplineShaftHandler: PartOperationHandler = (feature, ctx) => {
  const spec: InvoluteSplineShaftSpec = {
    ...(feature.standard !== undefined ? { standard: feature.standard as InvoluteSplineShaftSpec['standard'] } : {}),
    ...(feature.designation !== undefined ? { designation: String(feature.designation) } : {}),
    ...(feature.module !== undefined ? { module: ctx.dim(feature.module as CadPartDim, 'module', true) } : {}),
    ...(feature.teeth !== undefined ? { teeth: Number(feature.teeth) } : {}),
    ...(feature.pressureAngle !== undefined ? { pressureAngle: Number(feature.pressureAngle) as InvoluteSplineShaftSpec['pressureAngle'] } : {}),
    ...(feature.referenceDiameter !== undefined ? { referenceDiameter: ctx.dim(feature.referenceDiameter as CadPartDim, 'referenceDiameter', true) } : {}),
    ...(feature.profileShiftCoefficient !== undefined ? { profileShiftCoefficient: Number(feature.profileShiftCoefficient) } : {}),
    ...(feature.fitClass !== undefined ? { fitClass: feature.fitClass as InvoluteSplineShaftSpec['fitClass'] } : {}),
    ...(feature.toothThicknessReduction !== undefined ? { toothThicknessReduction: ctx.dim(feature.toothThicknessReduction as CadPartDim, 'toothThicknessReduction') } : {}),
    length: ctx.dim(feature.length as CadPartDim, 'length', true),
    ...(feature.boreDiameter !== undefined ? { boreDiameter: ctx.dim(feature.boreDiameter as CadPartDim, 'boreDiameter') } : {}),
    ...(feature.rootFilletRadius !== undefined ? { rootFilletRadius: ctx.dim(feature.rootFilletRadius as CadPartDim, 'rootFilletRadius') } : {}),
  };
  return () => {
    try {
      const built = involuteSplineShaft(spec, { id: ctx.at });
      return { kind: 'solid', brep: built.brep };
    } catch (cause) {
      if (isSplineError(cause)) ctx.fail('PARAMETER', cause.message);
      throw cause;
    }
  };
};

export const involuteSplineHubHandler: PartOperationHandler = (feature, ctx) => {
  const spec: InvoluteSplineHubSpec = {
    ...(feature.standard !== undefined ? { standard: feature.standard as InvoluteSplineHubSpec['standard'] } : {}),
    ...(feature.designation !== undefined ? { designation: String(feature.designation) } : {}),
    ...(feature.module !== undefined ? { module: ctx.dim(feature.module as CadPartDim, 'module', true) } : {}),
    ...(feature.teeth !== undefined ? { teeth: Number(feature.teeth) } : {}),
    ...(feature.pressureAngle !== undefined ? { pressureAngle: Number(feature.pressureAngle) as InvoluteSplineHubSpec['pressureAngle'] } : {}),
    ...(feature.referenceDiameter !== undefined ? { referenceDiameter: ctx.dim(feature.referenceDiameter as CadPartDim, 'referenceDiameter', true) } : {}),
    ...(feature.profileShiftCoefficient !== undefined ? { profileShiftCoefficient: Number(feature.profileShiftCoefficient) } : {}),
    ...(feature.fitClass !== undefined ? { fitClass: feature.fitClass as InvoluteSplineHubSpec['fitClass'] } : {}),
    ...(feature.spaceWidthAllowance !== undefined ? { spaceWidthAllowance: ctx.dim(feature.spaceWidthAllowance as CadPartDim, 'spaceWidthAllowance') } : {}),
    ...(feature.radialClearance !== undefined ? { radialClearance: ctx.dim(feature.radialClearance as CadPartDim, 'radialClearance') } : {}),
    length: ctx.dim(feature.length as CadPartDim, 'length', true),
    outerDiameter: ctx.dim(feature.outerDiameter as CadPartDim, 'outerDiameter', true),
    ...(feature.minimumWall !== undefined ? { minimumWall: ctx.dim(feature.minimumWall as CadPartDim, 'minimumWall') } : {}),
  };
  return () => {
    try {
      const built = involuteSplineHub(spec, { id: ctx.at });
      return { kind: 'solid', brep: built.brep };
    } catch (cause) {
      if (isSplineError(cause)) ctx.fail('PARAMETER', cause.message);
      throw cause;
    }
  };
};

export const parallelSplineShaftHandler: PartOperationHandler = (feature, ctx) => {
  const spec: ParallelSplineShaftSpec = {
    ...(feature.designation !== undefined ? { designation: String(feature.designation) } : {}),
    ...(feature.series !== undefined ? { series: feature.series as ParallelSplineShaftSpec['series'] } : {}),
    ...(feature.keys !== undefined ? { keys: Number(feature.keys) } : {}),
    ...(feature.minorDiameter !== undefined ? { minorDiameter: ctx.dim(feature.minorDiameter as CadPartDim, 'minorDiameter', true) } : {}),
    ...(feature.majorDiameter !== undefined ? { majorDiameter: ctx.dim(feature.majorDiameter as CadPartDim, 'majorDiameter', true) } : {}),
    ...(feature.keyWidth !== undefined ? { keyWidth: ctx.dim(feature.keyWidth as CadPartDim, 'keyWidth', true) } : {}),
    length: ctx.dim(feature.length as CadPartDim, 'length', true),
    ...(feature.filletRadius !== undefined ? { filletRadius: ctx.dim(feature.filletRadius as CadPartDim, 'filletRadius') } : {}),
    ...(feature.boreDiameter !== undefined ? { boreDiameter: ctx.dim(feature.boreDiameter as CadPartDim, 'boreDiameter') } : {}),
  };
  return () => {
    try {
      const built = parallelSplineShaft(spec, { id: ctx.at });
      return { kind: 'solid', brep: built.brep };
    } catch (cause) {
      if (isSplineError(cause)) ctx.fail('PARAMETER', cause.message);
      throw cause;
    }
  };
};

export const parallelSplineHubHandler: PartOperationHandler = (feature, ctx) => {
  const spec: ParallelSplineHubSpec = {
    ...(feature.designation !== undefined ? { designation: String(feature.designation) } : {}),
    ...(feature.series !== undefined ? { series: feature.series as ParallelSplineHubSpec['series'] } : {}),
    ...(feature.keys !== undefined ? { keys: Number(feature.keys) } : {}),
    ...(feature.minorDiameter !== undefined ? { minorDiameter: ctx.dim(feature.minorDiameter as CadPartDim, 'minorDiameter', true) } : {}),
    ...(feature.majorDiameter !== undefined ? { majorDiameter: ctx.dim(feature.majorDiameter as CadPartDim, 'majorDiameter', true) } : {}),
    ...(feature.keyWidth !== undefined ? { keyWidth: ctx.dim(feature.keyWidth as CadPartDim, 'keyWidth', true) } : {}),
    length: ctx.dim(feature.length as CadPartDim, 'length', true),
    outerDiameter: ctx.dim(feature.outerDiameter as CadPartDim, 'outerDiameter', true),
    ...(feature.backlash !== undefined ? { backlash: ctx.dim(feature.backlash as CadPartDim, 'backlash') } : {}),
    ...(feature.radialClearance !== undefined ? { radialClearance: ctx.dim(feature.radialClearance as CadPartDim, 'radialClearance') } : {}),
    ...(feature.filletRadius !== undefined ? { filletRadius: ctx.dim(feature.filletRadius as CadPartDim, 'filletRadius') } : {}),
    ...(feature.minimumWall !== undefined ? { minimumWall: ctx.dim(feature.minimumWall as CadPartDim, 'minimumWall') } : {}),
  };
  return () => {
    try {
      const built = parallelSplineHub(spec, { id: ctx.at });
      return { kind: 'solid', brep: built.brep };
    } catch (cause) {
      if (isSplineError(cause)) ctx.fail('PARAMETER', cause.message);
      throw cause;
    }
  };
};

/**
 * Register all `@barocss/cad-parts` domain operations (gears, drives, shafts, splines, bearings, springs,
 * cams, O-rings, connectors, handwheels, knobs, flanges, ratchets, geneva wheels, hex standoffs)
 * into `@barocss/cad`'s `PartOperationRegistry`.
 * Returns a disposer function that cleanly unregisters them.
 */
export function registerCadPartsOperations(options: { readonly replace?: boolean } = {}): () => void {
  const replace = options.replace ?? true;
  registerKernelPartOperation(CAD_PARTS_GEAR_KINDS, (f, t, helpers) => gearOperation(f, t, helpers));
  registerKernelPartOperation(CAD_PARTS_MACHINE_KINDS, (f, t, helpers) => machineOperation(f, t, helpers));
  const disposers = [
    registerPartOperation('hex-standoff', hexStandoffHandler, { domain: 'parts', replace }),
    registerPartOperation('involute-spline-shaft', involuteSplineShaftHandler, { domain: 'parts', replace }),
    registerPartOperation('involute-spline-hub', involuteSplineHubHandler, { domain: 'parts', replace }),
    registerPartOperation('parallel-spline-shaft', parallelSplineShaftHandler, { domain: 'parts', replace }),
    registerPartOperation('parallel-spline-hub', parallelSplineHubHandler, { domain: 'parts', replace }),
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
