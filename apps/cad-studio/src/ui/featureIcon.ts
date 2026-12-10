import type { ModelNode } from '@barocss/cad-model/doc';

const FEATURE_KIND_ICONS: Readonly<Record<string, string>> = {
  'plane-along-path': 'cad-sketch', 'tangent-plane': 'cad-sketch', 'plane-at-angle': 'cad-sketch', 'three-point-plane': 'cad-sketch', midplane: 'cad-sketch', 'offset-plane': 'cad-sketch', 'convert-mesh-to-cad': 'cad-solid', 'base-feature': 'cad-remove-history', 'fit-mesh-section': 'cad-sketch', 'cylindrical-wrap': 'wrap_text', 'project-curve': 'cad-project-curve', 'surface-emboss': 'cad-surface-emboss', 'surface-extrude': 'cad-surface-extrude', 'surface-revolve': 'cad-surface-revolve', 'surface-loft': 'cad-surface-loft', 'surface-sweep': 'cad-surface-sweep', 'cap-surface': 'cad-cap-surface', 'reverse-surface': 'cad-reverse-surface', 'unstitch-surface': 'cad-unstitch-surface', 'untrim-surface': 'cad-untrim-surface', 'offset-surface': 'cad-offset-surface', 'cell-grid': 'cad-cell-grid', text: 'text_fields', 'text-relief': 'text_fields', 'profile-relief': 'cad-profile-relief', extrude: 'cad-extrude', 'thin-extrude': 'cad-thin-extrude', 'region-extrude': 'cad-extrude', 'face-end-extrude': 'cad-extrude', 'offset-face': 'cad-offset-face', revolve: 'cad-revolve', shell: 'cad-shell', 'shell-corner': 'cad-shell', 'shell-walls': 'cad-shell', import: 'file_open', sweep: 'cad-sweep', loft: 'cad-loft', hole: 'cad-hole', chamfer: 'cad-chamfer', fillet: 'cad-fillet', 'full-round': 'cad-full-round', 'face-thread': 'cad-thread', 'face-fillet': 'cad-face-fillet', union: 'cad-union', difference: 'cad-subtract', intersect: 'cad-intersect',
  translate: 'cad-move', rotate: 'cad-rotate', mirror: 'cad-mirror', scale: 'cad-scale', 'linear-pattern': 'cad-pattern-linear', 'linear-span-pattern': 'cad-pattern-linear', 'linear-feature-pattern': 'cad-pattern-linear', 'curve-body-pattern': 'cad-pattern-curve', 'circular-pattern': 'cad-pattern-circular', split: 'cad-split', sketch: 'cad-sketch', 'driven-sketch': 'cad-sketch', 'rounded-rectangle-inset': 'cad-sketch', skeleton: 'cad-sketch3d', 'sheet-base': 'cad-sheet-plate', 'sheet-contour': 'cad-sheet-profile', 'sheet-convert': 'cad-sheet-convert', 'sheet-flange': 'cad-sheet-flange', 'sheet-bend': 'cad-sheet-bend', 'sheet-hem': 'cad-sheet-hem', 'sheet-jog': 'cad-sheet-jog', 'sheet-path-flange': 'cad-sheet-path-flange', 'sheet-bead': 'cad-sheet-bead', 'sheet-louver': 'cad-sheet-louver', 'sheet-dimple': 'cad-sheet-dimple', 'sheet-perforate': 'cad-sheet-perforate', 'sheet-corner-relief': 'cad-sheet-corner', 'tab-and-slot': 'cad-tab-slot', 'finger-joint': 'cad-finger-joint', dogbone: 'cad-dogbone', 'frame-member': 'cad-frame-member', frame: 'cad-frame', 'weld-bead': 'cad-weld-bead',
};

export function iconFor(n: ModelNode) {
  if ('made' in n && n.made) return 'cad-' + n.made.command;
  if (n.kind === 'delete-face') return 'delete';
  if (n.kind === 'transform-face') return 'cad-offset-face';
  if (n.kind === 'replace-face') return 'cad-offset-face';
  return FEATURE_KIND_ICONS[n.kind] ?? 'category';
}

