/**
 * Ultra-Compact DSL Spec (`barocss-cad spec [domain]`, MCP `barocss://script_spec` resource,
 * and `pnpm check:commands` alignment check — `barocss/cad#4927`).
 *
 * Keeps default base output strictly <= 1,000 tokens while providing domain drill-down
 * (`assembly`, `sheet`, `drawing`, `cae`, `queries`, `export`, `modeling`, `sketch`) and
 * single-command lookup (`--id <cmd>`).
 */
import { CHAT_COMMANDS, COMMAND_DOCS } from '@barocss/cad-agent/schemas';
import {
  cadCommandRegistry,
  suggestClosestIdentifier,
  type CadCommandMetadata,
} from '@barocss/cad-model/commands/commandRegistry';
import {
  buildScriptApiReference,
  lookupScriptCommand,
  verifyScriptApiReferenceAlignment,
  type ScriptApiAlignmentReport,
  type ScriptApiReference,
  type ScriptCommandParamSpec,
  type ScriptCommandSpec,
} from './scriptApiHelp.ts';
import { CliRefusalError } from './refusal.ts';

export const DSL_SPEC_SCHEMA = 'barocss-cad-dsl-spec' as const;
export const DSL_SPEC_VERSION = 1 as const;
export const DSL_SPEC_DEFAULT_TOKEN_BUDGET = 1000 as const;

export const DSL_SPEC_DOMAINS = [
  'core',
  'modeling',
  'sketch',
  'assembly',
  'sheet',
  'drawing',
  'cae',
  'queries',
  'export',
] as const;

export type DslSpecDomain = (typeof DSL_SPEC_DOMAINS)[number];

export const MCP_SCRIPT_SPEC_BASE_URI = 'barocss://script_spec' as const;

export interface DslSpecTokenEstimate {
  readonly bytes: number;
  readonly chars: number;
  readonly byteDiv4Tokens: number;
  readonly wordPunctTokens: number;
  /** Conservative upper estimate `max(byteDiv4Tokens, wordPunctTokens)` enforced <= 1,000 for base spec. */
  readonly estimatedTokens: number;
}

export interface DslSpecRenderOptions {
  readonly domain?: string;
  readonly id?: string;
  readonly json?: boolean;
}

export interface DslSpecRenderResult {
  readonly schema: typeof DSL_SPEC_SCHEMA;
  readonly version: typeof DSL_SPEC_VERSION;
  readonly mode: 'base' | 'domain' | 'command';
  readonly domain: DslSpecDomain | 'command';
  readonly commandId?: string;
  readonly text: string;
  readonly tokens: DslSpecTokenEstimate;
  readonly alignment: ScriptApiAlignmentReport;
  readonly commands: readonly ScriptCommandSpec[];
  readonly domains: readonly DslSpecDomain[];
}

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Conservative token estimator covering both BPE byte ratio and punctuation-heavy code tokens. */
export function estimateSpecTokens(text: string): DslSpecTokenEstimate {
  const bytes = Buffer.byteLength(text, 'utf8');
  const chars = text.length;
  const byteDiv4Tokens = Math.ceil(bytes / 4);
  const wordPunctTokens = text.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g)?.length ?? 0;
  return {
    bytes,
    chars,
    byteDiv4Tokens,
    wordPunctTokens,
    estimatedTokens: Math.max(byteDiv4Tokens, wordPunctTokens),
  };
}

function mapCategoryToDomain(category: CadCommandMetadata['category']): DslSpecDomain {
  switch (category) {
    case 'sketch':
      return 'sketch';
    case 'assembly':
      return 'assembly';
    case 'export':
      return 'export';
    case 'document':
      return 'core';
    default:
      return 'modeling';
  }
}

function registryMetadataToScriptCommandSpec(meta: CadCommandMetadata): ScriptCommandSpec {
  const requiredSet = new Set(meta.inputSchema.required ?? []);
  const params: ScriptCommandParamSpec[] = Object.entries(meta.inputSchema.properties ?? {}).map(
    ([name, prop]) => ({
      name,
      type: Array.isArray(prop.type) ? prop.type.join('|') : String(prop.type),
      required: requiredSet.has(name),
      ...(prop.description ? { description: prop.description } : {}),
    }),
  );
  const reqArgs = params
    .filter(p => p.required)
    .map(p => `${p.name}: ${p.type === 'number' ? '10' : p.type === 'boolean' ? 'true' : p.type === 'array' ? '[]' : '"..."'}`)
    .join(', ');
  return {
    id: meta.id,
    domain: mapCategoryToDomain(meta.category),
    summary: meta.description,
    params,
    returnsHandle: meta.category === 'sketch' ? 'sk_' : meta.category === 'solid' || meta.category === 'modify' ? 'body_' : 'doc_',
    example: `${meta.id}({ ${reqArgs} })`,
  };
}

