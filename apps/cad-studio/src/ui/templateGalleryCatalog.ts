/**
 * Pure catalog metadata and search/category filtering for the visual Template Gallery Dialog.
 * Kept free of Vite-only `import.meta.glob` imports so unit tests can verify filtering and metadata cleanly.
 */

export type TemplateGalleryCategory = 'all' | 'parametric' | 'assemblies' | 'robots' | 'starters';

export type TemplatePreviewKind =
  | 'empty'
  | 'plate-hole'
  | 'flange-hub'
  | 'bulkhead'
  | 'heatsink'
  | 'manifold'
  | 'robot-arm'
  | 'piping-skid'
  | 'fairing'
  | 'mold'
  | 'diffuser'
  | 'shaft-bearing'
  | 'robot-2r'
  | 'robot-scara'
  | 'robot-6r'
  | 'robot-gantry'
  | 'robot-pantilt'
  | 'robot-gripper'
  | 'robot-fourbar'
  | 'robot-gear'
  | 'saved';

export interface TemplateGalleryCardMeta {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: Exclude<TemplateGalleryCategory, 'all'>;
  readonly primaryBadge: string;
  readonly secondaryBadge?: string;
  readonly previewKind: TemplatePreviewKind;
  readonly keywords?: readonly string[];
}

export interface TemplateCategoryTab {
  readonly id: TemplateGalleryCategory;
  readonly label: string;
}

export const TEMPLATE_CATEGORY_TABS: readonly TemplateCategoryTab[] = [
  { id: 'all', label: 'All' },
  { id: 'parametric', label: 'Parametric Parts' },
  { id: 'assemblies', label: 'Assemblies' },
  { id: 'robots', label: 'Samples · Robots' },
  { id: 'starters', label: 'Starters & Saved' },
];

const NAMED_METADATA: Readonly<Record<string, Omit<TemplateGalleryCardMeta, 'id' | 'name' | 'description'>>> = {
  'Empty part': {
    category: 'starters',
    primaryBadge: 'Starter',
    secondaryBadge: 'Blank XY',
    previewKind: 'empty',
    keywords: ['blank', 'new', 'sketch', 'empty'],
  },
  'Plate with a hole': {
    category: 'starters',
    primaryBadge: 'Starter',
    secondaryBadge: '1 solid',
    previewKind: 'plate-hole',
    keywords: ['bracket', 'plate', 'hole', 'starter'],
  },
  'CNC Bearing Flange Hub': {
    category: 'parametric',
    primaryBadge: '6 params · CNC',
    secondaryBadge: 'ISO 608',
    previewKind: 'flange-hub',
    keywords: ['flange', 'bearing', 'hub', 'cnc', 'bolt', 'machining'],
  },
  'Aerospace Ribbed Bulkhead': {
    category: 'parametric',
    primaryBadge: '6 params · Shell',
    secondaryBadge: 'Ribbed',
    previewKind: 'bulkhead',
    keywords: ['aerospace', 'bulkhead', 'rib', 'shell', 'frame', 'structural'],
  },
  'Finned Thermal Heatsink': {
    category: 'parametric',
    primaryBadge: '6 params · Pattern',
    secondaryBadge: '8 fins',
    previewKind: 'heatsink',
    keywords: ['heatsink', 'thermal', 'fin', 'cooling', 'extrusion'],
  },
  '3D Swept Curved Manifold': {
    category: 'parametric',
    primaryBadge: '5 params · Sweep',
    secondaryBadge: 'Dual 90°',
    previewKind: 'manifold',
    keywords: ['pipe', 'manifold', 'sweep', 'elbow', 'flange', 'tube'],
  },
  '6-DOF Industrial Robot Arm': {
    category: 'assemblies',
    primaryBadge: '7 solids · Assembly',
    secondaryBadge: '6-DOF',
    previewKind: 'robot-arm',
    keywords: ['robot', 'arm', 'ur5', 'industrial', 'articulated', 'wrist'],
  },
  'Process Plant Piping & HVAC Skid': {
    category: 'assemblies',
    primaryBadge: '52 solids · NURBS',
    secondaryBadge: 'Piping Skid',
    previewKind: 'piping-skid',
    keywords: ['piping', 'skid', 'hvac', 'plant', 'pump', 'vessel', 'elbow'],
  },
  'CFRP Aerospace Nose Fairing': {
    category: 'assemblies',
    primaryBadge: '11 solids · Loft',
    secondaryBadge: 'NURBS Dome',
    previewKind: 'fairing',
    keywords: ['aerospace', 'cfrp', 'fairing', 'nose', 'cone', 'loft', 'composite'],
  },
  '4-Body Injection Mold Tooling': {
    category: 'assemblies',
    primaryBadge: '4 solids · Tooling',
    secondaryBadge: 'Core & Cavity',
    previewKind: 'mold',
    keywords: ['mold', 'injection', 'cavity', 'core', 'slider', 'tooling'],
  },
  'QRD Skyline Acoustic Diffuser': {
    category: 'assemblies',
    primaryBadge: '54 solids · 7×7',
    secondaryBadge: '61-node DAG',
    previewKind: 'diffuser',
    keywords: ['acoustic', 'diffuser', 'qrd', 'skyline', 'panel', 'array'],
  },
  'Coaxial Shaft–Bearing Stack': {
    category: 'assemblies',
    primaryBadge: '5 solids · Fit',
    secondaryBadge: '6204 Bearing',
    previewKind: 'shaft-bearing',
    keywords: ['shaft', 'bearing', 'coaxial', 'tolerance', 'snap ring', 'housing'],
  },
};

