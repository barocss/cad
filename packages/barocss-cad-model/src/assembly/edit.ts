// Assembly editing facade preserving all public exports while delegating to the shared runtime.
import { assemblyRuntime } from './flexible';
export {
  ASSEMBLY_CODES,
  type SolveProblem,
  type AddPartOptions,
  type Edited,
  type PlacePartOptions,
  type Mated,
  type AddMateOptions,
  type EditMateOptions,
} from './editCore';
export const {
  settleDoc,
  solveDoc,
  resolved,
  addPart,
  partCopy,
  placePart,
  addMate,
  lockPart,
  editMate,
  withFrames,
  checkFramesOn,
} = assemblyRuntime.editCore;