/**
 * Builds the canonical `ScriptApiReference` synchronized 1:1 with `cadCommandRegistry`.
 * Used both by `barocss-cad spec` and by `pnpm check:commands` alignment verification.
 */
export function buildCanonicalScriptApiReference(): ScriptApiReference {
  const specs = cadCommandRegistry.list().map(registryMetadataToScriptCommandSpec);
  return buildScriptApiReference(specs);
}

/**
 * Verifies 100% alignment between the canonical `ScriptApiReference` used by `barocss-cad spec`
 * and the live registered `cadCommandRegistry` IDs.
 */
export function verifyCanonicalDslSpecAlignment(): ScriptApiAlignmentReport {
  const ref = buildCanonicalScriptApiReference();
  const liveIds = cadCommandRegistry.list().map(c => c.id);
  return verifyScriptApiReferenceAlignment(ref, liveIds);
}

const DOMAIN_SECTION_TEXT: Readonly<Record<Exclude<DslSpecDomain, 'core'>, string>> = Object.freeze({
  modeling: [
    '# barocss-cad spec: modeling',
    'Primitives: box({w,d,h,x?,y?,z?}) | cylinder({r,h,x?,y?,z?}) | sphere({r,x?,y?,z?}) | cone({r1,r2,h})',
    'Sketch+Solid: const s = feature({kind:"sketch",profile:"rectangle"|"circle"|"polygon",...}); feature({kind:"extrude",sketch:s,height,op?:"new"|"add"|"cut"})',
    'Revolve/Sweep: feature({kind:"revolve",sketch:s,angle:360}) | feature({kind:"sweep",profile,path})',
    'Modify: hole(face,{d,depth?,x,y,pat?:"row"|"grid"|"circle",pn?,pa?,pb?}) | fillet([edges],{radius,overflow?:"auto"}) | chamfer([edges],{distance})',
    'Shell/Draft: shell([openFaces],{thickness}) | draft([faces],{angle,neutral?}) | pattern_linear | pattern_circular',
    'Booleans: union([a,b]) | difference([target,tool]) | intersect([a,b]) (overlap mating solids 0.05-0.1mm before union)',
    'Direct/Tree: edit(handle,{k:v}) | remove(handle) | set_parameters({k:v}) | set_material({bodies,color|material})',
    'Example: const b=box({w:60,d:40,h:10}); hole(b.top,{d:6.6,x:15,y:20}); fillet([edge(b.top,b.side0)],{radius:2});',
  ].join('\n'),

  sketch: [
    '# barocss-cad spec: sketch',
    'Profiles (closed for solid extrude):',
    '  feature({kind:"sketch",profile:"rectangle",min:[x0,y0],max:[x1,y1],plane?:"xy"|"xz"|"yz"})',
    '  feature({kind:"sketch",profile:"circle",center:[cx,cy],radius:r,plane?:"xy"})',
    '  feature({kind:"sketch",profile:"polygon",points:[[x0,y0],[x1,y1],...],plane?:"xy"})',
    '  sketch.rectangle({widthMm,heightMm}) | sketch.circle({radiusMm}) | sketch.polygon({points})',
    'Rules: non-self-intersecting closed loop; revolve profiles must stay strictly on one side of axis (r >= 0).',
    'Example: const sk=feature({kind:"sketch",profile:"circle",center:[0,0],radius:15}); feature({kind:"extrude",sketch:sk,height:25});',
  ].join('\n'),

  assembly: [
    '# barocss-cad spec: assembly (pass allowAssembly: true in MCP eval_script/run_script)',
    'Parts: add_part({id,doc?|name?}) | place_part({part,id?,position:[x,y,z],rotation?:[rx,ry,rz]}) | lock_part({part})',
    'Mates: add_mate({kind:"coincident"|"concentric"|"distance"|"parallel"|"perpendicular"|"angle"|"gear"|"rack_pinion",a,b,offset?,angle?})',
    'Patterns/Cuts: pattern_part({part,count,step:[dx,dy,dz]}) | cut_parts({target,tool}) | add_assembly_step({...})',
    'Contacts: contact.enable_sets({enabled:true}) | contact.add_pair({a,b,kind?}) | contact.list({})',
    'Checks: barocss-cad eval asm.bcad --json (reports interferingPairs, minClearanceMm, ASSEMBLY_CLASH_AT_MATE)',
    'CLI: barocss-cad check asm.bcad --design-rules | barocss-cad audit asm.bcad',
  ].join('\n'),

  sheet: [
    '# barocss-cad spec: sheet (sheet metal)',
    'Commands: sheet-base / base-flange ({thickness,kFactor?,bendRadius?}), edge-flange ([edges],{length,angle?,bendRadius?,relief?})',
    'Hem/Jog/Tab: hem([edges],{style,length}) | corner-relief | unfold | fold | flat-pattern',
    'Parameters: thickness > 0, bendRadius >= thickness, kFactor in (0, 1) (default ~0.44 steel / 0.38 Al).',
    'Export: barocss-cad export part.bcad --format dxf --out flat.dxf (2D bend-line + contour DXF).',
  ].join('\n'),

  drawing: [
    '# barocss-cad spec: drawing (2D HLR projections & engineering sheets)',
    'Single-pass eval SVG: barocss-cad eval part.js --json --drawing-svg sheet.svg',
    'Full CLI exports: barocss-cad export part.bcad --format svg|dxf|pdf --out sheet.svg [--four-views] [--view front|top|right|iso]',
    'Options: --sheet-size A4|A3|ANSI-B --orientation landscape|portrait --no-hidden-lines',
    'Break Views: --break \'{"orientation":"vertical","start":20,"end":80,"gap":6,"style":"zigzag"|"curved"|"straight"}\'',
    'Checks: barocss-cad check part.bcad validates drawing projection & title-block/dimension rules.',
  ].join('\n'),

  cae: [
    '# barocss-cad spec: cae (FEA, Thermal, DFM, Tolerance)',
    'CLI / MCP Tools (--tools full):',
    '  analyze_fea: static structural stress, displacement, von Mises safety factor (supports fixed faces + force/pressure loads)',
    '  analyze_thermal: steady-state conduction/convection temperature distribution & max hotspot',
    '  analyze_dfm: printability/CNC/molding wall thickness, overhang, draft, undercut, hole-to-edge checks',
    '  analyze_tolerance: worst-case & RSS tolerance stack-up, Cpk, datum chain sensitivity',
    '  optimize_goal_seek | optimize_multivariate | optimize_pareto_sweep (LHS/NSGA-II knee selection)',
    'Workflow: barocss-cad eval part.js --json --out part.bcad -> run CAE check -> iterate parameters.',
  ].join('\n'),

  queries: [
    '# barocss-cad spec: queries (read-only script queries for branch-and-verify)',
    'volume(target?) -> number (mm^3) | mass(target?) -> number (g)',
    'bbox(target?) -> {min:[x,y,z],max:[x,y,z],width,depth,height,size:[w,d,h]}',
    'measure_distance(entityA, entityB) -> number (mm) | measure_angle(entityA, entityB) -> number (deg)',
    'feature_props(handle|id|idx) -> {id,index,kind,suppressed,body,volume,faceCount,edgeCount,params}',
    'face_props(faceHandle|name) -> {name,kind,area,normal,center,radius,body}',
    'requirements_check() -> {ok,pass,fail,unknown,hard_failing,failures}',
    'Example: const b=box({w:40,d:30,h:10}); if (volume(b) > 10000) { hole(b.top,{d:8,x:20,y:15}); }',
  ].join('\n'),

  export: [
    '# barocss-cad spec: export (single-pass & manufacturing deliverables)',
    'Single-pass eval exports (zero redundant evaluateDoc):',
    '  barocss-cad eval script.js --json --out part.bcad --step part.step --stl part.stl --glb part.glb --drawing-svg part.svg',
    'Standalone export: barocss-cad export part.bcad --format step|stl|glb|svg|dxf|pdf|png|turntable --out <file>',
    'Determinism: STEP uses pinned timestamp & self-reimport cross-validation; STL/GLB enforce post-tessellation mesh gates.',
    'Units: STEP/STL/DXF/SVG in mm; GLB in meters (glTF 2.0 spec).',
  ].join('\n'),
});

