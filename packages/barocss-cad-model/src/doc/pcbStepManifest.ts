/** Population expectations explicitly paired with an installed PCB revision. */
export interface PcbFitBinding {
  readonly revision: string;
  readonly boardProduct: string;
  readonly targetInstanceId?: string;
  readonly previousManifestId?: string;
  readonly manifest: PcbStepManifest | null;
}

export interface PcbStepBoundsMM {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface PcbStepMountingHoleExpectation {
  readonly id: string;
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
  readonly toleranceMM?: number;
}

export interface PcbStepComponentExpectation {
  readonly refdes: string;
  readonly role?: string;
  readonly productId?: string;
  readonly modelProvenance?: string;
  readonly side: 'top' | 'bottom';
  readonly populated: boolean;
  readonly dnp: boolean;
  readonly positionBoardMM: readonly [number, number, number];
  readonly yawDeg: number;
  readonly expectedSizeMM?: readonly [number, number, number];
  readonly expectedWorldBoundsMM?: PcbStepBoundsMM;
  readonly expectedVolumeMM3?: number;
  readonly toleranceMM?: number;
}

export interface PcbStepExportSettings {
  readonly variant: string;
  readonly origin: string;
  readonly units: 'mm';
  readonly dnpFilter: 'exclude-dnp' | 'include-dnp';
  readonly substModels: string;
  readonly includeBoardBody: boolean;
  readonly includeComponents: boolean;
}

export interface PcbStepManifest {
  readonly version: 1;
  readonly specimen: {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    /** Board revisions that use these population expectations. */
    readonly populationRevisions?: readonly string[];
    readonly kicadVersion?: string;
    readonly exportSettings: PcbStepExportSettings;
    readonly provenance?: {
      readonly sourceLicense: string;
      readonly syntheticModelsProvenance: readonly string[];
      readonly inputSpecSha256?: string;
    };
  };
  readonly board: {
    readonly id?: string;
    readonly name: string;
    readonly productId?: string;
    readonly thicknessMM: number;
    readonly boundsMM: PcbStepBoundsMM;
    readonly expectedVolumeMM3?: number;
    readonly toleranceMM?: number;
    readonly mountingHoles: readonly PcbStepMountingHoleExpectation[];
  };
  readonly components: readonly PcbStepComponentExpectation[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function readVec2(v: unknown, label: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1])) {
    throw new Error(`PCB STEP manifest: ${label} must be a finite [x, y] pair`);
  }
  return [v[0], v[1]];
}

function readVec3(v: unknown, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !isFiniteNum(v[0]) || !isFiniteNum(v[1]) || !isFiniteNum(v[2])) {
    throw new Error(`PCB STEP manifest: ${label} must be a finite [x, y, z] triple`);
  }
  return [v[0], v[1], v[2]];
}

function readBounds(v: unknown, label: string): PcbStepBoundsMM {
  if (!isRecord(v)) throw new Error(`PCB STEP manifest: ${label} must be an object with min/max`);
  const min = readVec3(v.min, `${label}.min`);
  const max = readVec3(v.max, `${label}.max`);
  for (let i = 0; i < 3; i++) {
    if (min[i] > max[i]) throw new Error(`PCB STEP manifest: ${label}.min[${i}] exceeds max[${i}]`);
  }
  return { min, max };
}

