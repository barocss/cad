import { refOf } from '../doc/bodyRef';
import { withNode } from '../doc/graph';
import { isLocalOnlyPart, validateDocumentFrameIsolation } from '../doc/frameIsolation';
import { featureId } from '../doc/ids';
import type { BodyRef, DocPlane, StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';
import { revisionOf } from '../util/revision';
import { type CadCommandRefusal, type CadCommandExecutionResult, EMPTY_WARNINGS, totalSolidVolume, toRefusal, suggestClosestIdentifier, NAMED_PLANES, REVERSED_PLANE_SUGGESTIONS, parseFinitePlaneVec3 } from './commandRegistryTypesAndHelpers';

export function resolvePlaneParam(
  raw: unknown,
  doc?: StudioDoc,
):
  | { readonly ok: true; readonly plane: DocPlane | undefined }
  | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === undefined) return { ok: true, plane: undefined };
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (/^(?:world|root|assembly):/.test(normalized)) {
      if (isLocalOnlyPart(doc)) {
        return {
          ok: false,
          refusal: {
            code: 'PART_ISOLATED_EXTERNAL_REF',
            message: `[PART_ISOLATED_EXTERNAL_REF] Isolated part (local-only): direct reference to world base plane "${raw}" is forbidden. Use local datum planes (local:xy, local:yz, local:zx), an assembly mate, or an explicit publishedElements input instead.`,
            details: { param: 'plane', value: raw },
          },
        };
      }
      const suffix = normalized.slice(normalized.indexOf(':') + 1);
      if (suffix === 'xy' || suffix === 'top') return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], frame: 'world' } };
      if (suffix === 'xz' || suffix === 'zx' || suffix === 'front') return { ok: true, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0], frame: 'world' } };
      if (suffix === 'yz' || suffix === 'side' || suffix === 'right') return { ok: true, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0], frame: 'world' } };
    }
    switch (normalized) {
      case 'xy':
      case 'top':
      case 'local:xy':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      case 'xz':
      case 'front':
      case 'local:xz':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } };
      case 'local:zx':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] } };
      case 'yz':
      case 'side':
      case 'right':
      case 'local:yz':
        return { ok: true, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } };
      default: {
        const suggestion =
          REVERSED_PLANE_SUGGESTIONS[normalized]
          ?? suggestClosestIdentifier(normalized, NAMED_PLANES);
        return {
          ok: false,
          refusal: {
            code: 'INVALID_PARAMS',
            message: suggestion
              ? `Invalid plane "${raw}". Did you mean "${suggestion}"? Valid named planes: ${NAMED_PLANES.join(', ')}.`
              : `Invalid plane "${raw}". Valid named planes: ${NAMED_PLANES.join(', ')}, or an explicit { origin, normal, xAxis } object.`,
            details: { param: 'plane', value: raw, ...(suggestion ? { suggestion } : {}) },
          },
        };
      }
    }
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const p = raw as { origin?: unknown; normal?: unknown; xAxis?: unknown; frame?: unknown };
    if (p.frame !== undefined && p.frame !== 'local' && p.frame !== 'world') {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: `Invalid plane.frame: expected "local" or "world", got ${JSON.stringify(p.frame)}.`,
          details: { param: 'plane.frame', value: p.frame },
        },
      };
    }
    if (p.frame === 'world' && isLocalOnlyPart(doc)) {
      return {
        ok: false,
        refusal: {
          code: 'PART_ISOLATED_EXTERNAL_REF',
          message: '[PART_ISOLATED_EXTERNAL_REF] Isolated part (local-only): direct reference to world coordinate frame is forbidden. Use local datum planes (local:xy, local:yz, local:zx), an assembly mate, or an explicit publishedElements input instead.',
          details: { param: 'plane.frame', value: 'world' },
        },
      };
    }
    const origin = parseFinitePlaneVec3(p.origin, 'origin');
    if (!Array.isArray(origin)) return { ok: false, refusal: origin };
    const normal = parseFinitePlaneVec3(p.normal, 'normal');
    if (!Array.isArray(normal)) return { ok: false, refusal: normal };
    const xAxis = parseFinitePlaneVec3(p.xAxis, 'xAxis');
    if (!Array.isArray(xAxis)) return { ok: false, refusal: xAxis };

    const nLen = Math.hypot(normal[0], normal[1], normal[2]);
    const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]);
    if (nLen <= 1e-12 || xLen <= 1e-12) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: 'Invalid plane: normal and xAxis must be non-zero vectors.',
          details: { param: 'plane' },
        },
      };
    }
    const cx = normal[1] * xAxis[2] - normal[2] * xAxis[1];
    const cy = normal[2] * xAxis[0] - normal[0] * xAxis[2];
    const cz = normal[0] * xAxis[1] - normal[1] * xAxis[0];
    if (Math.hypot(cx, cy, cz) <= 1e-9 * nLen * xLen) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: 'Invalid plane: normal and xAxis must not be collinear.',
          details: { param: 'plane' },
        },
      };
    }
    return { ok: true, plane: { origin, normal, xAxis, ...(p.frame !== undefined ? { frame: p.frame } : {}) } };
  }
  return {
    ok: false,
    refusal: {
      code: 'INVALID_PARAMS',
      message: `Invalid plane parameter: expected a named plane (${NAMED_PLANES.join(', ')}) or { origin, normal, xAxis }.`,
      details: { param: 'plane' },
    },
  };
}

