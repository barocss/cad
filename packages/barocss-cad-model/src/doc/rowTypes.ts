// Pure document-level domain row & table schema types (fits, rings, fasteners, casting rules, mounts, row sources).
import type { FitTable } from '@barocss/cad';
import type { CastFamily, MachiningClass, WebSource } from './materials';
export type CastingProcess = 'die-casting' | 'sand-casting';

export const ROW_KINDS = [
  'fits', 'bearings', 'orings', 'rings', 'drives', 'sections', 'stock', 'frame-stock',
  'bend', 'connectors', 'fasteners', 'fastener-sizes', 'casting-rules', 'mounts',
] as const;
export type RowKind = typeof ROW_KINDS[number];

export interface RowFileSource {
  filename: string;
  suppliedBy: 'person';
  turn: number;
  sha256: string;
}

export interface RowSupply {
  kind: RowKind;
  id: string;
  row?: number;
  file: RowFileSource;
  fingerprint: string;
}

export interface StudioFits {
  version: 1;
  tables?: FitTable[];
  faces?: { face: string; class: string }[];
  pairs?: { hole: string; shaft: string }[];
}

export interface StudioRingRow {
  id: string;
  designation?: string;
  shaftDiameter: number;
  grooveDiameter: number;
  grooveWidth: number;
  source?: string;
  estimate?: true;
}

export type FastenerRowKind = 'hex-bolt' | 'socket-screw' | 'csk-screw' | 'hex-nut' | 'washer';

export interface StudioFastenerRow {
  id: string;
  kind: FastenerRowKind;
  size: string;
  length?: number;
  designation?: string;
  partNumber?: string;
  supplier?: string;
  source?: string;
  estimate?: true;
}

export const SIZE_FIELDS = ['d', 'pitch', 's', 'k', 'm', 'dk', 'ks', 'socket', 'wd1', 'wd2', 'wh', 'cdk', 'ck', 'csocket', 'tap'] as const;
export const LENGTH_FIELDS = ['lengths', 'capLengths', 'cskLengths'] as const;
type SizeField = typeof SIZE_FIELDS[number] | typeof LENGTH_FIELDS[number] | 'clearance';

export interface StudioFastenerSizeRow extends Record<typeof SIZE_FIELDS[number], number>, Record<typeof LENGTH_FIELDS[number], number[]> {
  id: string;
  clearance: [number, number, number];
  source?: string;
  estimate?: true;
  fieldSources?: Partial<Record<SizeField, string>>;
  unchecked?: SizeField[];
}

export type StudioCastingRuleRow =
  | { id: string; process: CastingProcess; key: string; value: number; unit: string; description: string; source: string; page?: WebSource }
  | { id: string; process: CastingProcess; allowance: 'shrink'; family: CastFamily; label: string; bands: { upToFt: number | null; inPerFt: number }[]; page: WebSource }
  | { id: string; process: CastingProcess; allowance: 'machining'; class: MachiningClass; label: string; bands: { upToIn: number; in: number }[]; page: WebSource };

export type MountType = 'motor' | 'servo' | 'bearing-unit';
export type MountHoles =
  | { pattern: 'square'; spacing: number; diameter: number }
  | { pattern: 'rect'; spacing: [number, number]; diameter: number }
  | { pattern: 'circle'; pcd: number; count: number; diameter: number; start?: number };

export const MOUNT_FIELDS = ['holes', 'pilot', 'pilotDepth', 'shaft', 'shaftOffset', 'shaftHeight', 'body', 'clearance', 'bearing'] as const;
type MountField = typeof MOUNT_FIELDS[number];

export interface StudioMountRow {
  id: string;
  type: MountType;
  designation?: string;
  holes: MountHoles;
  pilot?: number;
  pilotDepth?: number;
  shaft: number;
  shaftOffset?: [number, number];
  shaftHeight: number;
  body?: [number, number];
  clearance: number;
  bearing?: string;
  source?: string;
  estimate?: true;
  fieldSources?: Partial<Record<MountField, string>>;
  unchecked?: MountField[];
}

export interface BeadOwnership {
  version: 1;
  policy: 'equal-length';
}

export interface BeadAccounting {
  complete: boolean;
  bodyCount: number;
  nominalVolume: number;
  ownedVolume: number;
  sharedSeamCount: number;
  refusedJointIds: string[];
}

export interface FastenerSize {
  d: number; pitch: number;
  s: number;
  k: number; m: number; dk: number; ks: number; socket: number; wd1: number; wd2: number; wh: number;
  lengths: number[]; capLengths: number[];
  cdk: number; ck: number; csocket: number; cskLengths: number[];
  clearance: [number, number, number]; tap: number;
  checked4017: boolean;
}
export type FastenerSizes = Readonly<Record<string, FastenerSize>>;
