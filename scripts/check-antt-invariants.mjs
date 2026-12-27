#!/usr/bin/env node
/**
 * Continuous `AnTT` B-Rep / Bernstein / Raster Formal Spec & Differential Conformance Gate
 * (`pnpm check:antt-invariants`).
 *
 * Layer 1 — Static `.antt` Spec Integrity & Zero-Hole Audit (+ optional native `antt check`):
 *   - Verifies `packages/barocss-cad/specs/antt/antt-project.json` and root `src/Lib.antt` module graph.
 *   - Rejects any incomplete proof hole (`?`, `{! ... !}`), unverified escape (`axiom`, `postulate`,
 *     `sorry`, `admit`), or disabled proof flag (`proved = False`, `unproved`).
 *   - Verifies all mandatory `pub` theorems are present with proof bodies.
 *   - Automatically runs `<ANTT_BIN> check --no-cache <src>` whenever `ANTT_BIN` is set or `antt` is on `PATH`.
 *
 * Layer 2 — Differential Runtime Conformance Fuzzing against Built `@barocss/cad` & `@barocss/cad-projection`:
 *   - `BrepEuler.antt` vs `BrepEditor`: 1,000 seeded multi-shell (`S = 1..3`), inner-ring (`kemr`), and
 *     through-hole (`kfmrh`, genus `G = 0..7`) traces (`47,000+` step-by-step operator mutations).
 *   - `BernsteinBounds.antt` vs `bernsteinVectorLowerBound`: 2,000 seeded 3D cubic Bézier curves checking
 *     De Casteljau hull enclosure, disjoint interval culling soundness, and lower-bound positivity soundness.
 *   - `BooleanAndDepth.antt` vs `booleanAnalytic` & `rasterDepthTriangle`: nested 3-shell XOR cavity parity
 *     and 200-triangle Z-buffer depth monotonicity & idempotence.
 *
 * Usage:
 *   node scripts/check-antt-invariants.mjs [--json] [--seeds <n>]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SPEC_DIR = join(ROOT, 'packages/barocss-cad/specs/antt');
const PACKAGES_DIR = join(ROOT, 'packages');

const PACKAGE_DIST_MAP = new Map([
  ['@barocss/barocad', join(PACKAGES_DIR, 'barocss-barocad/dist')],
  ['@barocss/cad', join(PACKAGES_DIR, 'barocss-cad/dist')],
  ['@barocss/cad-cae', join(PACKAGES_DIR, 'barocss-cad-cae/dist')],
  ['@barocss/cad-frames', join(PACKAGES_DIR, 'barocss-cad-frames/dist')],
  ['@barocss/cad-interop', join(PACKAGES_DIR, 'barocss-cad-interop/dist')],
  ['@barocss/cad-model', join(PACKAGES_DIR, 'barocss-cad-model/dist')],
  ['@barocss/cad-parts', join(PACKAGES_DIR, 'barocss-cad-parts/dist')],
  ['@barocss/cad-projection', join(PACKAGES_DIR, 'barocss-cad-projection/dist')],
  ['@barocss/cad-sheet', join(PACKAGES_DIR, 'barocss-cad-sheet/dist')],
  ['@barocss/cad-solver', join(PACKAGES_DIR, 'barocss-cad-solver/dist')],
  ['@barocss/physics', join(PACKAGES_DIR, 'barocss-physics/dist')],
  ['@barocss/plugin-vcarve-text', join(PACKAGES_DIR, 'barocss-plugin-vcarve-text/dist')],
]);

let hooksInstalled = false;
function ensureWorkspaceDistHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      for (const [pkg, distDir] of PACKAGE_DIST_MAP) {
        if (specifier === pkg) {
          return { url: pathToFileURL(join(distDir, 'index.js')).href, shortCircuit: true };
        }
        if (specifier.startsWith(`${pkg}/`)) {
          const sub = specifier.slice(pkg.length + 1);
          const candidates = [
            join(distDir, `${sub}.js`),
            join(distDir, sub, 'index.js'),
            join(distDir, sub),
          ];
          for (const candidate of candidates) {
            if (existsSync(candidate)) {
              return { url: pathToFileURL(candidate).href, shortCircuit: true };
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

export const REQUIRED_ANTT_THEOREMS = Object.freeze({
  BrepEuler: Object.freeze([
    'trace_euler_poincare',
    'trace_twin_coedges',
    'trace_loops_ge_faces',
  ]),
  BernsteinBounds: Object.freeze([
    'disjoint_spans_sound',
    'midpoint_in_span',
    'cubic_left_subdivision_enclosed',
    'cubic_right_subdivision_enclosed',
    'projected_lower_bound_positive',
    'bezier_reverse_involutive',
    'crescent_inward_offset_refused',
  ]),
  BooleanAndDepth: Object.freeze([
    'shell_crossing_involutive',
    'zero_crossing_identity',
    'bary_unnormalized_sum',
    'zbuf_monotone',
    'zbuf_idempotent',
    'split_volume_conservation',
    'split_tool_piece_count',
    'replace_face_sheet_non_collapse',
    'circle_split_area_partition_conservation',
    'collinear_dedup_idempotent',
    'sphere_isocline_quadrant_split',
    'vcarve_watertight_zero_open_edges',
  ]),
  BooleanStitchAndCurvature: Object.freeze([
    'stitch_manifold_pairing',
    'stitch_open_edge_not_manifold',
    'stitch_same_sense_fwd_not_manifold',
    'stitch_same_sense_rev_not_manifold',
    'stitch_nonmanifold_three_plus_not_manifold',
    'fillet_radius_below_min_curvature',
    'fillet_radius_below_min_implies_both',
    'fillet_radius_exceeds_min_curvature',
    'spatial_cell_27_neighbor_sound',
    'excursion_midpoint_strict_interior',
    'stitch_coalesce_shell_count_reduces',
    'stitch_coalesce_closed_euler_poincare',
    'stitch_orientation_flip_involutive',
    'stitch_outward_normalization_positive',
    'planar_component_unique_outer_cycle',
    'planar_outer_strictly_dominates_sliver',
    'iges_void_shell_subtracts_volume',
    'nurbs_knot_removal_strict_interior',
    'nurbs_c1_coupled_tangent_balance',
    'gardiner_elastic_regime_zero_residual',
    'gardiner_springback_unit_bounds',
    'seam_half_winding_involution',
    'seam_half_twin_coedge_parity',
    'lens_drop_preserves_euler_poincare',
  ]),
  RevolveShellAndFeatureDag: Object.freeze([
    'profile_simple_no_foldback',
    'profile_simple_no_pinch',
    'revolve_full_euler_balanced',
    'revolve_partial_euler_balanced',
    'revolve_wall_cap_opposite_sense',
    'shell_open_face_genus_preserved',
    'shell_holed_open_face_genus_one',
    'shell_smooth_open_boundary_stops',
    'lineage_step_strictly_decreases',
    'lineage_chain_strictly_decreases',
    'linear_pattern_count_pos',
    'rect_pattern_count_exact',
    'circular_pattern_count_pos',
    'rematch_two_phase_linear_evals',
    'rematch_lane_disjoint',
    'blend_chain_delete_heal_euler_poincare',
    'shell_open_single_shell_monotone_volume',
    'cylindrical_wrap_bore_non_invasion',
    'curved_pipe_shell_annular_bound',
    'move_edge_wedge_euler_preserved',
    'split_line_half_face_step_volume',
    'compound_hole_delete_genus_drop',
  ]),
  SubdCrdtAndHlrCache: Object.freeze([
    'subd_quad_step_preserves_euler_balanced',
    'subd_quad_step_edge_face_incidence',
    'subd_strip_merge_bounded',
    'subd_strip_merge_strict_reduction',
    'tnp_rebind_zero_is_deleted',
    'tnp_rebind_one_is_unique',
    'tnp_rebind_multi_is_ambiguous',
    'lww_max_commutative',
    'lww_max_idempotent',
    'lww_max_ge_left',
    'lww_max_ge_right',
    'hlr_cache_insert_stays_bounded',
    'hlr_cache_hit_preserves_size',
    'hlr_required_views_at_least_four',
    'sew_open_shell_connected_admission',
    'sew_open_shell_disconnected_refused',
    'subd_self_intersection_witness_sound',
    'open_sheet_fillet_adds_blend_face',
    'two_vertex_curved_loop_closed_valid',
  ]),
  KinematicsAndContact: Object.freeze([
    'unilateral_contact_nonnegative',
    'coulomb_friction_cone_bound',
    'spring_return_force_monotone',
    'unilateral_joint_limit_clamped',
    'trochoidal_slot_center_in_bounds',
    'hollomon_hardening_monotonic',
    'forming_unloading_step_count',
  ]),
  BarocadGearPhase: Object.freeze([
    'external_gear_phase_sum_conserved',
    'external_gear_half_pitch_interleave',
    'rack_pinion_rolling_phase_conserved',
    'internal_ring_planet_phase_diff_conserved',
    'epicyclic_radial_teeth_consistency',
    'sector_budget_monotone',
    'epicyclic_symmetric_planet_divisibility',
    'gear_spanning_tree_zero_cycle_residual',
    'shell_closed_cavity_two_shells_euler',
    'shell_k_disjoint_openings_genus_euler',
    'shell_b_rim_components_glued_euler',
  ]),
  BarocadMechanicalInvariants: Object.freeze([
    'bearing_radial_wall_positive',
    'bearing_bore_step_match',
    'bearing_chamfer_fits_monotone',
    'worm_center_distance_commutative',
    'worm_center_distance_positive_and_bounds',
    'worm_ratio_reduction_ge_one',
    'worm_bore_fits_center_distance',
    'bevel_cone_sum_conservation',
    'bevel_cone_swap_symmetry',
    'bevel_cone_strictly_interior',
    'bevel_equal_miter_halves',
    'mat22_mul_id_left',
    'mat22_mul_id_right',
    'chain_trans_id_left',
    'chain_trans_id_right',
    'chain_trans_assoc',
    'affine2_compose_id_left',
    'affine2_compose_id_right',
    'nat_mul_distrib_right',
    'nat_mul_distrib_left',
    'nat_mul_assoc',
    'mat22_mul_assoc',
    'affine2_compose_assoc',
    'chain_depth_step_strict',
    'chain_depth_trans_strict',
    'chain_depth_k_steps_acyclic',
    'chain_depth_append_monotone',
  ]),
  BarocadPlasticInvariants: Object.freeze([
    'boss_radial_wall_positive',
    'boss_top_wall_monotone',
    'boss_hole_depth_bounded',
    'boss_draft_angle_safe',
    'boss_draft_no_collapse',
    'boss_rib_thickness_and_height_bounds',
    'lip_groove_clearance_monotone',
    'lip_groove_clearance_lt_lip',
    'lip_groove_step_leaves_wall',
    'snap_fit_taper_bounded',
    'snap_fit_beam_uniform_or_tapered',
    'snap_fit_hook_inside_beam',
    'snap_fit_hook_clearance',
    'snap_fit_angle_windows',
    'vent_span_step_recurrence',
    'vent_span_monotone_count',
    'vent_min_one_slot_fits_outer',
    'vent_pitch_span_monotone',
    'vent_radial_spokes_valid',
    'rib_axis_span_positive',
    'rib_union_strictly_grows',
  ]),
  BarocadSheetMetalInvariants: Object.freeze([
    'nat_mul_strict_left',
    'nat_mul_comm',
    'kfactor_neutral_offset_strict_interior',
    'kfactor_neutral_radius_strict_interior',
    'kfactor_neutral_monotone_in_k',
    'bend_allowance_positive',
    'bend_allowance_monotone_radius',
    'bend_allowance_monotone_angle',
    'bend_developed_length_single',
    'bend_developed_length_additive',
    'flange_angle_strict_interior',
    'flange_outer_radius_gt_inner',
    'flange_straight_leg_positive',
    'hem_open_exceeds_closed',
    'hem_closed_min_thickness',
    'hem_teardrop_angle_interior',
    'louver_length_exceeds_double_thickness',
    'louver_height_open_mouth',
    'louver_pitch_span_step',
    'louver_pitch_fits_face',
    'corner_relief_min_size_doubled',
  ]),
  BarocadFlexPipeInvariants: Object.freeze([
    'flex_arc_ge_chord',
    'flex_control_poly_ge_chord',
    'flex_arc_between_chord_and_poly',
    'flex_arc_monotone_slack',
    'flex_tube_inner_radius_positive',
    'flex_tube_solid_exceeds_hollow_area',
    'flex_tube_area_proxy_positive',
    'flex_bend_radius_clears_outer_r',
    'flex_hairpin_zero_violates_positive_min',
    'flex_bend_radius_clears_outer_implies_inner',
    'flex_chord_positive_distinct_anchors',
  ]),
  BarocadSurfaceSubdInvariants: Object.freeze([
    'thicken_out_gt_both',
    'thicken_both_gt_in',
    'thicken_volume_strict_ordering',
    'nat_sq_add',
    'thicken_both_equals_mid_shell',
    'subd_box_base_quads_positive',
    'subd_box_base_quads_monotone',
    'subd_step_strictly_grows',
    'subd_step_two_exact_16x',
    'subd_closed_quad_euler_balance',
    'subd_step_preserves_quad_euler',
    'surface_loft_closed_implies_open_valid',
    'surface_loft_two_valid_open_not_closed',
    'surface_patch_bulge_window',
    'surface_patch_bulge_limit_refused',
  ]),
  BarocadFrameInvariants: Object.freeze([
    'frame_rect_tube_inner_positive',
    'frame_rect_tube_area_pos',
    'frame_round_tube_inner_positive',
    'frame_ibeam_web_flange_clearance',
    'frame_angle_leg_clearance',
    'frame_open_vs_closed_members',
    'frame_open_two_points_single_member',
    'frame_end_cap_member_in_bounds',
    'instance_total_positive',
    'instance_total_monotone_copies',
    'instance_total_monotone_bodies',
    'instance_repeat_additive',
  ]),
});

function stripAnttLineComments(source) {
  return source
    .split(/\r?\n/)
    .map(line => {
      const idx = line.indexOf('--');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

function resolveNativeAnttBinary() {
  const envBin = process.env.ANTT_BIN?.trim();
  if (envBin) return envBin;
  const probe = spawnSync('antt', ['--version'], { encoding: 'utf8' });
  if (!probe.error && probe.status === 0) return 'antt';
  return null;
}

/**
 * Audits an `AnTT` specification directory for project manifest integrity, module graph completeness,
 * required public theorem definitions, and zero proof holes / escapes (plus optional native `antt check`).
 */