/**
 * Renders the ultra-compact base DSL cheat sheet (strictly <= 1,000 tokens).
 */
export function buildBaseDslSpecText(): string {
  return [
    '# barocss-cad DSL (barocss-cad-script-v1)',
    'Units: mm, deg | Axes: +X right, +Y back, +Z up | Atomic: any refusal rolls back all changes.',
    'Syntax: const only (no let/var/fn/while); for (const i of range(a,b,s)){}; if/else; ?:',
    'Math: sin/cos/tan(deg), sqrt, abs, min, max, round, floor, ceil, PI | Limits: 20k chars, 200 calls, 2k iters.',
    '',
    'Handles & Selectors:',
    '  f.top, f.bottom, f.cut, f.side0..N, f.side(k|"e3"), f.face(role), f.body, f.id',
    '  face({normal:[x,y,z], pick?:"max"|"min", on?:bodyKey, all?:true}) | edge(faceA, faceB)',
    '  body("b1") | node("f1"|idx) | ref(f, side?)',
    '',
    'Core Commands:',
    '  box({w,d,h,x?,y?,z?}) | cylinder({r,h,x?,y?,z?}) | sphere({r,x?,y?,z?}) | cone({r1,r2,h})',
    '  feature({kind:"sketch",profile:"rectangle"|"circle"|"polygon",...})',
    '  feature({kind:"extrude",sketch,height,op?:"new"|"add"|"cut"}) | feature({kind:"revolve"|"sweep",...})',
    '  hole(face,{d,depth?,x,y,pat?:"row"|"grid"|"circle",pn?,pa?,pb?})',
    '  fillet([edges],{radius,overflow?:"auto"}) | chamfer([edges],{distance}) | shell([openFaces],{thickness})',
    '  union([a,b]) | difference([target,tool]) | intersect([a,b]) (overlap 0.05-0.1mm to avoid kissing contact)',
    '  edit(handle,{k:v}) | remove(handle) | set_parameters({k:v}) | set_material({bodies,color|material})',
    '  requirements([{id,source,hard?,check}]) | brief({field:{value,basis}})',
    '',
    'Queries: volume(b?), mass(b?), bbox(b?), measure_distance(a,b), measure_angle(a,b), feature_props(f), face_props(face), requirements_check()',
    'Eval Loop: barocss-cad eval <script|doc|-> --json [--out f.bcad] [--step f.step] [--stl f.stl] [--glb f.glb] [--drawing-svg f.svg]',
    'NDJSON: {"kind":"body",...} -> {"kind":"hint",...} -> {"kind":"verdict",ok,exitCode,failureSignature}',
    'More: barocss-cad spec assembly|sheet|drawing|cae|queries|export|modeling|sketch | --id <cmd>',
  ].join('\n');
}

