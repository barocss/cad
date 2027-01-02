import type { CommandSpec } from './specTypes.js';

export const RENDER_MATE_COMMAND_SPECS: Readonly<Record<string, CommandSpec>> = {
  place: {
    name: 'place',
    domain: 'render_mate',
    keys: ['at', 'rot', 'color', 'material', 'mirror', 'mirror_keep', 'pattern', 'gap', 'flush', 'coaxial', 'align', 'align_offset', 'offset', 'tangent'],
    example: 'part a:\n  box b size=[10,10,10]\nplace a as a1 at=[20,0,0]',
  },
  mate: {
    name: 'mate',
    domain: 'render_mate',
    keys: ['axis', 'at', 'limits', 'ratio', 'effort', 'velocity', 'damping'],
    example: 'part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa at=[0,0,0]\nplace b as pb at=[10,0,0]\nmate m1 fastened pa pb',
  },
  cutaway: {
    name: 'cutaway',
    domain: 'render_mate',
    keys: ['plane', 'offset', 'keep', 'quadrant', 'exclude'],
    enums: { keep: ['positive', 'negative'] },
    example: 'box b size=[20,20,20]\ncutaway plane=x offset=0 keep=positive',
  },
  explode: {
    name: 'explode',
    domain: 'render_mate',
    keys: ['grid', 'radial', 'z_ground', 'gap', 'axis', 'factor', 'from'],
    example: 'part a:\n  box b1 size=[10,10,10]\npart b:\n  box b2 size=[10,10,10]\nplace a as pa\nplace b as pb at=[10,0,0]\nexplode grid=true gap=15',
  },
  callout: {
    name: 'callout',
    domain: 'render_mate',
    keys: ['at', 'offset', 'color'],
    required: ['at'],
    example: 'box b size=[20,20,20]\ncallout "Top" at=[0,0,10]',
  },
};
