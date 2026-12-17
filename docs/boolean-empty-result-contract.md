# Kernel Boolean Empty-Result Contract

At the `@barocss/cad` Part evaluation facade (`evaluateCadPart`), Boolean operations follow set-theoretic semantics:

- **Disjoint `intersect`** returns `outputs: []` (the empty set, not an error).
- **Complete removal via `difference`** (identical solids or an enveloping tool) returns `outputs: []`.
- **Disjoint `difference`** returns the unchanged target solid (`outputs.length === 1`, volume preserved).

This contract is covered by:

- `packages/barocss-cad/test/part-model.test.mjs` (lines 68–72)
- `packages/barocss-cad/test/boolean-empty-result-contract.test.mjs`

Interactive command layers (`@barocss/cad-model` command registry) may still refuse disjoint `difference` / `intersect` as user-facing guardrails where no-op or empty edits are likely unintended. Callers of `evaluateCadPart` should check `outputs.length` before indexing `outputs[0]`.
