# BaroCSS Code-CAD Language Specification (`v1`)

Package: **`@barocss/cad-lang`**
File Extension: **`.codecad`**
Media Type: **`text/x-barocss-codecad`** (UTF-8, LF line endings)
Status: **Normative v1 Specification**

For the canonical role of `@barocss/cad-lang` relative to `@barocss/cad-react/dsl` (JSX), JSON Command Scripts, and the `@barocss/cad` TypeScript SDK, see [`../../docs/dsl.md`](../../docs/dsl.md).

---

## 1. File Format & Header Contract

### 1.1 File Extension & Encoding
- Official file extension: **`.codecad`** (`CODECAD_FILE_EXTENSION = '.codecad'`).
- Source files MUST be UTF-8 encoded. An optional leading UTF-8 BOM (`U+FEFF`) is stripped transparently before header parsing and lexing.
- Canonical emitted files end with a single trailing LF (`\n`).

### 1.2 Header Directive
Canonical header emitted on line 1 by `studioDocToCodeCad(doc)` (unless `includeHeader: false`):

```codecad
// BaroCSS Code-CAD v1 (units: mm)
```

Formal header syntax (matched on leading comment lines before the first statement):

```ebnf
HeaderLine     = "//" , ws* , "BaroCSS" , ws+ , "Code-CAD" , ws+ , "v" , Version , [ ws+ , UnitsClause ] , ws* ;
Version        = "1" ;
UnitsClause    = "(" , ws* , "units" , ws* , ":" , ws* , Unit , ws* , ")" ;
Unit           = "mm" ;
```

### 1.3 Strict Version & Unit Validation Rules
`parseCodeCadHeader(source, options?)` runs **before** statement lexing/parsing:

1. **Supported Versions**: Only `v1` (`SUPPORTED_CODECAD_VERSIONS = [1]`).
   - Any other version (`v0`, `v2`, `v1.1`, etc.) MUST be rejected immediately with `CodeCadSyntaxError` carrying `code = 'CODECAD_UNSUPPORTED_VERSION'`, exact `{ line, column }` pointing to the version token, and `details = { version, supportedVersions: [1] }`. Silent fallback parsing of future versions is forbidden.
2. **Supported Units**: Only `mm` (`SUPPORTED_CODECAD_UNITS = ['mm']`).
   - Any other unit (`in`, `cm`, `m`, `ft`, etc.) MUST be rejected immediately with `CodeCadSyntaxError` carrying `code = 'CODECAD_UNSUPPORTED_UNIT'`, exact `{ line, column }` pointing to the unit token, and `details = { unit, supportedUnits: ['mm'] }`.
   - Unit conversion (`in → mm`) is intentionally out of scope for v1; explicit refusal prevents silent dimensional corruption.
3. **Malformed or Duplicate Headers**:
   - A `// BaroCSS Code-CAD` directive missing a version token, containing trailing junk, or declared more than once MUST fail with `code = 'CODECAD_INVALID_HEADER'`.
4. **Headerless Files Policy**:
   - **Default (`requireHeader: false`)**: Files without a `// BaroCSS Code-CAD` header default to `{ version: 1, units: 'mm', hasHeader: false }` so short inline agent edits remain ergonomic.
   - **Strict (`requireHeader: true`)**: Missing header fails at `1:1` with `code = 'CODECAD_MISSING_HEADER'`.
5. **Header Round-Trip Idempotence**:
   - `studioDocToCodeCad(codeCadToStudioDoc(studioDocToCodeCad(doc))) === studioDocToCodeCad(doc)` holds identically with the `// BaroCSS Code-CAD v1 (units: mm)` header preserved.

---

## 2. Formal EBNF Grammar (`v1`)

