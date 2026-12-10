import {
  buildFeaMatvecWgsl,
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
  type FeaElementKind,
} from '@barocss/cad-cae';

export const TET4_WORKGROUP_OPTIONS: readonly number[] = [32, 64, 128] as const;

export const TET4_ELEMENT_OPTIONS: readonly {
  readonly id: FeaElementKind;
  readonly label: string;
}[] = [
  { id: 'tet4', label: 'Tet4 (Kuhn 6-Tet)' },
  { id: 'hex8', label: 'Hex8 (Brick)' },
] as const;

export interface Tet4WgslInput {
  readonly elementKind: FeaElementKind;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly workgroupSize: number;
}

export const TET4_WGSL_DEFAULTS: Readonly<Tet4WgslInput> = {
  elementKind: 'tet4',
  nx: 6,
  ny: 3,
  nz: 2,
  workgroupSize: 64,
};

export interface Tet4WgslEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly elementKind: FeaElementKind;
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly dofCount: number;
  readonly elemDof: number;
  readonly dispatches: number;
  readonly wgslSource: string;
  readonly wgslPreviewLines: readonly string[];
  readonly meshSvg: string;
}

const DEFAULT_BOX_BOUNDS: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [0, 0, 0],
  [120, 40, 24],
];

function renderMeshIsoSvg(
  elementKind: FeaElementKind,
  nx: number,
  ny: number,
  nz: number,
  elementCount: number,
  dofCount: number,
  wgSize: number,
): string {
  const W = 330;
  const H = 148;
  const cos30 = 0.866;
  const sin30 = 0.5;
  const proj = (x: number, y: number, z: number): [number, number] => [
    108 + (x - y) * cos30 * 1.35,
    88 + (x + y) * sin30 * 1.15 - z * 1.55,
  ];
  const lx = 110;
  const ly = 36;
  const lz = 24;

  const lines: string[] = [];
  const addLine = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    col: string,
    op = '0.75',
  ) => {
    const [x0, y0] = proj(a[0], a[1], a[2]);
    const [x1, y1] = proj(b[0], b[1], b[2]);
    lines.push(
      `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${col}" stroke-width="0.9" opacity="${op}"/>`,
    );
  };

  // Top face grid (z = lz)
  for (let i = 0; i <= nx; i++) {
    const x = (i / nx) * lx;
    addLine([x, 0, lz], [x, ly, lz], '#38bdf8', '0.85');
    addLine([x, ly, 0], [x, ly, lz], '#60a5fa', '0.65');
  }
  for (let j = 0; j <= ny; j++) {
    const y = (j / ny) * ly;
    addLine([0, y, lz], [lx, y, lz], '#38bdf8', '0.85');
    addLine([lx, y, 0], [lx, y, lz], '#60a5fa', '0.65');
  }
  for (let k = 0; k <= nz; k++) {
    const z = (k / nz) * lz;
    addLine([0, ly, z], [lx, ly, z], '#60a5fa', '0.65');
    addLine([lx, 0, z], [lx, ly, z], '#60a5fa', '0.65');
  }

  // Kuhn diagonal lines for Tet4 visualization
  if (elementKind === 'tet4') {
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const x0 = (i / nx) * lx;
        const x1 = ((i + 1) / nx) * lx;
        const y0 = (j / ny) * ly;
        const y1 = ((j + 1) / ny) * ly;
        addLine([x0, y0, lz], [x1, y1, lz], '#f59e0b', '0.6');
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">WEBGPU ${elementKind.toUpperCase()} FEA MESH · WG=${wgSize}</text>`,
    lines.join(''),
    `<text x="12" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">${elementCount} elems · ${dofCount} DOF · Grid ${nx}×${ny}×${nz}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateTet4WgslKernel(
  input: Tet4WgslInput,
): Tet4WgslEvaluation {
  const nx = Math.max(1, Math.min(12, Math.round(input.nx)));
  const ny = Math.max(1, Math.min(8, Math.round(input.ny)));
  const nz = Math.max(1, Math.min(6, Math.round(input.nz)));
  const wg = Math.max(16, Math.min(256, Math.round(input.workgroupSize)));

  try {
    const box =
      input.elementKind === 'tet4'
        ? generateTetBoxFeaMesh(DEFAULT_BOX_BOUNDS, [nx, ny, nz])
        : generateHexBoxFeaMesh(DEFAULT_BOX_BOUNDS, [nx, ny, nz]);
    const rawWgsl = buildFeaMatvecWgsl(input.elementKind, wg);
    const wgslSource = rawWgsl.replace(/#\d+\s*/g, '');
    const nodeCount = box.mesh.nodeCount;
    const elementCount = box.mesh.elementCount;
    const dofCount = nodeCount * 3;
    const elemDof = input.elementKind === 'hex8' ? 24 : 12;
    const dispatches = Math.ceil(elementCount / wg);
    const wgslPreviewLines = wgslSource
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .slice(0, 6);

    return {
      valid: true,
      error: null,
      elementKind: input.elementKind,
      nodeCount,
      elementCount,
      dofCount,
      elemDof,
      dispatches,
      wgslSource,
      wgslPreviewLines,
      meshSvg: renderMeshIsoSvg(
        input.elementKind,
        nx,
        ny,
        nz,
        elementCount,
        dofCount,
        wg,
      ),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      elementKind: input.elementKind,
      nodeCount: 0,
      elementCount: 0,
      dofCount: 0,
      elemDof: 0,
      dispatches: 0,
      wgslSource: '',
      wgslPreviewLines: [],
      meshSvg: '',
    };
  }
}
