export type AutonomyLevel = 1 | 2 | 3 | 4;

export interface AutonomyMode {
  readonly level: AutonomyLevel;
  readonly code: `L${AutonomyLevel}`;
  readonly label: string;
  readonly description: string;
  readonly tooltip: string;
}

export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = 2;

const MODE_SPECS: readonly {
  readonly level: AutonomyLevel;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    level: 1,
    label: 'Review All',
    description: 'Every change opens as a 3D diff proposal for approval',
  },
  {
    level: 2,
    label: 'Smart Copilot',
    description: 'Edits single feature/parameter values directly; structural changes become proposals',
  },
  {
    level: 3,
    label: 'Auto-Build Safe',
    description: 'Auto-accepts low/medium-risk proposals that keep all hard requirements passing',
  },
  {
    level: 4,
    label: 'Autonomous Spec-Guard',
    description: 'Auto-accepts proposals breaking no hard requirement (assemblies/drawings/locked parts still require approval)',
  },
] as const;

export const AUTONOMY_MODES: readonly AutonomyMode[] = MODE_SPECS.map(spec => {
  const code = `L${spec.level}` as const;
  return {
    ...spec,
    code,
    tooltip: `${spec.label} (${code}) · ${spec.description}`,
  };
});

export function normalizeAutonomyLevel(value: unknown): AutonomyLevel {
  const n = typeof value === 'number' ? value : Number(value);
  if (n === 1 || n === 2 || n === 3 || n === 4) return n;
  return DEFAULT_AUTONOMY_LEVEL;
}

export function autonomyModeOf(level: number): AutonomyMode {
  return AUTONOMY_MODES[normalizeAutonomyLevel(level) - 1];
}

export function formatAutonomyLabel(level: number): string {
  return autonomyModeOf(level).label;
}

export function formatAutonomyTooltip(level: number): string {
  return autonomyModeOf(level).tooltip;
}
