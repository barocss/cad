# BaroCSS CAD Authoring Surfaces — Canonical Role Declaration

This document establishes the canonical role of every programmatic CAD authoring surface in the BaroCSS CAD ecosystem so library maintainers, external SDK consumers, and AI coding agents know **which surface to choose**, **why each exists**, and **how new CAD features are promoted across surfaces without drift**.

---

## 1. Quick Decision Guide

| Question | Canonical Surface | Package |
|---|---|---|
| "I want an AI agent or git repo to read, edit, diff, and round-trip a parametric part as concise, zero-eval text." | **BaroCSS Code-CAD (`.codecad`)** | `@barocss/cad-lang` |
| "I want to embed declarative parametric parts inside a React 19 application with full TypeScript/JSX host-language logic." | **BaroCSS JSX CAD DSL** | `@barocss/cad-react/dsl` |
| "I want an agent or automation script to execute undoable studio commands, multi-part assemblies, mates, drawings, or batch exports." | **JSON Command Script** | `@barocss/cad-cli` (`CadCommandRegistry`) |
| "I want direct imperative TypeScript/WASM access to exact analytic B-rep, NURBS, booleans, fillets, and meshes." | **Fluent / Kernel TypeScript SDK** | `@barocss/cad` |

---

## 2. Canonical Comparison Matrix

| Dimension | `@barocss/cad-lang` (`.codecad`) | `@barocss/cad-react/dsl` (JSX) | JSON Command Script | `@barocss/cad` TS SDK |
|---|---|---|---|---|
| **Canonical Role** | **Primary bidirectional text CAD language** (agent & git-friendly source-of-truth for `StudioDoc` timelines) | **React/JSX embedding wrapper** for React 19 UI/app developers | **Imperative studio command replay** (`run-script` / `replay_script`) | **Direct programmatic B-rep kernel API** |
| **Directionality** | **Bidirectional** (`StudioDoc ↔ .codecad`) + semantic/unified diff | **One-way** (JSX tree → `CadPartDocument`) | **Primary replay** (with best-effort `export-command-script`) | **One-way** (TS code → `Brep` / `Part`) |
| **Execution Model** | **Zero-eval** recursive-descent parser (safe on untrusted text, edge/browser/Node) | Host JavaScript/React execution (full loops, conditionals, components) | Strict JSON schema validation + atomic rollback | Host JavaScript/TypeScript execution |
| **Target Model** | `StudioDoc` (lossless for all `ModelNode` kinds via `node({...})` fallback) | `CadPartDocument` (component tree) | `StudioDoc` + studio workspace commands (assemblies, mates, drawings, STEP/STL) | `Brep` / `Part` / `Assembly` |
| **File Format** | `.codecad` (`// BaroCSS Code-CAD v1 (units: mm)`) | `.tsx` / `.jsx` | `.script.json` (`barocss-cad-command-script` v1) | `.ts` / `.mjs` |
| **Runtime Requirements** | Pure ESM, zero `node:*`, zero React | React 19 (`react`) | Node CLI/MCP or `@barocss/cad-model` | Pure ESM, zero `node:*` |
| **MCP / CLI Surface** | `doc_to_codecad`, `codecad_to_doc`, `codecad_diff`; `export-codecad`, `import-codecad` | N/A (embedded in React apps) | `run_command_script`, `export_command_script`, `list_registered_commands`; `run-script` | Direct library import |

---

## 3. Feature Addition Governance Rule

To prevent two-DSL drift as new CAD features land in BaroCSS CAD:

1. **Kernel & Document Schema First**: Implement the geometry in `@barocss/cad` (or domain package) and add the `ModelNode` variant in `@barocss/cad-model`.
2. **Automatic Zero-Drift Coverage in `@barocss/cad-lang`**: Because `@barocss/cad-lang` emits and parses every non-first-class `ModelNode` through its lossless `node({ kind: "...", ... })` fallback, **every new `StudioDoc` feature is immediately round-trippable in `.codecad` on day zero** without waiting for syntax work.
3. **First-Class Builder Promotion (`@barocss/cad-lang`)**: Promote high-frequency parametric features (patterns, loft, sweep, draft, rib, split, sketch loops, etc.) into declarative first-class builders in `packages/barocss-cad-lang` alongside table-driven idempotent round-trip tests and `SPEC.md` updates. Repetition in `.codecad` uses declarative pattern builders (`pattern.linear`, `pattern.circular`) rather than imperative unrolling loops to preserve stable feature IDs and lossless bidirectional round-trip idempotence (see [`packages/barocss-cad-lang/SPEC.md` Section 6](../packages/barocss-cad-lang/SPEC.md#6-architecture-decision-record-adr-declarative-pattern-builders-vs-imperative-loop-constructs-4067)).
4. **React Embedding Wrapper (`@barocss/cad-react/dsl`)**: Add JSX components in `@barocss/cad-react/dsl` only when React app embedding needs declarative JSX ergonomics — `@barocss/cad-react/dsl` is an app-embedding wrapper, **not** a competing source-of-truth language.
5. **Command Surface (`@barocss/cad-cli`)**: Expose studio-level workflows (assemblies, mates, drawings, exports, checks) through `CadCommandRegistry` and JSON Command Scripts.

---

## 4. Verified `barocss/cad-studio` Exposure Status

- **Current State (verified against `barocss/cad-studio`)**:
  - `barocss/cad-studio` currently exposes **0** Code-CAD (`.codecad` / `@barocss/cad-lang`) editor panels and **0** JSX DSL (`@barocss/cad-react/dsl`) live editor panels in the web application UI.
  - All Code-CAD authoring currently operates through `@barocss/cad-lang`, `@barocss/cad-cli` (`export-codecad` / `import-codecad`), and the structured MCP server (`doc_to_codecad`, `codecad_to_doc`, `codecad_diff`, `skill_reference(topic: "code-cad")`).
- **Planned Studio Integration**:
  - Future bidirectional Studio Split-IDE work is tracked in `barocss/cad-studio#45` (*"Bi-Directional Live TypeScript SDK Split-IDE"*, status: `OPEN`, label: `someday`).
  - When `barocss/cad-studio#45` resumes, it will adopt this canonical role declaration rather than inventing a third syntax.

---

## 5. Related References

- **Formal Language Specification (EBNF, Header Contract, Builders, Security)**: [`packages/barocss-cad-lang/SPEC.md`](../packages/barocss-cad-lang/SPEC.md)
- **Package Quickstart & API**: [`packages/barocss-cad-lang/README.md`](../packages/barocss-cad-lang/README.md)
- **Runnable `.codecad` Examples**: [`packages/barocss-cad-lang/examples/`](../packages/barocss-cad-lang/examples/)
- **Agent Workflow Skill**: [`packages/barocss-cad-cli/skills/barocss-cad/domains/code-cad.md`](../packages/barocss-cad-cli/skills/barocss-cad/domains/code-cad.md)
- **React JSX DSL Documentation**: [`packages/barocss-cad-react/README.md`](../packages/barocss-cad-react/README.md)
