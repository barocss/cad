# `@barocss/barocad`

BaroCAD v2 declarative parametric CAD + PBR Render DSL parser, safe zero-`eval` expression evaluator, and `StudioDoc` B-Rep compiler.

Zero DOM, zero React, zero Node built-ins — runs identically in browsers, Web Workers, Cloudflare Workers, and Node.js on top of `@barocss/cad-model`.

## Installation

```bash
pnpm add @barocss/barocad
```

## Quick Start

```ts
import { compileBarocad, updateBarocadParam } from '@barocss/barocad';

const source = `
param len = 180 [120..260]
param width = 84 [60..120]
param wheelbase = 104 [80..150]
param wheel_r = 16 [10..24]
param wheel_w = 12 [8..18]

material paint base="#0b3d91" metalness=0.82 roughness=0.22
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20

render:
  look dark-rim
  exposure 1.12
  rim 0.85
  roughness 0.25
  camera iso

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
check wheel_r * 2 < len * 0.4
`;

const result = compileBarocad(source);
if (result.ok) {
  console.log(result.evaluatedBodyCount, result.params, result.render);
}

// Instant live parameter update round-trip
const updated = updateBarocadParam(source, 'wheel_r', 20);
const recompiled = compileBarocad(updated);
```

## BaroCAD v2 Grammar Summary

| Construct | Syntax |
| --- | --- |
| Parameter | `param <name> = <expr> [min..max]` |
| Material | `material <name> base="#hex" [metalness=0..1] [roughness=0..1] [opacity=0.05..1]` |
| Render | `render:` block with `look`, `exposure`, `rim`, `roughness`, `camera`, `background`, `fov`, `ground_shadow` |
| Part | `part <name> [color="#hex"] [material=<mat>] [at=[x,y,z]] [rot=[rx,ry,rz]]:` |
| Place | `place <partName> [as <alias>] [at=[x,y,z]] [rot=[rx,ry,rz]]` |
| Sketch | `sketch <id> on <xy\|xz\|yz> [at=[x,y,z]]:` with `rect`, `circle`, `slot`, or `polygon` |
| Features | `extrude`, `revolve`, `loft` (`smooth=true`), `mirror` (`across xy\|xz\|yz`), `shell` (`t=<e> open=...`), `hole` (`d=<e> depth\|through at=[x,y,z] cb_d/cb_depth`) |
| Patterns | `pattern <id> from <target> linear count=<n> step=[dx,dy,dz]` and `pattern <id> from <target> circular count=<n> [axis=x\|y\|z] [angle=360] [center=[cx,cy,cz]]` |
| Primitives | `box`, `cylinder`, `sphere`, `cone`, `torus` |
| Booleans & Edges | `union`, `subtract`, `intersect`, `fillet`, `chamfer`, `transform` (`at=[x,y,z]`, `rot=[rx,ry,rz]`) |
| Assertions | `check <exprA> <op> <exprB>` (`<`, `<=`, `>`, `>=`, `==`, `!=`) |

## Public Exports

- `compileBarocad(source, baseDocName?)` — parses, compiles to `StudioDoc`, evaluates B-Rep solids via `evaluateDoc`, and returns `BarocadCompileResult`.
- `decompileStudioDocToBarocad(doc)` — decompiles an existing `StudioDoc` JSON document back into clean, round-trip compilable `.barocad` DSL text.
- `evaluateBarocadExpr(raw, env)` — safe zero-`eval` recursive-descent arithmetic evaluator (`+ - * / ( )`, unary `+/-`, `sin`, `cos`, `tan`, `sqrt`, `abs`, `min`, `max`, `pi`).
- `extractBarocadBlock(markdown)` / `stripBarocadBlock(markdown)` — extracts or strips fenced `barocad` / `cad` / `partdown` code blocks.
- `updateBarocadParam(source, name, newValue)` — rewrites a single `param` declaration in place.
- `buildBarocadDownloadFilename(fileName)` — normalizes `.barocad` download filenames.
- `formatKernelEvalError(rawErr)` — formats kernel `FriendlyError` payloads concisely.
- `BAROCAD_SYSTEM_PROMPT` — canonical LLM system prompt for BaroCAD v2 generation.

## Verification

```bash
pnpm --filter @barocss/barocad build:library
pnpm --filter @barocss/barocad test
pnpm --filter @barocss/barocad lint
pnpm --filter @barocss/barocad type-check
```
