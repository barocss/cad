export type VerificationLabCategoryId = 'domain' | 'simulation' | 'ai-agents' | 'kernel';

export interface VerificationLabCategory {
  readonly id: VerificationLabCategoryId;
  readonly label: string;
}

export const VERIFICATION_LAB_CATEGORIES: readonly VerificationLabCategory[] = [
  { id: 'domain', label: 'Domain' },
  { id: 'simulation', label: 'CAE & LOD' },
  { id: 'ai-agents', label: 'AI & Agents' },
  { id: 'kernel', label: 'Kernel' },
];

export const VERIFICATION_LAB_CATEGORY_LABELS: Readonly<Record<VerificationLabCategoryId, string>> = {
  domain: 'Domain',
  simulation: 'CAE & LOD',
  'ai-agents': 'AI & Agents',
  kernel: 'Kernel',
};

export type VerificationLabId =
  | 'assembly-kinematics'
  | 'associative-drawing'
  | 'direct-modeling'
  | 'sheet-metal-nesting'
  | 'additive-tpms-simp'
  | 'ecad-mcad-harness'
  | 'robotics-urdf-ik'
  | 'reverse-engineering'
  | 'mold-design'
  | 'tolerance-stackup'
  | 'piping-hvac'
  | 'open-cad-scripting'
  | 'composite-ply-draping'
  | 'bim-ergo-twin'
  | 'structural-fea'
  | 'fem-solid-validation'
  | 'assembly-preview-scaling'
  | 'gpu-physics-xr'
  | 'behavioral-modeling'
  | 'engineering-calculators'
  | 'space-frame-dsm'
  | 'shrink-fit-vessel'
  | 'battery-hx-thermal'
  | 'rotor-vibration'
  | 'aero-acoustics'
  | 'contact-springs'
  | 'optics-photonics'
  | 'precision-drives'
  | 'power-vacuum'
  | 'thermal-ultrasonic'
  | 'fluid-hvac'
  | 'brakes-clutches'
  | 'magnetic-piezo'
  | 'linkages-hoists'
  | 'steel-viv'
  | 'mounts-seals'
  | 'girders-cfs'
  | 'ai-copilot'
  | 'multiplayer-collab'
  | 'local-visual-review'
  | 'webmcp-policy'
  | 'multi-agent-delivery'
  | 'agent-benchmark'
  | 'native-point-tangent'
  | 'boolean-contact'
  | 'nurbs-surface-join'
  | 'direct-manipulation'
  | 'exact-thicken'
  | 'certified-predicates'
  | 'non-manifold-boolean'
  | 'kernel-throughput'
  | 'profile-similarity'
  | 'smooth-screw'
  | 'step-named-ucs'
  | 'step-healing'
  | 'rigid-block'
  | 'fit-coupon'
  | 'hinge-cable'
  | 'batch-fastener';

export interface VerificationLabEntry {
  readonly id: VerificationLabId;
  readonly label: string;
  readonly category: VerificationLabCategoryId;
  readonly keywords?: readonly string[];
}

