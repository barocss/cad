# D2281 — Share desktop Studio origin routing

P4 [row 12](../../roadmap-rows/12.md) and [row 22](../../roadmap-rows/22.md) · [#321](https://github.com/barocss/cad/issues/321) · Base `aa167fb57`.

- **Decision.** Adopt one bounded private helper contract in the existing Studio driver. The two pilots use the flow's Vite origin, block service workers, install the request handler before navigation and record stubbed and blocked requests. The existing font response stays a local empty stylesheet. Each pilot can use the shared option without copying its context wrapper. Product code and existing feature checks remain unchanged.
- **PASS, deterministic checks.** Two Node tests verify exact origin admission, the font stub, rejection of another local port and external origins, receipt counts, and route installation rejection. Syntax of the helper and both drivers, affected lint and diff checks pass.
- **PASS, actual desktop.** Before and after, headed Chrome passed Align preview, delayed reply, invalid gap, Reset, Apply, Undo/Redo and fresh Open. Opposite Flange passed R19 refusal, R3 preview, both original bend owners, history and project Save, Close and fresh Open. All 16 saved document, selection, editor, geometry and history states and eight native reads match exactly. Four font stylesheet requests received local stubs during the shared runs. The final flows reported zero errors, source changes or downloads.
- **Measured pilot.** One comparable pair per version, excluding the common gate wait. Align ran in 19.10 → 18.71 seconds and Flange in 17.13 → 17.17 seconds. The pair totaled 36.23 → 35.88 seconds. The shared option removes copied setup from both pilot invocations. This sample establishes equivalence and simpler setup. An execution-time improvement remains unmeasured.
- **FAIL.** No failure observed in this pilot.
- **NOT_RUN.** Other #321 contracts, product build, full kernel, mobile and new browser CI. Keep the broader issue open.

```sh
node --test apps/cad-studio/test/flow-network.test.mjs
bash "$OUT/desktop.sh" baseline
bash "$OUT/desktop.sh" fixed
node "$OUT/compare.mjs"
git diff --check
```
