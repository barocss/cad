import { SOLID_COMMON_KEYS, type CommandSpec } from './specTypes.js';

export const SURFACE_SUBD_COMMAND_SPECS: Readonly<Record<string, CommandSpec>> = {
  thin_extrude: {
    name: 'thin_extrude',
    domain: 'surface_subd',
    keys: ['from', 't', 'depth', 'wall_side', 'end_cap', 'extent', 'depth2', 'offset', 'draft', 'draft2', ...SOLID_COMMON_KEYS],
    required: ['from', 't', 'depth'],
    aliases: { wall: 't', height: 'depth' },
    example: 'sketch s on xy:\n  rect w=30 h=20\nthin_extrude w from s t=2 depth=15',
  },
  thicken: {
    name: 'thicken',
    domain: 'surface_subd',
    keys: ['t', 'dir', 'as', 'color', 'material'],
    required: ['t'],
    aliases: { thickness: 't', side: 'dir' },
    example: 'sketch s on xy:\n  rect w=40 h=30\nsurface_patch p from s\nthicken p t=2 dir=both',
  },
  cap: {
    name: 'cap',
    domain: 'surface_subd',
    keys: ['mode', 'as', 'color', 'material'],
    example: 'sketch s on xy:\n  circle r=15\nsurface_extrude cy from s depth=20\ncap cy mode=solid',
  },
  surface_patch: {
    name: 'surface_patch',
    domain: 'surface_subd',
    keys: ['continuity', 'bulge', ...SOLID_COMMON_KEYS],
    example: 'sketch s on xy:\n  circle r=15\nsurface_patch p from s continuity=C0',
  },
  linear_feature_pattern: {
    name: 'linear_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'spacing', 'count', 'source', 'as'],
    required: ['axis', 'spacing', 'count'],
    example: 'box b size=[60,20,10]\nhole b d=4 through=true at=[-15,0,0] axis=z\nlinear_feature_pattern b axis=x spacing=15 count=3',
  },
  rectangular_feature_pattern: {
    name: 'rectangular_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2', 'source', 'as'],
    required: ['axis', 'spacing', 'count', 'axis2', 'spacing2', 'count2'],
    example: 'box b size=[60,40,10]\nhole b d=4 through=true at=[-15,-10,0] axis=z\nrectangular_feature_pattern b axis=x spacing=15 count=3 axis2=y spacing2=20 count2=2',
  },
  circular_feature_pattern: {
    name: 'circular_feature_pattern',
    domain: 'surface_subd',
    keys: ['axis', 'axis_vec', 'pivot', 'count', 'span', 'full', 'source', 'as'],
    required: ['count'],
    example: 'cylinder b r=30 h=10\nhole b d=4 through=true at=[20,0,0] axis=z\ncircular_feature_pattern b axis=z count=6',
  },
  curve_feature_pattern: {
    name: 'curve_feature_pattern',
    domain: 'surface_subd',
    keys: ['path', 'spacing', 'count', 'source', 'as'],
    required: ['path', 'spacing', 'count'],
    example: 'box b size=[60,30,10]\nsketch p on xy:\n  move [-15,0]\n  line [15,0]\nhole b d=4 through=true at=[-15,0,0] axis=z\ncurve_feature_pattern b path=p spacing=15 count=3',
  },
};