export const VERIFICATION_LAB_ENTRIES: readonly VerificationLabEntry[] = [
  // Domain & Plant
  { id: 'assembly-kinematics', label: '3D Kinematics & Sweep', category: 'domain', keywords: ['shaft', 'screw', 'gear', 'crank', 'piston', 'collision'] },
  { id: 'associative-drawing', label: 'Associative 2D Drawing', category: 'domain', keywords: ['dxf', 'svg', 'projection', 'section', 'title block', 'bom'] },
  { id: 'direct-modeling', label: 'Direct Modeling & Heal', category: 'domain', keywords: ['defeature', 'push pull', 'offset', 'brep', 'repair'] },
  { id: 'sheet-metal-nesting', label: 'Sheet Relief & Nesting', category: 'domain', keywords: ['bend', 'k-factor', 'press brake', 'springback', 'deep draw', 'flat pattern'] },
  { id: 'additive-tpms-simp', label: 'TPMS, SIMP & 3MF', category: 'domain', keywords: ['3d print', 'lpbf', 'overhang', 'support', 'voxel', 'sdf', 'should cost', 'dfm'] },
  { id: 'ecad-mcad-harness', label: 'ECAD & Wire Harness', category: 'domain', keywords: ['pcb', 'kicad', 'fdtd', 'emi', 'antenna', 'rf', 'busbar', 'nailboard', 'idx', 'sync'] },
  { id: 'robotics-urdf-ik', label: 'Robotics URDF & IK', category: 'domain', keywords: ['robot', 'arm', 'dh', 'jacobian', 'trajectory', 'actuator'] },
  { id: 'reverse-engineering', label: 'Reverse Eng. Scan', category: 'domain', keywords: ['mesh', 'point cloud', 'octree', 'ransac', 'cmm', 'datum', 'probe'] },
  { id: 'mold-design', label: 'Mold & Die Split', category: 'domain', keywords: ['core', 'cavity', 'pull', 'draft', 'undercut', 'wall thickness', 'ray dfm', 'cam', 'chatter', 'edm', 'snap', 'casting', 'rheology'] },
  { id: 'tolerance-stackup', label: 'Tolerance & Cpk', category: 'domain', keywords: ['gdt', 'mmc', 'true position', 'pin', 'rss', 'monte carlo', 'iso fit'] },
  { id: 'piping-hvac', label: 'Piping & HVAC ISO', category: 'domain', keywords: ['flange', 'elbow', 'isometric', 'duct', 'pressure drop'] },
  { id: 'open-cad-scripting', label: 'Node Scripting & SDK', category: 'domain', keywords: ['typescript', 'api', 'cli', 'automation', 'parametric'] },
  { id: 'composite-ply-draping', label: 'CFRP Ply & Draping', category: 'domain', keywords: ['carbon', 'clt', 'laminate', 'dxf', 'sandwich', 'copv', 'shear', 'dart'] },
  { id: 'bim-ergo-twin', label: 'BIM, Ergo & Twin', category: 'domain', keywords: ['ifc', 'clash', 'manikin', 'rula', 'reba', 'arm ik', 'tool swing', 'vision', 'webxr', 'iot'] },

  // Simulation & CAE
  { id: 'structural-fea', label: 'Structural FEA', category: 'simulation', keywords: ['stress', 'von mises', 'buckling', 'fatigue', 'rainflow', 'miner', 'modal'] },
  { id: 'fem-solid-validation', label: 'FEM Solid Validation', category: 'simulation', keywords: ['cantilever', 'hex8', 'qm6', 'tet4', 'patch test', 'locking'] },
  { id: 'assembly-preview-scaling', label: 'Preview & LOD Scaling', category: 'simulation', keywords: ['lod', 'instancing', 'mesh', 'performance', 'benchmark'] },
  { id: 'gpu-physics-xr', label: 'WebGPU Physics & XR', category: 'simulation', keywords: ['wgsl', 'bvh', 'frustum', 'material dsl', 'cloth', 'uv', 'stage', 'colormap', 'pbr', 'lbm'] },
  { id: 'behavioral-modeling', label: 'Goal-Seek & BMX', category: 'simulation', keywords: ['optimizer', 'sensitivity', 'design study', 'pareto'] },
  { id: 'engineering-calculators', label: 'Bolt & Heatsink Calc', category: 'simulation', keywords: ['vdi 2230', 'preload', 'fin', 'thermal resistance', 'fastener'] },
  { id: 'space-frame-dsm', label: '3D Space Frame', category: 'simulation', keywords: ['truss', 'beam', 'weld', 'column', 'hss', 'catalog', 'bracket', 'gusset'] },
  { id: 'shrink-fit-vessel', label: 'Shrink-Fit & Vessel', category: 'simulation', keywords: ['asme', 'pressure vessel', 'interference', 'lame', 'flange'] },
  { id: 'battery-hx-thermal', label: 'Battery & HX Thermal', category: 'simulation', keywords: ['heat exchanger', 'peltier', 'tec', 'radiation', 'pipe', 'cell'] },
  { id: 'rotor-vibration', label: 'Rotor & Vibration', category: 'simulation', keywords: ['critical speed', 'balancing', 'isolator', 'mount', 'campbell'] },
  { id: 'aero-acoustics', label: 'Aero & Acoustics', category: 'simulation', keywords: ['naca', 'airfoil', 'wing', 'muffler', 'helmholtz', 'shock', 'lbm', 'streamlines', 'shell'] },
  { id: 'contact-springs', label: 'Contact & Springs', category: 'simulation', keywords: ['hertz', 'helical', 'belleville', 'leaf', 'torsion'] },
  { id: 'optics-photonics', label: 'Optics & Photonics', category: 'simulation', keywords: ['lens', 'abcd', 'thin film', 'dispersion', 'sellmeier', 'snell', 'ray'] },
  { id: 'precision-drives', label: 'Precision Drives', category: 'simulation', keywords: ['cycloid', 'harmonic', 'rack', 'pinion', 'cam', 'worm', 'bolt group', 'spline', 'belt', 'chain'] },
  { id: 'power-vacuum', label: 'Power & Vacuum', category: 'simulation', keywords: ['conductance', 'pump', 'molecular', 'hydraulic', 'pneumatic'] },
  { id: 'thermal-ultrasonic', label: 'Thermal & Ultrasonic', category: 'simulation', keywords: ['sonotrode', 'horn', 'induction', 'jominy', 'wire drawing', 'wlf'] },
  { id: 'fluid-hvac', label: 'Fluid & HVAC', category: 'simulation', keywords: ['orifice', 'iso 5167', 'darcy', 'reynolds', 'valve', 'cv', 'pump'] },
  { id: 'brakes-clutches', label: 'Brakes & Clutches', category: 'simulation', keywords: ['disc', 'drum', 'centrifugal', 'friction', 'thermal'] },
  { id: 'magnetic-piezo', label: 'Magnetic & Piezo', category: 'simulation', keywords: ['solenoid', 'halbach', 'magnet', 'piezoelectric', 'actuator'] },
  { id: 'linkages-hoists', label: 'Linkages & Hoists', category: 'simulation', keywords: ['four bar', 'cardan', 'geneva', 'slider crank', 'planetary', 'wire rope', 'bellcrank', 'clevis', 'eyebolt', 'rigging'] },
  { id: 'steel-viv', label: 'Steel & VIV', category: 'simulation', keywords: ['aisc', 'ltb', 'block shear', 'vortex', 'connection'] },
  { id: 'mounts-seals', label: 'Mounts & Seals', category: 'simulation', keywords: ['o-ring', 'gasket', 'elastomer', 'bushing', 'snap fit', 'shore'] },
  { id: 'girders-cfs', label: 'Girders & CFS', category: 'simulation', keywords: ['aisi', 'cold formed', 'shear center', 'bredt', 'torsion', 'thin wall'] },

  // AI & Agents
  { id: 'ai-copilot', label: 'AI Parametric Copilot', category: 'ai-agents', keywords: ['llm', 'prompt', 'chat', 'generate'] },
  { id: 'multiplayer-collab', label: 'CRDT Collab & Diff', category: 'ai-agents', keywords: ['sync', 'multiplayer', 'merge', 'branch'] },
  { id: 'local-visual-review', label: 'Local Visual Review', category: 'ai-agents', keywords: ['screenshot', 'qa', 'critique', 'diff'] },
  { id: 'webmcp-policy', label: 'WebMCP L2 Policy', category: 'ai-agents', keywords: ['mcp', 'tools', 'guardrail', 'sandbox'] },
  { id: 'multi-agent-delivery', label: 'Multi-Agent Delivery', category: 'ai-agents', keywords: ['swarm', 'workflow', 'pipeline'] },
  { id: 'agent-benchmark', label: 'Agent Benchmark', category: 'ai-agents', keywords: ['eval', 'score', 'latency', 'accuracy'] },

  // Kernel & Geometry Qualification
  { id: 'native-point-tangent', label: 'Native Point & D1', category: 'kernel', keywords: ['curve', 'derivative', 'tangent', 'nurbs'] },
  { id: 'boolean-contact', label: 'Boolean Contact', category: 'kernel', keywords: ['csg', 'union', 'subtract', 'intersect', 'coplanar'] },
  { id: 'nurbs-surface-join', label: 'NURBS Surface Join', category: 'kernel', keywords: ['stitch', 'sew', 'g1', 'g2', 'shell'] },
  { id: 'direct-manipulation', label: 'Direct Manipulation', category: 'kernel', keywords: ['gizmo', 'drag', 'face move', 'tweak'] },
  { id: 'exact-thicken', label: 'Exact Thicken', category: 'kernel', keywords: ['offset', 'shell', 'solid', 'surface'] },
  { id: 'certified-predicates', label: 'Certified Predicates', category: 'kernel', keywords: ['orient3d', 'insphere', 'exact', 'robust'] },
  { id: 'non-manifold-boolean', label: 'Non-Manifold Boolean', category: 'kernel', keywords: ['topology', 'edge', 'manifold', 'repair'] },
  { id: 'kernel-throughput', label: 'Kernel Throughput', category: 'kernel', keywords: ['perf', 'speed', 'tessellation', 'ms'] },
  { id: 'profile-similarity', label: 'Profile Similarity', category: 'kernel', keywords: ['2d', 'sketch', 'contour', 'match'] },
  { id: 'smooth-screw', label: 'Smooth Screw', category: 'kernel', keywords: ['thread', 'helix', 'bolt', 'iso'] },
  { id: 'step-named-ucs', label: 'STEP Named UCS', category: 'kernel', keywords: ['ap214', 'ap242', 'import', 'export', 'coordinate'] },
  { id: 'step-healing', label: 'STEP Heal & Stress', category: 'kernel', keywords: ['import', 'watertight', 'stitch', 'repair'] },
  { id: 'rigid-block', label: 'Rigid Block', category: 'kernel', keywords: ['fixture', 'solid', 'mass'] },
  { id: 'fit-coupon', label: 'Fit Coupon', category: 'kernel', keywords: ['clearance', 'tolerance', '3d print', 'test'] },
  { id: 'hinge-cable', label: 'Hinge Cable', category: 'kernel', keywords: ['print in place', 'articulated', 'clearance'] },
  { id: 'batch-fastener', label: 'Batch Fastener', category: 'kernel', keywords: ['bolts', 'nuts', 'array', 'hardware'] },
];