/** Parse and validate a version-1 PCB STEP reference manifest JSON string or object. */
export function parsePcbStepManifest(input: string | unknown): PcbStepManifest {
  const raw: unknown = typeof input === 'string'
    ? (() => {
        try { return JSON.parse(input); }
        catch (err) { throw new Error(`PCB STEP manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`); }
      })()
    : input;
  if (!isRecord(raw) || raw.version !== 1) {
    throw new Error('PCB STEP manifest: expected { version: 1, ... }');
  }
  if (!isRecord(raw.specimen) || typeof raw.specimen.id !== 'string' || !raw.specimen.id.trim()
    || typeof raw.specimen.name !== 'string' || !raw.specimen.name.trim()) {
    throw new Error('PCB STEP manifest: specimen.id and specimen.name are required');
  }
  const revisions = raw.specimen.populationRevisions;
  if (revisions !== undefined && (!Array.isArray(revisions) || !revisions.length
    || !revisions.every((rev: unknown) => typeof rev === 'string' && rev.trim().length > 0))) {
    throw new Error('PCB STEP manifest: specimen.populationRevisions must list nonempty revision labels');
  }
  const exp = raw.specimen.exportSettings;
  if (!isRecord(exp) || exp.units !== 'mm' || typeof exp.variant !== 'string' || typeof exp.origin !== 'string'
    || (exp.dnpFilter !== 'exclude-dnp' && exp.dnpFilter !== 'include-dnp')
    || typeof exp.substModels !== 'string') {
    throw new Error('PCB STEP manifest: specimen.exportSettings must declare variant, origin, units="mm", dnpFilter, and substModels');
  }
  if (!isRecord(raw.board) || typeof raw.board.name !== 'string' || !raw.board.name.trim()
    || !isFiniteNum(raw.board.thicknessMM) || raw.board.thicknessMM <= 0) {
    throw new Error('PCB STEP manifest: board.name and positive board.thicknessMM are required');
  }
  const boardBounds = readBounds(raw.board.boundsMM, 'board.boundsMM');
  if (!Array.isArray(raw.board.mountingHoles)) {
    throw new Error('PCB STEP manifest: board.mountingHoles must be an array');
  }
  const mountingHoles: PcbStepMountingHoleExpectation[] = raw.board.mountingHoles.map((h, i) => {
    if (!isRecord(h) || typeof h.id !== 'string' || !h.id.trim() || !isFiniteNum(h.diameterMM) || h.diameterMM <= 0) {
      throw new Error(`PCB STEP manifest: board.mountingHoles[${i}] requires id and positive diameterMM`);
    }
    return {
      id: h.id.trim(),
      centerMM: readVec2(h.centerMM, `board.mountingHoles[${i}].centerMM`),
      diameterMM: h.diameterMM,
      ...(isFiniteNum(h.toleranceMM) && h.toleranceMM > 0 ? { toleranceMM: h.toleranceMM } : {}),
    };
  });
  if (!Array.isArray(raw.components)) {
    throw new Error('PCB STEP manifest: components must be an array');
  }
  const components: PcbStepComponentExpectation[] = raw.components.map((c, i) => {
    if (!isRecord(c) || typeof c.refdes !== 'string' || !c.refdes.trim()) {
      throw new Error(`PCB STEP manifest: components[${i}].refdes is required`);
    }
    if (c.side !== 'top' && c.side !== 'bottom') {
      throw new Error(`PCB STEP manifest: components[${i}].side must be "top" or "bottom"`);
    }
    if (typeof c.populated !== 'boolean' || typeof c.dnp !== 'boolean') {
      throw new Error(`PCB STEP manifest: components[${i}] requires boolean populated and dnp flags`);
    }
    if (c.populated && c.dnp) {
      throw new Error(`PCB STEP manifest: component ${c.refdes} cannot be both populated and DNP`);
    }
    if (!isFiniteNum(c.yawDeg)) {
      throw new Error(`PCB STEP manifest: components[${i}].yawDeg must be a finite number`);
    }
    return {
      refdes: c.refdes.trim(),
      ...(typeof c.role === 'string' && c.role.trim() ? { role: c.role.trim() } : {}),
      ...(typeof c.productId === 'string' && c.productId.trim() ? { productId: c.productId.trim() } : {}),
      ...(typeof c.modelProvenance === 'string' && c.modelProvenance.trim() ? { modelProvenance: c.modelProvenance.trim() } : {}),
      side: c.side,
      populated: c.populated,
      dnp: c.dnp,
      positionBoardMM: readVec3(c.positionBoardMM, `components[${i}].positionBoardMM`),
      yawDeg: c.yawDeg,
      ...(c.expectedSizeMM !== undefined ? { expectedSizeMM: readVec3(c.expectedSizeMM, `components[${i}].expectedSizeMM`) } : {}),
      ...(c.expectedWorldBoundsMM !== undefined ? { expectedWorldBoundsMM: readBounds(c.expectedWorldBoundsMM, `components[${i}].expectedWorldBoundsMM`) } : {}),
      ...(isFiniteNum(c.expectedVolumeMM3) && c.expectedVolumeMM3 > 0 ? { expectedVolumeMM3: c.expectedVolumeMM3 } : {}),
      ...(isFiniteNum(c.toleranceMM) && c.toleranceMM > 0 ? { toleranceMM: c.toleranceMM } : {}),
    };
  });
  const specimen: PcbStepManifest['specimen'] = {
    id: raw.specimen.id.trim(),
    ...(revisions ? { populationRevisions: revisions.map((rev: string) => rev.trim()) } : {}),
    name: raw.specimen.name.trim(),
    ...(typeof raw.specimen.description === 'string' && raw.specimen.description.trim()
      ? { description: raw.specimen.description.trim() }
      : {}),
    ...(typeof raw.specimen.kicadVersion === 'string' && raw.specimen.kicadVersion.trim()
      ? { kicadVersion: raw.specimen.kicadVersion.trim() }
      : {}),
    exportSettings: {
      variant: exp.variant,
      origin: exp.origin,
      units: 'mm',
      dnpFilter: exp.dnpFilter,
      substModels: exp.substModels,
      includeBoardBody: typeof exp.includeBoardBody === 'boolean' ? exp.includeBoardBody : true,
      includeComponents: typeof exp.includeComponents === 'boolean' ? exp.includeComponents : true,
    },
    ...(isRecord(raw.specimen.provenance) && typeof raw.specimen.provenance.sourceLicense === 'string'
      ? {
          provenance: {
            sourceLicense: raw.specimen.provenance.sourceLicense,
            syntheticModelsProvenance: Array.isArray(raw.specimen.provenance.syntheticModelsProvenance)
              ? raw.specimen.provenance.syntheticModelsProvenance.filter((s): s is string => typeof s === 'string')
              : [],
            ...(typeof raw.specimen.provenance.inputSpecSha256 === 'string'
              ? { inputSpecSha256: raw.specimen.provenance.inputSpecSha256 }
              : {}),
          },
        }
      : {}),
  };
  const board: PcbStepManifest['board'] = {
    ...(typeof raw.board.id === 'string' && raw.board.id.trim() ? { id: raw.board.id.trim() } : {}),
    name: raw.board.name.trim(),
    ...(typeof raw.board.productId === 'string' && raw.board.productId.trim() ? { productId: raw.board.productId.trim() } : {}),
    thicknessMM: raw.board.thicknessMM,
    boundsMM: boardBounds,
    ...(isFiniteNum(raw.board.expectedVolumeMM3) && raw.board.expectedVolumeMM3 > 0
      ? { expectedVolumeMM3: raw.board.expectedVolumeMM3 }
      : {}),
    ...(isFiniteNum(raw.board.toleranceMM) && raw.board.toleranceMM > 0 ? { toleranceMM: raw.board.toleranceMM } : {}),
    mountingHoles,
  };
  return {
    version: 1,
    specimen,
    board,
    components,
  };
}