```ebnf
Program        = { Statement } , EOF ;
Statement      = ParamStmt | ConstStmt | ExportStmt | MetaStmt ;

ParamStmt      = "param" , Ident , "=" , MathDimExpr , [ ";" ] ;
ConstStmt      = "const" , Ident , "=" , BuilderCall , [ ";" ] ;
ExportStmt     = "export" , ( Ident | StringLit ) , "=" , Expr , [ ";" ] ;
MetaStmt       = "meta" , "(" , JsonObjectLit , ")" , [ ";" ] ;

BuilderCall    = Ident , { "." , Ident } , "(" , [ ArgList ] , ")" ;
ArgList        = Expr , { "," , Expr } , [ "," ] ;

Expr           = ObjectLit
               | ArrayLit
               | StringLit
               | BoolLit
               | NullLit
               | BodyRefExpr
               | MathDimExpr ;

BodyRefExpr    = VarIdent , [ "." , ( "solid" | "positive" | "negative" )
                            | "[" , NumberLit , "]" ] ;

ObjectLit      = "{" , [ PropEntry , { "," , PropEntry } , [ "," ] ] , "}" ;
PropEntry      = ( Ident | StringLit ) , ":" , Expr ;

ArrayLit       = "[" , [ Expr , { "," , Expr } , [ "," ] ] , "]" ;

MathDimExpr    = MathToken , { MathToken } ;
MathToken      = NumberLit | Ident | "(" | ")" | "+" | "-" | "*" | "/" | "^" | "." | "," ;

BoolLit        = "true" | "false" ;
NullLit        = "null" ;
Ident          = ( Letter | "_" ) , { Letter | Digit | "_" } ;
NumberLit      = ( Digit+ , [ "." , Digit* ] | "." , Digit+ ) , [ ( "e" | "E" ) , [ "+" | "-" ] , Digit+ ] ;
StringLit      = '"' , { EscapeSeq | CharNotDoubleQuote } , '"'
               | "'" , { EscapeSeq | CharNotSingleQuote } , "'" ;
EscapeSeq      = "\\" , ( "n" | "t" | "r" | '"' | "'" | "\\" | AnyChar ) ;

LineComment    = "//" , { AnyCharExceptLF } ;
BlockComment   = "/*" , { AnyChar } , "*/" ;
```

### 2.1 Semantics of the Four Statements
1. **`param <name> = <number | expression>`**:
   - Numeric literals (`param width = 80`, `param offset = -5`) register directly in `doc.parameters[name]`.
   - Symbolic expressions (`param bore_r = flange_d / 6`) register in `doc.parameterExpressions[name]` and are evaluated deterministically via `syncParameterDrivenExpressions(doc)` at compile time.
   - Canonical emitter emits base numeric parameters first, followed by expression-driven parameters.
2. **`const <var> = <builder>(...)`**:
   - Appends a `ModelNode` at `nodes.length` and binds `<var>` to that node index.
   - Defaults `id` to `"n<index>"` and `name` to `<var>` when omitted from the options object.
3. **`export <key> = <bodyRef>`**:
   - Registers `doc.outputs[key] = { node, side }` where `side` defaults to `'solid'` (or `'positive'`, `'negative'`, or numeric index `k` for multi-body outputs).
4. **`meta({ ... })`** (Document-Level Metadata Preservation, `#4119`):
   - Encodes non-timeline `StudioDoc` fields (`render`, `bodies`, `configurations`, `designTable`, `mates`, `instances`, `drawing`, `requirements`, `manufacturingSetups`, etc.) as a strict sorted-key JSON object literal (zero `Dim`/identifier rewriting, zero `eval`).
   - Emitted automatically when non-core document fields are present under the default `documentFields: 'preserve'` mode; omitted when `documentFields: 'omit'` (with explicit diagnostics on CLI/MCP surfaces); rejected with `CODECAD_UNSUPPORTED_DOC_FIELDS` when `documentFields: 'refuse'`.
   - Core fields (`format`, `schema`, `units`, `nextId`, `parameters`, `parameterExpressions`, `nodes`, `outputs`) and prototype keys (`__proto__`, `constructor`, `prototype`) are forbidden inside `meta({...})`.

---

## 3. First-Class Builders (`v1` — 27 Builders)

The table below is synchronized 1:1 with `FIRST_CLASS_BUILDERS` exported from `@barocss/cad-lang`:

