# `@barocss/barocad`

BaroCAD v10 declarative parametric CAD + Assembly + Simulation + PBR Render DSL parser, safe zero-`eval` expression evaluator, `StudioDoc` B-Rep compiler, decompiler, and headless benchmark verifier.

Zero DOM, zero React, zero Node built-ins — runs identically in browsers, Web Workers, Cloudflare Workers, and Node.js on top of `@barocss/cad-model`.

## Installation

```bash
pnpm add @barocss/barocad
```

## Quick Start

```ts
import { compileBarocad, updateBarocadParam, verifyBarocadScript } from '@barocss/barocad';

const source = `
param dome_r = 40 [25..80]
param rib_count = 12 [6..24]
let arch_r = dome_r + 1.2

material glass base="#bfdbfe" metalness=0.08 roughness=0.08 opacity=0.35 clearcoat=0.45
material iron base="#334155" metalness=0.88 roughness=0.32

render:
  look studio-white
  exposure 1.15
  camera iso
  output 2k format=png

part central_dome:
  dome cupola r=dome_r wall=2.2 material=glass

part meridian_rib:
  pipe rib path=[[arch_r, 0, 0], [arch_r * cos(rad(45)), 0, arch_r * sin(rad(45))], [4, 0, arch_r]] r=1.1 wall=0.35 smooth=true material=iron

repeat rib_count circular axis=z:
  place meridian_rib as rib

check arch_r > dome_r
`;

const result = compileBarocad(source);
if (result.ok) {
  console.log(result.evaluatedBodyCount, result.params, result.parts, result.render);
}

// Headless verification & benchmark report (compile + B-Rep eval + round-trip parity)
const report = verifyBarocadScript(source, { checkRoundTrip: true, strictBrep: true });
console.log(report.ok, report.compileMs, report.evalMs, report.roundTripVolRelErr);

// Instant live parameter update round-trip
const updated = updateBarocadParam(source, 'dome_r', 48);
const recompiled = compileBarocad(updated);
```

## BaroCAD v10 Grammar Summary

