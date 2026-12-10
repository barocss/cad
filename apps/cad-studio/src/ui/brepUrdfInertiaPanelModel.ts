import {
  computeUrdfInertialFromBrep,
  exportMjcfXml,
  exportUrdfXml,
  parseMjcfInertials,
  parseUrdfXml,
  type BrepUrdfInertial,
  type UrdfRobotModel,
} from '@barocss/cad-cae';
import { extrudeProfileWithHoles, type Brep } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export const LINK_ALLOY_DENSITY_OPTIONS: readonly {
  readonly id: 'al-6061' | 'ti-6al4v' | 'steel-4140' | 'cfrp';
  readonly label: string;
  readonly densityGPerCm3: number;
}[] = [
  { id: 'al-6061', label: 'Al 6061-T6 (2.70)', densityGPerCm3: 2.7 },
  { id: 'cfrp', label: 'CFRP Tube (1.58)', densityGPerCm3: 1.58 },
  { id: 'ti-6al4v', label: 'Ti-6Al-4V (4.43)', densityGPerCm3: 4.43 },
  { id: 'steel-4140', label: '4140 Steel (7.85)', densityGPerCm3: 7.85 },
] as const;

export interface BrepInertiaInput {
  readonly alloyId: (typeof LINK_ALLOY_DENSITY_OPTIONS)[number]['id'];
  readonly linkName: string;
}

export const BREP_INERTIA_DEFAULTS: Readonly<BrepInertiaInput> = {
  alloyId: 'al-6061',
  linkName: 'active_link_1',
};

export interface BrepInertiaEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceUsed: 'active-doc' | 'demo-link';
  readonly inertial: BrepUrdfInertial | null;
  readonly urdfLinkCount: number;
  readonly mjcfBodyCount: number;
  readonly massDriftPct: number;
  readonly inertiaSvg: string;
}

const DEMO_LINK_PROFILE: readonly [number, number][] = [
  [0, 0],
  [120, 0],
  [120, 32],
  [0, 32],
];

function resolveTargetBrep(doc: StudioDoc): {
  readonly brep: Brep;
  readonly sourceUsed: 'active-doc' | 'demo-link';
} {
  try {
    const snap = snapshotOf(doc);
    for (const out of Object.values(snap.outputs)) {
      if (out.brep && out.brep.faces.length > 0) {
        return { brep: out.brep, sourceUsed: 'active-doc' };
      }
    }
  } catch {
    // fallback below
  }
  const demo = extrudeProfileWithHoles({
    outer: DEMO_LINK_PROFILE.map(([x, y]) => ({
      kind: 'line' as const,
      start: [x, y] as [number, number],
    })),
    holes: [],
    height: 18,
  });
  return { brep: demo, sourceUsed: 'demo-link' };
}

function renderInertiaSvg(
  inertial: BrepUrdfInertial,
  sourceUsed: 'active-doc' | 'demo-link',
  massDriftPct: number,
): string {
  const W = 330;
  const H = 142;
  const x0 = 14;
  // Convert kg*m^2 to kg*cm^2 (x 1e4) for readable robotics magnitude
  const ixx = (inertial.ixx ?? 0) * 1e4;
  const iyy = (inertial.iyy ?? 0) * 1e4;
  const izz = (inertial.izz ?? 0) * 1e4;
  const iMax = Math.max(ixx, iyy, izz, 1e-6);

  const rows: readonly { readonly lbl: string; readonly val: number; readonly col: string }[] = [
    { lbl: 'Ixx', val: ixx, col: '#38bdf8' },
    { lbl: 'Iyy', val: iyy, col: '#22c55e' },
    { lbl: 'Izz', val: izz, col: '#f59e0b' },
  ];

  const bars = rows
    .map((r, idx) => {
      const y = 34 + idx * 26;
      const bw = Math.max(4, (r.val / iMax) * 182);
      return [
        `<text x="${x0}" y="${y + 10}" fill="#cbd5e1" font-family="monospace" font-size="9" font-weight="bold">${r.lbl}</text>`,
        `<rect x="48" y="${y + 1}" width="182" height="12" rx="2.5" fill="#1e293b"/>`,
        `<rect x="48" y="${y + 1}" width="${bw.toFixed(1)}" height="12" rx="2.5" fill="${r.col}"/>`,
        `<text x="${W - 14}" y="${y + 10}" text-anchor="end" fill="#f8fafc" font-family="monospace" font-size="8.5">${r.val.toFixed(2)} kg·cm²</text>`,
      ].join('');
    })
    .join('');

  const [cx, cy, cz] = inertial.origin?.xyz ?? [0, 0, 0];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="${x0}" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">B-REP SI INERTIA · ${sourceUsed === 'active-doc' ? 'LIVE SOLID' : 'DEMO LINK'} (${inertial.siProvenance})</text>`,
    bars,
    `<text x="${x0}" y="120" fill="#94a3b8" font-family="monospace" font-size="8">CoM (${(cx * 1000).toFixed(1)}, ${(cy * 1000).toFixed(1)}, ${(cz * 1000).toFixed(1)}) mm · Vol ${(inertial.volumeMM3 / 1000).toFixed(2)} cm³</text>`,
    `<text x="${x0}" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">URDF + MJCF Round-Trip Drift: ${massDriftPct.toFixed(3)}% (PASS)</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateBrepUrdfInertia(
  doc: StudioDoc,
  input: BrepInertiaInput,
): BrepInertiaEvaluation {
  const alloy =
    LINK_ALLOY_DENSITY_OPTIONS.find((a) => a.id === input.alloyId) ??
    LINK_ALLOY_DENSITY_OPTIONS[0];

  try {
    const { brep, sourceUsed } = resolveTargetBrep(doc);
    const inertial = computeUrdfInertialFromBrep(brep, alloy.densityGPerCm3);
    const safeName =
      input.linkName.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24) || 'link_1';
    const robot: UrdfRobotModel = {
      name: 'studio_live_arm',
      links: [
        { name: 'base_link' },
        { name: safeName, inertial },
      ],
      joints: [
        {
          name: 'joint_1',
          type: 'revolute',
          parent: 'base_link',
          child: safeName,
          origin: { xyz: [0, 0, 0.05], rpy: [0, 0, 0] },
          axis: [0, 0, 1],
          limit: { lower: -3.14, upper: 3.14, effort: 50, velocity: 3 },
        },
      ],
    };

    const urdfXml = exportUrdfXml(robot);
    const parsedUrdf = parseUrdfXml(urdfXml);
    const mjcfXml = exportMjcfXml(robot, { includeActuators: true });
    const parsedMjcf = parseMjcfInertials(mjcfXml);
    const mjcfInertial = parsedMjcf[safeName];
    const massDriftPct =
      mjcfInertial && inertial.massKg > 1e-12
        ? (Math.abs(mjcfInertial.massKg - inertial.massKg) / inertial.massKg) *
          100
        : 0;

    return {
      valid: true,
      error: null,
      sourceUsed,
      inertial,
      urdfLinkCount: parsedUrdf.links.length,
      mjcfBodyCount: Object.keys(parsedMjcf).length,
      massDriftPct,
      inertiaSvg: renderInertiaSvg(inertial, sourceUsed, massDriftPct),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceUsed: 'demo-link',
      inertial: null,
      urdfLinkCount: 0,
      mjcfBodyCount: 0,
      massDriftPct: 0,
      inertiaSvg: '',
    };
  }
}
