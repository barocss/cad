import { supportsSewTrim, type DirectGeometry } from '@barocss/cad-model/engine';

/** UI guidance only; the model remains the authority for Sew admission. */
export function sewTrimBlockers(objects: DirectGeometry['objects']) {
  return objects.flatMap((object, index) => !supportsSewTrim(object.trims)
    ? [{ id: object.id, name: object.name, position: index + 1 }] : []);
}