function renderSingleCommandSpec(
  cmdId: string,
  ref: ScriptApiReference,
  alignment: ScriptApiAlignmentReport,
): DslSpecRenderResult {
  const normalized = cmdId.trim();
  if (!normalized || FORBIDDEN_KEYS.has(normalized)) {
    throw new CliRefusalError({
      code: 'INVALID_SPEC_COMMAND',
      message: `Invalid command identifier "${cmdId}".`,
    });
  }

  // 1. Exact lookup in cadCommandRegistry-backed ScriptApiReference
  const fromRegistry = lookupScriptCommand(ref, normalized);
  if (fromRegistry) {
    const paramLines = fromRegistry.params.length > 0
      ? fromRegistry.params.map(p => `  - ${p.name}${p.required ? '' : '?'}: ${p.type}${p.description ? ` — ${p.description}` : ''}`)
      : ['  (no parameters)'];
    const text = [
      `# barocss-cad spec --id ${fromRegistry.id}`,
      `Domain: ${fromRegistry.domain} | Returns: ${fromRegistry.returnsHandle}`,
      `Summary: ${fromRegistry.summary}`,
      'Parameters:',
      ...paramLines,
      `Example: ${fromRegistry.example}`,
    ].join('\n');
    return {
      schema: DSL_SPEC_SCHEMA,
      version: DSL_SPEC_VERSION,
      mode: 'command',
      domain: 'command',
      commandId: fromRegistry.id,
      text,
      tokens: estimateSpecTokens(text),
      alignment,
      commands: [fromRegistry],
      domains: [...DSL_SPEC_DOMAINS],
    };
  }

  // 2. Lookup in chat/script COMMAND_DOCS or CHAT_COMMANDS (accept underscore or hyphen)
  const hyphenated = normalized.replace(/_/g, '-');
  const chatKnown = CHAT_COMMANDS.includes(hyphenated) ? hyphenated : CHAT_COMMANDS.includes(normalized) ? normalized : null;
  const docEntry = chatKnown && Object.prototype.hasOwnProperty.call(COMMAND_DOCS, chatKnown)
    ? COMMAND_DOCS[chatKnown]
    : Object.prototype.hasOwnProperty.call(COMMAND_DOCS, normalized)
      ? COMMAND_DOCS[normalized]
      : undefined;

  if (chatKnown || docEntry) {
    const resolvedId = chatKnown ?? normalized;
    const scriptFnName = resolvedId.replace(/-/g, '_');
    const params: ScriptCommandParamSpec[] = docEntry
      ? Object.entries(docEntry.values).map(([name, desc]) => ({
          name,
          type: 'number|string',
          required: false,
          description: desc,
        }))
      : [];
    const synthSpec: ScriptCommandSpec = {
      id: resolvedId,
      domain: 'modeling',
      summary: docEntry?.selection ?? `Script modeling command "${scriptFnName}".`,
      params,
      returnsHandle: 'f_',
      example: `${scriptFnName}({ ... })`,
    };
    const paramLines = params.length > 0
      ? params.map(p => `  - ${p.name}: ${p.description ?? p.type}`)
      : ['  (see modeling command values)'];
    const text = [
      `# barocss-cad spec --id ${resolvedId} (script call: ${scriptFnName})`,
      `Selection: ${docEntry?.selection ?? 'optional face/edge/body handle'}`,
      'Values:',
      ...paramLines,
      `Example: ${synthSpec.example}`,
    ].join('\n');
    return {
      schema: DSL_SPEC_SCHEMA,
      version: DSL_SPEC_VERSION,
      mode: 'command',
      domain: 'command',
      commandId: resolvedId,
      text,
      tokens: estimateSpecTokens(text),
      alignment,
      commands: [synthSpec],
      domains: [...DSL_SPEC_DOMAINS],
    };
  }

  const allIds = [...new Set([...ref.commands.map(c => c.id), ...CHAT_COMMANDS])];
  const suggestion = suggestClosestIdentifier(normalized, allIds);
  throw new CliRefusalError({
    code: 'UNKNOWN_SPEC_COMMAND',
    message: `Unknown command "${normalized}"${suggestion ? `. Did you mean "${suggestion}"?` : '.'}`,
    details: {
      id: normalized,
      ...(suggestion ? { suggestion } : {}),
      availableDomains: [...DSL_SPEC_DOMAINS],
    },
  });
}

