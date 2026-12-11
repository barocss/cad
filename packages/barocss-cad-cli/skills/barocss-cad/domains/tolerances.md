# BaroCSS CAD — Tolerance Stack-Up & GD&T Skill

Use this skill when verifying mechanical fit, clearance budgets, or assembly gap reliability via `analyze_tolerance`.

## Workflow
1. **Build the signed loop chain**: define each contributing feature dimension (`name`, `nominal`, `plus`, `minus`, `sign: 1 | -1`, optional `processCpk`) around the critical functional gap.
2. **Run `analyze_tolerance`**:
   - Inspect **Worst-Case** min/max gap (`min >= 0` guarantees 100% assembly without interference under extreme tolerances).
   - Inspect **RSS (Root-Sum-Square)** 3-sigma statistical bounds, **Cpk**, and **estimated DPMO / yield %** for production volume runs.
   - Review per-contributor **sensitivity %** to tighten only the 1–2 dominant dimensions rather than over-tolerancing cheap features.
3. **Typical shop tolerances**:
   - Standard CNC: `±0.05` to `±0.10 mm` (`±0.002`–`±0.004 in`); precision reamed bores: `±0.015 mm` (H7).
   - Sheet metal bend-to-bend: `±0.25 mm`; laser hole-to-hole on same flange: `±0.10 mm`.
   - Desktop FDM 3D print: `±0.20` to `±0.30 mm`.
