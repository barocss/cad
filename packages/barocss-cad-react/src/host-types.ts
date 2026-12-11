/**
 * Structural host engine & document contracts for `@barocss/cad-react/engine` and `/viewer`.
 *
 * Intentionally self-contained (zero import dependency on `@barocss/cad-model` or `@barocss/cad-worker`)
 * so `@barocss/cad-react` builds, type-checks, and publishes cleanly inside the standalone MIT SDK
 * repository while remaining 100% structurally compatible with Studio's `StudioDoc` & `EngineClient`.
 */

export interface HostStudioDoc {
  format: 'barocss-cad-model';
  schema: number;
  units: 'mm';
  nextId: number;
  parameters: Record<string, unknown>;
  nodes: Record<string, unknown>[];
  outputs: Record<string, unknown>;
  [key: string]: unknown;
}

export interface HostFriendlyError {
  readonly title?: string;
  readonly hint?: string;
  readonly detail?: string;
  readonly message?: string;
  readonly [key: string]: unknown;
}

export interface HostBodyMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly bounds: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
}

export interface HostMassFields {
  readonly volume?: number | null;
  readonly centroid?: readonly [number, number, number] | null;
  readonly [key: string]: unknown;
}

export interface HostNativeMassEnvelope {
  readonly kind: string;
  readonly revision: number;
  readonly slot: string;
  readonly massRef: number;
  readonly bodyKey: string | null;
  readonly [key: string]: unknown;
}

export interface HostBodyResult {
  readonly key: string;
  readonly mesh: HostBodyMesh;
  readonly volume: number | null;
  readonly centroid: readonly [number, number, number] | null;
  readonly massRef?: number;
  readonly pieces?: number;
  readonly [key: string]: unknown;
}

export type HostEvalResult =
  | {
      readonly ok: true;
      readonly revision: number;
      readonly bodies: HostBodyResult[];
      readonly [key: string]: unknown;
    }
  | {
      readonly ok: false;
      readonly revision?: number;
      readonly error: HostFriendlyError | Error | unknown;
      readonly [key: string]: unknown;
    };

export type HostDocumentReadResult =
  | { readonly doc: HostStudioDoc; readonly notes?: readonly string[] }
  | { readonly error: string };

export type HostDocumentReader = (jsonText: string) => HostDocumentReadResult;

/**
 * Default standalone validator for `CompositionCompiler`-emitted `barocss-cad-model` v3 documents.
 */
export function validateCompiledHostDoc(jsonText: string): HostDocumentReadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Studio document must be a JSON object' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== 'barocss-cad-model') {
    return { error: `Unsupported document format: ${String(obj.format)}` };
  }
  if (obj.schema !== 3) {
    return { error: `Unsupported document schema: ${String(obj.schema)}` };
  }
  if (obj.units !== 'mm') {
    return { error: `Unsupported document units: ${String(obj.units)}` };
  }
  if (!Array.isArray(obj.nodes)) {
    return { error: 'Studio document nodes must be an array' };
  }
  if (!obj.outputs || typeof obj.outputs !== 'object' || Array.isArray(obj.outputs)) {
    return { error: 'Studio document outputs must be an object' };
  }
  if (!obj.parameters || typeof obj.parameters !== 'object' || Array.isArray(obj.parameters)) {
    return { error: 'Studio document parameters must be an object' };
  }
  if (typeof obj.nextId !== 'number' || !Number.isInteger(obj.nextId) || obj.nextId < 0) {
    return { error: 'Studio document nextId must be a non-negative integer' };
  }
  return { doc: obj as HostStudioDoc, notes: [] };
}