export type TerminationBoundaryParam =
  | { plane: 'xy' | 'xz' | 'yz' | DocPlane }
  | { planeRef: number }
  | { constructPoint: number | { node: number; point?: number } | [number, number, number] };

export type HoleFarSeatParam =
  | 'same'
  | { type: 'counterbore'; diameter: number; depth: number }
  | { type: 'countersink'; diameter: number; angle?: number };

export type HolePatternParam =
  | { count: number; step: [number, number] }
  | { count: number; about: [number, number] };

export function parseTerminationBoundaryParam(
  raw: unknown,
  paramName: string,
  nodeCount: number,
): { readonly ok: true; readonly boundary: TerminationBoundaryParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must be a boundary object ({ plane, planeRef, or constructPoint }).` },
    };
  }
  const obj = raw as Record<string, unknown>;
  if ('plane' in obj && obj.plane !== undefined) {
    if (typeof obj.plane === 'string') {
      const lower = obj.plane.trim().toLowerCase();
      if (lower === 'xy' || lower === 'xz' || lower === 'yz') {
        return { ok: true, boundary: { plane: lower } };
      }
    }
    const resolved = resolvePlaneParam(obj.plane);
    if (!resolved.ok || !resolved.plane) {
      return {
        ok: false,
        refusal: resolved.ok
          ? { code: 'INVALID_PARAMS', message: `\`${paramName}.plane\` must be "xy", "xz", "yz", or { origin, normal, xAxis }.` }
          : resolved.refusal,
      };
    }
    return { ok: true, boundary: { plane: resolved.plane } };
  }
  if ('planeRef' in obj && obj.planeRef !== undefined) {
    if (typeof obj.planeRef !== 'number' || !Number.isInteger(obj.planeRef) || obj.planeRef < 0 || obj.planeRef >= nodeCount) {
      return {
        ok: false,
        refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.planeRef\` must be a valid node index in [0, ${Math.max(0, nodeCount - 1)}].` },
      };
    }
    return { ok: true, boundary: { planeRef: obj.planeRef } };
  }
  if ('constructPoint' in obj && obj.constructPoint !== undefined) {
    const cp = obj.constructPoint;
    if (typeof cp === 'number') {
      if (!Number.isInteger(cp) || cp < 0 || cp >= nodeCount) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint\` node index out of range.` },
        };
      }
      return { ok: true, boundary: { constructPoint: cp } };
    }
    if (Array.isArray(cp)) {
      if (cp.length !== 3 || !cp.every(v => typeof v === 'number' && Number.isFinite(v))) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint\` must be a finite [x, y, z] triple.` },
        };
      }
      return { ok: true, boundary: { constructPoint: [cp[0], cp[1], cp[2]] } };
    }
    if (cp && typeof cp === 'object' && !Array.isArray(cp)) {
      const rec = cp as { node?: unknown; point?: unknown };
      if (typeof rec.node !== 'number' || !Number.isInteger(rec.node) || rec.node < 0 || rec.node >= nodeCount) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint.node\` must be a valid node index.` },
        };
      }
      if (rec.point !== undefined && (typeof rec.point !== 'number' || !Number.isInteger(rec.point) || rec.point < 0)) {
        return {
          ok: false,
          refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}.constructPoint.point\` must be a non-negative integer.` },
        };
      }
      return {
        ok: true,
        boundary: {
          constructPoint: {
            node: rec.node,
            ...(rec.point !== undefined ? { point: rec.point as number } : {}),
          },
        },
      };
    }
  }
  return {
    ok: false,
    refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must specify one of \`plane\`, \`planeRef\`, or \`constructPoint\`.` },
  };
}