| Category | Builder Callee | `StudioDoc` `ModelNode.kind` | Canonical Signature |
|---|---|---|---|
| Sketch | `sketch.rectangle` | `sketch` (`profile: 'rectangle'`) | `sketch.rectangle({ min, max, plane?, ... })` |
| Sketch | `sketch.circle` | `sketch` (`profile: 'circle'`) | `sketch.circle({ center, radius, plane?, ... })` |
| Sketch | `sketch.polygon` | `sketch` (`profile: 'polygon'`) | `sketch.polygon({ points, plane?, ... })` |
| Sketch | `sketch.loop` | `sketch` (`profile: 'loop'`) | `sketch.loop({ segments, plane?, closed?, ... })` |
| Primary | `extrude` | `extrude` | `extrude(sketchRef, { height, ... })` |
| Primary | `revolve` | `revolve` | `revolve(sketchRef, { axis, angle?, ... })` |
| Primary | `loft` | `loft` | `loft({ sections, smooth?, from?, guide?, guides? })` |
| Primary | `sweep` | `sweep` | `sweep(sketchRef, { path })` |
| Modifier | `hole` | `hole` | `hole(bodyRef, { center, radius, ... })` |
| Modifier | `fillet` | `fillet` | `fillet(bodyRef, { edges, radius, ... })` |
| Modifier | `chamfer` | `chamfer` | `chamfer(bodyRef, { edges, distance, ... })` |
| Modifier | `shell` | `shell` | `shell(bodyRef, { thickness, open, ... })` |
| Modifier | `draft` | `draft` | `draft(bodyRef, { faces, angle, pull?, neutral?, hingeEdge? })` |
| Modifier | `rib` | `rib` | `rib(bodyRef, { min, max })` |
| Modifier | `split` | `split` | `split(bodyRef, { at, axis, normal?, outputSide? })` |
| Pattern | `pattern.linear` | `linear-pattern` | `pattern.linear(bodyRef, { axis, spacing, count })` |
| Pattern | `pattern.circular` | `circular-pattern` | `pattern.circular(bodyRef, { axis, angle, count, pivot?, span? })` |
| Boolean | `boolean.union` | `union` | `boolean.union(leftRef, rightRef, opts?)` |
| Boolean | `boolean.intersect` | `intersect` | `boolean.intersect(leftRef, rightRef, opts?)` |
| Boolean | `boolean.difference` | `difference` | `boolean.difference(parentRef, toolRef, opts?)` |
| Transform | `translate` | `translate` | `translate(bodyRef, { offset })` |
| Transform | `rotate` | `rotate` | `rotate(bodyRef, { axis, angle, pivot? })` |
| Transform | `mirror` | `mirror` | `mirror(bodyRef, { plane, keep? })` |
| Transform | `scale` | `scale` | `scale(bodyRef, { factor, pivot? })` |
| Datum | `offsetPlane` | `offset-plane` | `offsetPlane({ base, offset, ... })` |
| Sheet Metal | `sheet.base` | `sheet-base` | `sheet.base(sketchRef, { thickness, bendRadius, kFactor? })` |
| Sheet Metal | `sheet.flange` | `sheet-flange` | `sheet.flange(bodyRef, { edges, length, angleDegrees?, bendRadius? })` |

### 3.1 Lossless Generic Fallback (`node({...})`)
Any `ModelNode` whose `kind` is not in the 27 first-class builders above is emitted and parsed losslessly via:

```codecad
const hem = node({ id: "n2", name: "hem", kind: "sheet-hem", parent: { node: 1, side: "solid" }, edges: ["n1.side0|n1.top"], hemType: "closed", length: 8 })
```

`node({...})` MUST contain a string `"kind"` property; omitting it throws `CodeCadSyntaxError` at the builder call location.

### 3.2 Explicit Fallback Boundary (`FALLBACK_BOUNDARY_KINDS`)
The following specialized `ModelNode` categories intentionally remain on the lossless `node({...})` fallback in v1 (exported programmatically as `FALLBACK_BOUNDARY_KINDS`):

| Domain | Kinds Emitted via `node({...})` |
|---|---|
| Specialized Patterns | `linear-span-pattern`, `linear-feature-pattern`, `fill-feature-pattern`, `curve-feature-pattern` |
| Advanced Sweeps & Carving | `sweep-curve`, `carve-views` |
| Specialized Face / Surface Modifiers | `face-fillet`, `full-round`, `face-dome`, `face-thread`, `face-knurl`, `crush-rib`, `rectangular-relief`, `thread` |
| Specialized Sheet Metal | `sheet-hem`, `sheet-jog`, `sheet-bend`, `sheet-contour`, `sheet-corner-relief`, `sheet-path-flange` |
| Imported / Mesh / External Assets | `import`, `base-feature`, `mesh`, `point-cloud`, plus sketch profiles `curve`, `band`, `text` |

