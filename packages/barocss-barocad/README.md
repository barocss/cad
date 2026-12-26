# `@barocss/barocad`

BaroCAD v6 declarative parametric CAD + Assembly + Simulation + PBR Render DSL parser, safe zero-`eval` expression evaluator, `StudioDoc` B-Rep compiler, decompiler, and headless benchmark verifier.

Zero DOM, zero React, zero Node built-ins — runs identically in browsers, Web Workers, Cloudflare Workers, and Node.js on top of `@barocss/cad-model`.

## Installation

```bash
pnpm add @barocss/barocad
```

## Quick Start

```ts
import { compileBarocad, updateBarocadParam, verifyBarocadScript } from '@barocss/barocad';

const source = `
param len = 180 [120..260]
param width = 84 [60..120]
param wheelbase = 104 [80..150]
param wheel_r = 16 [10..24]
param wheel_w = 12 [8..18]

material paint base="#0b3d91" metalness=0.82 roughness=0.22 clearcoat=0.9
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20

render:
  look dark-rim
  exposure 1.12
  rim 0.85
  roughness 0.25
  camera iso
  output 2k format=png

part chassis material=paint:
  sketch side on xz:
    polygon [[-90,10], [-82,28], [-30,34], [15,48], [62,36], [90,18], [90,10]]
  extrude hull from side depth=width symmetric=true
  box rear_wing size=[14, width*0.92, 4] at=[-78, 0, 44] material=rubber

part wheel:
  cylinder tire r=wheel_r h=wheel_w axis=y material=rubber
  cylinder rim r=wheel_r*0.62 h=wheel_w+1 axis=y material=alloy

