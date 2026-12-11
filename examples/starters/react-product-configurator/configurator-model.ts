import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import { param, part } from '@barocss/cad/api';
import { exportStep } from '@barocss/cad/io';
import { projectFourViews, renderSvg } from '@barocss/cad-projection';
import type { Brep } from '@barocss/cad';

export interface ConfiguratorParams {
  readonly width: number;
  readonly depth: number;
  readonly thickness: number;
  readonly centerBore: number;
  readonly boltDia: number;
  readonly cornerFillet: number;
}

export const DEFAULT_CONFIGURATOR_PARAMS: Readonly<ConfiguratorParams> = Object.freeze({
  width: 90,
  depth: 64,
  thickness: 10,
  centerBore: 24,
  boltDia: 6.5,
  cornerFillet: 6,
});

export const ALUMINUM_6061_DENSITY_G_CM3 = 2.7;

export interface ConfiguratorEvaluation {
  readonly brep: Brep;
  readonly valid: boolean;
  readonly volumeMm3: number;
  readonly massGrams: number;
  readonly step: string;
  readonly svg: string;
  readonly elapsedMs: number;
}

/**
 * Evaluates a parametric mounting flange into a strict B-Rep solid, STEP AP242, and 4-view 2D HLR SVG
 * using pure TypeScript (@barocss/cad/api, 0 WASM).
 */
export function evaluateConfiguratorPart(
  params: ConfiguratorParams = DEFAULT_CONFIGURATOR_PARAMS,
): ConfiguratorEvaluation {
  const t0 = performance.now();
  const cx = params.width / 2;
  const cy = params.depth / 2;
  const dx = params.width / 2 - 11;
  const dy = params.depth / 2 - 11;

  const flange = part('ConfiguredFlange')
    .parameter('width', params.width)
    .parameter('depth', params.depth)
    .parameter('thickness', params.thickness)
    .parameter('cornerFillet', params.cornerFillet)
    .box({ w: param('width'), d: param('depth'), h: param('thickness') })
    .fillet(b => b.edges().along('z'), { radius: param('cornerFillet') })
    .hole(b => b.faces().facing('+z'), { x: cx, y: cy, d: params.centerBore })
    .hole(b => b.faces().facing('+z'), { x: cx - dx, y: cy - dy, d: params.boltDia })
    .hole(b => b.faces().facing('+z'), { x: cx + dx, y: cy - dy, d: params.boltDia })
    .hole(b => b.faces().facing('+z'), { x: cx + dx, y: cy + dy, d: params.boltDia })
    .hole(b => b.faces().facing('+z'), { x: cx - dx, y: cy + dy, d: params.boltDia });

  const snapshot = evaluateCadPart(flange.doc);
  const bodyId = flange.bodies()[0];
  const brep = outputOf(snapshot, bodyId).brep;
  const audit = checkBrep(brep, { strict: true });
  const mass = flange.mass({ density: ALUMINUM_6061_DENSITY_G_CM3 });
  const step = exportStep(brep, { name: 'ConfiguredFlange', schema: 'AP242' });
  const drawing = projectFourViews([brep], { hidden: true });
  const svg = renderSvg(drawing, { width: 720, height: 480, hidden: true });

  return {
    brep,
    valid: audit.valid,
    volumeMm3: mass.volume,
    massGrams: mass.mass,
    step,
    svg,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
  };
}