export function pcbPopulationManifestProblem(
  manifest: PcbStepManifest, revision: string, boardProduct: string, previousManifestId?: string,
): string | null {
  const revisions = manifest.specimen.populationRevisions;
  if (revisions ? !revisions.includes(revision) : manifest.specimen.id === previousManifestId) {
    return `Manifest "${manifest.specimen.id}" must list Rev ${revision} in specimen.populationRevisions.`;
  }
  if ((manifest.board.productId ?? manifest.board.name) !== boardProduct) {
    return `Manifest "${manifest.specimen.id}" does not identify board "${boardProduct}".`;
  }
  return null;
}

export function parsePcbFitBinding(value: unknown): PcbFitBinding {
  if (!isRecord(value) || typeof value.revision !== 'string' || !value.revision.trim()
    || typeof value.boardProduct !== 'string' || !value.boardProduct.trim()
    || (value.previousManifestId !== undefined && typeof value.previousManifestId !== 'string')
    || (value.targetInstanceId !== undefined && typeof value.targetInstanceId !== 'string')) {
    throw new Error('Invalid PCB fit binding: expected revision and board product.');
  }
  const manifest = value.manifest === null ? null : parsePcbStepManifest(value.manifest);
  if (manifest) {
    const error = pcbPopulationManifestProblem(manifest, value.revision, value.boardProduct, value.previousManifestId);
    if (error) throw new Error(error);
  }
  return {
    revision: value.revision,
    boardProduct: value.boardProduct,
    ...(value.previousManifestId ? { previousManifestId: value.previousManifestId } : {}),
    ...(value.targetInstanceId ? { targetInstanceId: value.targetInstanceId } : {}),
    manifest,
  };
}
