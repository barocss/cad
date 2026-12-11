# Demo 3 — AI Code-to-STEP Agent Loop

Give an LLM coding agent a **zero-WASM, millisecond-latency deterministic CAD sandbox** in pure Node or Edge Workers:

1. Generate declarative JSX CAD (`@barocss/cad-react/dsl`: `<Part>`, `<Box>`, `<Fillet>`, `<Hole>`).
2. Evaluate exact B-Rep geometry and run `checkBrep({ strict: true })` + wall-thickness & mass-budget gates.
3. On failure, return structured critique so the agent self-repairs in the next turn.
4. On pass, emit **ISO 10303 STEP AP242** + deterministic **4-view 2D HLR SVG** (`@barocss/cad-projection`) for VLM visual review.

## Install

```sh
npm install @barocss/cad@0.1.0 @barocss/cad-projection@0.1.0 @barocss/cad-react@0.1.0 react
```

## Run

```sh
node cli.mjs --out ./agent-out
```
