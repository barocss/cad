import type { Curve, Surface } from '@barocss/cad';
import type { ProjectionItem } from '@barocss/cad-react/sdk';
import type { ViewerGeometryRef, ViewerState } from '@barocss/viewer';

function refKey(ref: ViewerGeometryRef): string {
  return ref.kind === 'surface'
    ? `surface:${ref.modelId}:${ref.surfaceId}`
    : `curve:${ref.modelId}:${ref.curveId}`;
}

/**
 * Extracts `@barocss/cad-projection` items from the current `@barocss/viewer`
 * `ViewerState`, honoring `visibleGeometry` visibility toggles.
 */
export function viewerStateToProjectionItems(state: ViewerState | null): ProjectionItem[] {
  if (!state || state.status !== 'ready') return [];

  const visibleKeys = new Set(state.visibleGeometry.map(refKey));

  // Prefer exact native NURBS surfaces/curves when a CadDocument is active.
  if (state.document && state.documentBodies.length > 0) {
    const assetsById = new Map(state.document.compiledAssets.map(asset => [asset.assetId, asset]));
    const items: ProjectionItem[] = [];
    const seenIds = new Set<string>();

    for (const entry of state.documentBodies) {
      if (!visibleKeys.has(refKey(entry.ref))) continue;
      const asset = assetsById.get(entry.binding.assetId);
      if (!asset) continue;
      const object = asset.model.objects.find(candidate => candidate.id === entry.binding.geometryId);
      if (!object) continue;

      const id = entry.binding.bodyId;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      if (object.kind === 'surface') {
        items.push({ kind: 'surface', id, surface: object as Surface });
      } else if (object.kind === 'curve') {
        items.push({ kind: 'curve', id, curve: object as Curve });
      }
    }
    return items;
  }

  // Fallback for display-mesh scenes.
  if (state.displayMeshes && state.displayMeshes.bodies.length > 0) {
    return state.displayMeshes.bodies.map(body => ({
      kind: 'mesh',
      id: body.bodyId,
      positions: body.positions,
      indices: body.indices,
    }));
  }

  // Fallback for standalone / assembly surface packets.
  if (state.packets.length > 0) {
    const items: ProjectionItem[] = [];
    const seenIds = new Set<string>();
    for (const entry of state.packets) {
      const ref: ViewerGeometryRef = {
        kind: 'surface',
        modelId: entry.modelId,
        surfaceId: entry.packet.surfaceId,
      };
      if (visibleKeys.size > 0 && !visibleKeys.has(refKey(ref))) continue;
      const id = `${entry.modelId}:${entry.packet.surfaceId}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      items.push({
        kind: 'mesh',
        id,
        positions: entry.packet.positions,
        indices: entry.packet.indices,
        open: true,
      });
    }
    return items;
  }

  return [];
}