| Construct | Syntax |
| --- | --- |
| Parameter & Derived Constant | `param <name> = <expr> [min..max]` (emitted in `compiled.params` for UI sliders) and `let <name> = <expr>` (derived constant available to downstream expressions, omitted from `compiled.params`) |
| Safe Math Functions | `PI`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan2`, `sqrt`, `abs`, `min`, `max`, `floor`, `ceil`, `round`, `rad(deg)`, `deg(rad)` (`sin`/`cos`/`tan` accept typed `angle` in degrees or radian `scalar`; `asin`/`acos`/`atan2`/`rad` return radian `scalar`; `deg` returns typed `angle` in degrees — use `deg(x) / 1deg` when a raw scalar is needed) |
| Material | `material <name> base="#hex" [metalness=0..1] [roughness=0..1] [opacity=0.05..1] [clearcoat=0..1] [emissive="#hex"] [finish=none\|carbon_weave\|brushed_metal\|cast_grain\|knurled] [finish_scale=<num>] [finish_strength=0..1]` |
| Render | `render:` block with `look`, `exposure`, `rim`, `roughness`, `camera [pos=...] [target=...]`, `background`, `fov`, `ground_shadow`, `section <x\|y\|z> offset=<mm>`, `turntable <true\|false> [seconds=1..60]`, `output <1k\|2k\|4k> [format=png\|webp\|mp4]` |
| Part / Subassembly / Place | `part <name> [color="#hex"] [material=<mat>] [at=...] [rot=...]:`, `subassembly <name>:` (nested `place`, `repeat`, + `mate` with affine composition & cycle guard), and `place <partOrSubasm> [as <alias>] [at=...] [rot=...] [material=<mat>]` |
| Repeat Placement Loops | `repeat <count> circular [axis=z\|x\|y] [span=360] [start=0] [center=[cx,cy,cz]]:` and `repeat <count> linear step=[dx,dy,dz]:` with indented `place <tpl> [as <base>] ...` (`1 <= count <= 128`, unrolling `<base>_1 .. <base>_<count>`) |
| Assembly Mate | `mate <id> <fastened\|revolute\|slider\|cylindrical> <partA> <partB> [axis=x\|y\|z] [at=[x,y,z]] [limits=[min,max]]` |
| Simulation Study | `study <name>:` with `material <steel\|aluminum\|pla\|abs\|titanium\|carbon>`, `fix <face>`, `load <forceN> on <face> [dir=[dx,dy,dz]]` |
| Sketch | `sketch <id> on <xy\|xz\|yz> [at=[x,y,z]] [rot=[rx,ry,rz]] [tilt=<deg>]:` with `rect`, `circle`, `slot`, `ellipse` (`rx`, `ry`), `polygon [[x1,y1], ...] [corner_r=<mm>]` (exact analytic circular corner fillets), or `path` (`[[x1,y1[,z1]], ...] [smooth=true \| corner_r=<mm>]`) |
| Features | `extrude`, `revolve`, `sweep` (`profile=... path=... [smooth=true]`, exact C1 rational straight + circular-elbow pipe sweep via `corner_r=<mm>`), `loft` (`smooth=true`), `draft` (`angle=-45..45 [axis=x\|y\|z]`), `mirror`, `shell` (fast watertight inner-loft hollowing on analytic lofts), `hole`, `thread` (`d=... pitch=... length=... [internal=true\|false] [axis=x\|y\|z]`), `emboss` / `engrave` (`text="..." depth=... [size=...] [face=...] [at=[u,v]]`) |
| Patterns | `pattern <id> from <target> linear count=<n> step=[dx,dy,dz] [separate=true]` and `circular count=<n> [axis=x\|y\|z] [angle=360] [center=...]` |
| Primitives | `box`, `cylinder`, `sphere`, `cone`, `torus`, `gear` (`teeth=6..200 module=... h=... [bore=...] [pressure_angle=5..35]`), `pipe` (`path=[[x,y,z],...] r=... [wall=...] [corner_r=...\|smooth=true]`), `dome` (`r=... [wall=...] [angle=0..360]`), `helix` (`r=... pitch=... turns=... wire=... [left=true\|false]`) |
| Booleans & Edges | `union`, `subtract` (with `0.025 mm` grazing/tangent micro-shift recovery & warning), `intersect`, `fillet` (`edges=all\|top\|bottom\|vertical\|outer`), `chamfer` (`edges=all\|top\|bottom\|vertical\|outer`), `transform` (`at=[x,y,z]`, `rot=[rx,ry,rz]`) |
| Assertions | `check <exprA> <op> <exprB>` (`<`, `<=`, `>`, `>=`, `==`, `!=`) |

### Wave 6D/6E & Wave 7A–7D Quick Reference

| Wave | Count | Statements |
| --- | --- | --- |
| Wave 6D/6E (Frames, Placement & Class-A) | 11 | `frame_base_plate`, `frame_corner_bracket`, `weld_bead`, `place ... mirror= pattern=`, `sew`, `offset_surface ... as <id>`, `trim_surface`, `blend_surface`, `network_surface u_curves/v_curves`, `split_face face=all curve=... dir=`, `paint_face` |
| Wave 7A (Class-A Surfacing & Direct Shaping) | 14 | `ruled_surface`, `extend_surface`, `replace_face`, `untrim_surface`, `unstitch_surface`, `reverse_surface`, `boundary_fill`, `face_dome`, `face_fillet`, `full_round`, `transform_face`, `thin_extrude`, `rail_revolve`, `cylindrical_wrap` |
| Wave 7B (Mechanical, Robotics & Powertrain) | 14 | `internal_gear`, `ratchet_wheel`, `geneva_wheel`, `pillow_block`, `shaft_collar`, `retaining_ring`, `oring`, `pin`, `eye_bolt`, `wing_nut`, `t_slot_nut`, `handwheel`, `lobed_knob`, `pipe_flange` (+ `shaft grooves=/holes=`) |
| Wave 7C (Enclosure, Joinery, Sheet & Frame Ext) | 26 | `cable_grommet`, `connector_body`, `connector_opening`, `panel_cutout`, `keyhole_slot`, `captive_nut_slot`, `tslot`, `dogbone`, `finger_joint`, `tab_and_slot`, `living_hinge`, `crush_rib`, `sheet_jog`, `sheet_dimple`, `sheet_bead`, `sheet_gusset`, `sheet_extruded_hole`, `sheet_knockout`, `sheet_lance_tab`, `sheet_bridge_lance`, `sheet_perforate`, `sheet_lofted_flange`, `sheet_path_flange`, `frame_clamp`, `frame_lug`, `frame_splice` |
| Wave 7D (Patterns, Planes & Surface Detail) | 13 | `curve_body_pattern`, `linear_feature_pattern`, `circular_feature_pattern`, `fill_feature_pattern`, `curve_feature_pattern`, `offset_plane`, `plane_along_path`, `plane_at_angle`, `three_point_plane`, `tangent_plane` (`sketch ... on <planeId>:`), `face_knurl`, `face_thread`, `surface_emboss` |

All 67 Wave 7A–7D statements plus the Wave 6D/6E surfacing and frame statements are documented in `BAROCAD_SYSTEM_PROMPT` (`<= 31,000` chars, `<= 240` chars/line).

### BaroCAD v8 Examples

```barocad
# Analytic rounded-corner 2D polygon bracket + involute spur gear
sketch plate_sk on xy:
  polygon [[-30, -20], [30, -20], [30, 20], [-30, 20]] corner_r=5
