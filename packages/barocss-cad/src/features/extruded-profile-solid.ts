import { encodeBinaryStl } from '../io/stl.js';
import { tessellateExtrudedProfileSolid, type ExtrudedProfileSolidResult } from '../brep/profile-loop-core.js';
export * from '../brep/profile-loop-core.js';

/** Binary STL (little-endian) from the watertight tessellation. */
export function exportExtrudedProfileSolidStl(solid: ExtrudedProfileSolidResult, options: { readonly segmentsPerQuarter?: number } = {}): Uint8Array {
  const mesh = tessellateExtrudedProfileSolid(solid, options);
  return encodeBinaryStl(mesh.positions, mesh.indices, `barocss extruded profile ${solid.id}`);
}
