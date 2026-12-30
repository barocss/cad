/**
 * Structured Kernel, Grammar, Shader, Decompile, PBR & Assembly Capability/Limits Registry
 * (`cad_query_limits` / MCP `describe` action `query_limits` / CLI `query-limits` — `barocss/cad#6220`).
 *
 * Pure TypeScript with zero heavy runtime imports.
 */
import { CliRefusalError } from './refusal.ts';

export const KERNEL_LIMITS_SCHEMA = 'barocss-cad-kernel-limits' as const;
export const KERNEL_LIMITS_VERSION = 1 as const;

export const KERNEL_LIMIT_DOMAINS = [
  'kernel',
  'grammar',
  'shader',
  'decompile',
  'pbr',
  'assembly',
] as const;

export type KernelLimitDomain = (typeof KERNEL_LIMIT_DOMAINS)[number];

export const KERNEL_LIMIT_STATUSES = [
  'supported',
  'limited',
  'unsupported',
] as const;

export type KernelLimitStatus = (typeof KERNEL_LIMIT_STATUSES)[number];

export interface KernelLimitEntry {
  readonly id: string;
  readonly domain: KernelLimitDomain;
  readonly status: KernelLimitStatus;
  readonly summary: string;
  readonly workaround: string;
  readonly relatedIssues: readonly string[];
  readonly keywords: readonly string[];
}

export interface QueryKernelLimitsInput {
  readonly query?: string;
  readonly domain?: KernelLimitDomain;
  readonly status?: KernelLimitStatus;
}

export interface QueryKernelLimitsReport {
  readonly schema: typeof KERNEL_LIMITS_SCHEMA;
  readonly version: typeof KERNEL_LIMITS_VERSION;
  readonly ok: true;
  readonly filters: {
    readonly query: string | null;
    readonly domain: KernelLimitDomain | null;
    readonly status: KernelLimitStatus | null;
  };
  readonly totalRegistered: number;
  readonly matchCount: number;
  readonly countsByStatus: Readonly<Record<KernelLimitStatus, number>>;
  readonly entries: readonly KernelLimitEntry[];
}

const VALID_DOMAINS = new Set<string>(KERNEL_LIMIT_DOMAINS);
const VALID_STATUSES = new Set<string>(KERNEL_LIMIT_STATUSES);

/**
 * Authoritative registry of BaroCSS CAD kernel, DSL grammar, shader/PBR, decompiler,
 * and assembly capabilities and active limits (`#6220`).
 */