extrude plate from plate_sk depth=6 symmetric=true
gear pinion teeth=18 module=2 h=8 bore=10 at=[0, 0, 7]

# 1-line hollow 3D structural pipe with exact rational circular elbows + thin-walled dome
pipe frame_arch path=[[0, 0, 0], [0, 0, 40], [50, 0, 40], [50, 0, 0]] r=4 wall=1 corner_r=12
dome skylight r=25 wall=1.8 at=[25, 0, 40]
```

## Public Exports

- `compileBarocad(source, baseDocName?)` — parses, compiles to `StudioDoc`, evaluates B-Rep solids via `evaluateDoc`, and returns `BarocadCompileResult`.
- `decompileStudioDocToBarocad(doc)` — decompiles an existing `StudioDoc` JSON document back into clean, round-trip compilable `.barocad` DSL text.
- `verifyBarocadScript(source, opts?)` — headless compiler + B-Rep + round-trip parity verifier & benchmark helper returning `BarocadVerificationReport`.
- `evaluateBarocadExpr(raw, env)` — safe zero-`eval` recursive-descent arithmetic evaluator (`+ - * / ( )`, unary `+/-`, `PI`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan2`, `sqrt`, `abs`, `min`, `max`, `floor`, `ceil`, `round`, `rad`, `deg`).
- `extractBarocadBlock(markdown)` / `stripBarocadBlock(markdown)` — extracts or strips fenced `barocad` / `cad` / `partdown` code blocks.
- `updateBarocadParam(source, name, newValue)` — rewrites a single `param` declaration in place.
- `buildBarocadDownloadFilename(fileName)` — normalizes `.barocad` download filenames.
- `formatKernelEvalError(rawErr)` — formats kernel `FriendlyError` payloads concisely.
- `BAROCAD_SYSTEM_PROMPT` — readable (`<= 31,000` chars, `<= 240` chars/line) canonical LLM system prompt for BaroCAD v10 generation.

## Verification

```bash
pnpm --filter @barocss/barocad build:library
pnpm --filter @barocss/barocad test
pnpm --filter @barocss/barocad lint
pnpm --filter @barocss/barocad type-check
```
