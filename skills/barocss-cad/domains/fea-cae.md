# BaroCSS CAD — Structural FEA & Thermal CAE Skill

Use this skill when running closed-loop structural or thermal verification directly on the active CAD model via `analyze_fea` and `analyze_thermal`.

## Closed-Loop CAD -> CAE Protocol
1. **Verify geometry first**: run `check` before meshing so B-rep shells are watertight and manifold.
2. **Structural FEA (`analyze_fea`)**:
   - Choose a material preset (`aluminum-6061`, `steel-a36`, `stainless-304`, `titanium-ti6al4v`, `abs`).
   - Specify `fixedFace` (`-x`, `+x`, `-y`, `+y`, `-z`, `+z`) and `loadFace` + `loadForceN: [fx, fy, fz]`.
   - Target `minSafetyFactor >= 1.5` (static structural) or `>= 2.0` (fatigue/safety-critical). If FoS is too low, thicken ribs/walls or add fillets at stress concentrations via `parameter_set` / `feature_add`, then re-run `analyze_fea`.
3. **Mandatory Mesh Convergence Verification (`checkConvergence: true`)**:
   - **`converged: true` only proves PCG solver convergence, NOT mesh-independent stress accuracy.** Before certifying any design—especially parts with holes, notches, sharp corners, thin ribs, or high bending gradients—re-run `analyze_fea` with `checkConvergence: true` (default `convergenceThresholdPct: 5`, `refinementFactor: 0.7`, `levels: 2`).
   - Use `levels: 3` on critical load-bearing parts to obtain 3-level Richardson extrapolation (`meshConvergence.richardson`) and Roache Grid Convergence Index (`gciFinePct`).
   - Never treat a run as safe when `meshConverged === false` or `safetyStatus === 'unconverged'` (`passed` is automatically `false`): inspect `meshConvergence.maxVonMisesDeltaPct` / `minSafetyFactorDeltaPct` / `maxDisplacementDeltaPct` and re-run at `voxelSizeMM <= recommendedVoxelSizeMM` until `meshConverged === true`.
4. **Thermal conduction (`analyze_thermal`)**:
   - Configure `boundaries` on faces (`-x`, `+x`, `-y`, `+y`, `-z`, `+z`) using `fixed-temp`, `heat-flux`, `convection`, or `insulated`, plus optional `volumetricHeatWPerM3`.
   - Pass `checkConvergence: true` (default `convergenceThresholdPct: 5`, `refinementFactor: 1.5`, `levels: 2` or `3`) to verify peak temperature (`maxTempDeltaPct`) and thermal gradient (`deltaTempDeltaPct`) are grid-independent; if `thermalStatus === 'unconverged'`, re-run with `resolution` at or finer than `recommendedResolution`.
   - Verify peak temperature stays safely below material glass-transition / service limits (e.g., ABS `< 85 C`, electronics junction limits).
5. **Report**: bundle converged FEA + Thermal + DFM results into a deterministic Engineering Verification PDF report (`renderEngineeringReportPdf`).