/**
 * Renders the compact DSL spec for CLI `barocss-cad spec [domain] [--id <cmd>] [--json]`
 * and MCP `barocss://script_spec` resources.
 */
export function renderDslSpec(options: DslSpecRenderOptions = {}): DslSpecRenderResult {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new CliRefusalError({ code: 'INVALID_INPUT', message: 'Spec render options must be a plain object.' });
  }
  for (const key of Object.getOwnPropertyNames(options)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new CliRefusalError({ code: 'INVALID_INPUT', message: `Forbidden option key "${key}".` });
    }
  }

  const ref = buildCanonicalScriptApiReference();
  const alignment = verifyScriptApiReferenceAlignment(ref, cadCommandRegistry.list().map(c => c.id));

  if (options.id !== undefined) {
    if (typeof options.id !== 'string' || !options.id.trim()) {
      throw new CliRefusalError({ code: 'INVALID_SPEC_COMMAND', message: '--id requires a non-empty command name.' });
    }
    return renderSingleCommandSpec(options.id, ref, alignment);
  }

  if (options.domain === undefined || options.domain === '' || options.domain === 'core') {
    const text = buildBaseDslSpecText();
    return {
      schema: DSL_SPEC_SCHEMA,
      version: DSL_SPEC_VERSION,
      mode: 'base',
      domain: 'core',
      text,
      tokens: estimateSpecTokens(text),
      alignment,
      commands: ref.commands,
      domains: [...DSL_SPEC_DOMAINS],
    };
  }

  if (typeof options.domain !== 'string' || FORBIDDEN_KEYS.has(options.domain)) {
    throw new CliRefusalError({
      code: 'UNKNOWN_SPEC_DOMAIN',
      message: `Invalid spec domain "${String(options.domain)}". Valid domains: ${DSL_SPEC_DOMAINS.join(', ')}.`,
    });
  }

  const domainKey = options.domain.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(DOMAIN_SECTION_TEXT, domainKey)) {
    const suggestion = suggestClosestIdentifier(domainKey, [...DSL_SPEC_DOMAINS]);
    throw new CliRefusalError({
      code: 'UNKNOWN_SPEC_DOMAIN',
      message: `Unknown spec domain "${options.domain}"${suggestion ? `. Did you mean "${suggestion}"?` : '.'} Valid domains: ${DSL_SPEC_DOMAINS.join(', ')}.`,
      details: {
        domain: options.domain,
        validDomains: [...DSL_SPEC_DOMAINS],
        ...(suggestion ? { suggestion } : {}),
      },
    });
  }

  const typedDomain = domainKey as Exclude<DslSpecDomain, 'core'>;
  const domainCommands = ref.commands.filter(c => c.domain === typedDomain);
  const cmdSummaryLine = domainCommands.length > 0
    ? `\nRegistered commands (${domainCommands.length}): ${domainCommands.map(c => c.id).join(', ')}`
    : '';
  const text = `${DOMAIN_SECTION_TEXT[typedDomain]}${cmdSummaryLine}`;

  return {
    schema: DSL_SPEC_SCHEMA,
    version: DSL_SPEC_VERSION,
    mode: 'domain',
    domain: typedDomain,
    text,
    tokens: estimateSpecTokens(text),
    alignment,
    commands: domainCommands,
    domains: [...DSL_SPEC_DOMAINS],
  };
}