export function parseExtrudeToParam(
  raw: unknown,
  nodeCount: number,
):
  | { readonly ok: true; readonly to: 'next' | TerminationBoundaryParam | { target: BodyRef; faces?: string[] } }
  | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === 'next') return { ok: true, to: 'next' };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if ('targetNode' in obj || 'target' in obj) {
      const rawNode = typeof obj.targetNode === 'number'
        ? obj.targetNode
        : (obj.target && typeof obj.target === 'object' && !Array.isArray(obj.target)
          ? (obj.target as { node?: unknown }).node
          : undefined);
      if (typeof rawNode !== 'number' || !Number.isInteger(rawNode) || rawNode < 0 || rawNode >= nodeCount) {
        return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`to.targetNode` must be a valid solid node index.' } };
      }
      let faces: string[] | undefined;
      if (obj.faces !== undefined) {
        if (!Array.isArray(obj.faces) || !obj.faces.every(f => typeof f === 'string' && f.trim().length > 0)) {
          return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`to.faces` must be an array of non-empty face names.' } };
        }
        faces = [...obj.faces];
      }
      return {
        ok: true,
        to: {
          target: { node: rawNode, side: 'solid' },
          ...(faces ? { faces } : {}),
        },
      };
    }
  }
  const parsed = parseTerminationBoundaryParam(raw, 'to', nodeCount);
  if (!parsed.ok) return parsed;
  return { ok: true, to: parsed.boundary };
}

export function parseHoleCounterboreParam(
  raw: unknown,
  paramName: string,
): { readonly ok: true; readonly value: { diameter: number; depth: number } } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` must be { diameter, depth }.` } };
  }
  const obj = raw as { diameter?: unknown; depth?: unknown };
  if (
    typeof obj.diameter !== 'number' || !Number.isFinite(obj.diameter) || obj.diameter <= 0
    || typeof obj.depth !== 'number' || !Number.isFinite(obj.depth) || obj.depth <= 0
  ) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: `\`${paramName}\` requires positive finite \`diameter\` and \`depth\`.` },
    };
  }
  return { ok: true, value: { diameter: obj.diameter, depth: obj.depth } };
}

export function parseHoleFarSeatParam(
  raw: unknown,
): { readonly ok: true; readonly value: HoleFarSeatParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (raw === 'same') return { ok: true, value: 'same' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      refusal: { code: 'INVALID_PARAMS', message: '`far` must be "same", { type: "counterbore", diameter, depth }, or { type: "countersink", diameter, angle? }.' },
    };
  }
  const obj = raw as { type?: unknown; diameter?: unknown; depth?: unknown; angle?: unknown };
  if (obj.type === 'counterbore') {
    const cb = parseHoleCounterboreParam(obj, 'far');
    if (!cb.ok) return cb;
    return { ok: true, value: { type: 'counterbore', diameter: cb.value.diameter, depth: cb.value.depth } };
  }
  if (obj.type === 'countersink') {
    if (typeof obj.diameter !== 'number' || !Number.isFinite(obj.diameter) || obj.diameter <= 0) {
      return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`far.diameter` must be a positive finite number.' } };
    }
    if (obj.angle !== undefined && (typeof obj.angle !== 'number' || !Number.isFinite(obj.angle) || obj.angle <= 0 || obj.angle >= 180)) {
      return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`far.angle` must be a finite angle in (0, 180) degrees.' } };
    }
    return {
      ok: true,
      value: {
        type: 'countersink',
        diameter: obj.diameter,
        ...(obj.angle !== undefined ? { angle: obj.angle as number } : {}),
      },
    };
  }
  return {
    ok: false,
    refusal: { code: 'INVALID_PARAMS', message: '`far.type` must be "counterbore" or "countersink".' },
  };
}

export function parseHolePatternParam(
  raw: unknown,
): { readonly ok: true; readonly value: HolePatternParam } | { readonly ok: false; readonly refusal: CadCommandRefusal } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern` must be { count, step } or { count, about }.' } };
  }
  const obj = raw as { count?: unknown; step?: unknown; about?: unknown };
  if (typeof obj.count !== 'number' || !Number.isInteger(obj.count) || obj.count < 1) {
    return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern.count` must be an integer >= 1.' } };
  }
  if (Array.isArray(obj.step) && obj.step.length === 2 && obj.step.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return { ok: true, value: { count: obj.count, step: [obj.step[0], obj.step[1]] } };
  }
  if (Array.isArray(obj.about) && obj.about.length === 2 && obj.about.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return { ok: true, value: { count: obj.count, about: [obj.about[0], obj.about[1]] } };
  }
  return { ok: false, refusal: { code: 'INVALID_PARAMS', message: '`pattern` requires finite 2D `step` or `about` vector.' } };
}

