// Assembly instance flattening and placement facade bound to the flexible sub-assembly runtime.
import { assemblyRuntime } from '../assembly/flexible';
export { assemblyRuntime };

export const {
  effectiveInstanceDoc,
  placedBase,
  placedDoc,
  flattenAssembly,
  flattenPlan,
} = assemblyRuntime.flattenCore;