export const KERNEL_LIMITS_REGISTRY: readonly KernelLimitEntry[] = Object.freeze([
  // --- Fixed / Supported capabilities ---
  Object.freeze({
    id: 'sweep-profile-offset',
    domain: 'kernel',
    status: 'supported',
    summary: 'Explicit 2D/3D sweep profile offsets relative to the path start are preserved analytically without re-centering.',
    workaround: 'Place the sweep profile at the intended offset relative to the path start; verify Gate G0 round-trip volRelErr <= 1e-6.',
    relatedIssues: Object.freeze(['#6212', '#6217']),
    keywords: Object.freeze(['sweep', 'profile', 'offset', 'path', 'pipe', 'tube', 'extrude']),
  }),
  Object.freeze({
    id: 'open-arc-decompile',
    domain: 'decompile',
    status: 'supported',
    summary: 'Open circular arc and mixed-curve sketch paths decompile cleanly without midpoint or radius divergence.',
    workaround: 'Run inspect_part Gate G0 round-trip check after editing open-arc sweep paths to confirm volRelErr <= 1e-6 and degradedOps=[].',
    relatedIssues: Object.freeze(['#6213']),
    keywords: Object.freeze(['arc', 'open-arc', 'decompile', 'roundtrip', 'sketch', 'sweep', 'curve']),
  }),
  Object.freeze({
    id: 'rt-leather-wire-mesh',
    domain: 'shader',
    status: 'supported',
    summary: 'WebGPU RT leather_grain micro-bump filtering and perforated wire_mesh alpha transmission are supported with specular AA.',
    workaround: 'Validate dark leather and fine grille hero regions with compare_crops Gate G3 (|rtLuma - ptLuma| <= 12, rtPtHfRatio <= 1.35).',
    relatedIssues: Object.freeze(['#6214']),
    keywords: Object.freeze(['leather', 'leather_grain', 'wire_mesh', 'grille', 'perforated', 'rt', 'shader', 'mesh']),
  }),
  Object.freeze({
    id: 'cots-hardware-macros',
    domain: 'grammar',
    status: 'supported',
    summary: 'Built-in COTS mechanical macros (bearings, fasteners, couplings, o-rings, retaining rings, gears — #6135) and documented primitive/placement helpers (tube, annulus, clamp_ring, panel_socket, mirror=yz — #6215) compile deterministically.',
    workaround: 'Prefer standard library macros and documented BaroCAD primitives over hand-rolled placeholder cylinders for bearings, bolts, rings, and sockets.',
    relatedIssues: Object.freeze(['#6135', '#6215']),
    keywords: Object.freeze(['macro', 'cots', 'bearing', 'fastener', 'bolt', 'oring', 'gear', 'hardware', 'tube', 'annulus', 'clamp_ring', 'panel_socket']),
  }),
  Object.freeze({
    id: 'barocad-roundtrip-v10',
    domain: 'decompile',
    status: 'supported',
    summary: 'BaroCAD v10 solid, sketch, assembly, and simulation study trees support deterministic compile/decompile round-trip verification.',
    workaround: 'Gate every part with inspect_part G0 (manifold=true, roundTrip.ok=true, volRelErr <= 1e-6, degradedOps=[]).',
    relatedIssues: Object.freeze(['#5554', '#5560', '#6220']),
    keywords: Object.freeze(['barocad', 'decompile', 'compile', 'roundtrip', 'study', 'v10']),
  }),
  Object.freeze({
    id: 'assembly-mate-contact-check',
    domain: 'assembly',
    status: 'supported',
    summary: 'Analytic B-Rep intersection volume, exact cylindrical bore clearance, and contact-graph connected-component air-gap measurement verify mating pairs and floating/disconnected sub-assemblies without false air_gap_exceeded failures on non-adjacent stacked pairs.',
    workaround: 'Run measure_joints Gate G1 across the assembly (airGapMm <= 0.25 mm, overlapMm3 <= 0.001 mm³, floatingPartCount === 0); pass explicit pairs when asserting direct clearance between non-adjacent bodies.',
    relatedIssues: Object.freeze(['#6220', '#6233', '#6263', '#6278']),
    keywords: Object.freeze(['mate', 'joint', 'contact', 'clearance', 'air_gap', 'overlap', 'interference', 'assembly', 'floating', 'stacked', 'auto-adjacent']),
  }),
  Object.freeze({
    id: 'scale-ticks-planar-at-uv',
    domain: 'grammar',
    status: 'supported',
    summary: 'scale_ticks supports face=curved (default), face=conical, and face=planar with explicit at=[u, v] 2D face-local offset placement across all 6 faces, dual dials, rotated bodies, and lossless decompile round-trip.',
    workaround: 'Use face=curved for cylindrical dials or face=planar with at=[u, v] for offset planar gauges; verify Gate G0 round-trip volRelErr <= 1e-6.',
    relatedIssues: Object.freeze(['#6220', '#6234']),
    keywords: Object.freeze(['scale_ticks', 'ticks', 'dial', 'planar', 'curved', 'uv', 'engrave', 'decal', 'grammar']),
  }),
  Object.freeze({
    id: 'nested-double-transmission-rt',
    domain: 'shader',
    status: 'supported',
    summary: 'Nested double-transmission dielectric volumes (e.g., espresso/water inside thick glass walls) are supported in WebGPU RT via computeTransmissiveNestRoles, Beer-Lambert 0.002 transmittance floor, and analytic ellipsoid chord length restoring liquid saturation and meniscus parity with PT.',
    workaround: 'Keep liquid volume inset by >= 0.05 mm inside the inner glass wall (no solid overlap) and verify hero glass/liquid ROIs with compare_crops Gate G3.',
    relatedIssues: Object.freeze(['#6220', '#6238']),
    keywords: Object.freeze(['glass', 'liquid', 'transmission', 'refraction', 'nested', 'dielectric', 'meniscus', 'beer-lambert', 'saturation', 'rt', 'pt']),
  }),
  Object.freeze({
    id: 'tilted-front-pt-glass-reflection',
    domain: 'pbr',
    status: 'supported',
    summary: 'Smooth uncoated tilted-front planar display glass under HDR studio-warm lighting eliminates PT milky veil via grazing-released anti-glare soft-knee compression while preserving grazing Fresnel reflections.',
    workaround: 'Inspect hero tilted glass ROIs via compare_crops Gate G3 (maxLumaDiff <= 12.0, maxHfRatio <= 1.35) and align roughness/IOR/specularLevel across RT and PT materials.',
    relatedIssues: Object.freeze(['#6220', '#6238']),
    keywords: Object.freeze(['glass', 'tilted', 'reflection', 'veil', 'anti-glare', 'display', 'pbr', 'luma', 'drift', 'pt', 'rt', 'grazing']),
  }),
  Object.freeze({
    id: 'loft-fillet-shell',
    domain: 'kernel',
    status: 'supported',
    summary: 'Rolling-ball NURBS loft -> fillet -> shell chaining is supported when shell wall thickness t < fillet radius r; requests with t >= r fail closed with [OFFSET_FOLDS] refusal instead of producing self-intersecting offset cavities.',
    workaround: 'Keep shell thickness t strictly smaller than fillet radius r when chaining loft -> fillet -> shell, or shell before applying outer fillets; verify Gate G0/G2 with inspect_part.',
    relatedIssues: Object.freeze(['#4942', '#6239']),
    keywords: Object.freeze(['loft', 'fillet', 'shell', 'nurbs', 'offset_folds', 'rolling-ball', 'chaining', 'curved']),
  }),
  Object.freeze({
    id: 'dual-studio-glass-metal-env',
    domain: 'pbr',
    status: 'supported',
    summary: 'Dual studio glass/metal environment lighting provides calibrated specular reflections for transparent dielectrics and brushed/anodized metals across RT and PT renderers.',
    workaround: 'Select studio-warm or dual studio presets for hero glass/metal products and verify RT/PT luminance parity via compare_crops Gate G3.',
    relatedIssues: Object.freeze(['#6264']),
    keywords: Object.freeze(['studio', 'environment', 'ibl', 'glass', 'metal', 'dual', 'reflection', 'pbr', 'lighting']),
  }),
  Object.freeze({
    id: 'wood-grain-3d-cathedral',
    domain: 'shader',
    status: 'supported',
    summary: '3D procedural cathedral wood_grain shader evaluates continuous growth rings and end-grain transitions in object space without UV seams on curved or chamfered solids.',
    workaround: 'Assign wood_grain material parameters with explicit grain scale and axis orientation; verify visual grain continuity with compare_crops.',
    relatedIssues: Object.freeze(['#6264']),
    keywords: Object.freeze(['wood', 'wood_grain', 'cathedral', 'grain', '3d', 'procedural', 'shader', 'pbr', 'material']),
  }),
  Object.freeze({
    id: 'reverse-cad-metrology-edges-knolling',
    domain: 'assembly',
    status: 'supported',
    summary: 'Reverse-CAD verification suite supports single-view metrology (quadratic vignette foreground, unconstrained telephoto pinhole camera, aperture ellipse 3D axis, cylinder surface generator), 1px RGB + R-B chroma inner/outer edge overlay with RT/PT luma/speckle ratios, floating-part air_gap gates, and single-part exploded Knolling catalogs.',
    workaround: 'Use image.metrology_solve / compare_crops (1px RGB+chroma edge overlay) / assembly.measure_joints / assembly.knolling_catalog for full photo-to-CAD signoff.',
    relatedIssues: Object.freeze(['#6263', '#6278']),
    keywords: Object.freeze(['metrology', 'reverse-cad', 'knolling', 'edge', 'chroma', 'overlay', 'vignette', 'pinhole', 'ellipse', 'speckle', 'compare_crops']),
  }),
  Object.freeze({
    id: 'anisotropic-flat-strap-sweep-corner-r',
    domain: 'kernel',
    status: 'supported',
    summary: 'Anisotropic flat-strap sweeps with corner_r and G1 rounded-loop curvature guards preserve thin rectangular strap orientation without frame twist or inner-bend self-intersection.',
    workaround: 'Keep bend corner_r strictly greater than half the strap thickness along the bend normal and verify Gate G0 manifold + roundTrip.ok.',
    relatedIssues: Object.freeze(['#6265']),
    keywords: Object.freeze(['sweep', 'strap', 'flat-strap', 'anisotropic', 'corner_r', 'g1', 'rounded-loop', 'bend', 'kernel']),
  }),
  Object.freeze({
    id: 'loft-corner-r-shell',
    domain: 'kernel',
    status: 'supported',
    summary: 'Lofting corner_r rounded profiles followed by shell hollowing generates watertight thin-walled curved housings without face folding or seam splits.',
    workaround: 'Ensure shell wall thickness stays strictly below the minimum section corner_r across all loft profiles and verify Gate G0 manifold.',
    relatedIssues: Object.freeze(['#6272']),
    keywords: Object.freeze(['loft', 'corner_r', 'shell', 'hollow', 'housing', 'rounded', 'thin-wall', 'kernel']),
  }),
  Object.freeze({
    id: 'open-straight-line-sweep-smooth',
    domain: 'grammar',
    status: 'supported',
    summary: 'Open straight move+line sketch chains support sweep smooth=true via automatic smooth polyline spine construction, while open chains containing arc or bezier segments remain explicitly refused.',
    workaround: 'Use open move+line chains or explicit path [[...]] polylines with smooth=true; omit smooth=true on mixed open arc/bezier chains.',
    relatedIssues: Object.freeze(['#6273', '#6275']),
    keywords: Object.freeze(['sweep', 'smooth', 'open', 'line', 'move', 'polyline', 'chain', 'grammar']),
  }),
  Object.freeze({
    id: 'barocad-robot-usd-multi-convex',
    domain: 'assembly',
    status: 'supported',
    summary: '.barocad mate graphs lower directly to doc.robot kinematic trees with export_usd (USDA PhysicsCollisionAPI) and multi_convex collision decomposition across URDF/MJCF/USD/SDF, plus 2-stage Stop-for-Review annotate_review motion verification.',
    workaround: 'Use assembly.annotate_review (propose -> approvedReviewToken -> verify_motion) and robotics.export_usd with collisionMode="multi_convex" for concave links.',
    relatedIssues: Object.freeze(['#3459', '#4928', '#6260', '#6261']),
    keywords: Object.freeze(['robot', 'usd', 'usda', 'export_usd', 'multi_convex', 'urdf', 'mjcf', 'sdf', 'sim2real', 'annotate_review', 'mate']),
  }),
  Object.freeze({
    id: 'cam-job-soft-jaw-step',
    domain: 'kernel',
    status: 'supported',
    summary: 'Integrated CAM pipeline supports cam_plan, cam_soft_jaw (with watertight B-Rep STEP AP242 soft-jaw solid), cam_simulate_stock, cam_backplot, and release-gate-enforced cam_emit_gcode directly from .barocad or StudioDoc workpieces.',
    workaround: 'Run cae.cam_plan -> cae.cam_soft_jaw -> cae.cam_simulate_stock -> cae.cam_backplot before requesting releasable G-code via cae.cam_emit_gcode.',
    relatedIssues: Object.freeze(['#3463', '#3464', '#4712', '#6259']),
    keywords: Object.freeze(['cam', 'cam_job', 'soft-jaw', 'soft_jaw', 'gcode', 'step', 'dexel', 'backplot', 'release-gate', 'cnc']),
  }),
  Object.freeze({
    id: 'implicit-tr-bdf2-stiff-mbd',
    domain: 'kernel',
    status: 'supported',
    summary: 'Implicit TR-BDF2 stiff multibody dynamics (MBD) integration with exact rigid-stop energy accounting stabilizes stiff springs, dampers, and multi-DOF impact mechanisms.',
    workaround: 'Select the implicit TR-BDF2 integrator for high-stiffness spring/contact assemblies and verify energy conservation residuals.',
    relatedIssues: Object.freeze(['#6258']),
    keywords: Object.freeze(['mbd', 'tr-bdf2', 'implicit', 'stiff', 'physics', 'dynamics', 'contact', 'solver', 'integrator']),
  }),
  Object.freeze({
    id: 'cpu-studio-section-cap-outline',
    domain: 'shader',
    status: 'supported',
    summary: 'CPU studio renderer section clipping draws watertight planar cross-section caps and crisp section outlines deterministically for headless inspection previews.',
    workaround: 'Pass section plane options to preview/render_views to inspect internal wall thickness, cavities, and concentric clearance gaps.',
    relatedIssues: Object.freeze(['#6271']),
    keywords: Object.freeze(['section', 'clip', 'cap', 'outline', 'cpu', 'studio', 'cross-section', 'preview', 'shader']),
  }),

  // --- Active Known Limits ---
  Object.freeze({
    id: 'fillet-chamfer-partial-skip',
    domain: 'kernel',
    status: 'limited',
    summary: 'Fillet or chamfer operations on tight curvature chains or edges exceeding adjacent face width may partially apply or skip individual edges.',
    workaround: 'Check inspect_part Gate G2 (fillet/chamfer skipped === 0); reduce radius below 0.4x adjacent face span or target explicit edge subsets.',
    relatedIssues: Object.freeze(['#6220']),
    keywords: Object.freeze(['fillet', 'chamfer', 'blend', 'skip', 'skipped', 'partial', 'edge', 'radius']),
  }),
  Object.freeze({
    id: 'coplanar-boolean-overlap',
    domain: 'kernel',
    status: 'limited',
    summary: 'Exact coplanar or grazing-tangent boolean operands can create sliver faces or coplanar overlap artifacts.',
    workaround: 'Extend boolean cutters by 0.05–0.5 mm past outer faces and verify Gate G2 (coplanarOverlap === 0) and Gate G1 (overlapMm3 <= 0.001).',
    relatedIssues: Object.freeze(['#6220']),
    keywords: Object.freeze(['boolean', 'cut', 'union', 'intersect', 'coplanar', 'sliver', 'overlap', 'tangent']),
  }),
  Object.freeze({
    id: 'rt-high-frequency-mesh-aliasing',
    domain: 'shader',
    status: 'limited',
    summary: 'Fine geometric grilles, knurling, and high-frequency normal maps can alias in real-time rasterization (rtPtHfRatio > 1.35 vs path-traced reference).',
    workaround: 'Run compare_crops on grille/knurl/hinge ROIs (Gate G3 rtPtHfRatio <= 1.35); increase feature pitch or enable mip-filtered roughness AA.',
    relatedIssues: Object.freeze(['#6214', '#6220']),
    keywords: Object.freeze(['aliasing', 'hf', 'laplacian', 'grille', 'knurl', 'mesh', 'speckle', 'rt', 'shader']),
  }),
  Object.freeze({
    id: 'dark-leather-rt-speckle',
    domain: 'pbr',
    status: 'limited',
    summary: 'Very dark low-roughness leather materials with strong normal/bump relief can produce high-frequency specular sparkle in RT relative to PT.',
    workaround: 'Keep dark leather base roughness >= 0.45, moderate bump amplitude, and verify headband/earpad ROIs with compare_crops Gate G3.',
    relatedIssues: Object.freeze(['#6214', '#6220']),
    keywords: Object.freeze(['leather', 'dark', 'speckle', 'roughness', 'bump', 'pbr', 'luma', 'headband', 'earpad']),
  }),

  // --- Unsupported ---
  Object.freeze({
    id: 'non-manifold-boolean-merge',
    domain: 'kernel',
    status: 'unsupported',
    summary: 'Boolean union/cut/intersect directly between zero-thickness open sheet shells and closed manifold solids is refused.',
    workaround: 'Thicken open surfaces into closed manifold solids (shell/thicken) before applying solid boolean operations.',
    relatedIssues: Object.freeze(['#6220']),
    keywords: Object.freeze(['non-manifold', 'sheet', 'open-shell', 'boolean', 'thicken', 'surface', 'manifold']),
  }),
  Object.freeze({
    id: 'silhouette-iou-only-signoff',
    domain: 'assembly',
    status: 'unsupported',
    summary: 'Single-metric 2D silhouette IoU or zero-interference-only gating cannot detect floating air-gap joints, partial fillets, or RT/PT material aliasing.',
    workaround: 'Enforce the 4 evidence gates together: G0/G2 (inspect_part), G1 (measure_joints), G3 (compare_crops), plus G4 visual crop inspection.',
    relatedIssues: Object.freeze(['#6220']),
    keywords: Object.freeze(['iou', 'silhouette', 'air_gap', 'floating', 'gate', 'signoff', 'assembly']),
  }),
]);

