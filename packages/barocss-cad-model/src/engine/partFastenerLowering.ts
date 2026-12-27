// Analytic lowering for native ISO metric `bolt` and `nut` ModelNodes (#5613).
// Reuses existing `sketch`, `extrude`, `revolve`, `thread`, `union`, `difference`, and `rotate`
// kernel ops so `@barocss/cad` core bundle size stays untouched while ModelDocument preserves
// a single parametric fastener node.
import type { CadPartFeature } from '@barocss/cad';
import { dimNumber, ISO_FASTENER_DIMS, type IsoFastenerDims, type ModelNode } from '../doc/types';
import { id, params } from './partConversionState';
import { refusal } from './refusal';

function lookupFastener(rawSize: string, kind: 'bolt' | 'nut'): IsoFastenerDims {
  const key = rawSize.trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(ISO_FASTENER_DIMS, key)) {
    throw refusal(
      'BAD_VALUE',
      `Unsupported ${kind} size "${rawSize}" (supported: ${Object.keys(ISO_FASTENER_DIMS).join(', ')})`,
    );
  }
  return ISO_FASTENER_DIMS[key];
}

function hexagonPoints(cx: number, cy: number, acrossFlats: number, rotDeg: number): [number, number][] {
  const R = acrossFlats / Math.sqrt(3);
  const rad = (rotDeg * Math.PI) / 180;
  return Array.from({ length: 6 }, (_, k) => {
    const a = rad + ((k * 60 + 30) * Math.PI) / 180;
    return [cx + R * Math.cos(a), cy + R * Math.sin(a)] as [number, number];
  });
}