export function lastSolidBodyRef(doc: StudioDoc, targetNode?: unknown): BodyRef | null {
  if (typeof targetNode === 'number' && Number.isInteger(targetNode) && targetNode >= 0 && targetNode < doc.nodes.length) {
    return { node: targetNode, side: 'solid' };
  }
  const ev = evaluateDoc(doc, 0, 8, false);
  if (!ev.ok || ev.bodies.length === 0) return null;
  const solid = [...ev.bodies].reverse().find(b => b.ref?.side === 'solid') ?? ev.bodies[ev.bodies.length - 1];
  return solid?.ref ?? null;
}

export function finalizeDocMutation(
  commandId: string,
  prevDoc: StudioDoc,
  nextDoc: StudioDoc,
  receipt?: Readonly<Record<string, unknown>>,
  warnings: readonly string[] = EMPTY_WARNINGS,
): CadCommandExecutionResult {
  const [frameFinding] = validateDocumentFrameIsolation(nextDoc);
  if (frameFinding) {
    return {
      ok: false,
      commandId,
      doc: prevDoc,
      refusal: {
        code: frameFinding.code,
        message: frameFinding.message,
        details: {
          commandId,
          ...(frameFinding.partId ? { partId: frameFinding.partId } : {}),
          ...(frameFinding.featureId ? { featureId: frameFinding.featureId } : {}),
          ...(frameFinding.reference ? { reference: frameFinding.reference } : {}),
        },
      },
      warnings: EMPTY_WARNINGS,
    };
  }
  const ev = evaluateDoc(nextDoc, 0, 8, false);
  if (!ev.ok) {
    return {
      ok: false,
      commandId,
      doc: prevDoc,
      refusal: toRefusal(ev.error, 'EVAL_FAILED'),
      warnings: EMPTY_WARNINGS,
    };
  }
  const addedNodeIndices: number[] = [];
  const addedFeatureIds: string[] = [];
  for (let i = prevDoc.nodes.length; i < nextDoc.nodes.length; i++) {
    addedNodeIndices.push(i);
    addedFeatureIds.push(featureId(nextDoc.nodes, i));
  }
  return {
    ok: true,
    commandId,
    doc: nextDoc,
    historyDelta: nextDoc.nodes.length - prevDoc.nodes.length,
    addedNodeIndices,
    addedFeatureIds,
    bodyCount: ev.bodies.length,
    volumeMm3: totalSolidVolume(ev.bodies),
    revisionBefore: revisionOf(prevDoc),
    revisionAfter: revisionOf(nextDoc),
    ...(receipt ? { receipt } : {}),
    warnings,
  };
}

export function resolveSketchIndex(doc: StudioDoc, raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    if (raw >= 0 && raw < doc.nodes.length && doc.nodes[raw].kind === 'sketch') return raw;
    return null;
  }
  // Default to most recently added sketch
  for (let i = doc.nodes.length - 1; i >= 0; i--) {
    if (doc.nodes[i].kind === 'sketch') return i;
  }
  return null;
}

export function applyBooleanOperation(
  prevDoc: StudioDoc,
  docWithTool: StudioDoc,
  toolIndex: number,
  operation: unknown,
  targetNode: unknown,
): StudioDoc | CadCommandRefusal {
  if (!operation || operation === 'new') return docWithTool;
  const parentRef = lastSolidBodyRef(prevDoc, targetNode);
  if (!parentRef) {
    return {
      code: 'NO_BODY',
      message: `Operation "${String(operation)}" requires an existing solid target body.`,
    };
  }
  const toolRef: BodyRef = { node: toolIndex, side: 'solid' };
  if (operation === 'union') {
    return withNode(docWithTool, { kind: 'union', left: parentRef, right: toolRef });
  }
  if (operation === 'difference') {
    return withNode(docWithTool, { kind: 'difference', parent: parentRef, tool: toolRef });
  }
  if (operation === 'intersect') {
    const intersectIndex = docWithTool.nodes.length;
    const nextDoc = withNode(docWithTool, { kind: 'intersect', left: parentRef, right: toolRef });
    const evaluated = evaluateDoc(nextDoc, 0, 8, false);
    if (evaluated.ok) {
      const hit = evaluated.bodies.find(body => refOf(body).node === intersectIndex);
      if (!hit || (typeof hit.volume === 'number' && !(hit.volume > 1e-9))) {
        return {
          code: 'VALUE',
          message: 'The new geometry has no 3D overlap with the target body: Intersect would delete the body. Move the profile into overlap or choose another operation.',
        };
      }
    }
    return nextDoc;
  }
  return docWithTool;
}

export function fnv1aHex(bytes: Uint8Array): string {
  // Deterministic non-cryptographic digest fallback (browser/edge-safe, zero node:crypto import).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