place wheel as wheel_fl at=[wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_fr at=[wheelbase/2, -width/2+4, wheel_r]
place wheel as wheel_rl at=[-wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_rr at=[-wheelbase/2, -width/2+4, wheel_r]
mate axle_fl revolute chassis wheel_fl axis=y limits=[-180, 180]
check wheel_r * 2 < len * 0.4
`;

const result = compileBarocad(source);
if (result.ok) {
  console.log(result.evaluatedBodyCount, result.params, result.mates, result.render);
}

// Headless verification & benchmark report (compile + B-Rep eval + round-trip parity)
const report = verifyBarocadScript(source, { checkRoundTrip: true, strictBrep: true });
console.log(report.ok, report.compileMs, report.evalMs, report.roundTripVolRelErr);

// Instant live parameter update round-trip
const updated = updateBarocadParam(source, 'wheel_r', 20);
const recompiled = compileBarocad(updated);
```

## BaroCAD v6 Grammar Summary

| Construct | Syntax |
| --- | --- |
| Parameter | `param <name> = <expr> [min..max]` |
| Material | `material <name> base="#hex" [metalness=0..1] [roughness=0..1] [opacity=0.05..1] [clearcoat=0..1] [emissive="#hex"]` |
| Render | `render:` block with `look`, `exposure`, `rim`, `roughness`, `camera [pos=...] [target=...]`, `background`, `fov`, `ground_shadow`, `section <x\|y\|z> offset=<mm>`, `turntable <true\|false> [seconds=1..60]`, `output <1k\|2k\|4k> [format=png\|webp\|mp4]` |
| Part / Subassembly / Place | `part <name> [color="#hex"] [material=<mat>] [at=...] [rot=...]:`, `subassembly <name>:` (nested `place` + `mate` with affine composition & cycle guard), and `place <partOrSubasm> [as <alias>] [at=...] [rot=...] [material=<mat>]` |
| Assembly Mate | `mate <id> <fastened\|revolute\|slider\|cylindrical> <partA> <partB> [axis=x\|y\|z] [at=[x,y,z]] [limits=[min,max]]` |
| Simulation Study | `study <name>:` with `material <steel\|aluminum\|pla\|abs\|titanium\|carbon>`, `fix <face>`, `load <forceN> on <face> [dir=[dx,dy,dz]]` |
| Sketch | `sketch <id> on <xy\|xz\|yz> [at=[x,y,z]] [rot=[rx,ry,rz]] [tilt=<deg>]:` with `rect`, `circle`, `slot`, `ellipse` (`rx`, `ry`), `polygon`, or `path` (`[[x1,y1[,z1]], ...] [smooth=true \| corner_r=<mm>]`) |
| Features | `extrude`, `revolve`, `sweep` (`profile=... path=... [smooth=true]`, exact C1 rational straight + circular-elbow pipe sweep via `corner_r=<mm>`), `loft` (`smooth=true`), `draft` (`angle=-45..45 [axis=x\|y\|z]`), `mirror`, `shell` (fast watertight inner-loft hollowing on analytic lofts), `hole`, `thread` (`d=... pitch=... length=... [internal=true\|false] [axis=x\|y\|z]`), `emboss` / `engrave` (`text="..." depth=... [size=...] [face=...] [at=[u,v]]`) |
| Patterns | `pattern <id> from <target> linear count=<n> step=[dx,dy,dz] [separate=true]` and `circular count=<n> [axis=x\|y\|z] [angle=360] [center=...]` |
| Primitives | `box`, `cylinder`, `sphere`, `cone`, `torus`, `helix` (`r=... pitch=... turns=... wire=... [left=true\|false]`) |
| Booleans & Edges | `union`, `subtract` (with `0.025 mm` grazing/tangent micro-shift recovery & warning), `intersect`, `fillet` (`edges=all\|top\|bottom\|vertical\|outer`), `chamfer` (`edges=all\|top\|bottom\|vertical\|outer`), `transform` (`at=[x,y,z]`, `rot=[rx,ry,rz]`) |
| Assertions | `check <exprA> <op> <exprB>` (`<`, `<=`, `>`, `>=`, `==`, `!=`) |

### BaroCAD v6 Examples

```barocad
# Exact straight + circular-elbow 3D pipe sweep (G1/C1 rational NURBS B-Rep, 0 Boolean unions)
sketch pipe_sec on yz:
  circle r=2.5
sketch pipe_route on xy:
  path [[0, 0, 0], [40, 0, 0], [40, 30, 0], [40, 30, 25]] corner_r=8
sweep u_pipe profile=pipe_sec path=pipe_route

# Helical coil spring & external/internal metric threads
helix spring r=10 pitch=6 turns=3 wire=1.5
cylinder bolt r=5 h=12 at=[35, 0, 0]
thread bolt d=10 pitch=2 length=8 at=[35, 0, 0]

# Vector text emboss & engrave (zero font/DOM dependencies)
box badge size=[44, 18, 6] at=[0, 35, 0]
emboss badge text="V6" depth=1.2 size=6 face=top
engrave badge text="01" depth=0.8 size=4 face=front

# Hierarchical subassembly with mate propagation
part rim:
  cylinder hub r=10 h=8 axis=y
part tire:
  torus tread R=16 r=4 axis=y
subassembly wheel_unit:
  place rim at=[0, 0, 0]
  place tire at=[0, 0, 0]
  mate axle revolute rim tire axis=y limits=[-180, 180]
place wheel_unit as front_left at=[80, 50, 20] rot=[0, 0, 0]
place wheel_unit as front_right at=[80, -50, 20] rot=[0, 0, 180]
```

## Public Exports

- `compileBarocad(source, baseDocName?)` — parses, compiles to `StudioDoc`, evaluates B-Rep solids via `evaluateDoc`, and returns `BarocadCompileResult`.
- `decompileStudioDocToBarocad(doc)` — decompiles an existing `StudioDoc` JSON document back into clean, round-trip compilable `.barocad` DSL text.
- `verifyBarocadScript(source, opts?)` — headless compiler + B-Rep + round-trip parity verifier & benchmark helper returning `BarocadVerificationReport`.
- `evaluateBarocadExpr(raw, env)` — safe zero-`eval` recursive-descent arithmetic evaluator (`+ - * / ( )`, unary `+/-`, `sin`, `cos`, `tan`, `sqrt`, `abs`, `min`, `max`, `pi`).
- `extractBarocadBlock(markdown)` / `stripBarocadBlock(markdown)` — extracts or strips fenced `barocad` / `cad` / `partdown` code blocks.
- `updateBarocadParam(source, name, newValue)` — rewrites a single `param` declaration in place.
- `buildBarocadDownloadFilename(fileName)` — normalizes `.barocad` download filenames.
- `formatKernelEvalError(rawErr)` — formats kernel `FriendlyError` payloads concisely.
- `BAROCAD_SYSTEM_PROMPT` — compact (`<= 120` lines) canonical LLM system prompt for BaroCAD v6 generation.

## Verification

```bash
pnpm --filter @barocss/barocad build:library
pnpm --filter @barocss/barocad test
pnpm --filter @barocss/barocad lint
pnpm --filter @barocss/barocad type-check
```
