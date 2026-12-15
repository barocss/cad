# BaroCSS CAD — Code-CAD DSL Authoring & Diff Workflow Skill

Use this skill when reading, authoring, refactoring, or diffing parametric CAD models as concise, zero-eval **BaroCSS Code-CAD DSL** (`.codecad`) text through MCP (`doc_to_codecad`, `codecad_to_doc`, `codecad_diff`) or CLI (`export-codecad`, `import-codecad`).

## 1. When to Use Code-CAD DSL vs JSON Command Script

| Dimension | Code-CAD DSL (`.codecad`) | JSON Command Script (`replay_script` / `run-script`) |
|---|---|---|
| **Primary Use** | Authoring or refactoring an entire parametric part as concise, readable code; symbolic parameter expressions; human/git-friendly semantic & unified diffs. | Incremental command-by-command undoable replay through `CadCommandRegistry`; multi-part assemblies, mates, drawings, and CAE pipelines; atomic rollback per command. |
| **MCP Tools** | `doc_to_codecad`, `codecad_to_doc`, `codecad_diff` (`full` tier) | `export_script`, `replay_script`, `export_command_script`, `run_command_script` |
| **CLI Commands** | `barocss-cad export-codecad`, `barocss-cad import-codecad` | `barocss-cad export-script`, `barocss-cad replay-script`, `barocss-cad run-script` |
| **Execution Safety** | Zero-eval recursive-descent parser with exact `{ line, column }` syntax refusals (`CODECAD_SYNTAX_ERROR`). | Strict JSON schema validation with typo suggestions (`INVALID_PARAMS`) & atomic rollback. |
| **Scope** | Single-part parametric timeline (`param`, `const`, `export` + lossless `node({...})` fallback). | Full studio command surface (parts, assemblies, mates, drawings, batch exports, STEP/STL verification). |

**Rule of thumb**: Use **Code-CAD DSL** when you want to inspect the whole model in ~10–40 lines of text, refactor parameters/expressions/features in one edit, or produce a clean diff. Use **JSON Command Script** when orchestrating multi-step command sequences, assembly mates, or incremental mutations on an existing studio workflow.

## 2. Grammar & Built-In Builders (`.codecad`, Zero-Eval)

A `.codecad` file consists of three top-level statements (comments start with `//`):

1. **Parameters** (`param <name> = <number | expression>`):
   - Base numeric values: `param width = 80`
   - Derived symbolic expressions: `param half_w = width / 2`, `param pitch = width - 2 * margin`
2. **Feature Statements** (`const <var> = <builder>(...)`):
   - Sketches: `sketch.rectangle({ min, max, ... })`, `sketch.circle({ center, radius, ... })`, `sketch.polygon({ points, ... })`
   - Primaries: `extrude(sk, { height, ... })`, `revolve(sk, { axis, angle, ... })`
   - Secondary modifiers: `hole(body, { ... })`, `fillet(body, { radius, ... })`, `chamfer(body, { distance, ... })`, `shell(body, { thickness, openFaces, ... })`
   - Booleans: `boolean.union(a, b)`, `boolean.difference(parent, tool)`, `boolean.intersect(a, b)`
   - Transforms & datums: `translate(body, { offset })`, `rotate(body, { axis, angle })`, `mirror(body, { plane })`, `scale(body, { factor })`, `offsetPlane({ ... })`
   - Sheet metal: `sheet.base(sk, { thickness, bendRadius, kFactor })`, `sheet.flange(base, { edges, length, angle, bendRadius })`
   - Lossless fallback for any other `ModelNode` kind: `node({ kind: "...", ... })`
   - Body reference selectors: `body` (`side: 'solid'`), `body.positive`, `body.negative`, `body[0]`
3. **Exports** (`export <name> = <bodyRef>`):
   - Example: `export main = filleted`

## 3. Examples

### Example 1 — Parametric Plate with Symbolic Expressions & Through-Hole

