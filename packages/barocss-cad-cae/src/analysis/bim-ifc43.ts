// #1578: BIM / IFC 4.3 Interop — Floating-Origin Precision, Storey Clipping & MEP Clash Detection

import type { Vec3 } from '@barocss/cad';

export type BimVec3 = Vec3;

export interface Ifc43Element {
  readonly globalId: string;
  readonly ifcClass: 'IfcWall' | 'IfcSlab' | 'IfcBeam' | 'IfcColumn' | 'IfcPipeSegment' | 'IfcDuctSegment';
  readonly discipline: 'architectural' | 'structural' | 'mep';
  readonly storeyName: string;
  readonly worldMinMM: BimVec3;
  readonly worldMaxMM: BimVec3;
}

export interface FloatingOriginFrame {
  readonly originWorldMM: BimVec3;
  readonly localElements: readonly (Ifc43Element & { readonly localMinMM: BimVec3; readonly localMaxMM: BimVec3 })[];
  readonly maxFloat32UlpsErrorMM: number;
}

export interface BimClashReport {
  readonly clashCount: number;
  readonly clashes: readonly {
    readonly elementA: string;
    readonly elementB: string;
    readonly disciplinePair: string;
    readonly penetrationMM: number;
  }[];
}

/**
 * Rebases large-coordinate georeferenced BIM elements (e.g. 500 km UTM coordinates)
 * into a local floating-origin frame so WebGPU Float32 rendering retains sub-millimeter precision.
 */
export function rebaseToFloatingOrigin(elements: readonly Ifc43Element[]): FloatingOriginFrame {
  if (!elements.length) {
    return { originWorldMM: [0, 0, 0], localElements: [], maxFloat32UlpsErrorMM: 0 };
  }
  let ox = 0, oy = 0, oz = 0;
  for (const e of elements) {
    ox += 0.5 * (e.worldMinMM[0] + e.worldMaxMM[0]);
    oy += 0.5 * (e.worldMinMM[1] + e.worldMaxMM[1]);
    oz += 0.5 * (e.worldMinMM[2] + e.worldMaxMM[2]);
  }
  const inv = 1 / elements.length;
  const originWorldMM: BimVec3 = [ox * inv, oy * inv, oz * inv];

  let maxErr = 0;
  const localElements = elements.map(e => {
    const localMinMM: BimVec3 = [
      e.worldMinMM[0] - originWorldMM[0],
      e.worldMinMM[1] - originWorldMM[1],
      e.worldMinMM[2] - originWorldMM[2],
    ];
    const localMaxMM: BimVec3 = [
      e.worldMaxMM[0] - originWorldMM[0],
      e.worldMaxMM[1] - originWorldMM[1],
      e.worldMaxMM[2] - originWorldMM[2],
    ];
    for (const v of [...localMinMM, ...localMaxMM]) {
      const f32 = Math.fround(v);
      const err = Math.abs(v - f32);
      if (err > maxErr) maxErr = err;
    }
    return { ...e, localMinMM, localMaxMM };
  });

  return { originWorldMM, localElements, maxFloat32UlpsErrorMM: maxErr };
}

/**
 * Filters IFC 4.3 elements by storey elevation slice `[zMinMM, zMaxMM]` (storey clipping).
 */
export function clipElementsByStoreyElevation(
  elements: readonly Ifc43Element[],
  zMinMM: number,
  zMaxMM: number,
): readonly Ifc43Element[] {
  if (!Number.isFinite(zMinMM) || !Number.isFinite(zMaxMM) || zMinMM > zMaxMM) {
    throw new RangeError(`Storey elevation slice requires finite zMinMM <= zMaxMM (got [${zMinMM}, ${zMaxMM}]).`);
  }
  return elements.filter(e => e.worldMaxMM[2] >= zMinMM && e.worldMinMM[2] <= zMaxMM);
}

export interface BimClashOptions {
  /** When true, only report clashes between different disciplines (default: false — includes intra-discipline hard clashes). */
  readonly crossDisciplineOnly?: boolean;
}

/**
 * Detects hard clashes between BIM/MEP elements (both cross-discipline and intra-discipline by default).
 */
export function detectBimMepClashes(
  elements: readonly Ifc43Element[],
  minPenetrationMM = 1.0,
  options: BimClashOptions = {},
): BimClashReport {
  if (!Number.isFinite(minPenetrationMM) || minPenetrationMM < 0) {
    throw new RangeError(`minPenetrationMM must be a finite number >= 0 (got ${minPenetrationMM}).`);
  }
  for (const e of elements) {
    for (let k = 0; k < 3; k++) {
      const lo = e.worldMinMM[k], hi = e.worldMaxMM[k];
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
        throw new RangeError(`Element "${e.globalId}" has invalid world bounds along axis ${k} ([${lo}, ${hi}]).`);
      }
    }
  }
  const crossOnly = options.crossDisciplineOnly === true;
  const clashes: { elementA: string; elementB: string; disciplinePair: string; penetrationMM: number }[] = [];
  for (let i = 0; i < elements.length; i++) {
    for (let j = i + 1; j < elements.length; j++) {
      const a = elements[i], b = elements[j];
      if (crossOnly && a.discipline === b.discipline) continue;
      const ox = Math.min(a.worldMaxMM[0], b.worldMaxMM[0]) - Math.max(a.worldMinMM[0], b.worldMinMM[0]);
      const oy = Math.min(a.worldMaxMM[1], b.worldMaxMM[1]) - Math.max(a.worldMinMM[1], b.worldMinMM[1]);
      const oz = Math.min(a.worldMaxMM[2], b.worldMaxMM[2]) - Math.max(a.worldMinMM[2], b.worldMinMM[2]);
      const pen = Math.min(ox, oy, oz);
      if (pen >= minPenetrationMM) {
        clashes.push({
          elementA: a.globalId,
          elementB: b.globalId,
          disciplinePair: `${a.discipline}:${b.discipline}`,
          penetrationMM: Math.round(pen * 1e3) / 1e3,
        });
      }
    }
  }
  return { clashCount: clashes.length, clashes };
}

