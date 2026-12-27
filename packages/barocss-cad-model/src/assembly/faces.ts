// Part face-table facade preserving all public exports while delegating tablesFor to the shared runtime.
import { assemblyRuntime } from './flexible';
export {
  faceKey,
  ORIGIN_PLANES,
  faceTableOf,
  rememberFaceTable,
  faceTableFrom,
  withDocCurves,
  tableOf,
  promoteAssemblyCutFaceTable,
  withDatums,
} from './facesCore';
export const tablesFor = assemblyRuntime.tablesFor;