```codecad
// BaroCSS Code-CAD v1 (units: mm)
param width = 80
param depth = 50
param thickness = 10
param hole_r = 5
param cx = width / 2
param cy = depth / 2

const base_sk = sketch.rectangle({ min: [0, 0], max: [width, depth] })
const plate = extrude(base_sk, { height: thickness })
const drilled = hole(plate, { center: [40, 25], radius: hole_r })
const finished = fillet(drilled, { edges: ["n1.side0|n1.top"], radius: 2 })

export main = finished
```

### Example 2 — Feature Builder Pipeline (Boolean Pocket + Chamfer)

```codecad
// BaroCSS Code-CAD v1 (units: mm)
param outer_w = 60
param outer_d = 40
param outer_h = 20
param wall = 5
param pocket_h = outer_h - wall

const outer_sk = sketch.rectangle({ min: [0, 0], max: [outer_w, outer_d] })
const block = extrude(outer_sk, { height: outer_h })
const pocket_sk = sketch.rectangle({ min: [wall, wall], max: [outer_w - wall, outer_d - wall] })
const pocket_tool = extrude(pocket_sk, { height: pocket_h })
const moved_tool = translate(pocket_tool, { offset: [0, 0, wall] })
const housing = boolean.difference(block, moved_tool)
const body = chamfer(housing, { edges: ["n1.side0|n1.side1"], distance: 1 })

export housing = body
```

### Example 3 — Sheet-Metal L-Bracket (`sheet.base` + `sheet.flange`)

```codecad
// BaroCSS Code-CAD v1 (units: mm)
param len = 100
param wid = 60
param thick = 2
param bend_r = 2
param flange_len = 30

const blank_sk = sketch.rectangle({ min: [0, 0], max: [len, wid] })
const base = sheet.base(blank_sk, { thickness: thick, bendRadius: bend_r, kFactor: 0.4 })
const bracket = sheet.flange(base, { edges: ["n1.side1|n1.top"], length: flange_len, angleDegrees: 90, bendRadius: bend_r })

export bracket = bracket
```

### Example 4 — Agent Read → Edit → Diff → Apply → Check Loop

1. **Read current model as Code-CAD DSL**:
   ```json
   { "name": "doc_to_codecad", "arguments": {} }
   ```
2. **Preview semantic + unified diff before mutating the session**:
   ```json
   {
     "name": "codecad_diff",
     "arguments": {
       "sourceB": "param width = 100\nparam depth = 50\n..."
     }
   }
   ```
3. **Dry-run or apply the edited DSL back to the live document (with optimistic concurrency)**:
   ```json
   {
     "name": "codecad_to_doc",
     "arguments": {
       "source": "param width = 100\n...",
       "expectedRevision": "<currentRevision>",
       "check": true
     }
   }
   ```
4. **Verify & persist**:
   - Confirm `check.ok === true` (or call `check` tool), inspect visually via `render_preview`, then call `doc_save`.

## 4. CLI Usage

```bash
# Export an existing .bcad model to .codecad source (preserves render/bodies/configurations in meta({...}) by default)
barocss-cad export-codecad ./bracket.bcad --out ./bracket.codecad

# Export timeline-only .codecad (explicit warnings list omitted document-level fields) or refuse if present
barocss-cad export-codecad ./bracket.bcad --document-fields omit --out ./bracket.codecad
barocss-cad export-codecad ./bracket.bcad --document-fields refuse

# Compile and validate a .codecad file into a Safe-Saved .bcad document
barocss-cad import-codecad ./bracket.codecad -o ./bracket.bcad --check

# Dry-run syntax + diff against a base .bcad model without writing (retains base metadata cleanly)
barocss-cad import-codecad ./bracket.codecad --base ./bracket.bcad --dry-run
```

## 5. Syntax Error Recovery (`CODECAD_SYNTAX_ERROR`)

If `codecad_to_doc`, `codecad_diff`, or `import-codecad` fails to parse DSL text, it returns a structured refusal:

```json
{
  "ok": false,
  "refusal": {
    "code": "CODECAD_SYNTAX_ERROR",
    "message": "Code-CAD syntax error at 4:18: Expected \")\", got \"eof\"",
    "details": { "line": 4, "column": 18 }
  }
}
```

Use `refusal.details.line` and `refusal.details.column` to fix the exact token and retry without losing the previous session document (invalid DSL never mutates the active session).