/**
 * Query known kernel/grammar/shader/decompile/PBR/assembly capabilities and limits.
 */
export function queryKernelLimits(input: QueryKernelLimitsInput = {}): QueryKernelLimitsReport {
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'query_limits arguments must be a plain object.',
    });
  }

  let domainFilter: KernelLimitDomain | null = null;
  if (input.domain !== undefined && input.domain !== null) {
    if (typeof input.domain !== 'string') {
      throw new CliRefusalError({
        code: 'INVALID_LIMIT_DOMAIN',
        message: `Limit domain must be a string. Valid domains: ${KERNEL_LIMIT_DOMAINS.join(', ')}.`,
        details: { validDomains: KERNEL_LIMIT_DOMAINS },
      });
    }
    const d = input.domain.trim().toLowerCase();
    if (d !== '') {
      if (!VALID_DOMAINS.has(d)) {
        throw new CliRefusalError({
          code: 'INVALID_LIMIT_DOMAIN',
          message: `Unknown limit domain "${input.domain}". Valid domains: ${KERNEL_LIMIT_DOMAINS.join(', ')}.`,
          details: { domain: input.domain, validDomains: KERNEL_LIMIT_DOMAINS },
        });
      }
      domainFilter = d as KernelLimitDomain;
    }
  }

  let statusFilter: KernelLimitStatus | null = null;
  if (input.status !== undefined && input.status !== null) {
    if (typeof input.status !== 'string') {
      throw new CliRefusalError({
        code: 'INVALID_LIMIT_STATUS',
        message: `Limit status must be a string. Valid statuses: ${KERNEL_LIMIT_STATUSES.join(', ')}.`,
        details: { validStatuses: KERNEL_LIMIT_STATUSES },
      });
    }
    const s = input.status.trim().toLowerCase();
    if (s !== '') {
      if (!VALID_STATUSES.has(s)) {
        throw new CliRefusalError({
          code: 'INVALID_LIMIT_STATUS',
          message: `Unknown limit status "${input.status}". Valid statuses: ${KERNEL_LIMIT_STATUSES.join(', ')}.`,
          details: { status: input.status, validStatuses: KERNEL_LIMIT_STATUSES },
        });
      }
      statusFilter = s as KernelLimitStatus;
    }
  }

  const rawQuery = typeof input.query === 'string' ? input.query.trim() : '';
  const tokens = rawQuery
    ? rawQuery.toLowerCase().split(/[\s,;/]+/).filter(Boolean)
    : [];

  const filtered = KERNEL_LIMITS_REGISTRY.filter((entry) => {
    if (domainFilter && entry.domain !== domainFilter) return false;
    if (statusFilter && entry.status !== statusFilter) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      entry.id,
      entry.domain,
      entry.status,
      entry.summary,
      entry.workaround,
      ...entry.relatedIssues,
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });

  const countsByStatus: Record<KernelLimitStatus, number> = {
    supported: 0,
    limited: 0,
    unsupported: 0,
  };
  for (const entry of filtered) {
    countsByStatus[entry.status]++;
  }

  return {
    schema: KERNEL_LIMITS_SCHEMA,
    version: KERNEL_LIMITS_VERSION,
    ok: true,
    filters: {
      query: rawQuery || null,
      domain: domainFilter,
      status: statusFilter,
    },
    totalRegistered: KERNEL_LIMITS_REGISTRY.length,
    matchCount: filtered.length,
    countsByStatus,
    entries: filtered,
  };
}

/**
 * Matches relevant kernel/grammar/decompile limits for feature kinds present in a part.
 */
export function matchLimitsForFeatures(
  featureKinds: readonly string[],
): readonly KernelLimitEntry[] {
  const normalized = new Set(featureKinds.map((k) => k.trim().toLowerCase()).filter(Boolean));
  if (normalized.size === 0) return [];

  const matched: KernelLimitEntry[] = [];
  for (const entry of KERNEL_LIMITS_REGISTRY) {
    const hit = entry.keywords.some((kw) => normalized.has(kw.toLowerCase()));
    if (hit) matched.push(entry);
  }
  return matched;
}
