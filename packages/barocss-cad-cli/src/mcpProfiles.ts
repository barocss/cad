// Named MCP profile hierarchy, isolated local-only profile, and scoped token authorization (#3707).
// Pure TypeScript with zero heavy runtime imports.

export const MCP_PROFILE_NAMES = [
  'core',
  'modeling',
  'verification',
  'agent',
  'full',
  'local_isolated',
] as const;

export type McpProfileName = (typeof MCP_PROFILE_NAMES)[number];

export type McpToolSideEffect = 'read_only' | 'write_scoped_path' | 'destructive';

export interface McpProfileToolEntry {
  readonly name: string;
  readonly profiles: readonly McpProfileName[];
  readonly sideEffect: McpToolSideEffect;
  readonly localOnly?: boolean;
  readonly egress?: 'none' | 'external_image' | 'local_exec' | 'local_file';
  readonly schemaJson: string;
  readonly unavailableReason?: string;
}

export const MCP_PROFILE_REFUSAL_CODES = {
  UNKNOWN_PROFILE: 'MCP_PROFILE_UNKNOWN',
  LOCAL_ONLY_FORBIDDEN: 'MCP_LOCAL_ONLY_FORBIDDEN',
  TOOL_NOT_IN_PROFILE: 'MCP_TOOL_NOT_IN_PROFILE',
  SCOPE_DENIED: 'MCP_SCOPE_DENIED',
  OVERWRITE_FLAG_REQUIRED: 'MCP_OVERWRITE_FLAG_REQUIRED',
  BINARY_INLINE_FORBIDDEN: 'MCP_BINARY_INLINE_FORBIDDEN',
  TOOL_UNAVAILABLE: 'MCP_TOOL_UNAVAILABLE',
} as const;

export type McpProfileRefusalCode =
  (typeof MCP_PROFILE_REFUSAL_CODES)[keyof typeof MCP_PROFILE_REFUSAL_CODES];