function escapeStepP21String(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === "'") {
      out += "''";
    } else if (ch === '\\') {
      out += '\\\\';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else {
      out += `\\X2\\${code.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
    }
  }
  return out;
}

function fmtStepNum(value: number): string {
  const s = Number.isInteger(value) ? `${value}.` : String(+value.toFixed(6));
  return s.includes('.') || s.includes('e') || s.includes('E') ? s : `${s}.`;
}

/**
 * Emits a valid ISO 16739-1 IFC4X3_ADD2 STEP-P21 snippet with escaped string literals,
 * 9-attribute element entities, IfcLocalPlacement + IfcExtrudedAreaSolid geometry grounded
 * in worldMinMM/worldMaxMM, and IfcBuildingStorey / IfcRelContainedInSpatialStructure grouping.
 */
export function exportIfc43Snippet(projectName: string, elements: readonly Ifc43Element[]): string {
  for (const e of elements) {
    for (let k = 0; k < 3; k++) {
      const lo = e.worldMinMM[k], hi = e.worldMaxMM[k];
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
        throw new RangeError(`Element "${e.globalId}" has invalid world bounds along axis ${k} ([${lo}, ${hi}]).`);
      }
    }
  }
  const fileName = /\.ifc$/i.test(projectName) ? projectName : `${projectName}.ifc`;
  const lines = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');`,
    `FILE_NAME('${escapeStepP21String(fileName)}','',('barocss/cad'),('barocss'),'','barocss-cad','');`,
    `FILE_SCHEMA(('IFC4X3_ADD2'));`,
    'ENDSEC;',
    'DATA;',
    '#10=IFCDIRECTION((0.,0.,1.));',
    '#11=IFCDIRECTION((1.,0.,0.));',
    '#12=IFCCARTESIANPOINT((0.,0.,0.));',
    '#13=IFCAXIS2PLACEMENT3D(#12,#10,#11);',
    "#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#13,$);",
  ];

  let nextId = 100;
  const storeyMap = new Map<string, { elemIds: number[]; minZ: number }>();

  for (const e of elements) {
    const dx = Math.max(0, e.worldMaxMM[0] - e.worldMinMM[0]);
    const dy = Math.max(0, e.worldMaxMM[1] - e.worldMinMM[1]);
    const dz = Math.max(0, e.worldMaxMM[2] - e.worldMinMM[2]);
    const cx = 0.5 * (e.worldMinMM[0] + e.worldMaxMM[0]);
    const cy = 0.5 * (e.worldMinMM[1] + e.worldMaxMM[1]);
    const cz = e.worldMinMM[2];

    const ptId = nextId++;
    const axId = nextId++;
    const plcId = nextId++;
    const profId = nextId++;
    const solidId = nextId++;
    const srepId = nextId++;
    const pdsId = nextId++;
    const elemId = nextId++;

    const gid = escapeStepP21String(e.globalId);
    lines.push(`#${ptId}=IFCCARTESIANPOINT((${fmtStepNum(cx)},${fmtStepNum(cy)},${fmtStepNum(cz)}));`);
    lines.push(`#${axId}=IFCAXIS2PLACEMENT3D(#${ptId},#10,#11);`);
    lines.push(`#${plcId}=IFCLOCALPLACEMENT($,#${axId});`);
    lines.push(`#${profId}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${fmtStepNum(dx)},${fmtStepNum(dy)});`);
    lines.push(`#${solidId}=IFCEXTRUDEDAREASOLID(#${profId},#13,#10,${fmtStepNum(dz)});`);
    lines.push(`#${srepId}=IFCSHAPEREPRESENTATION(#14,'Body','SweptSolid',(#${solidId}));`);
    lines.push(`#${pdsId}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${srepId}));`);
    // ISO 16739-1 IFC4X3_ADD2 9-attribute arity:
    // (GlobalId, OwnerHistory, Name, Description, ObjectType, ObjectPlacement, Representation, Tag, PredefinedType)
    lines.push(`#${elemId}=${e.ifcClass.toUpperCase()}('${gid}',$,'${gid}',$,$,#${plcId},#${pdsId},$,.NOTDEFINED.);`);

    const entry = storeyMap.get(e.storeyName);
    if (entry) {
      entry.elemIds.push(elemId);
      if (cz < entry.minZ) entry.minZ = cz;
    } else {
      storeyMap.set(e.storeyName, { elemIds: [elemId], minZ: cz });
    }
  }

  let storeyIdx = 1;
  for (const [storeyName, info] of storeyMap.entries()) {
    const storeyId = nextId++;
    const relId = nextId++;
    const sName = escapeStepP21String(storeyName);
    lines.push(
      `#${storeyId}=IFCBUILDINGSTOREY('STOREY_${storeyIdx}',$,'${sName}',$,$,$,$,$,.ELEMENT.,${fmtStepNum(info.minZ)});`,
    );
    lines.push(
      `#${relId}=IFCRELCONTAINEDINSPATIALSTRUCTURE('REL_STOREY_${storeyIdx}',$,$,$,(${info.elemIds.map(id => `#${id}`).join(',')}),#${storeyId});`,
    );
    storeyIdx++;
  }

  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return lines.join('\n');
}
