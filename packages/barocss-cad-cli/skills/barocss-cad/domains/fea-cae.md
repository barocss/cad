# BaroCSS CAD — Structural FEA & Thermal CAE Skill

Use this skill when running closed-loop structural or thermal verification directly on the active CAD model via `analyze_fea` and `analyze_thermal`.

## Closed-Loop CAD -> CAE Protocol
1. **Verify geometry first**: run `check` before meshing so B-rep shells are watertight and manifold.
2. **Structural FEA (`analyze_fea`)**:
   - Choose a material preset (`aluminum-6061-t6`, `steel-1018`, `stainless-304`, `titanium-6al4v`, `abs`, `pla`, `nylon-pa12`, or custom `youngsModulusMPa` / `yieldStrengthMPa`).
   - Specify `fixedFace` (`min-x`, `max-x`, `min-y`, `max-y`, `min-z`, `max-z`) and `loadFace` + `forceN: [fx, fy, fz]`.
   - Target `minSafetyFactor >= 1.5` (static structural) or `>= 2.0` (fatigue/safety-critical). If FoS is too low, thicken ribs/walls or add fillets at stress concentrations via `parameter_set` / `feature_add`, then re-run `analyze_fea`.
3. **Thermal conduction (`analyze_thermal`)**:
   - Set `hotFace` + `hotTempC` and `coldFace` / `ambientTempC` + `convectionCoeffWPerM2K` (and optional `heatSourceW`).
   - Verify peak temperature stays safely below material glass-transition / service limits (e.g., PLA `< 55 C`, PETG `< 75 C`, ABS `< 95 C`, electronics junction limits).
4. **Report**: bundle FEA + Thermal + DFM results into a deterministic 2-page Engineering Verification PDF report (`renderEngineeringReportPdf`).