---

## 4. Structured Error Contract

All lexing, header, and parsing failures throw `CodeCadSyntaxError`:

```ts
class CodeCadSyntaxError extends Error {
  readonly code:
    | 'CODECAD_SYNTAX_ERROR'
    | 'CODECAD_UNSUPPORTED_VERSION'
    | 'CODECAD_UNSUPPORTED_UNIT'
    | 'CODECAD_INVALID_HEADER'
    | 'CODECAD_MISSING_HEADER';
  readonly line: number;    // 1-based line number
  readonly column: number;  // 1-based UTF-16 column number
  readonly details?: Readonly<Record<string, unknown>>;
}
```

---

## 5. Security & Determinism Invariants

1. **Zero `eval` / Zero `new Function`**: Compilation uses a pure recursive-descent lexer and parser; arbitrary JavaScript expressions or side effects cannot execute.
2. **Prototype-Pollution Protection**: `FORBIDDEN_DSL_KEYS` (`__proto__`, `constructor`, `prototype`) are unconditionally rejected in `param`, `export`, and object literal keys with `CodeCadSyntaxError`.
3. **Bounded Recursion (`MAX_PARSE_DEPTH = 64`)**: Deeply nested arrays, objects, builder calls, and parenthesized math expressions fail deterministically before exhausting the JS call stack.
4. **Balanced Parentheses**: Both unmatched `(` and premature/unmatched `)` (including `1 ) ( 2`) fail immediately with exact `{ line, column }`.
5. **Edge / Browser / Node Compatibility**: `@barocss/cad-lang` imports zero `node:*` built-ins and runs identically in browsers, Web Workers, Cloudflare Workers / edge runtimes, and Node.js 22+.

---

## 6. Architecture Decision Record (ADR): Declarative Pattern Builders vs Imperative Loop Constructs (`#4067`)

### Decision
BaroCSS Code-CAD v1 expands repetition and advanced modeling via **declarative first-class builders** (`pattern.linear`, `pattern.circular`, `loft`, `sweep`, `draft`, `rib`, `split`, `sketch.loop`) and **explicitly rejects imperative `for` / `repeat` unrolling syntax** in v1.

### Rejected Alternative: Imperative `for` / `repeat` Statement Unrolling
Introducing a syntactic `repeat (i in 0..N) { ... }` or `for` construct that unrolls into `N` separate `ModelNode` entries at parse time was evaluated and rejected for four concrete engineering reasons:

1. **Destroys Bidirectional Round-Trip Idempotence**: `StudioDoc` stores a flat feature timeline (`nodes[]`), not syntactic loop ASTs. Re-emitting an unrolled loop from `StudioDoc` cannot deterministically re-fold nodes back into the authored `for` statement, breaking `emit(parse(emit(doc))) === emit(doc)` and producing noisy full-body diffs.
2. **Destroys Stable Feature IDs (`n<nextId>`) & Topological Edge Naming**: Changing a loop bound `N → N + 1` shifts every downstream node's index (`n3`, `n4`, ...), invalidating persistent edge/face references (`"n1.side0|n1.top"`). A declarative `pattern.linear` / `pattern.circular` node keeps a single stable feature ID across `count: 4 → 6`.
3. **Violates Zero-Eval Simplicity & Bounded Determinism**: Expression-driven loop bounds require a general evaluator, variable scoping, and execution fuel limits. Declarative pattern builders stay 100% zero-eval, O(1) to parse, and produce a clean 1-line diff (`count: 4` → `count: 6`).
4. **Clear Ecosystem Escape Hatch**: Workflows that genuinely require arbitrary Turing-complete loops, conditionals, or custom functions already have first-class host-language surfaces in `@barocss/cad-react/dsl` (JSX/TSX) and `@barocss/cad` (TypeScript SDK) — see [`../../docs/dsl.md`](../../docs/dsl.md).
