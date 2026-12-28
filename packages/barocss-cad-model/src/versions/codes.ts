// CG6 (DA-1): the version model's refusals — one union, part of engine/refusal.ts's CadModelCode — and the "[CODE] …"
// builder over it (the refusal table reads calls named `refusal`).
import { BarocssError } from '@barocss/cad/api';
import type { VersionCode } from '../doc/versionCodes';

export type { VersionCode };

/** A refusal to throw: "[CODE] message". */
export const refusal = (code: VersionCode, message: string, details?: Record<string, unknown>): BarocssError => new BarocssError(code, `[${code}] ${message}`, undefined, details);

/** A validator's finding (engine/refusal.ts's Problem, over these codes). */
export interface VersionProblem { code: VersionCode; message: string; where?: string }
export const problem = (code: VersionCode, message: string, where?: string): VersionProblem => ({ code, message: `[${code}] ${message}`, ...(where !== undefined ? { where } : {}) });
