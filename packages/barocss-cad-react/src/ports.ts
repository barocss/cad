/** Inject the existing engine client. This contract owns no Worker or wire decoder. */
import type {
  HostBodyResult,
  HostDocumentReader,
  HostEvalResult,
  HostFriendlyError,
  HostMassFields,
  HostNativeMassEnvelope,
  HostStudioDoc,
} from './host-types.js';

export interface MassPatch {
  ref: number;
  fields: HostMassFields;
  nativeMass: HostNativeMassEnvelope;
}

export interface EnginePort {
  evaluate(doc: HostStudioDoc, revision: number): Promise<HostEvalResult | null>;
  restart(): boolean;
  dispose(): void;
  onFailure(listener: (error: HostFriendlyError) => void): () => void;
  onMasses(listener: (patches: MassPatch[]) => void): () => void;
}

export interface MassPolicy {
  /** Inject existing provenance-aware withMasses. Never merge by coincident ref alone. */
  merge(bodies: HostBodyResult[], patches: MassPatch[]): HostBodyResult[];
}

export interface Owner {
  readonly hostEpoch: number;
  readonly declaration: number;
  readonly evaluationRevision: number;
  readonly fingerprint: string;
}

export interface ExistingViewerSink {
  show(bodies: readonly HostBodyResult[], owner: Owner, stillCurrent: () => boolean): Promise<void>;
  snapshot(): unknown;
  dispose(): void;
}

export interface ModelHostOptions {
  /** Host-supplied engine port (e.g. from `@barocss/cad-worker` or a custom worker bridge). */
  engine: EnginePort;
  ownership: 'owned' | 'borrowed';
  massPolicy: MassPolicy;
  sink: ExistingViewerSink;
  ownsSink: boolean;
  /** Optional custom Studio document validator/migrator; defaults to `validateCompiledHostDoc`. */
  readDocument?: HostDocumentReader;
}
