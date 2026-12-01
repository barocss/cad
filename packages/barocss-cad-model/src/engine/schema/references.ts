// The document's references schema (R4 D4: the types engine/doc.ts stores, out of chat/references.ts unchanged).
import type { StudioDoc } from '../../doc/types';
import { type EvalResult } from '../evaluate';
export type { Datum, Keepout, KeepoutShape, Placement, Reference, ReferenceSet, ReferenceSource } from '../../doc/domainTypes';

export type Evaluate = (doc: StudioDoc) => Promise<EvalResult | null>;
export type ReferenceCode = 'REFERENCE_LOCKED' | 'BAD_REFERENCE' | 'NO_REFERENCE' | 'DATUM_FIT' | 'BAD_KEEPOUT' | 'NOT_READ';
/** The codes the references refuse with. */
export const REFERENCE_CODES: readonly ReferenceCode[] = ['REFERENCE_LOCKED', 'BAD_REFERENCE', 'NO_REFERENCE', 'DATUM_FIT', 'BAD_KEEPOUT', 'NOT_READ'];
export type Verdict = 'clear' | 'violated' | 'undecided';
export interface KeepoutResult { keepout: string; body: string; verdict: Verdict; overlap: number; clearance: number | null; requiredMM: number; chordMM: number; why: string }