function circleLoop(cx: number, cy: number, r: number) {
  return [{ kind: 'arc' as const, start: [cx + r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const }];
}

function checkPlacement(node: Extract<ModelNode, { kind: 'bolt' | 'nut' }>): {
  cx: number;
  cy: number;
  seat: number;
  rotDeg: number;
} {
  const cx = node.center ? Number(node.center[0]) : 0;
  const cy = node.center ? Number(node.center[1]) : 0;
  const seat = node.from === undefined ? 0 : dimNumber(node.from, params);
  const rotDeg = node.rotation ?? 0;
  if (![cx, cy, seat, rotDeg].every(Number.isFinite)) {
    throw refusal('BAD_VALUE', `${node.kind} center, from, and rotation must be finite numbers`);
  }
  return { cx, cy, seat, rotDeg };
}

function ensureBudget(out: CadPartFeature[], available: number, kind: string): CadPartFeature[] {
  if (out.length > available) {
    throw refusal('LIMIT', `${kind}: the native feature limit was reached.`);
  }
  return out;
}

export function boltFeatures(
  node: Extract<ModelNode, { kind: 'bolt' }>,
  index: number,
  available: number,
): CadPartFeature[] {
  const sz = lookupFastener(node.size, 'bolt');
  const len = dimNumber(node.length, params);
  if (!(Number.isFinite(len) && len > 0 && len <= 1000)) {
    throw refusal('BAD_VALUE', `bolt length must be a finite number in (0, 1000] mm (got ${String(len)})`);
  }
  const head = node.head ?? 'hex';
  if (head !== 'hex' && head !== 'socket' && head !== 'button') {
    throw refusal('BAD_VALUE', `Invalid bolt head "${String(head)}" (expected hex | socket | button)`);
  }
  const modelled = node.modelled === true;
  const { cx, cy, seat, rotDeg } = checkPlacement(node);
  const baseId = id(index);
  const hasRot = Math.abs(rotDeg) > 1e-9;
  const useTrailingRot = modelled && hasRot;
  const hexRotDeg = useTrailingRot ? 0 : rotDeg;
  const finalTargetId = useTrailingRot ? `${baseId}_raw` : baseId;
  const features: CadPartFeature[] = [];

  if (head === 'hex' && modelled) {
    features.push({
      id: finalTargetId,
      kind: 'thread',
      diameter: sz.d,
      pitch: sz.pitch,
      center: [cx, cy],
      seat,
      length: len,
      hex: { across: sz.s, height: sz.k },
      form: 'helical',
    });
    if (useTrailingRot) {
      features.push({ id: baseId, kind: 'rotate', target: finalTargetId, axis: 'z', angle: rotDeg, pivot: [cx, cy, seat] });
    }
    return ensureBudget(features, available, 'bolt');
  }

  let headSolidId: string;
  let overlap: number;
  if (head === 'socket') {
    const hsId = `${baseId}_hs`;
    const headId = `${baseId}_head`;
    const plugSkId = `${baseId}_plug_sk`;
    const plugId = `${baseId}_plug`;
    headSolidId = `${baseId}_head_solid`;
    overlap = Math.min(sz.ks * 0.2, 0.5);
    features.push(
      {
        id: hsId,
        kind: 'sketch',
        profile: 'circle',
        center: [cx, cy],
        radius: sz.dk / 2,
        holes: [hexagonPoints(cx, cy, sz.socket, hexRotDeg).map((p) => ({ kind: 'line' as const, start: p }))],
      },
      { id: headId, kind: 'extrude', sketch: hsId, height: sz.ks, ...(seat ? { from: seat } : {}) },
      { id: plugSkId, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: sz.socket * 0.7 },
      { id: plugId, kind: 'extrude', sketch: plugSkId, height: sz.ks * 0.4, ...(seat ? { from: seat } : {}) },
      { id: headSolidId, kind: 'union', target: headId, tool: plugId },
    );
  } else if (head === 'button') {
    const r = sz.bdk / 2;
    const h = sz.bk;
    const arcR = (r * r + h * h) / (2 * h);
    const skId = `${baseId}_dome_sk`;
    const domeId = `${baseId}_dome`;
    const sockSkId = `${baseId}_sock_sk`;
    const sockCutId = `${baseId}_sock_cut`;
    headSolidId = `${baseId}_head_solid`;
    // Keep overlap strictly below the hex socket floor (0.35 * h) so the shank never enters the socket cavity.
    overlap = Math.min(h * 0.18, 0.4);
    features.push(
      {
        id: skId,
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'arc', start: [r, 0], center: [0, h - arcR], direction: 'ccw' },
          { kind: 'line', start: [0, h] },
        ],
        plane: { origin: [cx, cy, seat], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      { id: domeId, kind: 'revolve', sketch: skId, axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: sockSkId, kind: 'sketch', profile: 'polygon', points: hexagonPoints(cx, cy, sz.bsocket, hexRotDeg) },
      { id: sockCutId, kind: 'extrude', sketch: sockSkId, height: h * 0.7 + 0.5, from: seat + h * 0.35 },
      { id: headSolidId, kind: 'difference', target: domeId, tool: sockCutId },
    );
  } else {
    const hsId = `${baseId}_hs`;
    headSolidId = `${baseId}_head`;
    overlap = Math.min(sz.k * 0.2, 0.5);
    features.push(
      { id: hsId, kind: 'sketch', profile: 'polygon', points: hexagonPoints(cx, cy, sz.s, hexRotDeg) },
      { id: headSolidId, kind: 'extrude', sketch: hsId, height: sz.k, ...(seat ? { from: seat } : {}) },
    );
  }

  const shankId = `${baseId}_shank`;
  if (modelled) {
    features.push({
      id: shankId,
      kind: 'thread',
      diameter: sz.d,
      pitch: sz.pitch,
      center: [cx, cy],
      seat: seat + overlap,
      length: len + overlap,
      form: 'helical',
    });
  } else {
    const shankSkId = `${baseId}_shank_sk`;
    features.push(
      { id: shankSkId, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: sz.d / 2 },
      { id: shankId, kind: 'extrude', sketch: shankSkId, height: len + overlap, from: seat - len },
    );
  }

  features.push({ id: finalTargetId, kind: 'union', target: headSolidId, tool: shankId });
  if (useTrailingRot) {
    features.push({ id: baseId, kind: 'rotate', target: finalTargetId, axis: 'z', angle: rotDeg, pivot: [cx, cy, seat] });
  }
  return ensureBudget(features, available, 'bolt');
}

export function nutFeatures(
  node: Extract<ModelNode, { kind: 'nut' }>,
  index: number,
  available: number,
): CadPartFeature[] {
  const sz = lookupFastener(node.size, 'nut');
  const modelled = node.modelled === true;
  const { cx, cy, seat, rotDeg } = checkPlacement(node);
  const baseId = id(index);
  const hasRot = Math.abs(rotDeg) > 1e-9;

  if (modelled) {
    const rawId = hasRot ? `${baseId}_raw` : baseId;
    const features: CadPartFeature[] = [{
      id: rawId,
      kind: 'thread',
      diameter: sz.d,
      pitch: sz.pitch,
      center: [cx, cy],
      seat,
      hex: { across: sz.s, height: sz.m, internal: true },
      form: 'helical',
    }];
    if (hasRot) {
      features.push({ id: baseId, kind: 'rotate', target: rawId, axis: 'z', angle: rotDeg, pivot: [cx, cy, seat] });
    }
    return ensureBudget(features, available, 'nut');
  }

  const skId = `${baseId}_sk`;
  return ensureBudget([
    {
      id: skId,
      kind: 'sketch',
      profile: 'polygon',
      points: hexagonPoints(cx, cy, sz.s, rotDeg),
      holes: [circleLoop(cx, cy, sz.d / 2)],
    },
    { id: baseId, kind: 'extrude', sketch: skId, height: sz.m, ...(seat ? { from: seat } : {}) },
  ], available, 'nut');
}
