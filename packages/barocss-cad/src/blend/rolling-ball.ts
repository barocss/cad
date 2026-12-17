// R10.2 (D89): the rolling ball between any two faces, and the fillet tool lofted from it. At stations along an edge
// chain the ball of radius r touching both faces is solved (its centre c = S_A + σ_A r n_A = S_B + σ_B r n_B, in the plane
// through the station square to the chain: four equations in the contacts' (u, v), by Newton); each station's section
// — the contacts, the faces' lines grown g outside the corner, their corner and the fillet arc — lies in the ball's
// plane through both contacts. The tool is lofted through the sections: a C² cubic B-spline along the chain through the
// lofted stations (its end tangents by a five-point stencil, so O(h⁴)), the arc rational quadratic in homogeneous coordinates, in patches within the 16-pole
// limit; its deviation from the true rolling-ball sections is measured at the stations between those it passes through.
import { BrepError, type Brep } from '../brep/brep-core.js';
import { fitRingFillet } from './rolling-ball-ring.js';
import type { FilletReport, RingInput } from './rolling-ball-chain.js';

export type { QuarterSweepContactProof } from './rolling-contact-fit.js';
export {
  chamferSectionOf, invertOn, normalCurvature, normalOn, pointOn, sectionOf, sheetOf, solveChamferStation, solveStation,
  type Section, type SectionShape, type ShapeAt, type Sheet, type Station,
} from './rolling-ball-sheet.js';
export {
  contactFacesOf, loftTool, ringTool,
  type EndPlane, type EndSurface, type LoftReport,
} from './rolling-ball-loft.js';
export {
  chainPath, extendedSurface, ringTrace, setRingStations, setRingTrace,
  type ChainPath, type CornerInput, type FilletCornerReport, type FilletReport, type RadiusAt, type RingChamfer, type RingInput,
} from './rolling-ball-chain.js';
export {
  ZERO_JACOBIAN_ROW, cornerTrace, setCornerTrace, solveCliff,
} from './rolling-ball-corner-math.js';

export function ringFillet(body: Brep, input: RingInput): { brep: Brep; report: FilletReport; contactFaces: string[]; sides: string[] } {
  if (!input.quarterSweepContact) return fitRingFillet(body, input);
  try {
    return fitRingFillet(body, input);
  } catch (error) {
    // Continuity tightening is optional. Retain the original solve on expected geometric refusal.
    if (!(error instanceof BrepError) || (error.code !== 'INPUT' && error.code !== 'GEOMETRY')) throw error;
    return fitRingFillet(body, { ...input, quarterSweepContact: undefined });
  }
}
