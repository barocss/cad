// Declarative MCP profile exposure policy for assembly, robot, and optimization tools (#4787).
// Pure TypeScript, zero heavy runtime imports (matches mcpProfiles.ts).

import type { McpProfileName, McpToolSideEffect } from './mcpProfiles.js';
import {
  BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS,
  createDefaultAutonomyToolRegistry,
  type AutonomyToolRegistry,
  type ToolRiskDescriptor,
  type ToolRiskTier,
} from '@barocss/cad-model/commands/autonomyPolicy';

export type McpPolicyDomain = 'assembly' | 'robot' | 'optimization' | 'manufacturing';

export interface McpToolExposurePolicy {
  readonly name: string;
  readonly domain: McpPolicyDomain;
  readonly profiles: readonly McpProfileName[];
  readonly sideEffect: McpToolSideEffect;
  readonly remoteAllowed: boolean;
}

export const MCP_DOMAIN_DEFAULT_PROFILES: Readonly<Record<McpPolicyDomain, readonly McpProfileName[]>> = {
  assembly: ['modeling', 'agent', 'full'],
  robot: ['agent', 'full'],
  optimization: ['verification', 'agent', 'full'],
  manufacturing: ['agent', 'full'],
};

const OPTIMIZATION_TOOL_NAMES = [
  'optimize_goal_seek',
  'optimize_multivariate',
  'optimize_pareto_sweep',
] as const;

const OPTIMIZATION_TOOL_POLICIES: readonly McpToolExposurePolicy[] = OPTIMIZATION_TOOL_NAMES.map(
  (name) => ({
    name,
    domain: 'optimization' as const,
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.optimization,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  }),
);

export const MCP_UNIFIED_TOOL_POLICIES: readonly McpToolExposurePolicy[] = [
  ...OPTIMIZATION_TOOL_POLICIES,
  {
    name: 'assembly_list_mates',
    domain: 'assembly',
    profiles: ['core', 'modeling', 'verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'assembly_add_mate',
    domain: 'assembly',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.assembly,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'assembly_insert_instance',
    domain: 'assembly',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.assembly,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'robot_list_joints',
    domain: 'robot',
    profiles: ['core', 'verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'robot_export_urdf',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'robot_sequence_declare',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'robot_sequence_verify',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'robot_continuum_query',
    domain: 'robot',
    profiles: ['core', 'verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'robot_ik',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'get_joints',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'forward_kinematics',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'link_inertia',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'gravity_torques',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'motion_torques',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'sweep_path',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'size_actuators',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'check_path',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'play_motion',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'set_pose',
    domain: 'robot',
    profiles: ['verification', 'agent', 'full'],
    sideEffect: 'read_only',
    remoteAllowed: true,
  },
  {
    name: 'set_joints',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'set_frames',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'set_waypoint',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'export_urdf',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'export_mjcf',
    domain: 'robot',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.robot,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
  {
    name: 'manufacturing_export',
    domain: 'manufacturing',
    profiles: MCP_DOMAIN_DEFAULT_PROFILES.manufacturing,
    sideEffect: 'write_scoped_path',
    remoteAllowed: true,
  },
];

const POLICY_BY_NAME: ReadonlyMap<string, McpToolExposurePolicy> = new Map(
  MCP_UNIFIED_TOOL_POLICIES.map((entry) => [entry.name, entry]),
);

export interface ToolExposureOptions {
  readonly remote?: boolean;
  readonly domain?: McpPolicyDomain;
}

export function getToolExposurePolicy(toolName: string): McpToolExposurePolicy | undefined {
  return POLICY_BY_NAME.get(toolName);
}

export function isToolExposedInProfile(
  toolName: string,
  profile: McpProfileName,
  options?: ToolExposureOptions,
): boolean {
  const policy = POLICY_BY_NAME.get(toolName);
  if (!policy) return false;
  if (options?.domain && policy.domain !== options.domain) return false;
  if (options?.remote === true && !policy.remoteAllowed) return false;
  return policy.profiles.includes(profile);
}

export function listExposedPolicyTools(
  profile: McpProfileName,
  options?: ToolExposureOptions,
): McpToolExposurePolicy[] {
  return MCP_UNIFIED_TOOL_POLICIES.filter((entry) => {
    if (options?.domain && entry.domain !== options.domain) return false;
    if (options?.remote === true && !entry.remoteAllowed) return false;
    return entry.profiles.includes(profile);
  });
}

export function verifyCatalogPolicyAlignment(catalogToolNames: readonly string[]): {
  readonly aligned: boolean;
  readonly missingInCatalog: readonly string[];
  readonly unmappedPolicyCandidates: readonly string[];
} {
  const catalogSet = new Set(catalogToolNames);
  const missingInCatalog = MCP_UNIFIED_TOOL_POLICIES
    .map((entry) => entry.name)
    .filter((name) => !catalogSet.has(name));
  const unmappedPolicyCandidates = catalogToolNames.filter(
    (name) =>
      (name.startsWith('optimize_') || name.startsWith('assembly_') || name.startsWith('robot_')) &&
      !POLICY_BY_NAME.has(name),
  );
  return {
    aligned: missingInCatalog.length === 0 && unmappedPolicyCandidates.length === 0,
    missingInCatalog,
    unmappedPolicyCandidates,
  };
}

const MCP_RISK_BY_NAME: ReadonlyMap<string, ToolRiskDescriptor> = new Map(
  BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS.map((entry) => [entry.name, entry]),
);

/** Returns the classified autonomy risk tier for a known MCP tool, or `undefined` if unclassified. */
export function getMcpToolRiskTier(toolName: string): ToolRiskTier | undefined {
  return MCP_RISK_BY_NAME.get(toolName)?.riskTier;
}

/** Builds a strict `AutonomyToolRegistry` preloaded with classified MCP & manufacturing tool risk tiers (#4973). */
export function createMcpAutonomyToolRegistry(): AutonomyToolRegistry {
  return createDefaultAutonomyToolRegistry();
}