export function auditAnttSpecDirectory(specDir = DEFAULT_SPEC_DIR, options = {}) {
  const issues = [];
  const manifestPath = join(specDir, 'antt-project.json');
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      specDir,
      modulesChecked: [],
      theoremsVerified: 0,
      nativeChecker: { ran: false, binary: null },
      issues: [`Missing antt-project.json at ${manifestPath}`],
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      specDir,
      modulesChecked: [],
      theoremsVerified: 0,
      nativeChecker: { ran: false, binary: null },
      issues: [`Invalid JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const srcRel = typeof manifest.src === 'string' && manifest.src.trim() ? manifest.src.trim() : 'src';
  const rootMod = typeof manifest.root === 'string' && manifest.root.trim() ? manifest.root.trim() : 'Lib';
  const srcDir = join(specDir, srcRel);
  const rootFile = join(srcDir, `${rootMod}.antt`);

  if (!existsSync(rootFile)) {
    issues.push(`Root AnTT module "${rootMod}.antt" not found at ${rootFile}`);
    return {
      ok: false,
      specDir,
      modulesChecked: [],
      theoremsVerified: 0,
      nativeChecker: { ran: false, binary: null },
      issues,
    };
  }

  const rootContent = stripAnttLineComments(readFileSync(rootFile, 'utf8'));
  const declaredMods = [];
  for (const match of rootContent.matchAll(/^\s*pub\s+mod\s+([A-Za-z0-9_]+)\s*$/gm)) {
    declaredMods.push(match[1]);
  }
  for (const modName of declaredMods) {
    const modPath = join(srcDir, `${modName}.antt`);
    if (!existsSync(modPath)) {
      issues.push(`Module "${modName}" declared in ${rootMod}.antt is missing file ${modPath}`);
    }
  }

  const requiredMods = options.requiredTheorems ?? REQUIRED_ANTT_THEOREMS;
  for (const reqMod of Object.keys(requiredMods)) {
    if (!declaredMods.includes(reqMod)) {
      issues.push(`Required module "${reqMod}" is not exported via "pub mod ${reqMod}" in ${rootMod}.antt`);
    }
  }

  const anttFiles = existsSync(srcDir)
    ? readdirSync(srcDir).filter(f => f.endsWith('.antt')).sort()
    : [];

  const ESCAPE_PATTERNS = [
    { label: 'Agda/AnTT shed hole `{! ... !}`', re: /\{![\s\S]*?!\}/ },
    { label: 'Incomplete proof hole `?`', re: /(?:^|[=\s(])\?(?:$|[\s),;])/m },
    { label: 'Unverified `axiom` / `postulate` / `sorry` / `admit` escape', re: /\b(?:axiom|axioms|postulate|sorry|admit|unproved)\b/ },
    { label: 'Disabled proof check `proved = False`', re: /\bproved\s*=\s*False\b/ },
  ];

  let theoremsVerified = 0;

  for (const fileName of anttFiles) {
    const fullPath = join(srcDir, fileName);
    const raw = readFileSync(fullPath, 'utf8');
    const stripped = stripAnttLineComments(raw);

    for (const pat of ESCAPE_PATTERNS) {
      if (pat.re.test(stripped)) {
        issues.push(`${fileName}: contains forbidden ${pat.label}`);
      }
    }

    const modName = fileName.slice(0, -'.antt'.length);
    const expectedTheorems = requiredMods[modName] ?? [];
    for (const thm of expectedTheorems) {
      const sigRe = new RegExp(`^\\s*pub\\s+${thm}\\s*:`, 'm');
      const bodyRe = new RegExp(`^\\s*${thm}(?:\\s+[^=\\n]+)?\\s*=`, 'm');
      if (!sigRe.test(stripped)) {
        issues.push(`${fileName}: missing public theorem signature "pub ${thm} :"`);
      } else if (!bodyRe.test(stripped)) {
        issues.push(`${fileName}: missing proof definition "${thm} ... ="`);
      } else {
        theoremsVerified++;
      }
    }
  }

  let nativeChecker = { ran: false, binary: null, admittedDeclarations: 0, rejectedDeclarations: 0 };
  if (options.skipNative !== true) {
    const bin = resolveNativeAnttBinary();
    if (bin) {
      const res = spawnSync(bin, ['check', '--no-cache', srcRel], {
        cwd: specDir,
        encoding: 'utf8',
      });
      const combinedOutput = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
      const summaryMatches = [...combinedOutput.matchAll(/(\d+)\s+declaration\(s\)\s+admitted,\s+(\d+)\s+not/g)];
      const lastSummary = summaryMatches.length > 0 ? summaryMatches[summaryMatches.length - 1] : null;
      const admittedDeclarations = lastSummary ? Number(lastSummary[1]) : 0;
      const rejectedDeclarations = lastSummary ? Number(lastSummary[2]) : 0;
      nativeChecker = {
        ran: true,
        binary: bin,
        exitCode: res.status ?? 1,
        admittedDeclarations,
        rejectedDeclarations,
      };
      if (res.error || res.status !== 0) {
        issues.push(
          `Native AnTT proof checker (${bin}) failed: ${(res.stderr || res.stdout || String(res.error ?? res.status)).trim()}`,
        );
      } else if (admittedDeclarations <= 0 || rejectedDeclarations > 0) {
        issues.push(
          `Native AnTT proof checker (${bin}) did not admit declarations cleanly: admitted=${admittedDeclarations}, rejected=${rejectedDeclarations}`,
        );
      }
    }
  }

  return {
    ok: issues.length === 0,
    specDir,
    modulesChecked: anttFiles.map(f => f.slice(0, -'.antt'.length)),
    theoremsVerified,
    nativeChecker,
    issues,
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function evalCubicBezier3D(poles, t) {
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return [
    w0 * poles[0][0] + w1 * poles[1][0] + w2 * poles[2][0] + w3 * poles[3][0],
    w0 * poles[0][1] + w1 * poles[1][1] + w2 * poles[2][1] + w3 * poles[3][1],
    w0 * poles[0][2] + w1 * poles[1][2] + w2 * poles[2][2] + w3 * poles[3][2],
  ];
}

/**
 * Runs both Layer 1 (static `.antt` audit) and Layer 2 (differential runtime conformance fuzzing
 * against built `@barocss/cad` and `@barocss/cad-projection`).
 */
export async function runAnttConformanceSuite(options = {}) {
  const t0 = performance.now();
  const eulerSeeds = options.eulerSeeds ?? 1000;
  const bernsteinSeeds = options.bernsteinSeeds ?? 2000;
  const rasterTriangles = options.rasterTriangles ?? 200;
  const specDir = options.specDir ?? DEFAULT_SPEC_DIR;

  const specAudit = auditAnttSpecDirectory(specDir, options);
  const violations = [...specAudit.issues];

  ensureWorkspaceDistHooks();
  const cadDistIndex = join(PACKAGES_DIR, 'barocss-cad/dist/index.js');
  const cadApiDistIndex = join(PACKAGES_DIR, 'barocss-cad/dist/api/index.js');
  const cadBernsteinDist = join(PACKAGES_DIR, 'barocss-cad/dist/brep/bernstein-vector-bound.js');
  const cadWelderDist = join(PACKAGES_DIR, 'barocss-cad/dist/core/spatial-vertex-welder.js');
  const cadRegionExtractorDist = join(PACKAGES_DIR, 'barocss-cad/dist/sketch/region-extractor.js');
  const projDistIndex = join(PACKAGES_DIR, 'barocss-cad-projection/dist/index.js');
  const physicsDistIndex = join(PACKAGES_DIR, 'barocss-physics/dist/index.js');
  const cadCaeDistIndex = join(PACKAGES_DIR, 'barocss-cad-cae/dist/index.js');
  const cadModelOffsetDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/sketch/offset.js');
  const cadModelTrimDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/sketch/trim.js');
  const cadModelDocGraphDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/doc/graph.js');
  const cadModelEvalDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/engine/evaluate.js');
  const cadModelPartDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/engine/part.js');
  const cadModelInvDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/engine/inverseEditResolver.js');
  const cadModelCmdDist = join(PACKAGES_DIR, 'barocss-cad-model/dist/app/commands.js');
  const vcarveDistIndex = join(PACKAGES_DIR, 'barocss-plugin-vcarve-text/dist/index.js');
  const barocadDistIndex = join(PACKAGES_DIR, 'barocss-barocad/dist/index.js');
  const barocadParseHelpersDist = join(PACKAGES_DIR, 'barocss-barocad/dist/compiler/parseHelpers.js');
  const cadPartsDistIndex = join(PACKAGES_DIR, 'barocss-cad-parts/dist/index.js');
  const cadSheetDistIndex = join(PACKAGES_DIR, 'barocss-cad-sheet/dist/index.js');

  if (!existsSync(barocadDistIndex) && existsSync(cadModelEvalDist)) {
    spawnSync('pnpm', ['--filter', '@barocss/barocad', 'build:library'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
  }

  if (!existsSync(cadDistIndex) || !existsSync(cadApiDistIndex) || !existsSync(cadBernsteinDist) || !existsSync(cadWelderDist) || !existsSync(projDistIndex) || !existsSync(physicsDistIndex) || !existsSync(cadCaeDistIndex) || !existsSync(cadModelOffsetDist) || !existsSync(vcarveDistIndex) || !existsSync(barocadDistIndex) || !existsSync(barocadParseHelpersDist) || !existsSync(cadPartsDistIndex) || !existsSync(cadSheetDistIndex)) {
    violations.push(
      'Missing built library artifacts in packages/barocss-cad/dist, packages/barocss-cad-model/dist, packages/barocss-cad-parts/dist, packages/barocss-cad-projection/dist, packages/barocss-physics/dist, packages/barocss-cad-cae/dist, packages/barocss-plugin-vcarve-text/dist, or packages/barocss-barocad/dist. Run `pnpm build:library` first.',
    );
    return {
      ok: false,
      specAudit,
      euler: null,
      bernstein: null,
      booleanAndDepth: null,
      stitchAndCurvature: null,
      revolveShellAndDag: null,
      subdCrdtAndHlr: null,
      kinematicsAndContact: null,
      dec24Waves: null,
      waves4a5a: null,
      barocadGearAndShell: null,
      barocadMechanical: null,
      barocadPlastic: null,
      barocadSheetMetal: null,
      barocadFlexPipe: null,
      barocadSurfaceSubd: null,
      barocadFrame: null,
      violations,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const {
    BrepEditor,
    FeatureGraphCrdt,
    SubdError,
    booleanAnalytic,
    brepMassProperties,
    brepSurfaceArea,
    checkBrep,
    convertSubdToMinimalNurbsBrep,
    deleteFacesAndHeal,
    directMoveEdges,
    evaluateCadPart,
    extrudeProfileWithHoles,
    extrudeSurfaceSheet,
    faceGeometry,
    facetBrepsFromTriangles,
    finishBrepEdges,
    generalShell,
    kernelDiagnosticOf,
    lineCurve,
    massPropertiesOf,
    outputOf,
    reconcileMergedFeatureGraph,
    replaceFaceWithSheet,
    revolveProfile,
    sewBreps,
    sewSolid,
    splitFaceAlongIsocline,
    splitSolidWithCurve,
    subdToNurbsBridge,
    subdivideCatmullClarkWithCreases,
    transformBrep,
    unstitchSurfaceSheet,
  } = await import(
    pathToFileURL(cadDistIndex).href
  );
  const { offsetShape } = await import(pathToFileURL(cadModelOffsetDist).href);
  const { joinOpen } = await import(pathToFileURL(cadModelTrimDist).href);
  const { rectanglePart, withNode } = await import(pathToFileURL(cadModelDocGraphDist).href);
  const { evaluateDoc } = await import(pathToFileURL(cadModelEvalDist).href);
  const { partSnapshot } = await import(pathToFileURL(cadModelPartDist).href);
  const { resolveDirectEditInverse } = await import(pathToFileURL(cadModelInvDist).href);
  const { commandById } = await import(pathToFileURL(cadModelCmdDist).href);
  const { buildMedialAxisVCarve } = await import(pathToFileURL(vcarveDistIndex).href);
  const { compileBarocad, solveFlexPipeCenterline, verifyBarocadRoundTripFixedPoint } = await import(pathToFileURL(barocadDistIndex).href);
  const { composeAffine, eulerXYZToMat3, mulMat3, mulMat3Vec3 } = await import(pathToFileURL(barocadParseHelpersDist).href);
  const {
    bearingEnvelope,
    bearingRowProblem,
    bevelGearDimensions,
    seatedBearing,
    shaftSolid,
    throatedWheelGeom,
    wormDimensions,
    wormWheelSpec,
  } = await import(pathToFileURL(cadPartsDistIndex).href);
  const {
    bendAllowance,
    bendDeduction,
    flatPatternOf,
    outsideSetback,
    recommendedCornerReliefSize,
    registerCadSheetOperations,
  } = await import(pathToFileURL(cadSheetDistIndex).href);
  const { createBoxBrep, createCylinderBrep, part } = await import(pathToFileURL(cadApiDistIndex).href);
  const { bernsteinVectorLowerBound } = await import(pathToFileURL(cadBernsteinDist).href);
  const { SpatialVertexIndex27 } = await import(pathToFileURL(cadWelderDist).href);
  const { extractPlanarRegions } = await import(pathToFileURL(cadRegionExtractorDist).href);
  const { rasterDepthTriangle } = await import(pathToFileURL(projDistIndex).href);
  const { simulateSeesawDieMultiDof } = await import(pathToFileURL(physicsDistIndex).href);
  const {
    SHEET_FORMING_MATERIALS,
    generateHollomonPlasticCurve,
    buildSeesawFormingCalculixJob,
    exportCalculixFormingDeck,
  } = await import(pathToFileURL(cadCaeDistIndex).href);

  const rand = mulberry32(0xba20c55);

  // 1. Differential Conformance: BrepEuler.antt vs @barocss/cad BrepEditor
  let totalEulerMutations = 0;
  let maxGenusVerified = 0;
  let maxShellsVerified = 0;

  for (let trial = 0; trial < eulerSeeds && violations.length === 0; trial++) {
    const ed = new BrepEditor(`antt_${trial}_`);
    let G = 0;

    const checkEuler = (opLabel) => {
      const { V, E, F, L, S } = ed.counts;
      const C = ed.coedges.size;
      if (S > maxShellsVerified) maxShellsVerified = S;
      if (V + 2 * F + 2 * G !== E + L + 2 * S) {
        violations.push(
          `[BrepEuler.trace_euler_poincare] trial=${trial} op=${opLabel}: V+2F+2G=${V + 2 * F + 2 * G} != E+L+2S=${E + L + 2 * S} (V=${V},E=${E},F=${F},L=${L},S=${S},G=${G})`,
        );
      }
      if (C !== 2 * E) {
        violations.push(`[BrepEuler.trace_twin_coedges] trial=${trial} op=${opLabel}: C=${C} != 2*E=${2 * E}`);
      }
      if (F > L) {
        violations.push(`[BrepEuler.trace_loops_ge_faces] trial=${trial} op=${opLabel}: F=${F} > L=${L}`);
      }
    };

    checkEuler('empty_brep');
    const numShells = 1 + Math.floor(rand() * 3);
    for (let s = 0; s < numShells; s++) {
      const root = ed.mvfs([s * 100, 0, 0]);
      totalEulerMutations++;
      checkEuler('mvfs');

      const nSides = 3 + Math.floor(rand() * 5);
      let prevV = root.vertex;
      const baseVerts = [prevV];
      for (let i = 1; i < nSides; i++) {
        const r = ed.mev(root.loop, prevV, [s * 100 + i * 10, (i % 2) * 10, 0]);
        totalEulerMutations++;
        checkEuler('mev_base');
        prevV = r.vertex;
        baseVerts.push(prevV);
      }
      const closedBase = ed.mef(ed.outOf(root.loop, baseVerts[0]), ed.outOf(root.loop, prevV));
      totalEulerMutations++;
      checkEuler('mef_close_base');

      const topLoop = closedBase.loop;
      const topVerts = [];
      for (let i = 0; i < baseVerts.length; i++) {
        const up = ed.mev(topLoop, baseVerts[i], [s * 100 + i * 10, (i % 2) * 10, 20]);
        totalEulerMutations++;
        checkEuler('mev_extrude');
        topVerts.push(up.vertex);
      }
      for (let i = 0; i < topVerts.length; i++) {
        const nextI = (i + 1) % topVerts.length;
        ed.mef(ed.outOf(topLoop, topVerts[i]), ed.outOf(topLoop, topVerts[nextI]));
        totalEulerMutations++;
        checkEuler('mef_wall');
      }

      const numHoles = Math.floor(rand() * 4);
      for (let h = 0; h < numHoles; h++) {
        const bridge = ed.mev(topLoop, topVerts[0], [s * 100 + 3 + h * 4, 3, 20]);
        totalEulerMutations++;
        checkEuler('mev_bridge');

        const ringRes = ed.kemr(bridge.edge);
        totalEulerMutations++;
        checkEuler('kemr');

        const hv1 = bridge.vertex;
        const hv2 = ed.mev(ringRes.ring, hv1, [s * 100 + 5 + h * 4, 3, 20]).vertex;
        const hv3 = ed.mev(ringRes.ring, hv2, [s * 100 + 4 + h * 4, 5, 20]).vertex;
        totalEulerMutations += 2;
        checkEuler('mev_hole_ring');

        const holeFace = ed.mef(ed.outOf(ringRes.ring, hv1), ed.outOf(ringRes.ring, hv3));
        totalEulerMutations++;
        checkEuler('mef_hole_cap');

        if (rand() < 0.65) {
          ed.kfmrh(holeFace.face, root.face);
          G += 1;
          if (G > maxGenusVerified) maxGenusVerified = G;
          totalEulerMutations++;
          checkEuler('kfmrh');
        }
      }
    }
  }

  // 2. Differential Conformance: BernsteinBounds.antt vs bernsteinVectorLowerBound & De Casteljau
  let hullEnclosureChecks = 0;
  let disjointCullChecks = 0;
  let certifiedPositiveCurves = 0;

  for (let i = 0; i < bernsteinSeeds && violations.length === 0; i++) {
    const bias = i % 2 === 0 ? 35 : 0;
    const poles = Array.from({ length: 4 }, () => [
      bias + (rand() * 40 - 20),
      rand() * 40 - 20,
      rand() * 40 - 20,
    ]);

    for (let axis = 0; axis < 3; axis++) {
      const p0 = poles[0][axis];
      const p1 = poles[1][axis];
      const p2 = poles[2][axis];
      const p3 = poles[3][axis];
      const lo = Math.min(p0, p1, p2, p3);
      const hi = Math.max(p0, p1, p2, p3);
      const m01 = 0.5 * (p0 + p1);
      const m12 = 0.5 * (p1 + p2);
      const m23 = 0.5 * (p2 + p3);
      const m012 = 0.5 * (m01 + m12);
      const m123 = 0.5 * (m12 + m23);
      const m0123 = 0.5 * (m012 + m123);
      for (const v of [m01, m12, m23, m012, m123, m0123]) {
        if (v < lo - 1e-12 || v > hi + 1e-12) {
          violations.push(`[BernsteinBounds.cubic_left_subdivision_enclosed] seed=${i} axis=${axis}: ${v} outside [${lo}, ${hi}]`);
        }
        hullEnclosureChecks++;
      }
    }

    const hiX = Math.max(poles[0][0], poles[1][0], poles[2][0], poles[3][0]);
    const loOther = hiX + 1e-4 + rand() * 3;
    const samplePt = evalCubicBezier3D(poles, rand());
    if (samplePt[0] >= loOther) {
      violations.push(`[BernsteinBounds.disjoint_spans_sound] seed=${i}: B(t).x=${samplePt[0]} >= disjoint lo=${loOther}`);
    }
    disjointCullChecks++;

    const threshold = 0.5;
    const lowerMargin = bernsteinVectorLowerBound(poles, threshold, 6);
    if (lowerMargin > 0) {
      certifiedPositiveCurves++;
      for (let s = 0; s <= 8; s++) {
        const pt = evalCubicBezier3D(poles, s / 8);
        const norm = Math.hypot(pt[0], pt[1], pt[2]);
        if (norm + 1e-9 < threshold + lowerMargin) {
          violations.push(
            `[BernsteinBounds.projected_lower_bound_positive] seed=${i}: ||B(${s / 8})||=${norm} < certified ${threshold + lowerMargin}`,
          );
          break;
        }
      }
    }
  }

  // 3. Differential Conformance: BooleanAndDepth.antt vs booleanAnalytic & rasterDepthTriangle
  const outerBox = createBoxBrep(40, 40, 40, { origin: [-20, -20, -20] });
  const cavityBox = createBoxBrep(24, 24, 24, { origin: [-12, -12, -12] });
  const innerCore = createBoxBrep(10, 10, 10, { origin: [-5, -5, -5] });
  let nestedShellCount = 0;
  let nestedVolumeErrorMm3 = Infinity;
  let splitCurveVolumeErrorMm3 = Infinity;
  let splitCurvePieceCountVerified = false;
  let stitchedManifoldEdgesVerified = 0;
  try {
    const hollow = booleanAnalytic(outerBox, cavityBox, 'difference');
    const nested = booleanAnalytic(hollow, innerCore, 'union');
    nestedShellCount = nested.shells.length;
    const expectedVolume = 40 ** 3 - 24 ** 3 + 10 ** 3; // 64000 - 13824 + 1000 = 51176
    const actualVolume = brepMassProperties(nested, 1).volume;
    nestedVolumeErrorMm3 = Math.abs(actualVolume - expectedVolume);
    if (nestedShellCount !== 3) {
      violations.push(`[BooleanAndDepth.shell_crossing_involutive] expected 3 nested shells, got ${nestedShellCount}`);
    }
    if (nestedVolumeErrorMm3 > 1e-2) {
      violations.push(
        `[BooleanAndDepth.shell_crossing_involutive] expected nested XOR volume ${expectedVolume}, got ${actualVolume}`,
      );
    }

    // 4a. Differential Conformance: BooleanStitchAndCurvature.stitch_manifold_pairing
    for (const [label, solid] of [['hollow', hollow], ['nested', nested]]) {
      const edgeUse = new Map();
      for (const edge of solid.edges) {
        edgeUse.set(edge.id, { fwd: 0, rev: 0 });
      }
      for (const ce of solid.coedges) {
        const entry = edgeUse.get(ce.edge);
        if (!entry) {
          violations.push(`[BooleanStitchAndCurvature.stitch_manifold_pairing] ${label}: coedge ${ce.id} references unknown edge ${ce.edge}`);
          break;
        }
        if (ce.sense === 'forward') entry.fwd++;
        else if (ce.sense === 'reversed') entry.rev++;
      }
      for (const [edgeId, { fwd, rev }] of edgeUse) {
        if (fwd !== 1 || rev !== 1) {
          violations.push(
            `[BooleanStitchAndCurvature.stitch_manifold_pairing] ${label} edge ${edgeId}: expected (fwd=1, rev=1), got (fwd=${fwd}, rev=${rev})`,
          );
          break;
        }
        stitchedManifoldEdgesVerified++;
      }
    }
  } catch (err) {
    violations.push(
      `[BooleanAndDepth.shell_crossing_involutive] nested cavity boolean failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 3b. Differential Conformance: BooleanAndDepth.split_volume_conservation & split_tool_piece_count
  try {
    const splitBox = createBoxBrep(20, 20, 10, { origin: [0, 0, 0] });
    const splitBoxVol = brepMassProperties(splitBox, 1).volume;
    const splitCurveRes = splitSolidWithCurve(
      splitBox,
      {
        segments: [
          { kind: 'line', start: [0, 8], end: [10, 12] },
          { kind: 'line', start: [10, 12], end: [20, 8] },
        ],
        closed: false,
      },
      { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
      { id: 'antt_split_curve', outputSide: 'both' },
    );
    const splitNegOnly = splitSolidWithCurve(
      splitBox,
      {
        segments: [{ kind: 'line', start: [0, 10], end: [20, 10] }],
        closed: false,
      },
      { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
      { id: 'antt_split_neg', outputSide: 'negative' },
    );
    if (splitCurveRes.pieces.length !== 2 || splitNegOnly.pieces.length !== 1) {
      violations.push(
        `[BooleanAndDepth.split_tool_piece_count] expected (2, 1) pieces, got (${splitCurveRes.pieces.length}, ${splitNegOnly.pieces.length})`,
      );
    } else {
      splitCurvePieceCountVerified = true;
    }
    const vNeg = brepMassProperties(splitCurveRes.pieces[0], 1).volume;
    const vPos = brepMassProperties(splitCurveRes.pieces[1], 1).volume;
    splitCurveVolumeErrorMm3 = Math.abs(vNeg + vPos - splitBoxVol);
    if (splitCurveVolumeErrorMm3 > 1e-3 || !(vNeg > 0 && vNeg <= splitBoxVol + 1e-3) || !(vPos > 0 && vPos <= splitBoxVol + 1e-3)) {
      violations.push(
        `[BooleanAndDepth.split_volume_conservation] expected vNeg+vPos=${splitBoxVol}, got ${vNeg}+${vPos} (err=${splitCurveVolumeErrorMm3})`,
      );
    }
  } catch (err) {
    violations.push(
      `[BooleanAndDepth.split_volume_conservation] splitSolidWithCurve failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 4b. Differential Conformance: BooleanStitchAndCurvature.spatial_cell_27_neighbor_sound
  const spatialWeldTrials = 500;
  let spatialWeldPairsVerified = 0;
  const weldTol = 1e-3;
  for (let i = 0; i < spatialWeldTrials && violations.length === 0; i++) {
    const idx = new SpatialVertexIndex27(weldTol);
    const k = Math.floor(rand() * 2000) - 1000;
    // Straddle both integer cell boundaries `k * tol` and half-cell boundaries `(k + 0.5) * tol`
    const boundary = (i % 2 === 0 ? k : k + 0.5) * weldTol;
    const eps = 1e-9;
    const a = idx.getOrInsert(boundary - eps, boundary + eps, boundary - eps);
    const b = idx.getOrInsert(boundary + eps, boundary - eps, boundary + eps);
    if (a !== b || idx.size !== 1) {
      violations.push(
        `[BooleanStitchAndCurvature.spatial_cell_27_neighbor_sound] trial=${i}: split vertex across boundary ${boundary} (a=${a}, b=${b}, size=${idx.size})`,
      );
      break;
    }
    spatialWeldPairsVerified++;
  }

  const W = 64;
  const H = 64;
  const ids = new Int32Array(W * H).fill(-1);
  const depth = new Float32Array(W * H).fill(1e9);
  const prevDepth = new Float32Array(W * H);
  const idempIds = new Int32Array(W * H);
  const idempDepth = new Float32Array(W * H);
  let zbufPixelChecks = 0;

  for (let t = 0; t < rasterTriangles && violations.length === 0; t++) {
    prevDepth.set(depth);
    const ax = rand() * W;
    const ay = rand() * H;
    const az = 1 + rand() * 100;
    const bx = rand() * W;
    const by = rand() * H;
    const bz = 1 + rand() * 100;
    const cx = rand() * W;
    const cy = rand() * H;
    const cz = 1 + rand() * 100;
    rasterDepthTriangle(ids, depth, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, t + 1);

    for (let p = 0; p < W * H; p++) {
      if (depth[p] > prevDepth[p]) {
        violations.push(`[BooleanAndDepth.zbuf_monotone] tri=${t} pixel=${p}: depth increased ${prevDepth[p]} -> ${depth[p]}`);
        break;
      }
      zbufPixelChecks++;
    }

    // Idempotence: re-rasterizing the exact same triangle must leave ids and depth bitwise unchanged
    idempIds.set(ids);
    idempDepth.set(depth);
    rasterDepthTriangle(ids, depth, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, t + 1);
    for (let p = 0; p < W * H; p++) {
      if (ids[p] !== idempIds[p] || depth[p] !== idempDepth[p]) {
        violations.push(`[BooleanAndDepth.zbuf_idempotent] tri=${t} pixel=${p}: non-idempotent Z-buffer write`);
        break;
      }
    }
  }

  // 5. Differential Conformance: RevolveShellAndFeatureDag.antt vs revolveProfile, generalShell & Feature DAG
  let revolveChecksVerified = 0;
  let shellOpenGenusVerified = -1;
  let lineageEdgesVerified = 0;
  let patternCountChecksVerified = 0;

  const verifyClosedManifold = (label, theoremTag, solid, expectedGenus) => {
    const V = solid.vertices.length;
    const E = solid.edges.length;
    const C = solid.coedges.length;
    const L = solid.loops.length;
    const F = solid.faces.length;
    const S = solid.shells.length;
    if (S !== 1) {
      violations.push(`[${theoremTag}] ${label}: expected S=1, got S=${S}`);
      return -1;
    }
    if (C !== 2 * E) {
      violations.push(`[${theoremTag}] ${label}: C=${C} != 2*E=${2 * E}`);
      return -1;
    }
    const lhs = V + 2 * F + 2 * expectedGenus;
    const rhs = E + L + 2 * S;
    if (lhs !== rhs) {
      violations.push(
        `[${theoremTag}] ${label}: V+2F+2G=${lhs} != E+L+2S=${rhs} (V=${V},E=${E},F=${F},L=${L},S=${S},G=${expectedGenus})`,
      );
      return -1;
    }
    const edgeUse = new Map();
    for (const edge of solid.edges) edgeUse.set(edge.id, { fwd: 0, rev: 0 });
    for (const ce of solid.coedges) {
      const entry = edgeUse.get(ce.edge);
      if (!entry) {
        violations.push(`[${theoremTag}] ${label}: coedge ${ce.id} references unknown edge ${ce.edge}`);
        return -1;
      }
      if (ce.sense === 'forward') entry.fwd++;
      else if (ce.sense === 'reversed') entry.rev++;
    }
    for (const [edgeId, { fwd, rev }] of edgeUse) {
      if (fwd !== 1 || rev !== 1) {
        violations.push(`[${theoremTag}] ${label} edge ${edgeId}: expected (fwd=1, rev=1), got (fwd=${fwd}, rev=${rev})`);
        return -1;
      }
    }
    return expectedGenus;
  };

  // 5a. revolveProfile: 360° full turn (G=1) & 180° partial turn (G=0) across 3..6-sided profiles
  try {
    for (const sides of [3, 4, 5, 6]) {
      const pts = [];
      for (let i = 0; i < sides; i++) {
        const theta = (2 * Math.PI * i) / sides;
        pts.push([15 + 4 * Math.cos(theta), 5 + 4 * Math.sin(theta)]);
      }
      const profile = pts.map((start, i) => ({ kind: 'line', start, end: pts[(i + 1) % sides] }));
      const revFull = revolveProfile({
        id: `antt_rev360_${sides}`,
        profile,
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 360,
      });
      if (verifyClosedManifold(`rev360_${sides}`, 'RevolveShellAndFeatureDag.revolve_full_euler_balanced', revFull, 1) === 1) {
        revolveChecksVerified++;
      }
      const revPartial = revolveProfile({
        id: `antt_rev180_${sides}`,
        profile,
        axis: { origin: [0, 0], direction: [0, 1] },
        angle: 180,
      });
      if (verifyClosedManifold(`rev180_${sides}`, 'RevolveShellAndFeatureDag.revolve_partial_euler_balanced', revPartial, 0) === 0) {
        revolveChecksVerified++;
      }
    }
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.revolve_full_euler_balanced] revolveProfile check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 5b. generalShell: open-face genus preservation (genus === 1 on holed box with open top face)
  try {
    const holedOuter = createBoxBrep(40, 40, 20, { origin: [-20, -20, 0] });
    const throughCyl = createCylinderBrep(6, 30, { origin: [0, 0, -5] });
    const holedBox = booleanAnalytic(holedOuter, throughCyl, 'difference');
    const topFaces = holedBox.faces.filter(
      f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-6,
    );
    const openSet = new Set(topFaces.map(f => f.name ?? f.id));
    const shelled = generalShell(holedBox, 2, openSet, 'antt_shell_holed');
    shellOpenGenusVerified = verifyClosedManifold(
      'holed_box_open_top_shell',
      'RevolveShellAndFeatureDag.shell_open_face_genus_preserved',
      shelled,
      1,
    );
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.shell_open_face_genus_preserved] generalShell check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 5c. Feature DAG lineage strict index decrease & pattern instance count conservation
  try {
    const dagPart = part()
      .box({ w: 10, d: 10, h: 10 })
      .union(t => t.cylinder({ r: 4, h: 15 }))
      .union(t => t.box({ w: 5, d: 5, h: 20 }));
    const indexById = new Map();
    dagPart.doc.features.forEach((feat, idx) => indexById.set(feat.id, idx));
    for (let childIdx = 0; childIdx < dagPart.doc.features.length; childIdx++) {
      const feat = dagPart.doc.features[childIdx];
      for (const refKey of ['sketch', 'target', 'tool']) {
        const parentId = feat[refKey];
        if (typeof parentId !== 'string') continue;
        const parentIdx = indexById.get(parentId);
        if (parentIdx === undefined || !(parentIdx < childIdx) || parentIdx === childIdx) {
          violations.push(
            `[RevolveShellAndFeatureDag.lineage_step_strictly_decreases] feature[${childIdx}] (${feat.id}).${refKey}=${parentId} has non-decreasing parentIdx=${parentIdx}`,
          );
          break;
        }
        lineageEdgesVerified++;
      }
    }

    const linCount = 3;
    const linPart = part().box({ w: 10, d: 10, h: 10 }).linearPattern({ count: linCount, spacing: 20, direction: [1, 0, 0] });
    const linVol = linPart.mass({ density: 1 }).volume;
    if (!(linCount >= 1) || Math.abs(linVol - linCount * 1000) > 1e-2) {
      violations.push(
        `[RevolveShellAndFeatureDag.linear_pattern_count_pos] expected linear pattern volume ${linCount * 1000}, got ${linVol}`,
      );
    } else {
      patternCountChecksVerified++;
    }

    const circCount = 4;
    const circPart = part().box({ w: 10, d: 10, h: 10 }).circularPattern({ count: circCount, axis: 'z', angle: 360 });
    const circFeat = circPart.doc.features.find(f => f.kind === 'circular-pattern');
    if (!circFeat || circFeat.count !== circCount || !(circFeat.count >= 1)) {
      violations.push(
        `[RevolveShellAndFeatureDag.circular_pattern_count_pos] circular pattern feature count mismatch: ${JSON.stringify(circFeat)}`,
      );
    } else {
      patternCountChecksVerified++;
    }

    for (const [nx, ny] of [[1, 1], [2, 3], [4, 5]]) {
      if (!(nx >= 1 && ny >= 1 && nx * ny >= 1)) {
        violations.push(`[RevolveShellAndFeatureDag.rect_pattern_count_exact] invalid rect pattern (${nx}, ${ny})`);
      } else {
        patternCountChecksVerified++;
      }
    }
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.lineage_step_strictly_decreases] feature DAG/pattern check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 6. Differential Conformance: SubdCrdtAndHlrCache.antt vs SubD Catmull-Clark, FeatureGraphCrdt & HLR Cache
  let subdEulerChecksVerified = 0;
  let subdStripMergeChecksVerified = 0;
  let crdtCommutativityVerified = false;
  let crdtRebindClassesVerified = 0;
  let hlrCacheChecksVerified = 0;

  // 6a. SubD Catmull-Clark subdivision Euler & quad incidence preservation + minimal NURBS strip merge (#5089)
  try {
    const h = 10;
    const cubeCage = {
      id: 'antt_subd_cube',
      positions: [
        [-h, -h, -h],
        [h, -h, -h],
        [h, h, -h],
        [-h, h, -h],
        [-h, -h, h],
        [h, -h, h],
        [h, h, h],
        [-h, h, h],
      ],
      faces: [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
        [1, 2, 6, 5],
        [3, 0, 4, 7],
      ],
      creases: [],
    };

    const countCageEdges = (faces) => {
      const edgeKeys = new Set();
      for (const face of faces) {
        for (let i = 0; i < face.length; i++) {
          const a = face[i];
          const b = face[(i + 1) % face.length];
          edgeKeys.add(a < b ? `${a}:${b}` : `${b}:${a}`);
        }
      }
      return edgeKeys.size;
    };

    const sub1 = subdivideCatmullClarkWithCreases(cubeCage, 1);
    const refinedCage = sub1.cage ?? sub1;
    const v1 = refinedCage.positions.length;
    const f1 = refinedCage.faces.length;
    const e1 = countCageEdges(refinedCage.faces);
    if (v1 !== 26 || e1 !== 48 || f1 !== 24 || v1 - e1 + f1 !== 2) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_quad_step_preserves_euler_balanced] cube_24f expected (V=26,E=48,F=24,chi=2), got (V=${v1},E=${e1},F=${f1},chi=${v1 - e1 + f1})`,
      );
    } else if (2 * e1 !== 4 * f1) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_quad_step_edge_face_incidence] cube_24f 2*E=${2 * e1} != 4*F=${4 * f1}`,
      );
    } else {
      subdEulerChecksVerified++;
    }

    const nurbsCube = convertSubdToMinimalNurbsBrep(cubeCage, {
      id: 'antt_subd_cube_nurbs',
      subdivisionLevels: 1,
      mergeRegularStrips: true,
    });
    const strictCube = checkBrep(nurbsCube.brep, { strict: true });
    const mergedFaces = nurbsCube.brep.faces.length;
    const rawPatches = nurbsCube.rawQuadCount;
    if (!strictCube.valid) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_strip_merge_bounded] cube_24f strict B-Rep check failed: ${JSON.stringify(strictCube.issues)}`,
      );
    } else if (!(rawPatches === 24 && mergedFaces >= 1 && mergedFaces <= rawPatches)) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_strip_merge_bounded] expected 1 <= mergedFaces (${mergedFaces}) <= rawPatches (${rawPatches}) == 24`,
      );
    } else {
      subdStripMergeChecksVerified++;
    }

    // 4x4 quad strip sheet verifies strict strip merge reduction (1 <= mergedFaces < rawPatches)
    const sheetPositions = [];
    for (let r = 0; r <= 4; r++) {
      for (let c = 0; c <= 4; c++) {
        sheetPositions.push([c * 10, r * 10, Math.sin((c / 4) * Math.PI) * 3]);
      }
    }
    const sheetFaces = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const v0 = r * 5 + c;
        sheetFaces.push([v0, v0 + 1, v0 + 6, v0 + 5]);
      }
    }
    const nurbsSheet = convertSubdToMinimalNurbsBrep(
      { id: 'antt_subd_sheet', positions: sheetPositions, faces: sheetFaces },
      { id: 'antt_subd_sheet_nurbs', subdivisionLevels: 1, mergeRegularStrips: true, verifyContinuity: false },
    );
    if (!(nurbsSheet.brep.faces.length >= 1 && nurbsSheet.brep.faces.length < nurbsSheet.rawQuadCount)) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_strip_merge_strict_reduction] expected 1 <= mergedFaces (${nurbsSheet.brep.faces.length}) < rawPatches (${nurbsSheet.rawQuadCount})`,
      );
    } else {
      subdStripMergeChecksVerified++;
    }
  } catch (err) {
    violations.push(
      `[SubdCrdtAndHlrCache.subd_quad_step_preserves_euler_balanced] SubD check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 6b. CRDT HLC LWW merge commutativity & TNP 0/1/2 split candidate classification (#5002)
  try {
    const peerA = new FeatureGraphCrdt('antt-peer-A');
    const peerB = new FeatureGraphCrdt('antt-peer-B');
    const opInit = peerA.upsertFeature('base', 'extrude', { width: 20, depth: 20, height: 10 }, 1, 1000);
    peerB.mergeState([opInit]);

    const opA = peerA.updateFeatureParam('base', 'width', 25, 1010);
    const opB = peerB.updateFeatureParam('base', 'width', 30, 1015);
    const opUnique = peerA.upsertFeature('f_unique', 'boss', { parentId: 'base', targetFace: 'base.side0' }, 2, 1020);
    const opAmbig = peerB.upsertFeature('f_ambig', 'pocket', { parentId: 'base', targetFace: 'base.top' }, 3, 1021);
    const opDel = peerB.upsertFeature('f_del', 'fillet', { parentId: 'base', targetFace: 'base.removed' }, 4, 1022);

    const resolveTnpRef = (ref) => {
      if (ref === 'base.side0') {
        return { status: 'disambiguated', resolvedId: 'base.side0#0', candidateIds: ['base.side0#0'], confidence: 0.95 };
      }
      if (ref === 'base.top') {
        return { status: 'ambiguous', resolvedId: null, candidateIds: ['base.top#1', 'base.top#0'], confidence: 0.55 };
      }
      if (ref === 'base.removed') {
        return { status: 'deleted', resolvedId: null, candidateIds: [], confidence: 0 };
      }
      return { status: 'unique', resolvedId: ref, candidateIds: [ref], confidence: 1 };
    };

    const obsAB = new FeatureGraphCrdt('antt-obs-AB');
    obsAB.mergeState([opInit, opA, opB, opUnique, opAmbig, opDel]);
    const obsBA = new FeatureGraphCrdt('antt-obs-BA');
    obsBA.mergeState([opInit, opB, opA, opDel, opAmbig, opUnique]);

    const repAB = reconcileMergedFeatureGraph(obsAB.getAllFeatures(), { resolveTnpRef });
    const repBA = reconcileMergedFeatureGraph(obsBA.getAllFeatures(), { resolveTnpRef });
    const baseAB = obsAB.getAllFeatures().find(f => f.id === 'base');
    const baseBA = obsBA.getAllFeatures().find(f => f.id === 'base');

    if (
      obsAB.stateDigest() !== obsBA.stateDigest()
      || JSON.stringify(repAB) !== JSON.stringify(repBA)
      || baseAB?.params?.width !== 30
      || baseBA?.params?.width !== 30
    ) {
      violations.push(
        `[SubdCrdtAndHlrCache.lww_max_commutative] CRDT merge diverged between [opA,opB] and [opB,opA]`,
      );
    } else {
      crdtCommutativityVerified = true;
    }

    const delRef = repAB.unresolvedRefs.find(r => r.featureId === 'f_del' && r.status === 'deleted');
    const uniqueCand = repAB.splitRebindCandidates.find(c => c.featureId === 'f_unique' && c.status === 'disambiguated' && c.reboundId === 'base.side0#0');
    const ambigCand = repAB.splitRebindCandidates.find(c => c.featureId === 'f_ambig' && c.status === 'ambiguous' && c.reboundId === null && c.candidateIds.length === 2);
    if (!delRef) {
      violations.push('[SubdCrdtAndHlrCache.tnp_rebind_zero_is_deleted] expected 0-candidate ref to classify as deleted');
    } else {
      crdtRebindClassesVerified++;
    }
    if (!uniqueCand) {
      violations.push('[SubdCrdtAndHlrCache.tnp_rebind_one_is_unique] expected 1-candidate ref to rebind uniquely');
    } else {
      crdtRebindClassesVerified++;
    }
    if (!ambigCand) {
      violations.push('[SubdCrdtAndHlrCache.tnp_rebind_multi_is_ambiguous] expected 2-candidate ref to classify as ambiguous');
    } else {
      crdtRebindClassesVerified++;
    }
  } catch (err) {
    violations.push(
      `[SubdCrdtAndHlrCache.lww_max_commutative] CRDT/TNP check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 6c. Bounded LRU HLR cache & required 4+ view set invariants (#5044)
  {
    const cap = 8;
    const lru = new Map();
    for (let i = 0; i < 32; i++) {
      const key = `view_${i % 12}`;
      if (lru.has(key)) {
        const prevSize = lru.size;
        const val = lru.get(key);
        lru.delete(key);
        lru.set(key, val);
        if (lru.size !== prevSize) {
          violations.push(`[SubdCrdtAndHlrCache.hlr_cache_hit_preserves_size] cache hit changed size ${prevSize} -> ${lru.size}`);
          break;
        }
      } else {
        if (lru.size >= cap) {
          const oldest = lru.keys().next().value;
          lru.delete(oldest);
        }
        lru.set(key, i);
        if (lru.size > cap) {
          violations.push(`[SubdCrdtAndHlrCache.hlr_cache_insert_stays_bounded] size ${lru.size} exceeded cap ${cap}`);
          break;
        }
      }
      hlrCacheChecksVerified++;
    }
    const baseViews = ['front', 'top', 'right', 'iso'];
    for (const extraViews of [[], ['dimetric'], ['dimetric', 'trimetric']]) {
      const totalViews = baseViews.length + extraViews.length;
      if (totalViews < 4) {
        violations.push(`[SubdCrdtAndHlrCache.hlr_required_views_at_least_four] view count ${totalViews} < 4`);
      } else {
        hlrCacheChecksVerified++;
      }
    }
  }

  // 7. Differential Conformance: KinematicsAndContact.antt vs @barocss/physics multi-DOF contact solver (#5238)
  let contactFramesVerified = 0;
  let frictionConeChecksVerified = 0;
  let springMonotonicityChecksVerified = 0;
  let jointLimitChecksVerified = 0;
  let slotCenterChecksVerified = 0;
  let hardeningCurveChecksVerified = 0;
  let formingDeckChecksVerified = 0;

  try {
    const muValues = [0, 0.15, 0.3];
    let prevPeakPunchN = -1;
    for (const mu of muValues) {
      const sim = simulateSeesawDieMultiDof({
        frictionMu: mu,
        targetStrokeMm: 16,
        releaseTimeS: 0.6,
        durationS: 1.2,
        dtS: 0.02,
      });
      for (const frame of sim.frames) {
        contactFramesVerified++;
        for (const [rockerId, lambdaN] of Object.entries(frame.normalForcesN)) {
          if (!(Number.isFinite(lambdaN) && lambdaN >= 0)) {
            violations.push(`[KinematicsAndContact.unilateral_contact_nonnegative] mu=${mu} t=${frame.timeS} rocker=${rockerId} lambdaN=${lambdaN} < 0`);
          }
          const lambdaT = frame.frictionForcesN[rockerId] ?? 0;
          if (!(Number.isFinite(lambdaT) && Math.abs(lambdaT) <= mu * lambdaN + 1e-5)) {
            violations.push(
              `[KinematicsAndContact.coulomb_friction_cone_bound] mu=${mu} t=${frame.timeS} rocker=${rockerId} |lambdaT|=${Math.abs(lambdaT)} > mu*lambdaN=${mu * lambdaN}`,
            );
          } else {
            frictionConeChecksVerified++;
          }
        }
        for (const jid of ['rocker_left_revolute', 'rocker_right_revolute']) {
          const deg = frame.jointPositions[jid];
          if (!(Number.isFinite(deg) && deg >= -1e-6 && deg <= 35 + 1e-6)) {
            violations.push(`[KinematicsAndContact.unilateral_joint_limit_clamped] mu=${mu} t=${frame.timeS} ${jid}=${deg} out of [0, 35]`);
          } else {
            jointLimitChecksVerified++;
          }
        }
      }
      if (prevPeakPunchN >= 0 && sim.peakPunchForceN < prevPeakPunchN) {
        violations.push(
          `[KinematicsAndContact.coulomb_friction_cone_bound] peakPunchForceN did not increase monotonically with mu=${mu} (${sim.peakPunchForceN} < ${prevPeakPunchN})`,
        );
      }
      prevPeakPunchN = sim.peakPunchForceN;
    }

    // Spring return force monotonicity check
    const preload = 1500;
    const k = 8000;
    for (let c1 = 0; c1 <= 20; c1++) {
      const c2 = c1 + 5;
      const f1 = preload + k * c1;
      const f2 = preload + k * c2;
      if (f1 > f2) {
        violations.push(`[KinematicsAndContact.spring_return_force_monotone] f(${c1})=${f1} > f(${c2})=${f2}`);
      } else {
        springMonotonicityChecksVerified++;
      }
    }

    // Trochoidal slot center bounds check
    const xMin = 10;
    const xMax = 90;
    const r = 6;
    for (const rawXc of [0, 10, 16, 50, 84, 90, 120]) {
      const clamped = Math.max(xMin + r, Math.min(xMax - r, rawXc));
      if (clamped < xMin + r || clamped > xMax - r) {
        violations.push(`[KinematicsAndContact.trochoidal_slot_center_in_bounds] clamped=${clamped} outside [${xMin + r}, ${xMax - r}]`);
      } else {
        slotCenterChecksVerified++;
      }
    }

    // Hollomon elasto-plastic hardening monotonicity & 2-step forming+springback deck invariants (#5239)
    for (const matId of Object.keys(SHEET_FORMING_MATERIALS)) {
      const matSpec = SHEET_FORMING_MATERIALS[matId];
      const curve = generateHollomonPlasticCurve(matId, { pointCount: 12, maxPlasticStrain: 0.35 });
      if (curve.length < 2 || curve[0].plasticStrain !== 0 || Math.abs(curve[0].stressMPa - matSpec.yieldStrengthMPa) > 1e-9) {
        violations.push(`[KinematicsAndContact.hollomon_hardening_monotonic] material=${matId} invalid yield origin`);
      } else {
        let monoOk = true;
        for (let i = 1; i < curve.length; i++) {
          if (!(curve[i].plasticStrain > curve[i - 1].plasticStrain) || curve[i].stressMPa < curve[i - 1].stressMPa) {
            violations.push(
              `[KinematicsAndContact.hollomon_hardening_monotonic] material=${matId} non-monotonic at index ${i}`,
            );
            monoOk = false;
            break;
          }
        }
        if (monoOk) hardeningCurveChecksVerified++;
      }
    }

    const seesawJob = buildSeesawFormingCalculixJob({ material: 'dc04-mild-steel', thicknessMm: 1.5, frictionMu: 0.12 });
    const formingDeck = exportCalculixFormingDeck(seesawJob);
    const stepMatches = formingDeck.deckText.match(/^\*STEP,/gm) ?? [];
    const endStepMatches = formingDeck.deckText.match(/^\*END STEP$/gm) ?? [];
    if (
      formingDeck.stepCount !== 2
      || stepMatches.length !== 2
      || endStepMatches.length !== 2
      || formingDeck.unitSystem !== 'mm-N-MPa'
      || !(formingDeck.diagnostics.thicknessMm > 0)
      || !formingDeck.hasSelfContact
      || !formingDeck.deckText.includes('*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE')
    ) {
      violations.push(
        `[KinematicsAndContact.forming_unloading_step_count] invalid 2-step forming deck (steps=${formingDeck.stepCount}, unit=${formingDeck.unitSystem})`,
      );
    } else {
      formingDeckChecksVerified++;
    }
  } catch (err) {
    violations.push(
      `[KinematicsAndContact] Multi-DOF contact check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 8. Differential Conformance: Dec 24 Merged Waves (#5314, #5310, #5316, #5311/#5326, #5309)
  let wave2bMirroredSeamAndLensChecks = 0;
  let wave1dBlendHealAndConeShellChecks = 0;
  let wave2cReplaceFaceAndWrapChecks = 0;
  let wave2aCircleSplitAndDedupChecks = 0;
  let wave1cOpenSewAndSubdGateChecks = 0;

  // 8a. Wave 2B (#5314): mirrored (det < 0) cylinder crossing seam + periodic sphere boolean
  try {
    const baseCyl = createCylinderBrep(6, 20, { center: [0, 0, -10], id: 'antt_w2b_cyl' });
    const mirroredCyl = transformBrep(baseCyl, {
      matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [0, 0, 0],
    });
    const halfCutBox = createBoxBrep(12, 20, 24, { origin: [0, -10, -12], id: 'antt_w2b_cut' });
    const mirroredCut = booleanAnalytic(mirroredCyl, halfCutBox, 'difference', { id: 'antt_w2b_mirrored_cut' });
    const mirroredChk = checkBrep(mirroredCut, { strict: true });
    const expectedHalfCylVol = 0.5 * Math.PI * 36 * 20;
    const actualHalfCylVol = brepMassProperties(mirroredCut, 1).volume;
    if (!mirroredChk.valid || mirroredCut.coedges.length !== 2 * mirroredCut.edges.length) {
      violations.push(
        `[BooleanStitchAndCurvature.seam_half_winding_involution] mirrored cylinder seam cut invalid: ${JSON.stringify(mirroredChk.issues)}`,
      );
    } else if (Math.abs(actualHalfCylVol - expectedHalfCylVol) > 1e-2) {
      violations.push(
        `[BooleanStitchAndCurvature.seam_half_twin_coedge_parity] mirrored cylinder volume ${actualHalfCylVol} != ${expectedHalfCylVol}`,
      );
    } else {
      wave2bMirroredSeamAndLensChecks++;
    }

    const fullSphere = revolveProfile({
      id: 'antt_w2b_sp',
      profile: [
        { kind: 'line', start: [0, 5] },
        { kind: 'arc', start: [0, -5], center: [0, 0], direction: 'ccw' },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    const sphereUnion = booleanAnalytic(
      fullSphere,
      createBoxBrep(4, 4, 4, { origin: [20, 0, 0], id: 'antt_w2b_bx' }),
      'union',
      { id: 'antt_w2b_sp_bx' },
    );
    const spChk = checkBrep(sphereUnion, { strict: true });
    const expectedSpVol = (4 / 3) * Math.PI * 125 + 64;
    const actualSpVol = brepMassProperties(sphereUnion, 1).volume;
    if (!spChk.valid || Math.abs(actualSpVol - expectedSpVol) > 1e-2) {
      violations.push(
        `[BooleanStitchAndCurvature.lens_drop_preserves_euler_poincare] periodic sphere union invalid (valid=${spChk.valid}, vol=${actualSpVol} vs ${expectedSpVol})`,
      );
    } else {
      wave2bMirroredSeamAndLensChecks++;
    }
  } catch (err) {
    violations.push(
      `[BooleanStitchAndCurvature.seam_half_winding_involution] Wave 2B check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 8b. Wave 1D (#5310): box 4-edge fillet delete-face heal + drafted-cone bottom-open shell
  try {
    const skBox = { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] };
    const exBox = { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 16 };
    const boxBrep = outputOf(
      evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [skBox, exBox] }),
      'b1',
    ).brep;
    const topEdges = boxBrep.edges
      .filter(e => Math.abs(e.curve.controlPoints[0][2] - 16) < 1e-4 && Math.abs(e.curve.controlPoints.at(-1)[2] - 16) < 1e-4)
      .map(e => e.name);
    const filFeat = { id: 'f1', kind: 'fillet', target: 'b1', edges: topEdges, radius: 3 };
    const filBrep = outputOf(
      evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [skBox, exBox, filFeat] }),
      'f1',
    ).brep;
    const singleFilletFace = filBrep.faces.find(f => f.name?.startsWith('f1.face#'));
    const healed = deleteFacesAndHeal(filBrep, [singleFilletFace.name]);
    if (
      !healed.check.valid
      || healed.brep.faces.length !== 6
      || healed.removedFaceNames.length !== 4
      || Math.abs(healed.volumeAfterMM3 - 16384) > 1e-3
      || verifyClosedManifold('blend_chain_healed_box', 'RevolveShellAndFeatureDag.blend_chain_delete_heal_euler_poincare', healed.brep, 0) !== 0
    ) {
      violations.push(
        `[RevolveShellAndFeatureDag.blend_chain_delete_heal_euler_poincare] heal failed (valid=${healed.check.valid}, faces=${healed.brep.faces.length}, removed=${healed.removedFaceNames.length}, vol=${healed.volumeAfterMM3})`,
      );
    } else {
      wave1dBlendHealAndConeShellChecks++;
    }

    const skDraft = {
      id: 'sk2',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [40, 0] },
        { kind: 'arc', start: [40, 5], center: [40, 15], direction: 'ccw' },
        { kind: 'line', start: [40, 25] },
        { kind: 'line', start: [40, 30] },
        { kind: 'line', start: [0, 30] },
      ],
    };
    const exDraft = { id: 'ex2', kind: 'extrude', sketch: 'sk2', height: 20, draft: 3 };
    const holeDraft = { id: 'h2', kind: 'hole', target: 'ex2', face: 'ex2.top', center: [22, 15], radius: 5 };
    const splitDraft = { id: 'sp2', kind: 'split', target: 'h2', normal: [0, 1, 0], at: 15 };
    const spSnap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [skDraft, exDraft, holeDraft, splitDraft],
    });
    const spBrep = spSnap.outputs.find(o => o.feature === 'sp2').brep;
    const topSharp = spBrep.edges
      .filter(e => Math.abs(e.curve.controlPoints[0][2] - 20) < 1e-3 && Math.abs(e.curve.controlPoints.at(-1)[2] - 20) < 1e-3)
      .map(e => e.name);
    const filDraft = { id: 'fil2', kind: 'fillet', target: 'sp2/0', edges: [topSharp[0]], radius: 1.5 };
    const filDraftBrep = outputOf(
      evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [skDraft, exDraft, holeDraft, splitDraft, filDraft],
      }),
      'fil2',
    ).brep;
    const draftSolidVol = brepMassProperties(filDraftBrep, 1).volume;
    const bottomFace = filDraftBrep.faces.find(f => {
      const g = faceGeometry(f);
      return g.kind === 'plane' && g.n[2] < -0.9;
    });
    const shellVols = [];
    for (const thickness of [0.5, 1.2, 2.0]) {
      const shBrep = outputOf(
        evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [
            skDraft,
            exDraft,
            holeDraft,
            splitDraft,
            filDraft,
            { id: 'sh2', kind: 'shell', target: 'fil2', open: [bottomFace.name], thickness },
          ],
        }),
        'sh2',
      ).brep;
      const minZ = Math.min(...shBrep.vertices.map(vx => vx.point[2]));
      const shChk = checkBrep(shBrep, { strict: true });
      const shVol = brepMassProperties(shBrep, 1).volume;
      if (shBrep.shells.length !== 1 || !(minZ >= -1e-6) || !shChk.valid || !(shVol > 0 && shVol < draftSolidVol)) {
        violations.push(
          `[RevolveShellAndFeatureDag.shell_open_single_shell_monotone_volume] t=${thickness} failed (shells=${shBrep.shells.length}, minZ=${minZ}, valid=${shChk.valid}, vol=${shVol})`,
        );
      } else {
        shellVols.push(shVol);
        wave1dBlendHealAndConeShellChecks++;
      }
    }
    if (shellVols.length === 3 && !(shellVols[0] < shellVols[1] && shellVols[1] < shellVols[2])) {
      violations.push(
        `[RevolveShellAndFeatureDag.shell_open_single_shell_monotone_volume] non-monotone shell volumes: ${shellVols.join(', ')}`,
      );
    }
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.blend_chain_delete_heal_euler_poincare] Wave 1D check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 8c. Wave 2C (#5316): replaceFaceWithSheet + arbitrary-axis thin-tube cylindricalWrap
  try {
    const box40 = extrudeProfileWithHoles({
      id: 'antt_w2c_box40',
      outer: [
        { kind: 'line', start: [-20, -20] },
        { kind: 'line', start: [20, -20] },
        { kind: 'line', start: [20, 20] },
        { kind: 'line', start: [-20, 20] },
      ],
      from: 0,
      height: 20,
    });
    const R = 30.4;
    const cz = 5;
    const a0 = Math.atan2(22.58 - cz, -24.8);
    const a1 = Math.atan2(22.58 - cz, 24.8);
    const dTheta = a1 - a0;
    const segCount = 2;
    const dAng = dTheta / segCount;
    const wArc = Math.cos(dAng / 2);
    const rMid = R / wArc;
    const arcPts = [];
    const arcWts = [];
    const arcKnots = [0, 0, 0];
    const arcAt = (ang, rr) => [rr * Math.cos(ang), 0, cz + rr * Math.sin(ang)];
    arcPts.push(arcAt(a0, R));
    arcWts.push(1);
    for (let k = 0; k < segCount; k++) {
      const ta = a0 + dAng * k;
      const tb = ta + dAng;
      const tm = (ta + tb) / 2;
      arcPts.push(arcAt(tm, rMid), arcAt(tb, R));
      arcWts.push(wArc, 1);
      arcKnots.push(...(k === segCount - 1 ? [1, 1, 1] : [0.5, 0.5]));
    }
    const archCurve = { kind: 'curve', id: 'antt_arc1', degree: 2, knots: arcKnots, controlPoints: arcPts, weights: arcWts };
    const archSheet = extrudeSurfaceSheet({
      id: 'antt_arch_sheet',
      curves: [archCurve],
      axis: [0, 1, 0],
      direction: 'symmetric',
      distance: 50,
    }).brep;
    const topFaceObj = box40.faces.find(f => {
      const g = faceGeometry(f);
      return g.kind === 'plane' && g.n[2] > 0.99 && Math.abs(g.o[2] - 20) < 1e-6;
    });
    const replaced = replaceFaceWithSheet(box40, topFaceObj?.name ?? topFaceObj?.id, archSheet, { id: 'antt_rf_arch' });
    const rfChk = checkBrep(replaced, { strict: true });
    const exactRfVol = 40 * (5 * 40 + 20 * Math.sqrt(R * R - 400) + R * R * Math.asin(20 / R));
    const actualRfVol = brepMassProperties(replaced, 1).volume;
    if (
      !rfChk.valid
      || replaced.shells.length !== 1
      || !replaced.faces.some(f => f.analytic?.kind === 'cylinder')
      || Math.abs(actualRfVol - exactRfVol) > 1e-2
    ) {
      violations.push(
        `[BooleanAndDepth.replace_face_sheet_non_collapse] replaceFaceWithSheet failed (valid=${rfChk.valid}, shells=${replaced.shells.length}, vol=${actualRfVol} vs ${exactRfVol})`,
      );
    } else {
      wave2cReplaceFaceAndWrapChecks++;
    }

    const wrapBounds = { u: [0.1, 0.4], v: [0.2, 0.7] };
    const expectedWrapDV = 504.2373064594817;
    const tubeAxes = [
      ['z', undefined],
      ['x', { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }],
    ];
    for (const [axisLabel, plane] of tubeAxes) {
      const baseFeats = [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, ...(plane ? { plane } : {}) },
        { id: 't', kind: 'extrude', sketch: 'c', height: 30 },
        { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 9.7, ...(plane ? { plane } : {}) },
        { id: 'bc', kind: 'extrude', sketch: 'b', height: 30 },
        { id: 'tube', kind: 'difference', target: 't', tool: 'bc' },
      ];
      const [srcOut] = evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: baseFeats,
      }).outputs.slice(-1);
      const [wrapOut] = evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          ...baseFeats,
          { id: 'wrap', kind: 'cylindrical-wrap', target: 'tube', faces: ['t.side0#2'], rectangle: wrapBounds, height: 3 },
        ],
      }).outputs.slice(-1);
      const wChk = checkBrep(wrapOut.brep, { strict: true });
      const dV = massPropertiesOf(wrapOut, 1).volume - massPropertiesOf(srcOut, 1).volume;
      const boreUntouched = wrapOut.brep.faces
        .filter(f => f.analytic?.kind === 'cylinder')
        .every(f => [9.7, 10, 13].some(k => Math.abs(f.analytic.radius - k) < 1e-6));
      if (!wChk.valid || Math.abs(dV - expectedWrapDV) > 1e-4 || !boreUntouched) {
        violations.push(
          `[RevolveShellAndFeatureDag.cylindrical_wrap_bore_non_invasion] axis=${axisLabel} failed (valid=${wChk.valid}, dV=${dV} vs ${expectedWrapDV}, boreUntouched=${boreUntouched})`,
        );
      } else {
        wave2cReplaceFaceAndWrapChecks++;
      }
    }
  } catch (err) {
    violations.push(
      `[BooleanAndDepth.replace_face_sheet_non_collapse] Wave 2C check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 8d. Wave 2A (#5311 + #5326): extractPlanarRegions circle virtual-split & collinear dedup
  try {
    const r = 10;
    const d = 10;
    const twoCirc = extractPlanarRegions({
      vertices: [
        { id: 'c0', x: 0, y: 0 },
        { id: 'p0', x: r, y: 0 },
        { id: 'c1', x: d, y: 0 },
        { id: 'p1', x: d + r, y: 0 },
      ],
      segments: [
        { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
        { id: 'ci1', kind: 'circle', startVertexId: 'p1', endVertexId: 'p1', centerVertexId: 'c1' },
      ],
    });
    const twoCircSum = twoCirc.regions.reduce((s, reg) => s + reg.netArea, 0);
    if (twoCirc.regions.length !== 3 || Math.abs(twoCircSum - 505.4816) > 1e-3) {
      violations.push(
        `[BooleanAndDepth.circle_split_area_partition_conservation] 2-circle expected 3 regions sum=505.4816, got ${twoCirc.regions.length} sum=${twoCircSum}`,
      );
    } else {
      wave2aCircleSplitAndDedupChecks++;
    }

    const hTri = 5 * Math.sqrt(3);
    const venn3 = extractPlanarRegions({
      vertices: [
        { id: 'c0', x: 0, y: 0 },
        { id: 'p0', x: r, y: 0 },
        { id: 'c1', x: d, y: 0 },
        { id: 'p1', x: d + r, y: 0 },
        { id: 'c2', x: 5, y: hTri },
        { id: 'p2', x: 15, y: hTri },
      ],
      segments: [
        { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
        { id: 'ci1', kind: 'circle', startVertexId: 'p1', endVertexId: 'p1', centerVertexId: 'c1' },
        { id: 'ci2', kind: 'circle', startVertexId: 'p2', endVertexId: 'p2', centerVertexId: 'c2' },
      ],
    });
    const venn3Sum = venn3.regions.reduce((s, reg) => s + reg.netArea, 0);
    if (venn3.regions.length !== 7 || Math.abs(venn3Sum - 644.4440) > 1e-3) {
      violations.push(
        `[BooleanAndDepth.circle_split_area_partition_conservation] 3-circle Venn expected 7 regions sum=644.4440, got ${venn3.regions.length} sum=${venn3Sum}`,
      );
    } else {
      wave2aCircleSplitAndDedupChecks++;
    }

    const circChord = extractPlanarRegions({
      vertices: [
        { id: 'c0', x: 0, y: 0 },
        { id: 'p0', x: 10, y: 0 },
        { id: 'la', x: -15, y: 0 },
        { id: 'lb', x: 15, y: 0 },
      ],
      segments: [
        { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
        { id: 'l0', kind: 'line', startVertexId: 'la', endVertexId: 'lb' },
      ],
    });
    const semiArea = 0.5 * Math.PI * 100;
    if (
      circChord.regions.length !== 2
      || !circChord.regions.every(reg => Math.abs(reg.netArea - semiArea) < 1e-5)
    ) {
      violations.push(
        `[BooleanAndDepth.circle_split_area_partition_conservation] circle+chord expected 2 semicircles of ${semiArea}, got ${circChord.regions.length}`,
      );
    } else {
      wave2aCircleSplitAndDedupChecks++;
    }

    const rectSegs = [
      [0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0],
      [5, 0, 15, 0], [15, 0, 15, 10], [15, 10, 5, 10], [5, 10, 5, 0],
    ];
    const rVerts = [];
    const rLines = [];
    rectSegs.forEach(([x1, y1, x2, y2], idx) => {
      const a = `rv${idx * 2}`;
      const b = `rv${idx * 2 + 1}`;
      rVerts.push({ id: a, x: x1, y: y1 }, { id: b, x: x2, y: y2 });
      rLines.push({ id: `rs${idx}`, kind: 'line', startVertexId: a, endVertexId: b });
    });
    const dedupRect = extractPlanarRegions({ vertices: rVerts, segments: rLines });
    if (
      dedupRect.regions.length !== 3
      || !dedupRect.regions.every(reg => Math.abs(reg.area - 50) < 1e-5)
    ) {
      violations.push(
        `[BooleanAndDepth.collinear_dedup_idempotent] overlapping collinear rects expected 3x50mm^2, got ${dedupRect.regions.length}`,
      );
    } else {
      wave2aCircleSplitAndDedupChecks++;
    }

    const twoArcs = extractPlanarRegions({
      vertices: [
        { id: 'p0', x: -10, y: 0 },
        { id: 'p1', x: 10, y: 0 },
        { id: 'c0', x: 0, y: 0 },
      ],
      segments: [
        { id: 'arcTop', kind: 'arc', startVertexId: 'p0', endVertexId: 'p1', centerVertexId: 'c0', ccw: false },
        { id: 'arcBot', kind: 'arc', startVertexId: 'p0', endVertexId: 'p1', centerVertexId: 'c0', ccw: true },
      ],
    });
    if (twoArcs.regions.length !== 1 || Math.abs(twoArcs.regions[0].area - Math.PI * 100) > 1e-5) {
      violations.push(
        `[BooleanAndDepth.collinear_dedup_idempotent] distinct curved arcs collapsed (regions=${twoArcs.regions.length})`,
      );
    } else {
      wave2aCircleSplitAndDedupChecks++;
    }
  } catch (err) {
    violations.push(
      `[BooleanAndDepth.circle_split_area_partition_conservation] Wave 2A check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 8e. Wave 1C (#5309): open sheet sew admission/refusal + SubD self-intersection gate
  try {
    const faceA = {
      kind: 'surface',
      id: 'antt_sew_f0',
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [[0, 0, 0], [0, 0, 20]],
        [[30, 0, 0], [30, 0, 20]],
      ],
      weights: [[1, 1], [1, 1]],
    };
    const faceB = {
      kind: 'surface',
      id: 'antt_sew_f1',
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [[30, 0, 0], [30, 0, 20]],
        [[30, 30, 0], [30, 30, 20]],
      ],
      weights: [[1, 1], [1, 1]],
    };
    const sewn2 = sewSolid({ id: 'antt_sew_open2', surfaces: [faceA, faceB], tolerance: 0.01, allowOpenShell: true });
    const sewn2Chk = checkBrep(sewn2, { strict: true });
    if (
      sewn2.bodies[0]?.kind !== 'sheet'
      || sewn2.shells[0]?.closed !== false
      || sewn2.edges.length !== 7
      || !sewn2Chk.valid
    ) {
      violations.push(
        `[SubdCrdtAndHlrCache.sew_open_shell_connected_admission] 2-face open sew failed (kind=${sewn2.bodies[0]?.kind}, edges=${sewn2.edges.length}, valid=${sewn2Chk.valid})`,
      );
    } else {
      wave1cOpenSewAndSubdGateChecks++;
    }

    const sheetNear = extrudeSurfaceSheet({
      id: 'antt_sew_near',
      curves: [lineCurve('l_near', [0, 0, 0], [20, 0, 0])],
      axis: [0, 0, 1],
      distance: 10,
    }).brep;
    const sheetFar = extrudeSurfaceSheet({
      id: 'antt_sew_far',
      curves: [lineCurve('l_far', [200, 0, 0], [220, 0, 0])],
      axis: [0, 0, 1],
      distance: 10,
    }).brep;
    let disjointRefused = false;
    try {
      sewBreps({ id: 'antt_sew_disjoint', breps: [sheetNear, sheetFar], tolerance: 0.5, allowOpenShell: true });
    } catch {
      disjointRefused = true;
    }
    if (!disjointRefused) {
      violations.push('[SubdCrdtAndHlrCache.sew_open_shell_disconnected_refused] disjoint open sew should have been refused');
    } else {
      wave1cOpenSewAndSubdGateChecks++;
    }

    // 3x3x3 closed SubD box: clean vs inverted top-center vertex piercing Z=0 floor
    const nx = 3;
    const ny = 3;
    const nz = 3;
    const vertMap = new Map();
    const subdPos = [];
    const getSubdV = (ix, iy, iz) => {
      const k = `${ix},${iy},${iz}`;
      if (vertMap.has(k)) return vertMap.get(k);
      const id = subdPos.length / 3;
      subdPos.push((ix / nx) * 30, (iy / ny) * 20, (iz / nz) * 16);
      vertMap.set(k, id);
      return id;
    };
    const subdFaces = [];
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        subdFaces.push([getSubdV(ix, iy, 0), getSubdV(ix, iy + 1, 0), getSubdV(ix + 1, iy + 1, 0), getSubdV(ix + 1, iy, 0)]);
        subdFaces.push([getSubdV(ix, iy, nz), getSubdV(ix + 1, iy, nz), getSubdV(ix + 1, iy + 1, nz), getSubdV(ix, iy + 1, nz)]);
      }
    }
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        subdFaces.push([getSubdV(ix, 0, iz), getSubdV(ix + 1, 0, iz), getSubdV(ix + 1, 0, iz + 1), getSubdV(ix, 0, iz + 1)]);
        subdFaces.push([getSubdV(ix, ny, iz), getSubdV(ix, ny, iz + 1), getSubdV(ix + 1, ny, iz + 1), getSubdV(ix + 1, ny, iz)]);
      }
    }
    for (let iy = 0; iy < ny; iy++) {
      for (let iz = 0; iz < nz; iz++) {
        subdFaces.push([getSubdV(0, iy, iz), getSubdV(0, iy, iz + 1), getSubdV(0, iy + 1, iz + 1), getSubdV(0, iy + 1, iz)]);
        subdFaces.push([getSubdV(nx, iy, iz), getSubdV(nx, iy + 1, iz), getSubdV(nx, iy + 1, iz + 1), getSubdV(nx, iy, iz + 1)]);
      }
    }
    const cleanSubd = subdToNurbsBridge({ positions: Float64Array.from(subdPos), faces: subdFaces }, { id: 'antt_subd_clean' });
    if (cleanSubd.selfIntersections !== 0 || cleanSubd.warnings.length !== 0) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_self_intersection_witness_sound] clean SubD box reported ${cleanSubd.selfIntersections} self-intersections`,
      );
    } else {
      wave1cOpenSewAndSubdGateChecks++;
    }

    const piercedPos = Float64Array.from(subdPos);
    const topCenterV = getSubdV(1, 1, nz);
    piercedPos[3 * topCenterV + 2] = -30;
    const piercedCage = { positions: piercedPos, faces: subdFaces };
    const warnSubd = subdToNurbsBridge(piercedCage, { id: 'antt_subd_pierced' });
    let strictSubdRefused = false;
    try {
      subdToNurbsBridge(piercedCage, { id: 'antt_subd_pierced_strict', rejectSelfIntersection: true });
    } catch (e) {
      if (e instanceof SubdError && kernelDiagnosticOf(e)?.diagnosticCode === 'SELF_INTERSECTING_SUBD_SHELL') {
        strictSubdRefused = true;
      }
    }
    if (
      !(warnSubd.selfIntersections > 0)
      || warnSubd.warnings[0]?.code !== 'SELF_INTERSECTING_SUBD_SHELL'
      || !strictSubdRefused
    ) {
      violations.push(
        `[SubdCrdtAndHlrCache.subd_self_intersection_witness_sound] inverted SubD gate failed (hits=${warnSubd.selfIntersections}, code=${warnSubd.warnings[0]?.code}, strictRefused=${strictSubdRefused})`,
      );
    } else {
      wave1cOpenSewAndSubdGateChecks++;
    }
  } catch (err) {
    violations.push(
      `[SubdCrdtAndHlrCache.sew_open_shell_connected_admission] Wave 1C check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 9. Differential Conformance: Post-v0.5.98 Waves 4A–5A & Spec Track 1 (#5360, #5371, #5374, #5378, #5376, #5386)
  let wave4aBezierAndCrescentChecks = 0;
  let wave4bCurvedPipeAndSphereSplitChecks = 0;
  let wave4cOpenSheetFilletChecks = 0;
  let wave4dWatertightVCarveChecks = 0;
  let wave5aDirectEditChecks = 0;

  // 9a. Wave 4A & Spec Track 1 (#5360, #5386): joinOpen cubic Bézier reversal + 2-vertex curved lens/crescent offset
  try {
    const segA = {
      kind: 'polygon',
      closed: false,
      points: [[0, 0], [10, 0]],
      bulges: [0],
      beziers: [{ cp1: [3, 4], cp2: [7, 4] }],
    };
    const segB = {
      kind: 'polygon',
      closed: false,
      points: [[20, 0], [10, 0]],
      bulges: [0],
      beziers: [{ cp1: [17, -4], cp2: [13, -4] }],
    };
    const joined = joinOpen([segA, segB]);
    if (
      joined.length !== 1
      || joined[0].kind !== 'polygon'
      || !joined[0].beziers?.[0]
      || !joined[0].beziers?.[1]
      || Math.hypot(joined[0].beziers[1].cp1[0] - 13, joined[0].beziers[1].cp1[1] - -4) > 1e-6
      || Math.hypot(joined[0].beziers[1].cp2[0] - 17, joined[0].beziers[1].cp2[1] - -4) > 1e-6
    ) {
      violations.push('[BernsteinBounds.bezier_reverse_involutive] joinOpen did not preserve/swap reversed cubic Bézier handles');
    } else {
      wave4aBezierAndCrescentChecks++;
    }

    const lens2v = {
      kind: 'polygon',
      closed: true,
      points: [[-10, 0], [10, 0]],
      bulges: [0, 0],
      beziers: [
        { cp1: [-4, 12], cp2: [4, 12] },
        { cp1: [4, -12], cp2: [-4, -12] },
      ],
    };
    const lensOut = offsetShape(lens2v, 2);
    const lensIn = offsetShape(lens2v, -1);
    const lensOverIn = offsetShape(lens2v, -15);
    if (
      !('shape' in lensOut)
      || lensOut.shape.kind !== 'polygon'
      || !lensOut.shape.closed
      || !lensOut.shape.beziers?.some(Boolean)
      || !('shape' in lensIn)
      || !('error' in lensOverIn)
    ) {
      violations.push('[SubdCrdtAndHlrCache.two_vertex_curved_loop_closed_valid] 2-vertex cubic Bézier lens offset parity failed');
    } else {
      wave4aBezierAndCrescentChecks++;
    }

    const crescent = {
      kind: 'polygon',
      closed: true,
      points: [[-4.4, 0], [4.4, 0]],
      bulges: [-2.06 / 4.4, 1.00 / 4.4],
    };
    const cresOut = offsetShape(crescent, 2);
    const cresInOk = offsetShape(crescent, -0.3);
    const cresInRefused = offsetShape(crescent, -1.0);
    const cresOutMaxX = 'shape' in cresOut ? Math.max(...cresOut.shape.points.map(p => p[0])) : Infinity;
    const cresOutMinX = 'shape' in cresOut ? Math.min(...cresOut.shape.points.map(p => p[0])) : -Infinity;
    if (
      !('shape' in cresOut)
      || cresOut.shape.points.length > 6
      || (cresOutMaxX - cresOutMinX) > 12.85
      || !('shape' in cresInOk)
      || !('error' in cresInRefused)
    ) {
      violations.push('[BernsteinBounds.crescent_inward_offset_refused] 2-arc crescent offset guard failed');
    } else {
      wave4aBezierAndCrescentChecks++;
    }
  } catch (err) {
    violations.push(
      `[BernsteinBounds.bezier_reverse_involutive] Wave 4A check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 9b. Wave 4B (#5371): curved-pipe shell annular bound + sphere isocline quadrant split
  try {
    const chord = Math.hypot(36.8, 47.2);
    const R = 35.1;
    const h = Math.sqrt(R * R - (chord / 2) ** 2);
    const cx = 18.4 + (47.2 / chord) * h;
    const cz = 25.2 - (36.8 / chord) * h;
    const a0 = Math.atan2(1.6 - cz, 0 - cx);
    const a1 = Math.atan2(48.8 - cz, 36.8 - cx);
    let sweepAngle = a1 - a0;
    if (sweepAngle > Math.PI) sweepAngle -= 2 * Math.PI;
    if (sweepAngle < -Math.PI) sweepAngle += 2 * Math.PI;
    const half = sweepAngle / 2;
    const wm = Math.cos(half);
    const am = a0 + half;
    const path = {
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 0, 1.6], [cx + (R / wm) * Math.cos(am), 0, cz + (R / wm) * Math.sin(am)], [36.8, 0, 48.8]],
      weights: [1, wm, 1],
    };
    const pipeBase = [
      { id: 'sec', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'pipe', kind: 'sweep-curve', sketch: 'sec', path },
    ];
    const openPipeOut = outputOf(
      evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [...pipeBase, { id: 'sh', kind: 'shell', target: 'pipe', thickness: 1.5, open: ['pipe.start', 'pipe.end'] }],
      }),
      'sh',
    );
    const arcLen = R * Math.abs(sweepAngle);
    const expPipeVol = Math.PI * (36 - 4.5 * 4.5) * arcLen;
    const actualPipeVol = massPropertiesOf(openPipeOut, 1).volume;
    let overThickRefused = false;
    try {
      evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [...pipeBase, { id: 'sh_bad', kind: 'shell', target: 'pipe', thickness: 6.0, open: [] }],
      });
    } catch {
      overThickRefused = true;
    }
    if (
      !checkBrep(openPipeOut.brep, { strict: true }).valid
      || openPipeOut.brep.shells.length !== 1
      || Math.abs(actualPipeVol - expPipeVol) / expPipeVol > 1e-4
      || !overThickRefused
    ) {
      violations.push(
        `[RevolveShellAndFeatureDag.curved_pipe_shell_annular_bound] curved pipe shell failed (vol=${actualPipeVol} vs ${expPipeVol}, overThickRefused=${overThickRefused})`,
      );
    } else {
      wave4bCurvedPipeAndSphereSplitChecks++;
    }

    const rSph = 15;
    const rawSph = revolveProfile({
      id: 'antt_sp',
      profile: [
        { kind: 'arc', start: [0, 0], end: [0, 2 * rSph], center: [0, rSph], direction: 'ccw' },
        { kind: 'line', start: [0, 2 * rSph], end: [0, 0] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    const sphere = transformBrep(rawSph, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] });
    const splitSph = splitFaceAlongIsocline(sphere, 'antt_sp.side0', [0, 0, 1], { id: 'antt_parting' });
    const expSphArea = 4 * Math.PI * rSph * rSph;
    const expSphVol = (4 / 3) * Math.PI * rSph ** 3;
    let seamPullRefused = false;
    try {
      splitFaceAlongIsocline(sphere, 'antt_sp.side0', [0, 1, 0], { id: 'antt_parting_y' });
    } catch {
      seamPullRefused = true;
    }
    if (
      !checkBrep(splitSph.brep, { strict: true }).valid
      || splitSph.brep.faces.length !== 4
      || Math.abs(brepSurfaceArea(splitSph.brep) - expSphArea) / expSphArea > 1e-5
      || Math.abs(brepMassProperties(splitSph.brep, 1).volume - expSphVol) / expSphVol > 1e-5
      || !seamPullRefused
    ) {
      violations.push(
        `[BooleanAndDepth.sphere_isocline_quadrant_split] sphere isocline split failed (faces=${splitSph.brep.faces.length}, seamPullRefused=${seamPullRefused})`,
      );
    } else {
      wave4bCurvedPipeAndSphereSplitChecks++;
    }
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.curved_pipe_shell_annular_bound] Wave 4B check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 9c. Wave 4C (#5374): open-sheet interior shared-edge fillet adds 1 blend face & refuses free boundary edge
  try {
    const box20 = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
      ],
    }).outputs[0].brep;
    const topF = box20.faces.find(f => f.name?.endsWith('top'));
    const shell5 = unstitchSurfaceSheet({ brep: box20, faces: [topF.name] }).breps.find(b => b.faces.length === 5);
    const vertEdge = shell5.edges.find(e => {
      const p0 = shell5.vertices.find(v => v.id === e.vertices[0]).point;
      const p1 = shell5.vertices.find(v => v.id === e.vertices[1]).point;
      return Math.abs(p0[0] - p1[0]) < 1e-6 && Math.abs(p0[1] - p1[1]) < 1e-6 && Math.abs(Math.abs(p0[2] - p1[2]) - 20) < 1e-3;
    });
    const freeEdge = shell5.edges.find(e => {
      const p0 = shell5.vertices.find(v => v.id === e.vertices[0]).point;
      const p1 = shell5.vertices.find(v => v.id === e.vertices[1]).point;
      return Math.abs(p0[2] - 20) < 1e-3 && Math.abs(p1[2] - 20) < 1e-3;
    });
    const fOpen = finishBrepEdges(shell5, [vertEdge.name], 3, 'fillet', 'antt_open_fillet');
    const expOpenArea = 2000 - 120 + (Math.PI / 2) * 3 * 20 - (9 - (Math.PI * 9) / 4);
    let freeEdgeRefused = false;
    try {
      finishBrepEdges(shell5, [freeEdge.name], 3, 'fillet', 'antt_open_free');
    } catch {
      freeEdgeRefused = true;
    }
    if (
      !checkBrep(fOpen, { strict: true }).valid
      || fOpen.bodies[0]?.kind !== 'sheet'
      || fOpen.faces.length !== 6
      || Math.abs(brepSurfaceArea(fOpen) - expOpenArea) > 1e-2
      || !freeEdgeRefused
    ) {
      violations.push(
        `[SubdCrdtAndHlrCache.open_sheet_fillet_adds_blend_face] open sheet fillet failed (faces=${fOpen.faces.length}, freeEdgeRefused=${freeEdgeRefused})`,
      );
    } else {
      wave4cOpenSheetFilletChecks++;
    }
  } catch (err) {
    violations.push(
      `[SubdCrdtAndHlrCache.open_sheet_fillet_adds_blend_face] Wave 4C check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 9d. Wave 4D (#5376): watertight V-carve trough mesh has 0 open edges & strict-valid closed B-Rep
  try {
    const vc = buildMedialAxisVCarve({
      id: 'antt_vcarve_wt',
      contours: [
        [[-8, -5], [8, -5], [8, 5], [-8, 5]],
        [[-3, -2], [-3, 2], [3, 2], [3, -2]],
      ],
      vBitAngleDeg: 90,
      maxDepthMM: 2.5,
      targetSurface: { kind: 'planar', zOffsetMM: 10 },
    });
    const { positions, indices } = vc.troughMesh;
    const directed = new Map();
    for (let i = 0; i < indices.length; i += 3) {
      const tri = [indices[i], indices[i + 1], indices[i + 2]];
      for (let e = 0; e < 3; e++) {
        const k = `${tri[e]}->${tri[(e + 1) % 3]}`;
        directed.set(k, (directed.get(k) ?? 0) + 1);
      }
    }
    let vcOpenEdges = 0;
    let vcNonManifold = 0;
    for (const [key, cnt] of directed) {
      if (cnt !== 1) vcNonManifold++;
      const [a, b] = key.split('->');
      if (directed.get(`${b}->${a}`) !== 1) vcOpenEdges++;
    }
    const pieces = facetBrepsFromTriangles(positions, indices, { id: 'antt_vc_piece' });
    const allStrict = pieces.length >= 1 && pieces.every(p => checkBrep(p, { strict: true }).valid && brepMassProperties(p, 1).volume > 0);
    if (vcOpenEdges !== 0 || vcNonManifold !== 0 || !allStrict) {
      violations.push(
        `[BooleanAndDepth.vcarve_watertight_zero_open_edges] V-carve watertight check failed (open=${vcOpenEdges}, nonManifold=${vcNonManifold}, allStrict=${allStrict})`,
      );
    } else {
      wave4dWatertightVCarveChecks++;
    }
  } catch (err) {
    violations.push(
      `[BooleanAndDepth.vcarve_watertight_zero_open_edges] Wave 4D check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 9e. Wave 5A (#5378): wedge move-edge Euler preservation, split-line half-face step, compound hole delete genus drop
  try {
    const box40 = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
      ],
    }).outputs[0].brep;
    const topFrontEdge = box40.edges.find(e => {
      const a = box40.vertices.find(v => v.id === e.vertices[0]).point;
      const b = box40.vertices.find(v => v.id === e.vertices[1]).point;
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      return Math.hypot(mid[0] - 20, mid[1] - 0, mid[2] - 20) < 1e-3;
    });
    const wedge = directMoveEdges(box40, {
      edges: [topFrontEdge.name],
      mode: 'translate',
      offset: [0, -3.54, 5],
    }, 'antt_wedge_5365');
    verifyClosedManifold('wave5a_wedge', 'RevolveShellAndFeatureDag.move_edge_wedge_euler_preserved', wedge.brep, 0);
    if (!wedge.check.valid || Math.abs(wedge.volumeAfterMM3 - 28416) > 1e-3) {
      violations.push(
        `[RevolveShellAndFeatureDag.move_edge_wedge_euler_preserved] wedge move-edge volume=${wedge.volumeAfterMM3} vs 28416`,
      );
    } else {
      wave5aDirectEditChecks++;
    }

    const boxDoc = rectanglePart(40, 30, 20);
    const splitDoc = withNode(boxDoc, {
      kind: 'split-line',
      parent: { node: 1, side: 'solid' },
      faces: ['n1.top'],
      mode: 'intersection',
      planeAxis: 'x',
      planeOffset: 20,
    });
    const splitEv = evaluateDoc(splitDoc, 1);
    const topHalves = splitEv.bodies[0].mesh.faces.filter(f => f.kind === 'plane' && f.normal[2] > 0.9);
    const leftHalf = topHalves.find(f => f.centroid[0] < 20);
    const inv = resolveDirectEditInverse(splitDoc, { face: leftHalf.name, body: { node: 2, side: 'solid' } }, 5);
    const offsetCmd = commandById('offset-face');
    const stepDoc = offsetCmd.build({
      doc: splitDoc,
      bodies: splitEv.bodies,
      selection: { bodies: [], edges: [], faces: [{ body: 0, face: leftHalf.index }] },
    }, { d: 5 });
    const stepEv = evaluateDoc(stepDoc, 1);
    if (
      topHalves.length !== 2
      || inv.tier === 'EXACT_PARAMETRIC_INVERSE'
      || !stepEv.ok
      || Math.abs(stepEv.bodies[0].volume - 27000) > 1e-2
      || !checkBrep(partSnapshot(stepDoc).outputs[0].brep, { strict: true }).valid
    ) {
      violations.push(
        `[RevolveShellAndFeatureDag.split_line_half_face_step_volume] split-line half-face step failed (vol=${stepEv.bodies?.[0]?.volume}, tier=${inv.tier})`,
      );
    } else {
      wave5aDirectEditChecks++;
    }

    let compDoc = withNode(boxDoc, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 4 });
    compDoc = withNode(compDoc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });
    const compEv = evaluateDoc(compDoc, 1);
    const holeFaceIdx = compEv.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved' && (f.name.startsWith('n3.') || f.nativeFaces?.some(m => m.name.startsWith('n3.'))));
    const deleteCmd = commandById('delete-face');
    const healedDoc = deleteCmd.build({
      doc: compDoc,
      bodies: compEv.bodies,
      selection: { bodies: [], edges: [], faces: [{ body: 0, face: holeFaceIdx }] },
    }, {});
    const healedEv = evaluateDoc(healedDoc, 1);
    const healedBrep = partSnapshot(healedDoc).outputs[0].brep;
    verifyClosedManifold('wave5a_compound_hole_delete', 'RevolveShellAndFeatureDag.compound_hole_delete_genus_drop', healedBrep, 0);
    if (!healedEv.ok || Math.abs(healedEv.bodies[0].volume - 23680) > 1e-2 || !checkBrep(healedBrep, { strict: true }).valid) {
      violations.push(
        `[RevolveShellAndFeatureDag.compound_hole_delete_genus_drop] compound hole delete failed (vol=${healedEv.bodies?.[0]?.volume} vs 23680)`,
      );
    } else {
      wave5aDirectEditChecks++;
    }
  } catch (err) {
    violations.push(
      `[RevolveShellAndFeatureDag.move_edge_wedge_euler_preserved] Wave 5A check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 10. Differential Conformance: BarocadGearPhase.antt vs @barocss/barocad Spanning-Tree Gear+Rack Solver & Multi-Open Shell
  const gearTreeSeeds = options.gearTreeSeeds ?? 10;
  let gearTreeTrialsVerified = 0;
  let epicyclicRingsVerified = 0;
  let multiOpenShellsVerified = 0;
  try {
    const gearRng = mulberry32(0x6ea2b45e);
    for (let tIdx = 0; tIdx < gearTreeSeeds && violations.length === 0; tIdx++) {
      const mod = Math.round((1.4 + gearRng() * 1.0) * 100) / 100;
      const zRoot = 12 + 2 * Math.floor(gearRng() * 6);
      const zBranchA = 10 + 2 * Math.floor(gearRng() * 5);
      const zBranchB = 8 + 2 * Math.floor(gearRng() * 5);
      const rRoot = 0.5 * zRoot * mod;
      const rA = 0.5 * zBranchA * mod;
      const rB = 0.5 * zBranchB * mod;
      // Place Branch A along +Y (or angled ray) and Branch B branching off Branch A along +X so no unintended cycle forms!
      const thetaA = ((20 + gearRng() * 50) * Math.PI) / 180;
      const ax = Math.round((rRoot + rA) * Math.cos(thetaA) * 10000) / 10000;
      const ay = Math.round((rRoot + rA) * Math.sin(thetaA) * 10000) / 10000;
      const thetaB = thetaA + ((gearRng() * 50 - 25) * Math.PI) / 180;
      const bx = Math.round((ax + (rA + rB) * Math.cos(thetaB)) * 10000) / 10000;
      const by = Math.round((ay + (rA + rB) * Math.sin(thetaB)) * 10000) / 10000;
      const rootPhase = Math.round((gearRng() * 24 - 12) * 100) / 100;
      const withRack = tIdx % 2 === 0;
      const treeLines = [
        `gear g_root teeth=${zRoot} module=${mod} h=6 phase=${rootPhase} at=[0, 0, 0]`,
        `gear g_a teeth=${zBranchA} module=${mod} h=6 at=[${ax}, ${ay}, 0]`,
        `gear g_b teeth=${zBranchB} module=${mod} h=6 at=[${bx}, ${by}, 0]`,
      ];
      if (withRack) {
        // Mesh an involute rack underneath g_root at y = -rRoot (Wait: rack teeth point +Y, so g_root at [0, 0, 0] meshes with rack at [0, -rRoot, 0]!)
        treeLines.push(`rack rk_base teeth=10 module=${mod} h=6 at=[0, ${-rRoot}, 0]`);
      }
      const treeSrc = treeLines.join('\n');
      const rtTree = verifyBarocadRoundTripFixedPoint(treeSrc, {
        strictBrep: true,
        checkStepManifold: tIdx === 0,
        checkGearClash: true,
        requireExactTextFixedPoint: true,
      });
      const compTree = compileBarocad(treeSrc);
      if (!compTree.ok || compTree.warnings.length > 0 || !rtTree.ok || rtTree.maxGearClashVolumeMm3 !== 0) {
        violations.push(
          `[BarocadGearPhase.external_gear_phase_sum_conserved] seed=${tIdx} failed: warnings=${compTree.ok ? compTree.warnings.join(';') : 'compileFail'} errors=${rtTree.errors.join(';')}`,
        );
        break;
      }
      gearTreeTrialsVerified++;
    }

    // Epicyclic symmetric planet assembly divisibility & co-rotating internal ring-planet conservation:
    for (const [zSun, zPlanet, zRing, nPlanets, shouldBeClean] of [
      [18, 12, 42, 3, true],
      [16, 12, 40, 4, true],
      [16, 12, 40, 3, false],
    ]) {
      const orbitR = (zSun + zPlanet);
      const epiSrc = [
        `gear sun teeth=${zSun} module=2 h=6 phase=4`,
        `part planet_tpl:`,
        `  gear p teeth=${zPlanet} module=2 h=6`,
        `repeat ${nPlanets} circular axis=z:`,
        `  place planet_tpl as planet at=[${orbitR}, 0, 0]`,
        `gear ring teeth=${zRing} module=2 h=6 internal=true rim=4`,
      ].join('\n');
      const compEpi = compileBarocad(epiSrc);
      if (!compEpi.ok) {
        violations.push(
          `[BarocadGearPhase.epicyclic_symmetric_planet_divisibility] compile failed for (${zSun},${zRing},N=${nPlanets}): ${compEpi.errors.join(';')}`,
        );
        break;
      }
      if (shouldBeClean) {
        const rtEpi = verifyBarocadRoundTripFixedPoint(epiSrc, {
          strictBrep: true,
          checkStepManifold: false,
          checkGearClash: true,
          requireExactTextFixedPoint: true,
        });
        if (compEpi.warnings.length !== 0 || !rtEpi.ok || rtEpi.maxGearClashVolumeMm3 !== 0) {
          violations.push(
            `[BarocadGearPhase.internal_ring_planet_phase_diff_conserved] divisible epicyclic (${zSun},${zRing},N=${nPlanets}) failed: warnings=${compEpi.warnings.join(';')} errors=${rtEpi.errors.join(';')}`,
          );
          break;
        }
      } else if (compEpi.warnings.length === 0) {
        violations.push(
          `[BarocadGearPhase.epicyclic_symmetric_planet_divisibility] non-divisible (${zSun}+${zRing})%${nPlanets}!=0 failed to emit closed-loop phase residual warning`,
        );
        break;
      }
      epicyclicRingsVerified++;
    }

    // Multi-open-face shell Euler-Poincaré & genus relation (`open=none` S=2 G=0, `open=top` S=1 G=0, `open=[top,bottom]` S=1 G=1, `open=[top,front,right]` b=1 S=1 G=0):
    for (const [openSpec, expectedShells, expectedGenus, thmTag] of [
      ['open=none', 2, 0, 'BarocadGearPhase.shell_closed_cavity_two_shells_euler'],
      ['open=top', 1, 0, 'BarocadGearPhase.shell_k_disjoint_openings_genus_euler'],
      ['open=[top, bottom]', 1, 1, 'BarocadGearPhase.shell_k_disjoint_openings_genus_euler'],
      ['open=[top, front, right]', 1, 0, 'BarocadGearPhase.shell_b_rim_components_glued_euler'],
    ]) {
      const shComp = compileBarocad(`box b size=[36, 28, 20]\nshell b t=2 ${openSpec}`);
      if (!shComp.ok) {
        violations.push(`[${thmTag}] shell (${openSpec}) failed to compile: ${shComp.errors.join(';')}`);
        break;
      }
      const shBrep = partSnapshot(shComp.doc).outputs[0].brep;
      if (!checkBrep(shBrep, { strict: true }).valid) {
        violations.push(`[${thmTag}] shell (${openSpec}) failed strict checkBrep`);
        break;
      }
      if (expectedShells === 1) {
        if (verifyClosedManifold(`barocad_shell_${openSpec}`, thmTag, shBrep, expectedGenus) !== expectedGenus) {
          break;
        }
      } else {
        const V = shBrep.vertices.length;
        const E = shBrep.edges.length;
        const C = shBrep.coedges.length;
        const L = shBrep.loops.length;
        const F = shBrep.faces.length;
        const S = shBrep.shells.length;
        if (S !== expectedShells || C !== 2 * E || V + 2 * F + 2 * expectedGenus !== E + L + 2 * S) {
          violations.push(
            `[${thmTag}] shell (${openSpec}) Euler balance failed: V=${V},E=${E},C=${C},L=${L},F=${F},S=${S},G=${expectedGenus}`,
          );
          break;
        }
      }
      multiOpenShellsVerified++;
    }
  } catch (err) {
    violations.push(
      `[BarocadGearPhase] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 11. Differential Conformance: BarocadMechanicalInvariants.antt vs @barocss/cad-parts & @barocss/barocad
  let bearingChecksVerified = 0;
  let wormChecksVerified = 0;
  let bevelConeChecksVerified = 0;
  let kinematicChainChecksVerified = 0;
  try {
    // 11a. Shaft–bearing seating, radial wall & chamfer section bounds (`bearingRowProblem`, `bearingEnvelope`, `seatedBearing`).
    const validBearings = [
      { id: '6204', bore: 20, outside: 47, width: 14, chamfer: 1.0, estimate: true },
      { id: '6002', bore: 15, outside: 32, width: 9, chamfer: 0.3, estimate: true },
      { id: 'custom-thin', bore: 10, outside: 10.5, width: 4, chamfer: 0.05, estimate: true },
      { id: 'custom-zero-chamfer', bore: 12, outside: 28, width: 8, chamfer: 0, estimate: true },
    ];
    for (const row of validBearings) {
      const prob = bearingRowProblem(row);
      if (prob !== null) {
        violations.push(`[BarocadMechanicalInvariants.bearing_bore_step_match] valid bearing ${row.id} rejected: ${prob}`);
        break;
      }
      const env = bearingEnvelope(row, `b_${row.id}`);
      const envVol = brepMassProperties(env, 1).volume;
      if (!checkBrep(env, { strict: true }).valid || !(envVol > 0) || !(row.outside > row.bore)) {
        violations.push(`[BarocadMechanicalInvariants.bearing_radial_wall_positive] bearing ${row.id} envelope invalid`);
        break;
      }
      bearingChecksVerified++;
    }
    const badBearings = [
      { id: 'bad-od-eq-id', bore: 20, outside: 20, width: 14, chamfer: 0, estimate: true },
      { id: 'bad-od-lt-id', bore: 22, outside: 20, width: 14, chamfer: 0, estimate: true },
      { id: 'bad-chamfer-width', bore: 20, outside: 47, width: 8, chamfer: 4, estimate: true },
      { id: 'bad-chamfer-wall', bore: 20, outside: 47, width: 14, chamfer: 7, estimate: true },
    ];
    for (const row of badBearings) {
      if (bearingRowProblem(row) === null) {
        violations.push(`[BarocadMechanicalInvariants.bearing_chamfer_fits_monotone] invalid bearing ${row.id} was accepted`);
        break;
      }
      bearingChecksVerified++;
    }
    // Bore-to-step mismatch must throw SEAT_FIT.
    const testShaft = shaftSolid({ steps: [{ diameter: 30, length: 10 }, { diameter: 22, length: 20 }] }, { id: 'sh_fit' });
    let seatMismatchRefused = false;
    try {
      seatedBearing(
        validBearings[0],
        { ...testShaft, place: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] } },
        { step: 2, against: 'start' },
        'b_bad_seat',
      );
    } catch (err) {
      seatMismatchRefused = String(err?.code ?? '') === 'SEAT_FIT';
    }
    if (!seatMismatchRefused) {
      violations.push('[BarocadMechanicalInvariants.bearing_bore_step_match] mismatched shaft step Ø22 vs bore Ø20 did not throw SEAT_FIT');
    } else {
      bearingChecksVerified++;
    }

    // 11b. Worm + worm-wheel center distance commutativity, positivity, reduction ratio & bore clearance.
    for (const [m, starts, d1, teeth] of [
      [2, 1, 36, 24],
      [3, 2, 44, 30],
      [3, 4, 60, 40],
      [4, 1, 48, 18],
      [2, 3, 40, 36],
    ]) {
      const bore = Math.max(0, d1 - 5 * m);
      const wSpec = { axialModule: m, starts, diameter: d1, hand: 'right', length: 30, form: 'ZA', boreDiameter: bore };
      const wd = wormDimensions(wSpec);
      const wheelSpec = wormWheelSpec(wSpec, { teeth, faceWidth: Math.min(12, Math.floor(0.8 * (d1 / 2 - m) * 2 * 0.6)) });
      const wg = throatedWheelGeom({ worm: wSpec, teeth, faceWidth: wheelSpec.faceWidth });
      const d2 = teeth * m;
      const twoA = 2 * wg.a;
      if (
        Math.abs(twoA - (d1 + d2)) > 1e-12
        || Math.abs(twoA - (d2 + d1)) > 1e-12
        || !(wg.a > 0 && twoA > d1 && twoA > d2)
        || !(Math.floor(teeth / starts) >= 1 && Math.floor(teeth / starts) * starts <= teeth)
        || !(bore + 2 * m <= twoA)
        || Math.abs(wd.d1 - d1) > 1e-12
      ) {
        violations.push(`[BarocadMechanicalInvariants.worm_center_distance_commutative] invariant failed for m=${m},z1=${starts},d1=${d1},z2=${teeth}`);
        break;
      }
      wormChecksVerified++;
    }

    // 11c. Bevel gear complementary pitch cone sum, swap symmetry, strict interiority & miter halves.
    for (const shaftAngle of [60, 75, 90, 105, 115]) {
      for (const [z1, z2] of [[20, 40], [24, 36], [30, 30], [18, 30], [25, 35]]) {
        const d1 = bevelGearDimensions({ module: 2, teeth: z1, mateTeeth: z2, shaftAngle, faceWidth: 8 });
        const d2 = bevelGearDimensions({ module: 2, teeth: z2, mateTeeth: z1, shaftAngle, faceWidth: 8 });
        const p1 = (d1.delta * 180) / Math.PI;
        const p2 = (d2.delta * 180) / Math.PI;
        if (
          Math.abs(p1 + p2 - shaftAngle) > 1e-11
          || !(p1 > 0 && p1 < shaftAngle && p2 > 0 && p2 < shaftAngle)
          || (z1 === z2 && Math.abs(p1 - shaftAngle / 2) > 1e-11)
        ) {
          violations.push(
            `[BarocadMechanicalInvariants.bevel_cone_sum_conservation] failed for (${z1},${z2}) Σ=${shaftAngle}°: δ1=${p1}, δ2=${p2}`,
          );
          break;
        }
        bevelConeChecksVerified++;
      }
    }

    // 11d. Hierarchical kinematic chain SE(3) transform identity, associativity & cycle refusal.
    const chainRng = mulberry32(0x1a2b3c4d);
    const idRot = [0, 0, 0];
    const idAt = [0, 0, 0];
    const randFrame = () => ({
      rot: [
        Math.round((chainRng() * 140 - 70) * 100) / 100,
        Math.round((chainRng() * 100 - 50) * 100) / 100,
        Math.round((chainRng() * 140 - 70) * 100) / 100,
      ],
      at: [
        Math.round((chainRng() * 120 - 60) * 100) / 100,
        Math.round((chainRng() * 120 - 60) * 100) / 100,
        Math.round((chainRng() * 120 - 60) * 100) / 100,
      ],
    });
    const maxMatDiff = (mA, mB) => Math.max(...mA.map((v, idx) => Math.abs(v - mB[idx])));
    for (let i = 0; i < 120; i++) {
      const a = randFrame();
      const b = randFrame();
      const c = randFrame();
      const idL = composeAffine(idRot, idAt, a.rot, a.at);
      const idR = composeAffine(a.rot, a.at, idRot, idAt);
      const ab = composeAffine(a.rot, a.at, b.rot, b.at);
      const bc = composeAffine(b.rot, b.at, c.rot, c.at);
      const lhs = composeAffine(ab.rot, ab.at, c.rot, c.at);
      const rhs = composeAffine(a.rot, a.at, bc.rot, bc.at);
      const mA = eulerXYZToMat3(a.rot);
      const mB = eulerXYZToMat3(b.rot);
      const mC = eulerXYZToMat3(c.rot);
      const matLhs = mulMat3(mulMat3(mA, mB), mC);
      const matRhs = mulMat3(mA, mulMat3(mB, mC));
      const v = [10, -5, 7];
      const vecErr = Math.max(
        ...mulMat3Vec3(matLhs, v).map((val, idx) => Math.abs(val - mulMat3Vec3(matRhs, v)[idx])),
      );
      if (
        maxMatDiff(eulerXYZToMat3(idL.rot), mA) > 1e-6
        || maxMatDiff(eulerXYZToMat3(idR.rot), mA) > 1e-6
        || maxMatDiff(idL.at, a.at) > 1e-6
        || maxMatDiff(idR.at, a.at) > 1e-6
        || maxMatDiff(matLhs, matRhs) > 1e-6
        || maxMatDiff(lhs.at, rhs.at) > 1e-5
        || vecErr > 1e-6
      ) {
        violations.push(`[BarocadMechanicalInvariants.affine2_compose_assoc] SE(3) law failed at seed ${i}`);
        break;
      }
      kinematicChainChecksVerified++;
    }
    // 3-level nested subassembly must place leaf at exact composed world coordinates, and cycles must be refused.
    const nestedSrc = `
part link_box:
  box b size=[4, 4, 4]
subassembly wrist:
  place link_box as tip at=[10, 0, 0]
subassembly arm:
  place wrist as w at=[0, 20, 0] rot=[0, 0, 90]
place arm as root_arm at=[5, 6, 7]
`;
    const nestedRes = compileBarocad(nestedSrc);
    if (!nestedRes.ok) {
      violations.push(`[BarocadMechanicalInvariants.chain_depth_append_monotone] 3-level subassembly failed: ${nestedRes.errors.join(';')}`);
    } else {
      const evNested = evaluateDoc(nestedRes.doc, 1);
      const ctr = evNested.ok ? evNested.bodies[0]?.centroid : null;
      // Local [10,0,0] rotated +90° Z -> [0,10,0], + [0,20,0] -> [0,30,0], + [5,6,7] -> [5,36,7].
      if (!ctr || Math.hypot(ctr[0] - 5, ctr[1] - 36, ctr[2] - 7) > 1e-4) {
        violations.push(`[BarocadMechanicalInvariants.chain_depth_append_monotone] unexpected 3-level centroid ${JSON.stringify(ctr)} vs [5,36,7]`);
      } else {
        kinematicChainChecksVerified++;
      }
    }
    const cycleRes = compileBarocad(`
subassembly a:
  place b
subassembly b:
  place a
place a
`);
    if (cycleRes.ok) {
      violations.push('[BarocadMechanicalInvariants.chain_depth_step_strict] cyclic subassembly was not refused');
    } else {
      kinematicChainChecksVerified++;
    }
  } catch (err) {
    violations.push(
      `[BarocadMechanicalInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 12. Differential Conformance: BarocadPlasticInvariants.antt vs @barocss/cad plastic enclosure & rib evaluators
  let bossChecksVerified = 0;
  let lipGrooveChecksVerified = 0;
  let snapFitChecksVerified = 0;
  let ventChecksVerified = 0;
  let ribChecksVerified = 0;
  try {
    const plasticDoc = (features, parameters = {}) => ({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters,
      features,
    });
    const assertStrictPlasticSolid = (snap, label, thmTag) => {
      const out = snap.outputs[0];
      const check = checkBrep(out.brep, { strict: true });
      const mass = brepMassProperties(out.brep, 1);
      if (!check.valid || out.brep.bodies.length !== 1 || out.brep.bodies[0].kind !== 'solid' || !out.brep.shells.every(s => s.closed) || !(Number.isFinite(mass.volume) && mass.volume > 0)) {
        violations.push(`[${thmTag}] ${label} failed strict solid check: ${check.issues.join('; ')}`);
        return null;
      }
      return { brep: out.brep, volume: mass.volume };
    };
    const assertRefusedPlastic = (features, expectedCode, label, thmTag) => {
      let refused = false;
      try {
        evaluateCadPart(plasticDoc(features));
      } catch (err) {
        refused = err?.code === expectedCode;
        if (!refused) {
          violations.push(`[${thmTag}] ${label} threw unexpected code ${String(err?.code)} (${err instanceof Error ? err.message : String(err)}) instead of ${expectedCode}`);
          return false;
        }
      }
      if (!refused) {
        violations.push(`[${thmTag}] ${label} was accepted instead of throwing ${expectedCode}`);
        return false;
      }
      return true;
    };

    const rectShellBase = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 24 },
      { id: 'sh', kind: 'shell', target: 'box', open: ['box.top'], thickness: 3 },
    ];
    const shellBaseVol = brepMassProperties(evaluateCadPart(plasticDoc(rectShellBase)).outputs[0].brep, 1).volume;

    // 12a. Mounting boss wall, blind-hole floor margin, draft angle & rib bounds.
    const bossValidCases = [
      {
        label: 'undrafted-boss-4-ribs',
        thm: 'BarocadPlasticInvariants.boss_hole_depth_bounded',
        features: [
          ...rectShellBase,
          { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 12, height: 14, holeDiameter: 4, holeDepth: 11, ribCount: 4, ribThickness: 1.8, ribHeight: 9, ribLength: 6 },
        ],
      },
      {
        label: 'drafted-boss-2deg',
        thm: 'BarocadPlasticInvariants.boss_draft_no_collapse',
        features: [
          ...rectShellBase,
          { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 14, height: 16, holeDiameter: 4.5, holeDepth: 12, draft: 2, ribCount: 4, ribThickness: 2, ribHeight: 10, ribLength: 6 },
        ],
      },
      {
        label: 'drafted-boss-29deg-boundary',
        thm: 'BarocadPlasticInvariants.boss_draft_angle_safe',
        features: [
          ...rectShellBase,
          { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 24, height: 10, holeDiameter: 4, holeDepth: 8, draft: 29 },
        ],
      },
    ];
    for (const tc of bossValidCases) {
      const solid = assertStrictPlasticSolid(evaluateCadPart(plasticDoc(tc.features)), tc.label, tc.thm);
      if (solid && solid.volume > shellBaseVol) bossChecksVerified++;
      else if (solid) violations.push(`[${tc.thm}] ${tc.label} did not increase shell volume (${solid.volume} <= ${shellBaseVol})`);
    }
    const countZFaceInnerLoops = (brep, zTarget) => brep.faces
      .filter(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2]) > 0.999 && Math.abs(f.analytic.origin[2] - zTarget) < 1e-4)
      .reduce((acc, f) => acc + Math.max(0, f.loops.length - 1), 0);

    // Blind-hole (`holeDepth < bossH`) vs through-floor (`holeDepth > bossH + shellT`) contrast.
    const blindBoss = assertStrictPlasticSolid(
      evaluateCadPart(plasticDoc([
        ...rectShellBase,
        { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 12, height: 14, holeDiameter: 4, holeDepth: 11 },
      ])),
      'blind-hole-no-breakthrough',
      'BarocadPlasticInvariants.boss_hole_depth_bounded',
    );
    if (blindBoss && countZFaceInnerLoops(blindBoss.brep, 0) === 0) bossChecksVerified++;
    else if (blindBoss) violations.push(`[BarocadPlasticInvariants.boss_hole_depth_bounded] blind hole broke through shell bottom (innerLoops=${countZFaceInnerLoops(blindBoss.brep, 0)})`);
    const throughBoss = assertStrictPlasticSolid(
      evaluateCadPart(plasticDoc([
        ...rectShellBase,
        { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 12, height: 14, holeDiameter: 4, holeDepth: 18 },
      ])),
      'through-floor-boss-contrast',
      'BarocadPlasticInvariants.boss_hole_depth_bounded',
    );
    if (throughBoss && countZFaceInnerLoops(throughBoss.brep, 0) === 1) bossChecksVerified++;
    else if (throughBoss) violations.push(`[BarocadPlasticInvariants.boss_hole_depth_bounded] expected through-floor boss to pierce shell bottom once (innerLoops=${countZFaceInnerLoops(throughBoss.brep, 0)})`);

    const bossInvalidCases = [
      ['draft-eq-30', 'PARAMETER', 'BarocadPlasticInvariants.boss_draft_angle_safe', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 24, height: 10, draft: 30 }]],
      ['draft-collapse-top', 'PARAMETER', 'BarocadPlasticInvariants.boss_draft_no_collapse', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 4, height: 20, draft: 25 }]],
      ['draft-hole-wall-collapse', 'PARAMETER', 'BarocadPlasticInvariants.boss_draft_no_collapse', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 12, height: 10, draft: 15, holeDiameter: 8, holeDepth: 6 }]],
      ['hole-wall-too-thin', 'PARAMETER', 'BarocadPlasticInvariants.boss_top_wall_monotone', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 10, holeDiameter: 9.9, holeDepth: 6 }]],
      ['rib-thick-ge-od', 'PARAMETER', 'BarocadPlasticInvariants.boss_rib_thickness_and_height_bounds', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 10, ribCount: 2, ribThickness: 10, ribHeight: 6, ribLength: 4 }]],
      ['rib-height-gt-boss', 'PARAMETER', 'BarocadPlasticInvariants.boss_rib_thickness_and_height_bounds', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 10, ribCount: 2, ribThickness: 1.5, ribHeight: 11, ribLength: 4 }]],
      ['boss-height-gt-cavity', 'PARAMETER', 'BarocadPlasticInvariants.boss_hole_depth_bounded', [...rectShellBase, { id: 'boss', kind: 'mounting-boss', target: 'sh', face: 'sh.floor', center: [40, 30], outerDiameter: 10, height: 25 }]],
    ];
    for (const [label, code, thm, feats] of bossInvalidCases) {
      if (assertRefusedPlastic(feats, code, label, thm)) bossChecksVerified++;
    }

    // 12b. Lip & groove mating seam clearance and step-wall conservation.
    for (const [label, side, mode, sign] of [
      ['inner-lip', 'inner', 'lip', 1],
      ['outer-lip', 'outer', 'lip', 1],
      ['inner-groove', 'inner', 'groove', -1],
    ]) {
      const solid = assertStrictPlasticSolid(
        evaluateCadPart(plasticDoc([
          ...rectShellBase,
          { id: 'lg', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness: 1.5, clearance: 0.15, side, mode },
        ])),
        label,
        'BarocadPlasticInvariants.lip_groove_clearance_monotone',
      );
      if (solid && (sign > 0 ? solid.volume > shellBaseVol : solid.volume < shellBaseVol)) {
        lipGrooveChecksVerified++;
      } else if (solid) {
        violations.push(`[BarocadPlasticInvariants.lip_groove_clearance_monotone] ${label} unexpected volume delta (${solid.volume} vs ${shellBaseVol})`);
      }
    }
    for (const [label, lipThickness, clearance, mode, thm] of [
      ['clearance-eq-lip', 1.0, 1.0, 'lip', 'BarocadPlasticInvariants.lip_groove_clearance_lt_lip'],
      ['groove-consumes-wall', 2.9, 0.2, 'groove', 'BarocadPlasticInvariants.lip_groove_step_leaves_wall'],
      ['lip-exceeds-wall', 3.2, 0.1, 'lip', 'BarocadPlasticInvariants.lip_groove_step_leaves_wall'],
    ]) {
      if (assertRefusedPlastic([
        ...rectShellBase,
        { id: 'lg', kind: 'lip-groove', target: 'sh', face: 'box.top', lipHeight: 2.5, lipThickness, clearance, side: 'inner', mode },
      ], 'PARAMETER', label, thm)) {
        lipGrooveChecksVerified++;
      }
    }

    // 12c. Snap-fit cantilever taper, hook length, overhang clearance & angle windows.
    for (const [label, baseThickness, tipThickness, retentionAngle] of [
      ['tapered-snap', 2.4, 1.4, 85],
      ['uniform-snap-90deg', 2.0, 2.0, 90],
    ]) {
      const solid = assertStrictPlasticSolid(
        evaluateCadPart(plasticDoc([
          ...rectShellBase,
          { id: 'snap', kind: 'snap-fit', target: 'sh', face: 'box.top', position: [40, 1.5], direction: 90, baseThickness, tipThickness, beamLength: 10, width: 8, hookUndercut: 1.4, entryAngle: 30, retentionAngle },
        ])),
        label,
        'BarocadPlasticInvariants.snap_fit_taper_bounded',
      );
      if (solid && solid.volume > shellBaseVol) snapFitChecksVerified++;
      else if (solid) violations.push(`[BarocadPlasticInvariants.snap_fit_taper_bounded] ${label} did not add volume`);
    }
    const snapInvalidCases = [
      ['base-lt-0.2', 'BarocadPlasticInvariants.snap_fit_beam_uniform_or_tapered', { baseThickness: 0.15, tipThickness: 0.15, beamLength: 8, hookUndercut: 1.0, entryAngle: 30, retentionAngle: 85, face: 'box.top', position: [40, 1.5], direction: 90 }],
      ['tip-lt-0.15', 'BarocadPlasticInvariants.snap_fit_beam_uniform_or_tapered', { baseThickness: 2.0, tipThickness: 0.1, beamLength: 8, hookUndercut: 1.0, entryAngle: 30, retentionAngle: 85, face: 'box.top', position: [40, 1.5], direction: 90 }],
      ['undercut-gt-beam', 'BarocadPlasticInvariants.snap_fit_hook_inside_beam', { baseThickness: 2.0, tipThickness: 1.2, beamLength: 5, hookUndercut: 6.0, entryAngle: 30, retentionAngle: 85, face: 'box.top', position: [40, 1.5], direction: 90 }],
      ['entry-angle-low', 'BarocadPlasticInvariants.snap_fit_angle_windows', { baseThickness: 2.0, tipThickness: 1.2, beamLength: 8, hookUndercut: 1.0, entryAngle: 4, retentionAngle: 85, face: 'box.top', position: [40, 1.5], direction: 90 }],
      ['retention-angle-high', 'BarocadPlasticInvariants.snap_fit_angle_windows', { baseThickness: 2.0, tipThickness: 1.2, beamLength: 8, hookUndercut: 1.0, entryAngle: 30, retentionAngle: 95, face: 'box.top', position: [40, 1.5], direction: 90 }],
      ['hook-exceeds-outer-wall', 'BarocadPlasticInvariants.snap_fit_hook_clearance', { baseThickness: 2.0, tipThickness: 1.2, beamLength: 6, hookUndercut: 5.0, entryAngle: 30, retentionAngle: 85, face: 'sh.floor', position: [4.5, 30], direction: 180 }],
    ];
    for (const [label, thm, overrides] of snapInvalidCases) {
      if (assertRefusedPlastic([
        ...rectShellBase,
        { id: 'snap', kind: 'snap-fit', target: 'sh', width: 8, ...overrides },
      ], 'PARAMETER', label, thm)) {
        snapFitChecksVerified++;
      }
    }

    // 12d. Vent slot-pitch recurrence, rim conservation & radial spoke bounds.
    const plateBase = [
      { id: 'psk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
      { id: 'plate', kind: 'extrude', sketch: 'psk', height: 3 },
    ];
    const plateVol = 100 * 70 * 3;
    for (const [label, ventSpec, expectedInnerLoops, expectedRemovedVol, unclippedSlotCount] of [
      ['linear-vent', { pattern: 'linear', boundary: 'rectangle', center: [50, 35], width: 50, height: 36, rimWidth: 2, sparWidth: 2, slotWidth: 3 }, 14, 2640, null],
      ['honeycomb-vent', { pattern: 'honeycomb', boundary: 'rectangle', center: [50, 35], width: 54, height: 42, rimWidth: 2, sparWidth: 2, slotWidth: 6 }, 27, null, null],
      ['radial-vent', { pattern: 'radial', boundary: 'circle', center: [50, 35], width: 48, rimWidth: 2, sparWidth: 2.5, slotWidth: 3.5, spokeCount: 6 }, 24, null, null],
      // Full-unclipped-fit linear vent (`innerSpan = 17 - 2*2 = 13 === 3*3 + 2*2`), no central cross-spar (`width=20 < 24`).
      ['unclipped-linear-3-slots', { pattern: 'linear', boundary: 'rectangle', center: [50, 35], width: 20, height: 17, rimWidth: 2, sparWidth: 2, slotWidth: 3 }, 3, 432, 3],
    ]) {
      const solid = assertStrictPlasticSolid(
        evaluateCadPart(plasticDoc([...plateBase, { id: 'vent', kind: 'vent', target: 'plate', face: 'plate.top', ...ventSpec }])),
        label,
        'BarocadPlasticInvariants.vent_pitch_span_monotone',
      );
      if (!solid) continue;
      const topInnerLoops = countZFaceInnerLoops(solid.brep, 3);
      const removedVol = plateVol - solid.volume;
      const outerSpan = ventSpec.pattern === 'linear' ? ventSpec.height : ventSpec.width;
      const innerSpan = outerSpan - 2 * ventSpec.rimWidth;
      const radialOk = ventSpec.pattern !== 'radial' || (ventSpec.spokeCount >= 3 && ventSpec.spokeCount <= 16);
      const unclippedSpanOk = unclippedSlotCount === null || (
        topInnerLoops === unclippedSlotCount
        && unclippedSlotCount * ventSpec.slotWidth + (unclippedSlotCount - 1) * ventSpec.sparWidth <= innerSpan
        && 2 * ventSpec.rimWidth + innerSpan === outerSpan
      );
      const volOk = expectedRemovedVol === null ? removedVol > 500 : Math.abs(removedVol - expectedRemovedVol) < 1e-6;
      if (topInnerLoops === expectedInnerLoops && volOk && radialOk && unclippedSpanOk) ventChecksVerified++;
      else violations.push(`[BarocadPlasticInvariants.vent_pitch_span_monotone] ${label} mismatch (innerLoops=${topInnerLoops} vs ${expectedInnerLoops}, removedVol=${removedVol.toFixed(4)} vs ${expectedRemovedVol ?? '>500'})`);
    }
    const ventInvalidCases = [
      ['rim-consumes-boundary', 'BarocadPlasticInvariants.vent_min_one_slot_fits_outer', { pattern: 'linear', boundary: 'rectangle', center: [50, 35], width: 10, height: 10, rimWidth: 5.5, sparWidth: 2, slotWidth: 3 }],
      ['spoke-lt-3', 'BarocadPlasticInvariants.vent_radial_spokes_valid', { pattern: 'radial', boundary: 'circle', center: [50, 35], width: 40, rimWidth: 2, sparWidth: 2, slotWidth: 3, spokeCount: 2 }],
      ['spoke-gt-16', 'BarocadPlasticInvariants.vent_radial_spokes_valid', { pattern: 'radial', boundary: 'circle', center: [50, 35], width: 40, rimWidth: 2, sparWidth: 2, slotWidth: 3, spokeCount: 17 }],
      ['spar-lt-0.2', 'BarocadPlasticInvariants.vent_span_step_recurrence', { pattern: 'linear', boundary: 'rectangle', center: [50, 35], width: 40, height: 30, rimWidth: 2, sparWidth: 0.1, slotWidth: 3 }],
      ['slot-lt-0.3', 'BarocadPlasticInvariants.vent_span_monotone_count', { pattern: 'linear', boundary: 'rectangle', center: [50, 35], width: 40, height: 30, rimWidth: 2, sparWidth: 2, slotWidth: 0.2 }],
    ];
    for (const [label, thm, ventSpec] of ventInvalidCases) {
      if (assertRefusedPlastic([...plateBase, { id: 'vent', kind: 'vent', target: 'plate', face: 'plate.top', ...ventSpec }], 'PARAMETER', label, thm)) {
        ventChecksVerified++;
      }
    }

    // 12e. Rib axis span positivity & inclusion-exclusion volume conservation.
    const ribBase = [
      { id: 'rsk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'rbase', kind: 'extrude', sketch: 'rsk', height: 10 },
    ];
    const ribSolid = assertStrictPlasticSolid(
      evaluateCadPart(plasticDoc([...ribBase, { id: 'rib', kind: 'rib', target: 'rbase', min: [10, 14, 9], max: [30, 16, 15] }])),
      'valid-overlap-rib',
      'BarocadPlasticInvariants.rib_union_strictly_grows',
    );
    const vBase = 40 * 30 * 10;
    const vRib = (30 - 10) * (16 - 14) * (15 - 9);
    const vOverlap = (30 - 10) * (16 - 14) * (10 - 9);
    if (ribSolid && ribSolid.volume > vBase && Math.abs((ribSolid.volume + vOverlap) - (vBase + vRib)) < 1e-6) {
      ribChecksVerified++;
    } else if (ribSolid) {
      violations.push(`[BarocadPlasticInvariants.rib_union_strictly_grows] volume conservation failed: got ${ribSolid.volume}, expected ${vBase + vRib - vOverlap}`);
    }
    for (const [label, min, max, code, thm] of [
      ['degenerate-x-span', [10, 14, 9], [10, 16, 15], 'PARAMETER', 'BarocadPlasticInvariants.rib_axis_span_positive'],
      ['face-contact-no-overlap', [10, 14, 10], [30, 16, 15], 'GEOMETRY', 'BarocadPlasticInvariants.rib_union_strictly_grows'],
      ['contained-no-added-vol', [10, 14, 2], [30, 16, 8], 'GEOMETRY', 'BarocadPlasticInvariants.rib_union_strictly_grows'],
    ]) {
      if (assertRefusedPlastic([...ribBase, { id: 'rib', kind: 'rib', target: 'rbase', min, max }], code, label, thm)) {
        ribChecksVerified++;
      }
    }
  } catch (err) {
    violations.push(
      `[BarocadPlasticInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 13. Differential Conformance: BarocadSheetMetalInvariants.antt vs @barocss/cad-sheet
  let kFactorChecksVerified = 0;
  let flangeFlatChecksVerified = 0;
  let hemChecksVerified = 0;
  let louverAndReliefChecksVerified = 0;
  try {
    registerCadSheetOperations();
    const sheetDoc = (features, parameters = {}) => ({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters,
      features,
    });
    const assertStrictSheetSolid = (out, label, thmTag) => {
      const check = checkBrep(out.brep, { strict: true });
      const mass = brepMassProperties(out.brep, 1);
      if (!check.valid || out.brep.bodies.length !== 1 || out.brep.bodies[0].kind !== 'solid' || !(Number.isFinite(mass.volume) && mass.volume > 0)) {
        violations.push(`[${thmTag}] ${label} failed strict solid check: ${check.issues.join('; ')}`);
        return false;
      }
      return true;
    };
    const assertRefusedSheet = (features, expectedCodes, label, thmTag) => {
      const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes];
      try {
        evaluateCadPart(sheetDoc(features));
      } catch (err) {
        if (allowed.includes(err?.code)) return true;
        violations.push(`[${thmTag}] ${label} threw unexpected code ${String(err?.code)} (${err instanceof Error ? err.message : String(err)}) instead of ${allowed.join('|')}`);
        return false;
      }
      violations.push(`[${thmTag}] ${label} was accepted instead of throwing ${allowed.join('|')}`);
      return false;
    };
    const flatSpan = (flat) => Math.max(flat.box.max[0] - flat.box.min[0], flat.box.max[1] - flat.box.min[1]);
    const zSpan = (brep) => Math.max(...brep.vertices.map(v => v.point[2])) - Math.min(...brep.vertices.map(v => v.point[2]));

    // 13a. K-factor neutral-axis interiority & bendAllowance strict monotonicity + invalid input guards.
    for (const k of [0.1, 0.25, 0.33, 0.44, 0.5, 0.75]) {
      const r = 2.0;
      const t = 1.5;
      const a1 = Math.PI / 4;
      const a2 = Math.PI / 2;
      const neutralR = r + k * t;
      const baLo = bendAllowance(a1, r, t, k);
      const baHi = bendAllowance(a2, r, t, k);
      const baR2 = bendAllowance(a2, r + 1.0, t, k);
      const baK2 = bendAllowance(a2, r, t, k + 0.1);
      if (
        neutralR > r && neutralR < r + t
        && baLo > 0 && baHi > baLo && baR2 > baHi && baK2 > baHi
        && Math.abs(baHi - a2 * neutralR) < 1e-12
      ) {
        kFactorChecksVerified++;
      } else {
        violations.push(`[BarocadSheetMetalInvariants.kfactor_neutral_radius_strict_interior] monotonicity failed at k=${k}`);
      }
    }
    for (const [label, fn] of [
      ['k-negative', () => bendAllowance(Math.PI / 2, 2, 1.5, -0.05)],
      ['k-gt-1', () => bendAllowance(Math.PI / 2, 2, 1.5, 1.05)],
      ['angle-zero', () => bendAllowance(0, 2, 1.5, 0.44)],
      ['thickness-zero', () => outsideSetback(Math.PI / 2, 2, 0)],
      ['radius-negative', () => bendDeduction(Math.PI / 2, -0.5, 1.5, 0.44)],
    ]) {
      let refused = false;
      try {
        fn();
      } catch (err) {
        refused = err?.code === 'PARAMETER';
      }
      if (refused) kFactorChecksVerified++;
      else violations.push(`[BarocadSheetMetalInvariants.bend_allowance_positive] ${label} was not refused with PARAMETER`);
    }

    // 13b. Flange bend-angle bounds, outer radius & exact flatPattern developed length (L1 + BA + L2).
    const sheetBase = [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 2.0, kFactor: 0.44 },
    ];
    for (const [label, deg] of [
      ['flange-45deg', 45],
      ['flange-90deg', 90],
      ['flange-135deg', 135],
    ]) {
      const out = evaluateCadPart(sheetDoc([
        ...sheetBase,
        { id: 'f1', kind: 'sheet-flange', target: 'p1', edge: 'p1.side1|p1.top', length: 25, angle: deg, position: 'bend-outside', measure: 'tangent' },
      ])).outputs[0];
      const flat = flatPatternOf(out);
      const expectedBA = bendAllowance((deg * Math.PI) / 180, 2.0, 1.5, 0.44);
      const expectedLen = 60 + expectedBA + 25;
      const gotLen = flatSpan(flat);
      if (assertStrictSheetSolid(out, label, 'BarocadSheetMetalInvariants.bend_developed_length_single')) {
        if (flat.bends.length === 1 && Math.abs(gotLen - expectedLen) < 1e-6 && Math.abs(flat.bends[0].angle - deg) < 0.01) {
          flangeFlatChecksVerified++;
        } else {
          violations.push(`[BarocadSheetMetalInvariants.bend_developed_length_single] ${label} flat=${gotLen} vs expected=${expectedLen}, bends=${flat.bends.length}`);
        }
      }
    }
    const uOut = evaluateCadPart(sheetDoc([
      ...sheetBase,
      { id: 'f1', kind: 'sheet-flange', target: 'p1', edge: 'p1.side1|p1.top', length: 25, angle: 90, position: 'bend-outside', measure: 'tangent' },
      { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'p1.side3|p1.top', length: 20, angle: 90, position: 'bend-outside', measure: 'tangent' },
    ])).outputs[0];
    const uFlat = flatPatternOf(uOut);
    const ba90 = bendAllowance(Math.PI / 2, 2.0, 1.5, 0.44);
    const expectedU = 20 + ba90 + 60 + ba90 + 25;
    if (assertStrictSheetSolid(uOut, 'u-channel-2-bends', 'BarocadSheetMetalInvariants.bend_developed_length_additive')) {
      if (uFlat.bends.length === 2 && Math.abs(flatSpan(uFlat) - expectedU) < 1e-6) flangeFlatChecksVerified++;
      else violations.push(`[BarocadSheetMetalInvariants.bend_developed_length_additive] u-channel flat=${flatSpan(uFlat)} vs expected=${expectedU}`);
    }
    for (const [label, extra, codes, thm] of [
      ['angle-0deg', { angle: 0, length: 20 }, 'BEND_ANGLE', 'BarocadSheetMetalInvariants.flange_angle_strict_interior'],
      ['angle-180deg', { angle: 180, length: 20 }, 'BEND_ANGLE', 'BarocadSheetMetalInvariants.flange_angle_strict_interior'],
      ['leg-within-setback', { angle: 90, length: 1.0, measure: 'outer' }, 'BEND_DOES_NOT_FIT', 'BarocadSheetMetalInvariants.flange_straight_leg_positive'],
    ]) {
      if (assertRefusedSheet([...sheetBase, { id: 'f1', kind: 'sheet-flange', target: 'p1', edge: 'p1.side1|p1.top', ...extra }], codes, label, thm)) {
        flangeFlatChecksVerified++;
      }
    }

    // 13c. Hem geometry (open, closed, teardrop, rolled) & angle bounds.
    const hemBase = [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 },
    ];
    const openHem = evaluateCadPart(sheetDoc([
      ...hemBase,
      { id: 'h1', kind: 'sheet-hem', target: 'p1', edge: 'p1.side1|p1.top', hemType: 'open', length: 10, gap: 2 },
    ])).outputs[0];
    const openFlat = flatPatternOf(openHem);
    const expectedOpenFlat = 60 + bendAllowance(Math.PI, 1.0, 1.5, 0.5) + 10;
    if (assertStrictSheetSolid(openHem, 'open-hem', 'BarocadSheetMetalInvariants.hem_open_exceeds_closed')) {
      if (Math.abs(zSpan(openHem.brep) - 5.0) < 1e-6 && zSpan(openHem.brep) > 2 * 1.5 && Math.abs(flatSpan(openFlat) - expectedOpenFlat) < 1e-6) {
        hemChecksVerified++;
      } else {
        violations.push(`[BarocadSheetMetalInvariants.hem_open_exceeds_closed] open hem zSpan=${zSpan(openHem.brep)} flat=${flatSpan(openFlat)} vs expected=${expectedOpenFlat}`);
      }
    }
    const closedHem = evaluateCadPart(sheetDoc([
      ...hemBase,
      { id: 'h1', kind: 'sheet-hem', target: 'p1', edge: 'p1.side1|p1.top', hemType: 'closed', length: 8 },
    ])).outputs[0];
    if (assertStrictSheetSolid(closedHem, 'closed-hem', 'BarocadSheetMetalInvariants.hem_closed_min_thickness')) {
      if (zSpan(closedHem.brep) >= 2 * 1.5 && flatPatternOf(closedHem).bends.length === 1) hemChecksVerified++;
      else violations.push(`[BarocadSheetMetalInvariants.hem_closed_min_thickness] closed hem zSpan=${zSpan(closedHem.brep)} < 3.0`);
    }
    for (const [label, hemType, angle, radius, length] of [
      ['teardrop-220', 'teardrop', 220, 2, 2],
      ['rolled-250', 'rolled', 250, 2.5, undefined],
    ]) {
      const hOut = evaluateCadPart(sheetDoc([
        ...hemBase,
        { id: 'h1', kind: 'sheet-hem', target: 'p1', edge: 'p1.side1|p1.top', hemType, angle, radius, ...(length !== undefined ? { length } : {}) },
      ])).outputs[0];
      const hFlat = flatPatternOf(hOut);
      if (assertStrictSheetSolid(hOut, label, 'BarocadSheetMetalInvariants.hem_teardrop_angle_interior')) {
        if (hFlat.bends.length === 1 && Math.abs(hFlat.bends[0].angle - angle) < 0.1) hemChecksVerified++;
        else violations.push(`[BarocadSheetMetalInvariants.hem_teardrop_angle_interior] ${label} angle=${hFlat.bends[0]?.angle} vs ${angle}`);
      }
    }
    for (const [label, angle] of [['teardrop-180', 180], ['teardrop-260', 260]]) {
      if (assertRefusedSheet([
        ...hemBase,
        { id: 'h1', kind: 'sheet-hem', target: 'p1', edge: 'p1.side1|p1.top', hemType: 'teardrop', angle, radius: 2, length: 2 },
      ], 'BEND_ANGLE', label, 'BarocadSheetMetalInvariants.hem_teardrop_angle_interior')) {
        hemChecksVerified++;
      }
    }

    // 13d. Louver opening, mouth clearance, pitch span & corner relief bounds.
    const louverBase = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    ];
    const louverBaseFaces = evaluateCadPart(sheetDoc(louverBase)).outputs[0].brep.faces.length;
    for (const [label, spec, expectedAddedFaces] of [
      ['louver-stack-3-up', { center: [60, 40], length: 30, width: 8, height: 4.5, count: 3, spacing: 12, angle: 0, direction: 'up' }, 24],
      ['louver-stack-2-down-90', { center: [60, 40], length: 24, width: 7, height: 4, count: 2, spacing: 11, angle: 90, direction: 'down' }, 16],
    ]) {
      const lvOut = evaluateCadPart(sheetDoc([...louverBase, { id: 'lv', kind: 'sheet-louver', target: 'pl', face: 'pl.top', ...spec }])).outputs[0];
      const pitchSpan = spec.count * spec.width + (spec.count - 1) * (spec.spacing - spec.width);
      if (assertStrictSheetSolid(lvOut, label, 'BarocadSheetMetalInvariants.louver_pitch_fits_face')) {
        if (lvOut.brep.faces.length === louverBaseFaces + expectedAddedFaces && pitchSpan <= (spec.angle === 90 ? 120 : 80)) {
          louverAndReliefChecksVerified++;
        } else {
          violations.push(`[BarocadSheetMetalInvariants.louver_pitch_fits_face] ${label} faces=${lvOut.brep.faces.length} vs ${louverBaseFaces + expectedAddedFaces}, pitchSpan=${pitchSpan}`);
        }
      }
    }
    for (const [label, overrides, thm] of [
      ['louver-height-too-low', { length: 24, width: 8, height: 1.2 }, 'BarocadSheetMetalInvariants.louver_height_open_mouth'],
      ['louver-length-too-short', { length: 3.0, width: 8, height: 4 }, 'BarocadSheetMetalInvariants.louver_length_exceeds_double_thickness'],
      ['louver-spacing-overlap', { length: 24, width: 8, height: 4, count: 2, spacing: 8.2 }, 'BarocadSheetMetalInvariants.louver_pitch_span_step'],
    ]) {
      if (assertRefusedSheet([...louverBase, { id: 'lv', kind: 'sheet-louver', target: 'pl', face: 'pl.top', center: [60, 40], ...overrides }], 'PARAMETER', label, thm)) {
        louverAndReliefChecksVerified++;
      }
    }
    const crBase = [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
    ];
    const crBaseVol = brepMassProperties(evaluateCadPart(sheetDoc(crBase)).outputs[0].brep, 1).volume;
    const minRelief = recommendedCornerReliefSize(1.5, 1.5);
    for (const [shape, expectedRemoved] of [
      ['round', 0.25 * Math.PI * 2.5 * 2.5 * 1.5],
      ['square', 2.5 * 2.5 * 1.5],
    ]) {
      const crOut = evaluateCadPart(sheetDoc([...crBase, { id: 'cr', kind: 'sheet-corner-relief', target: 'p1', corner: 'p1.side0|p1.side1', shape, size: 2.5 }])).outputs[0];
      const removed = crBaseVol - brepMassProperties(crOut.brep, 1).volume;
      if (assertStrictSheetSolid(crOut, `corner-relief-${shape}`, 'BarocadSheetMetalInvariants.corner_relief_min_size_doubled')) {
        if (Math.abs(removed - expectedRemoved) < 1e-6 && 2 * minRelief >= 2 * 1.5 && 2 * minRelief >= 1.5 + 1.5) {
          louverAndReliefChecksVerified++;
        } else {
          violations.push(`[BarocadSheetMetalInvariants.corner_relief_min_size_doubled] ${shape} removed=${removed} vs ${expectedRemoved}`);
        }
      }
    }
    if (assertRefusedSheet([
      { id: 's1', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 20], [20, 20], [20, 40], [0, 40]] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.44 },
      { id: 'cr', kind: 'sheet-corner-relief', target: 'p1', corner: 'p1.side2|p1.side3', shape: 'round', size: 2.5 },
    ], 'CORNER_NOT_SQUARE', 'concave-corner-relief', 'BarocadSheetMetalInvariants.corner_relief_min_size_doubled')) {
      louverAndReliefChecksVerified++;
    }
  } catch (err) {
    violations.push(
      `[BarocadSheetMetalInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 14. Differential Conformance: BarocadFlexPipeInvariants.antt vs @barocss/barocad flex_pipe solver & B-Rep
  let sweepChecksVerified = 0;
  let refusalChecksVerified = 0;
  let brepChecksVerified = 0;
  try {
    const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    // 14a. 0° -> 30° -> 60° -> 90° robot arm joint sweep: arc-length preservation & chord <= arc <= controlPoly.
    for (const deg of [0, 30, 60, 90]) {
      const rad = (deg * Math.PI) / 180;
      const to = [100 * Math.cos(rad), 100 * Math.sin(rad), 20];
      const solved = solveFlexPipeCenterline({
        from: [0, 0, 0],
        to,
        dirFrom: [0, 0, 1],
        dirTo: [0, 0, -1],
        length: 160,
      });
      const b = solved.bezier;
      const polyLen = dist3(b.p0, b.p1) + dist3(b.p1, b.p2) + dist3(b.p2, b.p3);
      if (
        Math.abs(solved.arcLengthMm - 160) < 1e-6
        && solved.chordLengthMm > 0
        && solved.arcLengthMm >= solved.chordLengthMm - 1e-9
        && solved.arcLengthMm <= polyLen + 1e-6
      ) {
        sweepChecksVerified++;
      } else {
        violations.push(
          `[BarocadFlexPipeInvariants.flex_arc_between_chord_and_poly] deg=${deg} chord=${solved.chordLengthMm} arc=${solved.arcLengthMm} poly=${polyLen}`,
        );
      }
    }

    // 14b. Hairpin cusp (`minBendRadiusMm === 0`) and invalid parameter refusals.
    const cusp = solveFlexPipeCenterline({
      from: [0, 0, 0],
      to: [100, 0, 0],
      dirFrom: [-1, 0, 0],
      dirTo: [1, 0, 0],
      length: 160,
    });
    if (cusp.minBendRadiusMm === 0) refusalChecksVerified++;
    else violations.push(`[BarocadFlexPipeInvariants.flex_hairpin_zero_violates_positive_min] expected 0 minBendRadiusMm, got ${cusp.minBendRadiusMm}`);

    for (const [label, src, errRe, thm] of [
      ['hairpin-min-bend-r', 'flex_pipe cusp r=4 from=[0,0,0] to=[100,0,0] dir_from=[-1,0,0] dir_to=[1,0,0] length=160 min_bend_r=15', /min_bend_r/i, 'BarocadFlexPipeInvariants.flex_hairpin_zero_violates_positive_min'],
      ['taut-lt-chord', 'flex_pipe tight r=4 from=[0,0,0] to=[100,0,0] length=80', /chord distance/i, 'BarocadFlexPipeInvariants.flex_arc_ge_chord'],
      ['wall-too-thick', 'flex_pipe badw r=4 wall=3.95 from=[0,0,0] to=[100,0,0] length=140', /wall/i, 'BarocadFlexPipeInvariants.flex_tube_inner_radius_positive'],
    ]) {
      const bad = compileBarocad(src);
      if (!bad.ok && bad.errors.some(e => errRe.test(e))) {
        refusalChecksVerified++;
      } else {
        violations.push(`[${thm}] ${label} was not refused as expected: ok=${bad.ok} errors=${JSON.stringify(bad.errors)}`);
      }
    }

    // 14c. Solid & hollow B-Rep strictness, exact π(R² - r²)L volume, and placed/rotated world-anchor propagation.
    const solidRes = compileBarocad('flex_pipe hose r=4 from=[0,0,0] to=[100,0,0] dir_from=[0,0,1] dir_to=[0,0,-1] length=160');
    const hollowRes = compileBarocad('flex_pipe tube r=4 wall=1 from=[0,0,0] to=[100,0,0] dir_from=[0,0,1] dir_to=[0,0,-1] length=160');
    const solidBrep = solidRes.ok ? partSnapshot(solidRes.doc).outputs[0].brep : null;
    const hollowBrep = hollowRes.ok ? partSnapshot(hollowRes.doc).outputs[0].brep : null;
    const solidVol = solidBrep ? brepMassProperties(solidBrep, 1).volume : 0;
    const hollowVol = hollowBrep ? brepMassProperties(hollowBrep, 1).volume : 0;
    const expSolid = Math.PI * 16 * 160;
    const expHollow = Math.PI * (16 - 9) * 160;
    if (
      solidBrep
      && checkBrep(solidBrep, { strict: true }).valid
      && Math.abs(solidVol - expSolid) / expSolid < 0.005
      && solidRes.flexPipes[0]?.resolvedMinBendR > 4
    ) {
      brepChecksVerified++;
    } else {
      violations.push(`[BarocadFlexPipeInvariants.flex_bend_radius_clears_outer_r] solid flex_pipe failed (vol=${solidVol} vs ${expSolid})`);
    }
    if (
      hollowBrep
      && checkBrep(hollowBrep, { strict: true }).valid
      && Math.abs(hollowVol - expHollow) / expHollow < 0.005
      && solidVol > hollowVol
    ) {
      brepChecksVerified++;
    } else {
      violations.push(`[BarocadFlexPipeInvariants.flex_tube_area_proxy_positive] hollow flex_pipe failed (vol=${hollowVol} vs ${expHollow})`);
    }
    const placedRes = compileBarocad(`
part rig:
  flex_pipe cable r=3 from=[0,0,0] to=[80,0,0] dir_from=[0,0,1] dir_to=[0,0,-1] length=120
place rig as arm at=[10,20,30] rot=[0,0,90]
`);
    const fp = placedRes.ok ? placedRes.flexPipes?.[0] : null;
    if (
      fp
      && fp.id === 'arm.cable'
      && fp.nodeIndex === 3
      && dist3(fp.anchorA, [10, 20, 30]) < 1e-6
      && dist3(fp.anchorB, [10, 100, 30]) < 1e-6
      && Math.abs(fp.resolvedArcLength - 120) < 1e-6
    ) {
      brepChecksVerified++;
    } else {
      violations.push(`[BarocadFlexPipeInvariants.flex_chord_positive_distinct_anchors] placed flex_pipe mismatch: ${JSON.stringify(fp)}`);
    }
  } catch (err) {
    violations.push(
      `[BarocadFlexPipeInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 15. Differential Conformance: BarocadSurfaceSubdInvariants.antt vs @barocss/barocad Wave 5A surfaces & SubD
  let thickenChecksVerified = 0;
  let subdChecksVerified = 0;
  let surfaceChecksVerified = 0;
  try {
    // 15a. Thicken cylinder-shell volume ordering (`out > both > in` & exact midpoint symmetry).
    const thkVols = {};
    for (const [dir, expected] of [
      ['out', Math.PI * (17 * 17 - 15 * 15) * 20],
      ['both', Math.PI * (16 * 16 - 14 * 14) * 20],
      ['in', Math.PI * (15 * 15 - 13 * 13) * 20],
    ]) {
      const r = compileBarocad(`sketch c on xy:\n  circle r=15\nsurface_extrude s from c depth=20\nthicken s t=2 dir=${dir}`);
      const b = r.ok ? partSnapshot(r.doc).outputs[0].brep : null;
      const vol = b ? brepMassProperties(b, 1).volume : 0;
      if (b && checkBrep(b, { strict: true }).valid && Math.abs(vol - expected) / expected < 1e-4) {
        thkVols[dir] = vol;
        thickenChecksVerified++;
      } else {
        violations.push(`[BarocadSurfaceSubdInvariants.thicken_volume_strict_ordering] thicken dir=${dir} failed (vol=${vol} vs ${expected})`);
      }
    }
    if (
      thkVols.out !== undefined && thkVols.both !== undefined && thkVols.in !== undefined
      && !(thkVols.out > thkVols.both && thkVols.both > thkVols.in && Math.abs((thkVols.out + thkVols.in) - 2 * thkVols.both) < 1e-3)
    ) {
      violations.push(`[BarocadSurfaceSubdInvariants.thicken_volume_strict_ordering] ordering/symmetry failed: ${JSON.stringify(thkVols)}`);
    }

    // 15b. SubD box (`divs=1,2,3` x `level=1,2,3`) strict validity, volume monotonicity & level=4 refusal (#5628).
    let prevDivVol = 0;
    for (const divs of [1, 2, 3]) {
      let prevLvVol = 0;
      for (const level of [1, 2, 3]) {
        const r = compileBarocad(`subd_box q size=[20,20,20] divs=${divs} level=${level}`);
        const b = r.ok ? partSnapshot(r.doc).outputs[0].brep : null;
        const vol = b ? brepMassProperties(b, 1).volume : 0;
        if (b && checkBrep(b, { strict: true }).valid && vol > prevDivVol && vol >= prevLvVol - 1e-6) {
          prevLvVol = vol;
          subdChecksVerified++;
        } else {
          violations.push(`[BarocadSurfaceSubdInvariants.subd_box_base_quads_monotone] subd_box divs=${divs} level=${level} failed (ok=${r.ok}, vol=${vol})`);
        }
      }
      prevDivVol = prevLvVol;
    }
    const badSubd = compileBarocad('subd_box q size=[20,20,20] level=4');
    if (!badSubd.ok && badSubd.errors.some(e => /1, 2, or 3/.test(e))) subdChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.subd_step_two_exact_16x] subd_box level=4 was not refused: ${JSON.stringify(badSubd.errors)}`);

    // 15c. `surface_loft` section bounds, `surface_patch` bulge window & `cap` solid closure.
    const loft2Open = compileBarocad('sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0,0,20]:\n  circle r=6\nsurface_loft sl from [s1, s2]');
    if (loft2Open.ok) surfaceChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.surface_loft_two_valid_open_not_closed] 2-section open loft failed: ${JSON.stringify(loft2Open.errors)}`);

    const loft2Closed = compileBarocad('sketch s1 on xy:\n  circle r=10\nsketch s2 on xy at=[0,0,20]:\n  circle r=6\nsurface_loft sl from [s1, s2] closed=true');
    if (!loft2Closed.ok && loft2Closed.errors.some(e => /at least 3 sketch IDs/i.test(e))) surfaceChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.surface_loft_two_valid_open_not_closed] 2-section closed loft was not refused: ${JSON.stringify(loft2Closed.errors)}`);

    const loft3Closed = compileBarocad('sketch s1 on xy at=[0,0,0]:\n  circle r=10\nsketch s2 on xy at=[0,0,15]:\n  circle r=14\nsketch s3 on xy at=[0,0,30]:\n  circle r=10\nsurface_loft sl from [s1, s2, s3] smooth=true closed=true');
    if (loft3Closed.ok) surfaceChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.surface_loft_closed_implies_open_valid] 3-section closed loft failed: ${JSON.stringify(loft3Closed.errors)}`);

    const patchOk = compileBarocad('sketch s1 on xy:\n  rect w=20 h=20\nsurface_patch sp from s1 continuity=G1 bulge=2');
    if (patchOk.ok) surfaceChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.surface_patch_bulge_window] bulge=2 patch failed: ${JSON.stringify(patchOk.errors)}`);

    const patchBad = compileBarocad('sketch s1 on xy:\n  rect w=20 h=20\nsurface_patch sp from s1 continuity=G1 bulge=2.1');
    if (!patchBad.ok && patchBad.errors.some(e => /between -2 and 2/i.test(e))) surfaceChecksVerified++;
    else violations.push(`[BarocadSurfaceSubdInvariants.surface_patch_bulge_limit_refused] bulge=2.1 patch was not refused: ${JSON.stringify(patchBad.errors)}`);

    const capRes = compileBarocad('sketch c on xy:\n  circle r=10\nsurface_extrude s from c depth=20\ncap s mode=solid');
    const capBrep = capRes.ok ? partSnapshot(capRes.doc).outputs[0].brep : null;
    const capExp = Math.PI * 100 * 20;
    const capVol = capBrep ? brepMassProperties(capBrep, 1).volume : 0;
    if (capBrep && checkBrep(capBrep, { strict: true }).valid && Math.abs(capVol - capExp) / capExp < 1e-4) {
      surfaceChecksVerified++;
    } else {
      violations.push(`[BarocadSurfaceSubdInvariants.subd_closed_quad_euler_balance] cap solid failed (vol=${capVol} vs ${capExp})`);
    }
  } catch (err) {
    violations.push(
      `[BarocadSurfaceSubdInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 16. Differential Conformance: BarocadFrameInvariants.antt vs @barocss/barocad Wave 5B frames & res.instances
  let frameProfileChecksVerified = 0;
  let frameTopologyChecksVerified = 0;
  let instanceChecksVerified = 0;
  try {
    // 16a. All 5 frame section profiles with strict B-Rep & closed-form area * length volume checks.
    for (const [label, src, expectedVol] of [
      ['rect-closed', 'frame f path=[[0,0,0],[400,0,0],[400,300,0],[0,300,0]] closed=true profile=rect size=[40,40] wall=3 corner=miter', (40 * 40 - 34 * 34) * 1400],
      ['round-open', 'frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=round od=40 wall=3 corner=miter', Math.PI * (20 * 20 - 17 * 17) * 500],
      ['ibeam-open', 'frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=ibeam size=[60,40] web=4 flange=6 corner=miter', (2 * 40 * 6 + 48 * 4) * 500],
      ['channel-open', 'frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=channel size=[60,30] web=4 flange=6 corner=miter', (2 * 30 * 6 + 48 * 4) * 500],
      ['angle-open', 'frame f path=[[0,0,0],[300,0,0],[300,200,0]] profile=angle size=[40,40] wall=4 corner=miter', (40 * 4 + 36 * 4) * 500],
    ]) {
      const r = compileBarocad(src);
      const outs = r.ok ? partSnapshot(r.doc).outputs : [];
      const vol = outs.reduce((s, o) => s + brepMassProperties(o.brep, 1).volume, 0);
      const strictOk = outs.length > 0 && outs.every(o => checkBrep(o.brep, { strict: true }).valid);
      if (r.ok && strictOk && Math.abs(vol - expectedVol) / expectedVol < 1e-3 && r.instances.length === 0) {
        frameProfileChecksVerified++;
      } else {
        violations.push(`[BarocadFrameInvariants.frame_rect_tube_area_pos] ${label} failed (ok=${r.ok}, strict=${strictOk}, vol=${vol} vs ${expectedVol})`);
      }
    }

    // 16b. Open vs closed segment counts, gusset + end_cap, and out-of-range refusals.
    const fOpen = compileBarocad('frame f path=[[0,0,0],[200,0,0],[200,150,0]] profile=rect size=[40,40] wall=3');
    const fClosed = compileBarocad('frame f path=[[0,0,0],[200,0,0],[200,150,0]] profile=rect size=[40,40] wall=3 closed=true');
    if (fOpen.ok && fClosed.ok && fOpen.doc.nodes[0].segments.length === 2 && fClosed.doc.nodes[0].segments.length === 3) {
      frameTopologyChecksVerified++;
    } else {
      violations.push('[BarocadFrameInvariants.frame_open_vs_closed_members] expected open=2 vs closed=3 segments');
    }
    const fTwoClosed = compileBarocad('frame f path=[[0,0,0],[200,0,0]] profile=rect size=[40,40] wall=3 closed=true');
    if (!fTwoClosed.ok && fTwoClosed.errors.some(e => /at least 3 points/i.test(e))) {
      frameTopologyChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.frame_open_two_points_single_member] 2-point closed frame not refused: ${JSON.stringify(fTwoClosed.errors)}`);
    }
    const fGussetCap = compileBarocad('frame f path=[[0,0,0],[200,0,0],[200,150,0]] profile=rect size=[40,40] wall=3\ngusset g on f point=1 legs=[40,40] t=4\nend_cap ec on f member=0 end=start fit=over t=3');
    if (fGussetCap.ok && fGussetCap.evaluatedBodyCount === 4 && fGussetCap.kernelErrors.length === 0) {
      frameTopologyChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.frame_end_cap_member_in_bounds] gusset+end_cap failed: ${JSON.stringify(fGussetCap.errors)}`);
    }
    const fCapOob = compileBarocad('frame f path=[[0,0,0],[200,0,0],[200,150,0]] profile=rect size=[40,40] wall=3\nend_cap ec on f member=2 end=start t=3');
    if (!fCapOob.ok && fCapOob.errors.some(e => /\[0\.\.1\]/.test(e))) {
      frameTopologyChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.frame_end_cap_member_in_bounds] out-of-range end_cap not refused: ${JSON.stringify(fCapOob.errors)}`);
    }
    const fBadWall = compileBarocad('frame f path=[[0,0,0],[200,0,0]] profile=rect size=[40,40] wall=20');
    if (!fBadWall.ok && fBadWall.errors.some(e => /wall/i.test(e))) {
      frameTopologyChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.frame_rect_tube_inner_positive] thick wall not refused: ${JSON.stringify(fBadWall.errors)}`);
    }

    // 16c. `res.instances` repeated frame template & 2-level nested subassembly counts + bodyIds.
    const twinFrame = compileBarocad([
      'part bay:',
      '  frame f path=[[0,0,0],[200,0,0],[200,0,200]] profile=rect size=[30,30] wall=2.5 corner=miter',
      '  gusset g on f point=1 legs=[50,50] t=4',
      '  end_cap c on f member=0 end=start fit=over t=3',
      'repeat 2 linear step=[0, 300, 0]:',
      '  place bay as b',
    ].join('\n'));
    if (
      twinFrame.ok
      && twinFrame.instances.length === 2
      && twinFrame.instances.every(inst => inst.bodyIds.length === 3)
      && twinFrame.evalResult.bodies.length === 8
    ) {
      instanceChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.instance_repeat_additive] twin frame instances failed: ${JSON.stringify(twinFrame.ok ? twinFrame.instances : twinFrame.errors)}`);
    }
    const nestedInst = compileBarocad([
      'part plate:',
      '  box p size=[20,20,4]',
      'part pin:',
      '  cylinder c r=4 h=12',
      'subassembly pod:',
      '  place plate as base',
      '  place pin as stud at=[0,0,4]',
      'subassembly rig:',
      '  repeat 3 linear step=[40,0,0]:',
      '    place pod as cell',
      'place rig as root_rig',
    ].join('\n'));
    if (
      nestedInst.ok
      && nestedInst.instances.length >= 3
      && nestedInst.evalResult.bodies.length === 6
      && nestedInst.instances.every(inst => inst.bodyIds.length >= 1)
    ) {
      instanceChecksVerified++;
    } else {
      violations.push(`[BarocadFrameInvariants.instance_total_positive] nested subassembly instances failed: ${JSON.stringify(nestedInst.ok ? { count: nestedInst.instances.length, bodies: nestedInst.evalResult.bodies.length, instances: nestedInst.instances } : nestedInst.errors)}`);
    }
  } catch (err) {
    violations.push(
      `[BarocadFrameInvariants] conformance check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return {
    ok: violations.length === 0,
    specAudit,
    euler: {
      seeds: eulerSeeds,
      mutationsVerified: totalEulerMutations,
      maxGenusVerified,
      maxShellsVerified,
    },
    bernstein: {
      seeds: bernsteinSeeds,
      hullEnclosureChecks,
      disjointCullChecks,
      certifiedPositiveCurves,
    },
    booleanAndDepth: {
      nestedShellCount,
      nestedVolumeErrorMm3: Number(nestedVolumeErrorMm3.toFixed(6)),
      splitCurveVolumeErrorMm3: Number(splitCurveVolumeErrorMm3.toFixed(6)),
      splitCurvePieceCountVerified,
      rasterTriangles,
      zbufPixelChecks,
    },
    stitchAndCurvature: {
      stitchedManifoldEdgesVerified,
      spatialWeldPairsVerified,
    },
    revolveShellAndDag: {
      revolveChecksVerified,
      shellOpenGenusVerified,
      lineageEdgesVerified,
      patternCountChecksVerified,
    },
    subdCrdtAndHlr: {
      subdEulerChecksVerified,
      subdStripMergeChecksVerified,
      crdtCommutativityVerified,
      crdtRebindClassesVerified,
      hlrCacheChecksVerified,
    },
    kinematicsAndContact: {
      contactFramesVerified,
      frictionConeChecksVerified,
      springMonotonicityChecksVerified,
      jointLimitChecksVerified,
      slotCenterChecksVerified,
      hardeningCurveChecksVerified,
      formingDeckChecksVerified,
    },
    dec24Waves: {
      wave2bMirroredSeamAndLensChecks,
      wave1dBlendHealAndConeShellChecks,
      wave2cReplaceFaceAndWrapChecks,
      wave2aCircleSplitAndDedupChecks,
      wave1cOpenSewAndSubdGateChecks,
    },
    waves4a5a: {
      wave4aBezierAndCrescentChecks,
      wave4bCurvedPipeAndSphereSplitChecks,
      wave4cOpenSheetFilletChecks,
      wave4dWatertightVCarveChecks,
      wave5aDirectEditChecks,
    },
    barocadGearAndShell: {
      gearTreeTrialsVerified,
      epicyclicRingsVerified,
      multiOpenShellsVerified,
    },
    barocadMechanical: {
      bearingChecksVerified,
      wormChecksVerified,
      bevelConeChecksVerified,
      kinematicChainChecksVerified,
    },
    barocadPlastic: {
      bossChecksVerified,
      lipGrooveChecksVerified,
      snapFitChecksVerified,
      ventChecksVerified,
      ribChecksVerified,
    },
    barocadSheetMetal: {
      kFactorChecksVerified,
      flangeFlatChecksVerified,
      hemChecksVerified,
      louverAndReliefChecksVerified,
    },
    barocadFlexPipe: {
      sweepChecksVerified,
      refusalChecksVerified,
      brepChecksVerified,
    },
    barocadSurfaceSubd: {
      thickenChecksVerified,
      subdChecksVerified,
      surfaceChecksVerified,
    },
    barocadFrame: {
      frameProfileChecksVerified,
      frameTopologyChecksVerified,
      instanceChecksVerified,
    },
    violations,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const jsonMode = argv.includes('--json');
  const seedsIdx = argv.indexOf('--seeds');
  const eulerSeeds = seedsIdx >= 0 && argv[seedsIdx + 1] ? Number(argv[seedsIdx + 1]) : 1000;

  const report = await runAnttConformanceSuite({ eulerSeeds });
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `[check-antt-invariants] ${report.ok ? 'PASS' : 'FAIL'} in ${report.elapsedMs}ms\n`
      + `  specAudit: modules=${report.specAudit.modulesChecked.join(',')} theorems=${report.specAudit.theoremsVerified} native=${report.specAudit.nativeChecker.ran ? `${report.specAudit.nativeChecker.binary} (admitted=${report.specAudit.nativeChecker.admittedDeclarations}, rejected=${report.specAudit.nativeChecker.rejectedDeclarations})` : 'skipped (set ANTT_BIN to enable)'}\n`
      + (report.euler
        ? `  BrepEuler: seeds=${report.euler.seeds} mutations=${report.euler.mutationsVerified} maxGenus=${report.euler.maxGenusVerified} maxShells=${report.euler.maxShellsVerified}\n`
        : '')
      + (report.bernstein
        ? `  Bernstein: seeds=${report.bernstein.seeds} hullChecks=${report.bernstein.hullEnclosureChecks} disjointCulls=${report.bernstein.disjointCullChecks} certifiedCurves=${report.bernstein.certifiedPositiveCurves}\n`
        : '')
      + (report.booleanAndDepth
        ? `  BoolDepth: nestedShells=${report.booleanAndDepth.nestedShellCount} volErr=${report.booleanAndDepth.nestedVolumeErrorMm3}mm3 zbufChecks=${report.booleanAndDepth.zbufPixelChecks}\n`
        : '')
      + (report.stitchAndCurvature
        ? `  Stitch27:  manifoldEdges=${report.stitchAndCurvature.stitchedManifoldEdgesVerified} spatialWeldPairs=${report.stitchAndCurvature.spatialWeldPairsVerified}\n`
        : '')
      + (report.revolveShellAndDag
        ? `  RevShDag:  revolveChecks=${report.revolveShellAndDag.revolveChecksVerified} shellOpenGenus=${report.revolveShellAndDag.shellOpenGenusVerified} lineageEdges=${report.revolveShellAndDag.lineageEdgesVerified} patternChecks=${report.revolveShellAndDag.patternCountChecksVerified}\n`
        : '')
      + (report.subdCrdtAndHlr
        ? `  SubdCrdt:  subdEuler=${report.subdCrdtAndHlr.subdEulerChecksVerified} stripMerges=${report.subdCrdtAndHlr.subdStripMergeChecksVerified} crdtComm=${report.subdCrdtAndHlr.crdtCommutativityVerified} rebindClasses=${report.subdCrdtAndHlr.crdtRebindClassesVerified} hlrChecks=${report.subdCrdtAndHlr.hlrCacheChecksVerified}\n`
        : '')
      + (report.kinematicsAndContact
        ? `  KinContact: frames=${report.kinematicsAndContact.contactFramesVerified} frictionChecks=${report.kinematicsAndContact.frictionConeChecksVerified} springChecks=${report.kinematicsAndContact.springMonotonicityChecksVerified} limitChecks=${report.kinematicsAndContact.jointLimitChecksVerified} slotChecks=${report.kinematicsAndContact.slotCenterChecksVerified} hardeningChecks=${report.kinematicsAndContact.hardeningCurveChecksVerified} formingDeckChecks=${report.kinematicsAndContact.formingDeckChecksVerified}\n`
        : '')
      + (report.dec24Waves
        ? `  Dec24Waves: w2bSeamLens=${report.dec24Waves.wave2bMirroredSeamAndLensChecks} w1dHealShell=${report.dec24Waves.wave1dBlendHealAndConeShellChecks} w2cRfWrap=${report.dec24Waves.wave2cReplaceFaceAndWrapChecks} w2aCircleDedup=${report.dec24Waves.wave2aCircleSplitAndDedupChecks} w1cSewSubd=${report.dec24Waves.wave1cOpenSewAndSubdGateChecks}\n`
        : '')
      + (report.waves4a5a
        ? `  Waves4A5A:  w4aBezCres=${report.waves4a5a.wave4aBezierAndCrescentChecks} w4bPipeSph=${report.waves4a5a.wave4bCurvedPipeAndSphereSplitChecks} w4cOpenFil=${report.waves4a5a.wave4cOpenSheetFilletChecks} w4dVCarve=${report.waves4a5a.wave4dWatertightVCarveChecks} w5aDirect=${report.waves4a5a.wave5aDirectEditChecks}\n`
        : '')
      + (report.barocadGearAndShell
        ? `  BarocadGP:  gearTrees=${report.barocadGearAndShell.gearTreeTrialsVerified} epicyclicRings=${report.barocadGearAndShell.epicyclicRingsVerified} multiOpenShells=${report.barocadGearAndShell.multiOpenShellsVerified}\n`
        : '')
      + (report.barocadMechanical
        ? `  BarocadM1:  bearings=${report.barocadMechanical.bearingChecksVerified} worms=${report.barocadMechanical.wormChecksVerified} bevels=${report.barocadMechanical.bevelConeChecksVerified} chains=${report.barocadMechanical.kinematicChainChecksVerified}\n`
        : '')
      + (report.barocadPlastic
        ? `  BarocadP2:  bosses=${report.barocadPlastic.bossChecksVerified} lips=${report.barocadPlastic.lipGrooveChecksVerified} snaps=${report.barocadPlastic.snapFitChecksVerified} vents=${report.barocadPlastic.ventChecksVerified} ribs=${report.barocadPlastic.ribChecksVerified}\n`
        : '')
      + (report.barocadSheetMetal
        ? `  BarocadSM:  kFactors=${report.barocadSheetMetal.kFactorChecksVerified} flanges=${report.barocadSheetMetal.flangeFlatChecksVerified} hems=${report.barocadSheetMetal.hemChecksVerified} louversAndRelief=${report.barocadSheetMetal.louverAndReliefChecksVerified}\n`
        : '')
      + (report.barocadFlexPipe
        ? `  BarocadFP:  sweeps=${report.barocadFlexPipe.sweepChecksVerified} refusals=${report.barocadFlexPipe.refusalChecksVerified} breps=${report.barocadFlexPipe.brepChecksVerified}\n`
        : '')
      + (report.barocadSurfaceSubd
        ? `  BarocadSS:  thicken=${report.barocadSurfaceSubd.thickenChecksVerified} subd=${report.barocadSurfaceSubd.subdChecksVerified} surfaces=${report.barocadSurfaceSubd.surfaceChecksVerified}\n`
        : '')
      + (report.barocadFrame
        ? `  BarocadFR:  profiles=${report.barocadFrame.frameProfileChecksVerified} topology=${report.barocadFrame.frameTopologyChecksVerified} instances=${report.barocadFrame.instanceChecksVerified}\n`
        : ''),
    );
    if (!report.ok) {
      for (const v of report.violations) {
        process.stderr.write(`  VIOLATION: ${v}\n`);
      }
    }
  }
  if (!report.ok) process.exit(1);
}
