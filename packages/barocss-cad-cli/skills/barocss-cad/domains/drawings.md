# BaroCSS CAD — 2D Engineering Drawings, Units & Title Blocks Skill

Use this skill when producing manufacturing drawings (PDF 1.4, layered ASCII DXF AC1015/AC1009, SVG) or automated Engineering Verification PDF reports.

## Standards & Best Practices
1. **Canonical `mm` kernel, presentation-layer units**: keep `.bcad` model geometry canonically in `mm`, and set `displayUnit: 'in'` (or `'mm'`) at drawing/report render time for imperial/ASME Y14.5 outputs (`in`, `lb`, `in3`, DXF `$INSUNITS = 1`).
2. **Projection conventions**:
   - Use `'third-angle'` for US/ANSI sheets (`ANSI-A`, `ANSI-B`, `ANSI-C`, `ANSI-D`).
   - Use `'first-angle'` for ISO/European sheets (`A4`, `A3`, `A2`, `A1`, `A0`).
3. **Title blocks & custom metadata**: populate `title`, `partNumber`, `revision`, `material`, `massGrams`, `author`, `organization`, and optional `customFields` (e.g., `Finish`, `Tolerance`, `Heat Treat`, `Standard`, `Project`) — layout automatically reserves space above both the title block and BOM table so views never collide with annotations.
4. **Layered DXF**: `VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `SECTION_HATCH`, and `BORDER` layers are emitted deterministically; use `mode: 'model'` for 1:1 CNC/laser CAM contours.
5. **Curved-Edge ISO/ASME Break Views (`export_drawing` / CLI `--break-*`)**: shorten long shafts, pipes, and structural beams (`@barocss/cad-frames`) on A4/A3 sheets by passing `breakView: { orientation: 'vertical' | 'horizontal', start, end, gap?, breaks?, style: 'curved' | 'zigzag' | 'straight', viewId? }` to `export_drawing` (or `--break-start <mm> --break-end <mm> --break-style curved|zigzag` on `barocss-cad export`). Exact analytical harmonic clipping preserves circular arcs and rotated ellipses across SVG, Vector PDF 1.4 (with automatically larger sheet scale), and strict AC1015 DXF.
6. **Visual check**: export via `export_drawing` / `export_asset` (`pdf`, `dxf`, `svg`) and verify proportions with `render_preview`.
