# BaroCSS CAD — 2D Engineering Drawings, Units & Title Blocks Skill

Use this skill when producing manufacturing drawings (PDF 1.4, layered ASCII DXF AC1015/AC1009, SVG) or automated Engineering Verification PDF reports.

## Standards & Best Practices
1. **Canonical `mm` kernel, presentation-layer units**: keep `.bcad` model geometry canonically in `mm`, and set `displayUnit: 'in'` (or `'mm'`) at drawing/report render time for imperial/ASME Y14.5 outputs (`in`, `lb`, `in3`, DXF `$INSUNITS = 1`).
2. **Projection conventions**:
   - Use `'third-angle'` for US/ANSI sheets (`ANSI-A`, `ANSI-B`, `ANSI-C`, `ANSI-D`).
   - Use `'first-angle'` for ISO/European sheets (`A4`, `A3`, `A2`, `A1`, `A0`).
3. **Title blocks & custom metadata**: populate `title`, `partNumber`, `revision`, `material`, `massGrams`, `author`, `organization`, and optional `customFields` (e.g., `Finish`, `Tolerance`, `Heat Treat`, `Standard`, `Project`) — layout automatically reserves space above both the title block and BOM table so views never collide with annotations.
4. **Layered DXF**: `VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `SECTION_HATCH`, and `BORDER` layers are emitted deterministically; use `mode: 'model'` for 1:1 CNC/laser CAM contours.
5. **Visual check**: export via `export_asset` (`pdf`, `dxf`, `svg`) and verify proportions with `render_preview`.
