# BaroCSS CAD handoff — 2026-12-01

## Start here

- Repository and branch: [barocss/cad](https://github.com/barocss/cad) on `origin/main`.
- Roadmap authority: [D520 and current roadmap](../../roadmap.md). Follow P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md).
- Latest delivered decision: [D2384](../rational-sweep-four-span-six-entries-2026-12-01/README.md).
- Active scope: [#785 open fitted Sweep](https://github.com/barocss/cad/issues/785). The issue contains the D2384 Studio scenes and verification links.
- Progress measure: the first mechanical CAD baseline is 8 of 10. Overall CAD completion is unmeasured.

Use the isolated CAD worktree named `cad-d2050` or create a clean isolated worktree at the current main commit. Keep existing working changes and other worktrees intact. Check the remote before editing.

```sh
git worktree list
git remote get-url origin
git fetch origin main
git status --short --branch
git rev-parse HEAD origin/main
git log -1 origin/main -- apps/cad-studio/handover/notes/rational-sweep-four-span-six-entries-2026-12-01/README.md
export PATH="$HOME/Library/pnpm/nodejs/22.19.0/bin:$PATH"
node --version
pnpm --version
```

The verified toolchain is Node 22.19.0 and pnpm 9.15.4. The D2384 handoff shares a commit with the implementation. Use the latest exact main revision and its CAD CI status when taking over.

## Delivered

D2384 admits six authored interior entries on a four-span clamped rational cubic. It covers all six positions of one triple, one double and one simple knot, plus the layout with three double knots. The seven cases pass the independent section fit and native mass checks. The largest independently sampled deviation is 0.000694375 mm against the 0.005 mm target.

The mixed cases join three wall charts across two shared sections. Three double knots join four charts across three shared sections. The exact source velocity, source clearance, fitted clearance and strict B-rep checks remain in the evaluation path. The last shared section belongs to charts three and four in the three-double case.

A single headed desktop Studio run applies all seven layouts and checks Undo/Redo. One case per family also passes native Save, fresh Open and explicit local Agent approval. Its native shape and fit report match across all three paths. Unequal velocity and turn-back controls keep the input unchanged and disable Apply.

The full kernel and Studio checks were repeated after the incoming Projection integration. The last source change from upstream adds an optional 2D fill tessellation setting. Its targeted fill checks, Model types and Studio production build were verified separately. See the D2384 decision for the exact bases.

- PASS — 3,605 kernel tests, local Studio, Model types, targeted Projection fills and the Studio production build.
- FAIL — inherited Model robot-collision comparison and the base code-shape findings. The D2384 change adds no code-shape findings.
- NOT_RUN — the two existing kernel skips, mobile, external CAD readers and published package or release qualification.

## Next decision — D2385

Group the remaining four-span rational rail cases in one implementation and verification run. The ten orders with seven to nine interior entries are the permutations of `[3,3,1]`, `[3,2,2]`, `[3,3,2]` and the single `[3,3,3]` case. D2385 implementation and verification have yet to start.

1. Reproduce the current admission refusal in the native evaluator. Capture a representative case in headed desktop Studio.
2. Generate nonplanar cubic paths with distinct breaks. A starting fixture uses breaks `[0,4,8,12,16]`, four end entries at each end and positive nonuniform weights. For each triple knot, use equal adjacent widths and equal neighboring weights with symmetric displacements on either side of the shared pole. The existing independent spline evaluator can verify the actual incoming and outgoing velocities. Include an unequal-speed negative case.
3. Review [rational rail admission](../../../../../packages/barocss-cad/src/brep/open-rmf-rational-rail.ts), [Sweep fit and split](../../../../../packages/barocss-cad/src/brep/open-rmf-sweep.ts) and [exact rail proof](../../../../../packages/barocss-cad/src/brep/open-rmf-rational-proof.ts). Reuse the exact extraction, proof and sewing paths. Keep the separate three-span limit, the multiplicity-three bound, the clearance gates and the per-carrier coefficient limits.
4. Extend the [D2384 regression patterns](../../../../../packages/barocss-cad/test/open-rmf-four-span-six-entries.test.mjs) with all ten layouts. Check the authored intervals, exact shared edges, opposite twin senses, parameter curves, section derivatives, independent fit and volume, and native Save/Open.
5. Apply all accepted fixtures in one desktop run. Cover representative cases from the three-chart and four-chart paths through Save, fresh Open and explicit local Agent approval. Attach the tested scenes when updating #785.

Only close #785 when its remaining acceptance is satisfied. Longer rational rails and mixed section profiles remain after the four-span admission work. [#786 closed sweep controls](https://github.com/barocss/cad/issues/786) and [#787 downstream machining](https://github.com/barocss/cad/issues/787) have their own completed evidence.

## Operating rules

- Use one decision record and an affected verification run per coherent change. Group closely related input variants before the full kernel and CI checks.
- Run one heavy local process at a time via the existing `gate.sh`. Hold the worktree source fixed during desktop Studio verification. Stop only processes started for the current task.
- Record PASS, FAIL and NOT_RUN separately. Leave raw images, logs, archives and receipts outside Git. Keep verified scenes with the existing GitHub issue.
- Stage explicit paths. Use ordinary pushes and merges. Preserve user changes and Git history. Ask before downloads or paid live runs.
- Continue the roadmap holds for [#608 Rendering](https://github.com/barocss/cad/issues/608), Casual Studio, doc-sync, mobile, manufacturing and other deferred scope. Keep CAD editing on the project's renderer. Leave releases and npm publishing to a separate request.