const ROBOT_PREVIEW_BY_ID: Readonly<Record<string, { previewKind: TemplatePreviewKind; badge: string }>> = {
  'arm-2r': { previewKind: 'robot-2r', badge: '2R Planar' },
  'scara': { previewKind: 'robot-scara', badge: '4-Axis SCARA' },
  'arm-6r': { previewKind: 'robot-6r', badge: '6R Chain' },
  'gantry-ppp': { previewKind: 'robot-gantry', badge: '3-Axis XYZ' },
  'pan-tilt': { previewKind: 'robot-pantilt', badge: '2-Axis Head' },
  'gripper': { previewKind: 'robot-gripper', badge: 'Gear Coupled' },
  'four-bar': { previewKind: 'robot-fourbar', badge: '1-DOF Loop' },
  'gear-joint': { previewKind: 'robot-gear', badge: '20:30 Gear' },
};

export function templateMetaForEntry(
  name: string,
  description: string | undefined,
  fallbackCategory: Exclude<TemplateGalleryCategory, 'all'>,
): TemplateGalleryCardMeta {
  const known = NAMED_METADATA[name];
  if (known) {
    return {
      id: `${known.category}:${name}`,
      name,
      description: description ?? '',
      ...known,
    };
  }
  return {
    id: `${fallbackCategory}:${name}`,
    name,
    description: description ?? (fallbackCategory === 'starters' ? 'Saved locally in this browser' : 'Parametric CAD template'),
    category: fallbackCategory,
    primaryBadge: fallbackCategory === 'starters' ? 'Saved' : fallbackCategory === 'parametric' ? 'Parametric' : 'Assembly',
    previewKind: fallbackCategory === 'starters' ? 'saved' : fallbackCategory === 'parametric' ? 'flange-hub' : 'robot-arm',
  };
}

export function templateMetaForRobot(id: string, title: string, about: string): TemplateGalleryCardMeta {
  const visual = ROBOT_PREVIEW_BY_ID[id] ?? { previewKind: 'robot-6r' as const, badge: 'Robot Sample' };
  return {
    id: `robot:${id}`,
    name: title,
    description: about,
    category: 'robots',
    primaryBadge: visual.badge,
    secondaryBadge: 'Motion Demo',
    previewKind: visual.previewKind,
    keywords: ['robot', 'kinematics', 'joint', 'motion', id],
  };
}

export function filterTemplateGalleryItems<T extends Pick<TemplateGalleryCardMeta, 'name' | 'description' | 'category' | 'primaryBadge' | 'secondaryBadge' | 'keywords'>>(
  items: readonly T[],
  category: TemplateGalleryCategory,
  query: string,
): T[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return items.filter(item => {
    if (category !== 'all' && item.category !== category) return false;
    if (!tokens.length) return true;
    const haystack = [
      item.name,
      item.description,
      item.primaryBadge,
      item.secondaryBadge ?? '',
      item.category,
      ...(item.keywords ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every(tok => haystack.includes(tok));
  });
}

export function countTemplateCategories(
  items: readonly Pick<TemplateGalleryCardMeta, 'category'>[],
): Record<TemplateGalleryCategory, number> {
  const counts: Record<TemplateGalleryCategory, number> = {
    all: items.length,
    parametric: 0,
    assemblies: 0,
    robots: 0,
    starters: 0,
  };
  for (const item of items) {
    counts[item.category]++;
  }
  return counts;
}
