# BaroCSS CAD — Sheet Metal & Flat Pattern Skill

Use this skill when designing bent sheet-metal enclosures, brackets, trays, panels, or exporting shop-floor flat-pattern DXF cut files.

## Design Rules
1. **Start with `sheet-base`**: declare uniform `thickness` (e.g. `1.5 mm` or `2.0 mm`), `bendRadius` (`>= thickness` for aluminum/steel), and `kFactor` (typically `0.40`–`0.44`, or a shop bend-deduction table).
2. **Edge flanges & closed corners**:
   - Choose `position`: `'material-inside'` (preserves outer box envelope), `'material-outside'`, or `'bend-outside'`.
   - Use `cornerOverlap: 'butt' | 'partial' | 'full'` with positive `cornerGap` (e.g. `0.25`–`0.4 mm`) to close adjacent walls and inward return lips (`f*.tip|f*.leg.inner`) cleanly without `FLANGES_COLLIDE`.
3. **Forming & cutouts**:
   - Keep `sheet-perforate`, holes, and slots outside bend zones (`bendMargin >= bendRadius + 2 * thickness`).
   - Use `sheet-hem`, `sheet-jog`, `sheet-louver`, `sheet-gusset`, and `sheet-knockout` for shop-ready features.
4. **Unfold verification**: confirm every feature unfolds cleanly to a non-overlapping 2D flat pattern (`OUTER_CUT`, `INNER_CUT`, `BEND_UP`, `BEND_DOWN` layers in DXF) and passes `check` (`exitCode === 0`).

## Common Refusal Recovery
- `FLANGES_COLLIDE`: enable `cornerOverlap: 'butt'` (or `'partial'`/`'full'`) with `cornerGap > 0`.
- `FLAT_OVERLAPS`: shorten conflicting tab lengths or add corner reliefs so the unfolded flat does not self-intersect.
- `PERFORATE_NO_HOLES`: increase boundary area or reduce `margin` / `bendMargin` / `holeSize`.
