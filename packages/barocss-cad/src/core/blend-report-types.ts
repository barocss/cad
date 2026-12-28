// Pure core type definitions shared across B-rep, blend, and API layers (zero upward dependencies).
import type { Point } from '../types.js';

/** Private carrier proof supplied only by the complete convex quarter-Sweep rim reader. */
export interface QuarterSweepContactProof {
  readonly radius: number;
  readonly roundoff: number;
  readonly center: Point;
  readonly axis: Point;
  readonly majorRadius: number;
  readonly capId: string;
  readonly wallIds: readonly string[];
  readonly capNormal: Point;
  readonly capPoint: Point;
  readonly capCenter: Point;
}

/** A setback vertex corner patch report: valence, convexity, pole grid, max boundary gap, and G1 deviation vs declared angular bound. */
export interface FilletCornerReport {
  readonly vertex: string;
  readonly valence: number;
  readonly convexity: 'convex' | 'concave';
  readonly radii: readonly number[];
  readonly poleGrid: readonly [number, number];
  readonly maxEdgeGapMM: number;
  readonly maxNormalDevDeg: number;
  readonly angularBoundDeg: number;
}

/** A fillet's report: its stations and patches, how far its lofted contacts lie off their faces, the arc off the ball. */
export interface FilletReport {
  readonly edges: readonly string[];
  readonly stations: number;
  readonly patches: number;
  /** The lofted contacts' largest distance from their faces, and the fillet's normal against theirs there (degrees). */
  readonly contact: number;
  readonly normal: number;
  /** The lofted sections against the true ones (at the stations between), and the solved balls' |c − p| − r. */
  readonly section: number;
  readonly ball: number;
  /** Native stock face ids on sides A and B of each loft patch when contact crosses onto a smooth neighbour. */
  readonly patchSupportFaces?: readonly (readonly [string, string])[];
  /** Qualified local-trim G1 setback corner patches generated on multi-edge or unequal-radius corners. */
  readonly corners?: readonly FilletCornerReport[];
}
