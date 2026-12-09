import { analyzeSurface, directOps, domainsOf, geometryOf, type DirectGeometry } from '@barocss/cad-model/engine/direct';
import { defaultSmoothParameter } from './surfaceInspection';

/** A read-only preview of one point, not a global orientation or Thicken admission claim. */
export function ruledMidpointNormal(direct: DirectGeometry, first: string, second: string): readonly number[] | null {
  try {
    const preview = directOps.ruledSurface(direct, first, second), object = preview.objects.at(-1)!;
    const domain = domainsOf(preview, object.id);
    if (domain.kind !== 'surface') return null;
    const geom = geometryOf(preview, object);
    const u = geom.kind === 'surface' ? defaultSmoothParameter(geom.knotsU, geom.degreeU, domain.u) : (domain.u[0] + domain.u[1]) / 2;
    const v = geom.kind === 'surface' ? defaultSmoothParameter(geom.knotsV, geom.degreeV, domain.v) : (domain.v[0] + domain.v[1]) / 2;
    return analyzeSurface(preview, object.id, u, v).normal;
  } catch { return null; }
}