export interface McpProfileRefusal {
  readonly code: McpProfileRefusalCode;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export const MAX_INLINE_TEXT_BYTES = 64 * 1024;
const BINARY_EXTENSIONS_RE = /\.(step|stp|stl|obj|glb|gltf|iges|igs|bcad)$/i;

export interface ResolveProfileOptions {
  readonly remote?: boolean;
  readonly allowedScopes?: readonly string[];
}

export interface ProfileContextCost {
  readonly profile: McpProfileName;
  readonly toolCount: number;
  readonly schemaBytes: number;
  readonly estimatedTokens: number;
  readonly toolNames: readonly string[];
}

export function isValidMcpProfileName(name: string): name is McpProfileName {
  return (MCP_PROFILE_NAMES as readonly string[]).includes(name);
}

/**
 * Resolve visible tools for a named profile.
 * - Isolated local-only tools (`localOnly: true` or `profiles` only containing `local_isolated`)
 *   are NEVER included in `full` or any remote (`remote: true`) listing.
 * - When `allowedScopes` is provided, returns `profileTools ∩ allowedScopes`.
 */
export function resolveVisibleTools(
  catalog: readonly McpProfileToolEntry[],
  profile: McpProfileName,
  options?: ResolveProfileOptions,
): McpProfileToolEntry[] {
  const remote = options?.remote === true;
  const scopeSet = options?.allowedScopes ? new Set(options.allowedScopes) : null;

  return catalog.filter((tool) => {
    if (tool.unavailableReason) return false;
    const isIsolated = tool.localOnly === true || (tool.profiles.length === 1 && tool.profiles[0] === 'local_isolated');
    if (remote && isIsolated) return false;
    if (profile === 'full') {
      if (isIsolated) return false;
    } else if (!tool.profiles.includes(profile)) {
      return false;
    }
    if (scopeSet && !scopeSet.has(tool.name)) return false;
    return true;
  });
}

export function measureProfileContextCost(
  catalog: readonly McpProfileToolEntry[],
  profile: McpProfileName,
  options?: ResolveProfileOptions,
): ProfileContextCost {
  const visible = resolveVisibleTools(catalog, profile, options);
  const schemaBytes = visible.reduce((sum, tool) => sum + tool.schemaJson.length, 0);
  return {
    profile,
    toolCount: visible.length,
    schemaBytes,
    estimatedTokens: Math.ceil(schemaBytes / 4),
    toolNames: visible.map((t) => t.name),
  };
}

export function reportCapabilities(
  catalog: readonly McpProfileToolEntry[],
  profile: McpProfileName,
  options?: ResolveProfileOptions,
): {
  readonly profile: McpProfileName;
  readonly available: readonly string[];
  readonly unavailable: readonly { readonly name: string; readonly reason: string }[];
} {
  const available = resolveVisibleTools(catalog, profile, options).map((t) => t.name);
  const unavailable = catalog
    .filter((t) => Boolean(t.unavailableReason))
    .map((t) => ({ name: t.name, reason: t.unavailableReason as string }));
  return { profile, available, unavailable };
}

export function assertNoBinaryInlinePayload(
  args: Record<string, unknown>,
): { ok: true } | { ok: false; refusal: McpProfileRefusal } {
  const content = args.inlineContent;
  const filename = typeof args.filename === 'string' ? args.filename : '';
  if (typeof content === 'string') {
    if (BINARY_EXTENSIONS_RE.test(filename) && content.length > 0) {
      return {
        ok: false,
        refusal: {
          code: MCP_PROFILE_REFUSAL_CODES.BINARY_INLINE_FORBIDDEN,
          message: `Refusing to inline binary CAD file "${filename}" in MCP context.`,
          details: { filename, bytes: content.length },
        },
      };
    }
    if (content.length > MAX_INLINE_TEXT_BYTES) {
      return {
        ok: false,
        refusal: {
          code: MCP_PROFILE_REFUSAL_CODES.BINARY_INLINE_FORBIDDEN,
          message: `Inline payload (${content.length} bytes) exceeds ${MAX_INLINE_TEXT_BYTES}-byte context limit.`,
          details: { bytes: content.length, maxBytes: MAX_INLINE_TEXT_BYTES },
        },
      };
    }
  }
  return { ok: true };
}

export function authorizeToolInvocation(
  catalog: readonly McpProfileToolEntry[],
  profile: string,
  toolName: string,
  args: Record<string, unknown>,
  options?: ResolveProfileOptions,
): { ok: true; tool: McpProfileToolEntry } | { ok: false; refusal: McpProfileRefusal } {
  if (!isValidMcpProfileName(profile)) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.UNKNOWN_PROFILE,
        message: `Unknown MCP profile "${profile}".`,
        details: { profile, validProfiles: MCP_PROFILE_NAMES },
      },
    };
  }
  const tool = catalog.find((t) => t.name === toolName);
  if (!tool) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.TOOL_NOT_IN_PROFILE,
        message: `Tool "${toolName}" is not registered in profile "${profile}".`,
        details: { profile, toolName },
      },
    };
  }
  if (tool.unavailableReason) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.TOOL_UNAVAILABLE,
        message: `Tool "${toolName}" is currently unavailable: ${tool.unavailableReason}`,
        details: { toolName, reason: tool.unavailableReason },
      },
    };
  }
  const isIsolated = tool.localOnly === true || (tool.profiles.length === 1 && tool.profiles[0] === 'local_isolated');
  if ((options?.remote === true || profile === 'full') && isIsolated) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.LOCAL_ONLY_FORBIDDEN,
        message: `Tool "${toolName}" belongs to the isolated local-only profile and cannot be invoked from "${profile}" or remote MCP.`,
        details: { profile, toolName, remote: options?.remote === true },
      },
    };
  }
  if (profile !== 'full' && !tool.profiles.includes(profile)) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.TOOL_NOT_IN_PROFILE,
        message: `Tool "${toolName}" is not exposed in profile "${profile}".`,
        details: { profile, toolName },
      },
    };
  }
  if (options?.allowedScopes && !options.allowedScopes.includes(toolName)) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.SCOPE_DENIED,
        message: `Caller token does not grant scope for tool "${toolName}".`,
        details: { toolName },
      },
    };
  }
  if (tool.sideEffect === 'destructive' && args.overwrite !== true) {
    return {
      ok: false,
      refusal: {
        code: MCP_PROFILE_REFUSAL_CODES.OVERWRITE_FLAG_REQUIRED,
        message: `Destructive tool "${toolName}" requires explicit overwrite: true.`,
        details: { toolName },
      },
    };
  }
  const inlineCheck = assertNoBinaryInlinePayload(args);
  if (!inlineCheck.ok) return inlineCheck;
  return { ok: true, tool };
}