export interface FilteredVerificationLabs {
  readonly entries: readonly VerificationLabEntry[];
  readonly isGlobalSearch: boolean;
}

export function filterVerificationLabs(
  query: string,
  category: VerificationLabCategoryId,
): FilteredVerificationLabs {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return {
      entries: VERIFICATION_LAB_ENTRIES.filter((e) => e.category === category),
      isGlobalSearch: false,
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored: { readonly entry: VerificationLabEntry; readonly score: number }[] = [];

  for (const entry of VERIFICATION_LAB_ENTRIES) {
    const labelLower = entry.label.toLowerCase();
    const catLower = VERIFICATION_LAB_CATEGORY_LABELS[entry.category].toLowerCase();
    const haystack = [
      labelLower,
      entry.id.toLowerCase(),
      catLower,
      ...(entry.keywords ?? []),
    ].join(' ');

    if (!tokens.every((t) => haystack.includes(t))) continue;

    let score = 0;
    if (labelLower.startsWith(trimmed)) score += 100;
    else if (labelLower.includes(trimmed)) score += 60;
    if (tokens.every((t) => labelLower.includes(t))) score += 30;
    if (entry.category === category) score += 5;

    scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    entries: scored.map((s) => s.entry),
    isGlobalSearch: true,
  };
}

export function getVerificationLabIndexInCategory(
  labId: VerificationLabId,
  category: VerificationLabCategoryId,
): { readonly index: number; readonly total: number } {
  const inCat = VERIFICATION_LAB_ENTRIES.filter((e) => e.category === category);
  const idx = inCat.findIndex((e) => e.id === labId);
  return {
    index: idx >= 0 ? idx + 1 : 1,
    total: inCat.length,
  };
}

export function stepVerificationLabInCategory(
  labId: VerificationLabId,
  category: VerificationLabCategoryId,
  delta: -1 | 1,
): VerificationLabEntry {
  const inCat = VERIFICATION_LAB_ENTRIES.filter((e) => e.category === category);
  if (inCat.length === 0) return VERIFICATION_LAB_ENTRIES[0];
  const idx = Math.max(
    0,
    inCat.findIndex((e) => e.id === labId),
  );
  const nextIdx = (idx + delta + inCat.length) % inCat.length;
  return inCat[nextIdx];
}
