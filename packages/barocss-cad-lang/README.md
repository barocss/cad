# `@barocss/cad-lang`

Official **BaroCSS Code-CAD** (`.codecad`) language package — a zero-eval, deterministic, bidirectional compiler, emitter, header validator, and semantic differ for `StudioDoc` parametric CAD timelines.

- **Pure ESM, zero `node:*` imports** — runs identically in browsers, Web Workers, edge runtimes, and Node.js 22+.
- **Lossless bidirectional round-trip** — `StudioDoc ↔ .codecad` with 27 first-class feature builders (including `sketch.loop`, `pattern.linear`, `pattern.circular`, `loft`, `sweep`, `draft`, `rib`, `split`) plus lossless `node({...})` fallback for all `StudioDoc` node kinds.
- **Strict v1 file format contract** — `.codecad` extension, canonical `// BaroCSS Code-CAD v1 (units: mm)` header, and structured `{ line, column }` refusals on unsupported versions (`v2`) or units (`in`).
- **Semantic + unified diffing** — `diffCodeCadDocs(docA, docB)` computes exact parameter/node deltas alongside a minimal LCS unified diff.

## Documentation

- **Formal Language Specification (EBNF, Header Contract, Builders, Security)**: [`SPEC.md`](./SPEC.md)
- **Canonical Authoring Surface Roles** (`.codecad` vs `@barocss/cad-react/dsl` JSX vs JSON Command Script vs `@barocss/cad` TS SDK): [`../../docs/dsl.md`](../../docs/dsl.md)
- **Runnable `.codecad` Examples**: [`./examples/`](./examples/)

## Quickstart

```ts
import {
  CODECAD_FILE_EXTENSION,
  codeCadToStudioDoc,
  diffCodeCadDocs,
  parseCodeCadHeader,
  studioDocToCodeCad,
} from '@barocss/cad-lang';

const source = `// BaroCSS Code-CAD v1 (units: mm)
param width = 80
param depth = 50
param thickness = 10
param bore_r = depth / 5

const sk = sketch.rectangle({ min: [0, 0], max: [width, depth] })
const plate = extrude(sk, { height: thickness })
const drilled = hole(plate, { center: [40, 25], radius: bore_r })
const part = fillet(drilled, { edges: ["n1.side0|n1.top"], radius: 2 })

export main = part
`;

// 1. Validate file header (strict v1 / mm gate)
const header = parseCodeCadHeader(source, { requireHeader: true });
// -> { version: 1, units: 'mm', hasHeader: true, headerLine: 1 }

// 2. Compile .codecad text into a live parametric StudioDoc (zero eval)
const doc = codeCadToStudioDoc(source);

// 3. Emit canonical, idempotent .codecad text
const canonical = studioDocToCodeCad(doc);

// 4. Semantic + unified diff against an edited revision
const edited = codeCadToStudioDoc(canonical.replace('param width = 80', 'param width = 100'));
const diff = diffCodeCadDocs(doc, edited);
console.log(CODECAD_FILE_EXTENSION, diff.changedParameters, diff.unifiedLines);
```

## Public API Summary

| Symbol | Purpose |
|---|---|
| `CODECAD_FILE_EXTENSION`, `CODECAD_FORMAT_VERSION`, `CODECAD_FORMAT_SPEC` | Canonical `.codecad` v1 format constants & descriptor |
| `formatCodeCadHeader(units?)` | Emit `// BaroCSS Code-CAD v1 (units: mm)` |
| `parseCodeCadHeader(source, { requireHeader? })` | Validate header version (`v1`) & units (`mm`) before parsing |
| `codeCadToStudioDoc(source, { requireHeader? })` | Zero-eval parser compiling `.codecad` → `StudioDoc` |
| `studioDocToCodeCad(doc, { includeHeader? })` | Deterministic emitter transpiling `StudioDoc` → `.codecad` |
| `diffCodeCadDocs(docA, docB)` | Semantic parameter/node diff + LCS unified text diff |
| `tokenizeCodeCad(source)` | Zero-eval lexer with 1-based `{ line, col }` tokens |
| `FIRST_CLASS_BUILDERS`, `FALLBACK_BOUNDARY_KINDS` | Canonical metadata table of all 27 v1 first-class builders & explicit fallback boundary |
| `CodeCadSyntaxError` | Structured error with `code`, `line`, `column`, and `details` |
