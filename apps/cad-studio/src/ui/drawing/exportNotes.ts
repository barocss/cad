// Structured export format & DXF compatibility notes for Drawing ExportActions.
// Keeps compatibility facts machine-readable (`id`, `ariaLabel`) and collapsible inside AuditDisclosure
// instead of stacking 21 always-visible disclaimer paragraphs in the Export panel.
import type { useDrawingSheet } from '../useDrawingSheet';

type Sheet = ReturnType<typeof useDrawingSheet>['sheet'];

export interface DrawingExportNote {
  id: string;
  kind: 'csv' | 'svg' | 'dxf';
  ariaLabel: string;
  label: string;
  detail: string;
}

const DIMENSION_CSV_NOTE: DrawingExportNote = {
  id: 'dimension-csv',
  kind: 'csv',
  ariaLabel: 'Dimension CSV scope',
  label: 'Dimension CSV',
  detail: 'Current base-part sheet linear/diameter dimensions in unbroken front/top/right views (model mm, unresolved rows blank; unsupported views refuse export; not an issued inspection record).',
};

/** Collect active export compatibility notes and the base CSV format note for the current sheet. */
export function collectDrawingExportNotes(sheet: Sheet): {
  compatNotes: DrawingExportNote[];
  allNotes: DrawingExportNote[];
  compatIds: string[];
} {
  const compatNotes: DrawingExportNote[] = [];

  if (sheet?.groups.some(group => group.marks.some(mark => mark.kind === 'hatch' && !!mark.svgTextExclusions?.length))) {
    compatNotes.push({
      id: 'hatch-text-clearance',
      kind: 'svg',
      ariaLabel: 'Screen and SVG hatch clearance compatibility',
      label: 'Hatch text clearance',
      detail: 'Screen/SVG only. PDF, DXF, and section DXF retain original hatching and cut geometry.',
    });
  }
  if (
    sheet?.dimensions.some(
      r =>
        r.ok &&
        r.dim.kind === 'radius' &&
        r.dim.foreshorten &&
        sheet.groups.some(group => group.id === r.dim.id && group.marks.some(mark => mark.kind === 'polyline')),
    )
  ) {
    compatNotes.push({
      id: 'shortened-radius',
      kind: 'dxf',
      ariaLabel: 'DXF radius display compatibility',
      label: 'Shortened radius',
      detail: 'DXF stores the shortened leader in the display block; if another CAD redraws it, it may show an ordinary radius. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'linear' && r.dim.arrowPlacement)) {
    compatNotes.push({
      id: 'manual-arrows',
      kind: 'dxf',
      ariaLabel: 'DXF arrow display compatibility',
      label: 'Manual arrows',
      detail: 'DXF stores manual arrow placement in the display block; other CAD tools may auto-place on redraw. Use SVG for exact appearance.',
    });
  }
  if (sheet?.crossingBreaks?.some(cb => cb.status === 'applied')) {
    compatNotes.push({
      id: 'crossing-break',
      kind: 'dxf',
      ariaLabel: 'DXF crossing break compatibility',
      label: 'Crossing breaks',
      detail: 'DXF stores crossing breaks in the display block while keeping measured geometry; other CAD tools may redraw unbroken lines. Use SVG for exact appearance.',
    });
  }
  if (
    sheet?.dimensions.some(
      r => r.ok && r.dim.kind === 'linear' && r.dim.extensionJog && r.dim.hideExtension !== r.dim.extensionJog.side,
    )
  ) {
    compatNotes.push({
      id: 'extension-jog',
      kind: 'dxf',
      ariaLabel: 'DXF extension jog compatibility',
      label: 'Extension jogs',
      detail: 'DXF stores jogged extension lines in the display block; other CAD tools may redraw straight lines. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'arc-length')) {
    compatNotes.push({
      id: 'arc-length',
      kind: 'dxf',
      ariaLabel: 'DXF arc length compatibility',
      label: 'Arc length',
      detail: 'Exported to DXF as drawn geometry and text rather than a native DXF dimension entity. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'chamfer')) {
    compatNotes.push({
      id: 'chamfer',
      kind: 'dxf',
      ariaLabel: 'DXF chamfer compatibility',
      label: '45° Chamfer',
      detail: 'Exported to DXF as drawn leader lines and text rather than a native DXF dimension entity. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'radial-thickness')) {
    compatNotes.push({
      id: 'radial-thickness',
      kind: 'dxf',
      ariaLabel: 'DXF radial thickness compatibility',
      label: 'Wall thickness',
      detail: 'Exported to DXF as drawn lines, arrowheads, and text rather than a native DXF dimension entity. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'cylinder-diameter')) {
    compatNotes.push({
      id: 'cylinder-diameter',
      kind: 'dxf',
      ariaLabel: 'DXF cylinder diameter compatibility',
      label: 'Side diameter',
      detail: 'Exported to DXF as drawn lines, arrowheads, and text rather than a native DXF dimension entity. Use SVG for exact appearance.',
    });
  }
  if (sheet?.dimensions.some(r => r.ok && r.dim.kind === 'circle-separation')) {
    compatNotes.push({
      id: 'circle-separation',
      kind: 'dxf',
      ariaLabel: 'DXF circle separation compatibility',
      label: 'Circle gap',
      detail: 'Exported to DXF as drawn lines, arrowheads, and text rather than a native DXF dimension entity. Use SVG for exact appearance.',
    });
  }
  if (sheet?.arcCenterlines?.some(r => r.ok)) {
    compatNotes.push({
      id: 'arc-centerline',
      kind: 'dxf',
      ariaLabel: 'DXF curved centerline compatibility',
      label: 'Curved centerlines',
      detail: 'Exported to DXF as non-associative ARC entities on the CENTER layer.',
    });
  }
  if (sheet?.centerMarkGroups?.some(r => r.ok && r.item.connectingLines)) {
    compatNotes.push({
      id: 'center-mark-group',
      kind: 'dxf',
      ariaLabel: 'DXF hole row compatibility',
      label: 'Hole rows',
      detail: 'Exported to DXF as non-associative LINE entities on the CENTER layer.',
    });
  }
  if (sheet?.bisectorCenterlines?.some(r => r.ok)) {
    compatNotes.push({
      id: 'bisector-centerline',
      kind: 'dxf',
      ariaLabel: 'DXF straight centerline compatibility',
      label: 'Straight centerlines',
      detail: 'Exported to DXF as non-associative LINE entities on the CENTER layer.',
    });
  }
  if (sheet?.virtualSharps?.some(r => r.ok)) {
    compatNotes.push({
      id: 'virtual-sharp',
      kind: 'dxf',
      ariaLabel: 'DXF virtual sharp compatibility',
      label: 'Virtual sharps',
      detail: 'Exported to DXF as non-associative LINE entities on the THIN layer.',
    });
  }
  if (sheet?.centerOfMass?.some(r => r.ok && !r.item.hidden)) {
    compatNotes.push({
      id: 'center-of-mass',
      kind: 'dxf',
      ariaLabel: 'DXF center of mass compatibility',
      label: 'Center of mass',
      detail: 'Symbol exported to DXF as non-associative geometry on THIN; linear dimensions to it remain native DXF dimensions.',
    });
  }
  if (sheet?.ordinateGroups?.some(r => r.ok)) {
    compatNotes.push({
      id: 'ordinate-group',
      kind: 'dxf',
      ariaLabel: 'DXF ordinate compatibility',
      label: 'Ordinate groups',
      detail: 'Exported to DXF as non-associative lines, origin symbol, and text on THIN and TEXT.',
    });
  }
  if (sheet?.holeTables?.some(r => r.ok)) {
    compatNotes.push({
      id: 'hole-table',
      kind: 'dxf',
      ariaLabel: 'DXF hole table compatibility',
      label: 'Hole tables',
      detail: 'Exported to DXF as non-associative geometry and text on VISIBLE, THIN, and TEXT.',
    });
  }
  if (sheet?.revisionMarkers?.some(r => r.ok && !r.marker.hidden)) {
    compatNotes.push({
      id: 'revision-marker',
      kind: 'dxf',
      ariaLabel: 'DXF revision marker compatibility',
      label: 'Revision markers',
      detail: 'Exported to DXF as non-associative triangle polylines and text on VISIBLE and TEXT.',
    });
  }
  if (sheet?.inspectionItems?.some(r => r.status === 'ok')) {
    compatNotes.push({
      id: 'inspection-item',
      kind: 'dxf',
      ariaLabel: 'DXF inspection item compatibility',
      label: 'Inspection badges',
      detail: 'Exported to DXF as non-associative lines, arcs, and text on VISIBLE and TEXT.',
    });
  }
  if (sheet?.edgeConditions?.some(r => r.ok)) {
    compatNotes.push({
      id: 'edge-condition',
      kind: 'dxf',
      ariaLabel: 'DXF edge condition compatibility',
      label: 'Edge conditions',
      detail: 'Exported to DXF as non-associative leader geometry and text on VISIBLE, THIN, and TEXT.',
    });
  }

  return {
    compatNotes,
    allNotes: [...compatNotes, DIMENSION_CSV_NOTE],
    compatIds: compatNotes.map(n => n.id),
  };
}