export interface McpScriptSpecResourceEntry {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: 'text/markdown';
}

/** Lists MCP resources exposed for ultra-compact DSL spec discovery (`resources/list`). */
export function listMcpScriptSpecResources(): readonly McpScriptSpecResourceEntry[] {
  return [
    {
      uri: MCP_SCRIPT_SPEC_BASE_URI,
      name: 'script_spec',
      description: 'Ultra-compact barocss-cad-script-v1 DSL specification (<= 1,000 tokens): units, axes, handles, selectors, core commands, and eval loop.',
      mimeType: 'text/markdown',
    },
    ...(['assembly', 'sheet', 'drawing', 'cae', 'queries', 'export', 'modeling', 'sketch'] as const).map(domain => ({
      uri: `${MCP_SCRIPT_SPEC_BASE_URI}/${domain}`,
      name: `script_spec_${domain}`,
      description: `Compact barocss-cad DSL domain reference for ${domain}.`,
      mimeType: 'text/markdown' as const,
    })),
  ];
}

/** Resolves an MCP `resources/read` URI (`barocss://script_spec`, `script_spec`, `barocss://script_spec/<domain>`, or `barocss://script_spec/cmd/<id>`). */
export function readMcpScriptSpecResource(uri: string): {
  readonly uri: string;
  readonly mimeType: 'text/markdown';
  readonly text: string;
} {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw new CliRefusalError({ code: 'INVALID_RESOURCE_URI', message: 'Resource URI must be a non-empty string.' });
  }
  const trimmed = uri.trim();
  if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new CliRefusalError({ code: 'INVALID_RESOURCE_URI', message: `Invalid resource URI "${uri}".` });
  }
  if (trimmed === MCP_SCRIPT_SPEC_BASE_URI || trimmed === 'script_spec' || trimmed === `${MCP_SCRIPT_SPEC_BASE_URI}/core`) {
    const rendered = renderDslSpec();
    return { uri: MCP_SCRIPT_SPEC_BASE_URI, mimeType: 'text/markdown', text: rendered.text };
  }
  const cmdPrefix = `${MCP_SCRIPT_SPEC_BASE_URI}/cmd/`;
  if (trimmed.startsWith(cmdPrefix)) {
    const id = trimmed.slice(cmdPrefix.length);
    const rendered = renderDslSpec({ id });
    return { uri: trimmed, mimeType: 'text/markdown', text: rendered.text };
  }
  const domainPrefix = `${MCP_SCRIPT_SPEC_BASE_URI}/`;
  if (trimmed.startsWith(domainPrefix)) {
    const domain = trimmed.slice(domainPrefix.length);
    if (!domain || domain.includes('/')) {
      throw new CliRefusalError({ code: 'UNKNOWN_RESOURCE_URI', message: `Unknown script_spec resource URI "${uri}".` });
    }
    const rendered = renderDslSpec({ domain });
    return { uri: trimmed, mimeType: 'text/markdown', text: rendered.text };
  }
  throw new CliRefusalError({
    code: 'UNKNOWN_RESOURCE_URI',
    message: `Unknown MCP resource URI "${uri}". Expected "${MCP_SCRIPT_SPEC_BASE_URI}" or "${MCP_SCRIPT_SPEC_BASE_URI}/<domain>".`,
  });
}
