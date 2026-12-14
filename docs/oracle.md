# BaroCSS CAD Analytic Oracle Verification

> **Match Rate: 53 / 53 (100.0%)** — 14 operation categories, 0 external binary dependencies, strict B-Rep manifold verified.

Every reference part in this suite is replayed deterministically from source using `@barocss/cad` (and `@barocss/cad-sheet` for sheet-metal parts) and checked against exact closed-form analytical derivations for **volume**, **surface area**, **centroid (COM)**, **axis-aligned bounding box**, and **strict B-Rep topology (`checkBrep({ strict: true })`)**.

## Reproducing Locally

```bash
pnpm build:library
pnpm check:oracle
# JSON output:
pnpm check:oracle -- --json
```

## Verification Tolerances & Worst Observed Error

| Metric | Tolerance | Worst Observed Across All Passing Parts |
| --- | ---: | ---: |
| Volume (relative) | `0.000001` | `3.26e-11` |
| Surface Area (relative) | `0.000001` | `8.25e-9` |
| Centroid / COM (absolute) | `0.00001 mm` | `8.74e-10 mm` |
| Bounding Box (absolute max) | `0.001 mm` | `7.11e-15 mm` |
| B-Rep Validity | `checkBrep({ strict: true }).valid === true` | `100%` |

## Coverage by Operation Category

| Category | Passed | Total | Match Rate |
| --- | ---: | ---: | ---: |
| `primitives` | 5 | 5 | 100.0% |
| `extrude` | 5 | 5 | 100.0% |
| `revolve` | 6 | 6 | 100.0% |
| `sweep` | 3 | 3 | 100.0% |
| `loft` | 3 | 3 | 100.0% |
| `fillet` | 4 | 4 | 100.0% |
| `chamfer` | 4 | 4 | 100.0% |
| `shell` | 3 | 3 | 100.0% |
| `boolean` | 5 | 5 | 100.0% |
| `draft` | 2 | 2 | 100.0% |
| `pattern` | 3 | 3 | 100.0% |
| `sheet-metal` | 2 | 2 | 100.0% |
| `carve` | 3 | 3 | 100.0% |
| `mesh-convert` | 5 | 5 | 100.0% |

## Tracked Discrepancies

None (53/53 exact closed-form matches). Any future discrepancy must be listed here with an active GitHub issue link — silent exclusions are prohibited by CI.

## Full Closed-Form Reference Catalog (53 Parts)

| # | Part ID | Category | Status | Vol Rel Err | Area Rel Err | COM Err (mm) | Formula / Derivation Source |
| ---: | --- | --- | --- | ---: | ---: | ---: | --- |
| 1 | `prim-box-unit-10` | `primitives` | PASS | `1.14e-16` | `0` | `0` | V = L*W*H = 1000; A = 2(LW+LH+WH) = 600; C = [5,5,5] _(Closed-form elementary geometry (box))_ |
| 2 | `prim-box-offset-40x25x10` | `primitives` | PASS | `0` | `0` | `0` | V = 40*25*10 = 10000; A = 2(1000+400+250) = 3300; C = [25,2.5,7] _(Closed-form elementary geometry (translated box))_ |
| 3 | `prim-cylinder-r12-h30` | `primitives` | PASS | `5.36e-16` | `2.87e-16` | `1.78e-15` | V = pi*r^2*h; A = 2*pi*r*(r+h); C = [10,20,15] _(Closed-form elementary geometry (cylinder))_ |
| 4 | `prim-annular-pipe` | `primitives` | PASS | `2.57e-15` | `9.73e-16` | `1.73e-15` | V = pi*(R^2-r^2)*h; A = 2*pi*(R+r)*h + 2*pi*(R^2-r^2); C = [0,0,12.5] _(Closed-form elementary geometry (annular prism))_ |
| 5 | `prim-regular-hex-prism` | `primitives` | PASS | `0` | `0` | `2.38e-16` | V = (3*sqrt(3)/2)*a^2*H; A = 3*sqrt(3)*a^2 + 6*a*H; C = [0,0,7.5] _(Closed-form regular polygon prism)_ |
| 6 | `ext-right-triangle-prism` | `extrude` | PASS | `0` | `0` | `8.88e-16` | V = (b*w/2)*h; A = b*w + (b+w+hypot(b,w))*h; C = [b/3, w/3, h/2] _(Closed-form triangle prism)_ |
| 7 | `ext-l-bracket-profile` | `extrude` | PASS | `0` | `0` | `0` | V = (40*12 + 15*18)*10 = 7500; A = 2*750 + 140*10 = 2900; composite COM _(Closed-form composite area decomposition)_ |
| 8 | `ext-stadium-slot` | `extrude` | PASS | `1.11e-15` | `2.02e-15` | `5.22e-16` | V = (2*L*r + pi*r^2)*h; A = 2*(2*L*r + pi*r^2) + (2*L + 2*pi*r)*h; C = [0,0,4] _(Closed-form stadium geometry)_ |
| 9 | `ext-plate-centered-hole` | `extrude` | PASS | `6.20e-16` | `4.26e-16` | `3.55e-15` | V = (W*D - pi*r^2)*H; A = 2*(W*D - pi*r^2) + (2(W+D) + 2*pi*r)*H; C = [30,20,4] _(Closed-form holed plate prism)_ |
| 10 | `ext-plate-dual-symmetric-holes` | `extrude` | PASS | `1.91e-15` | `4.59e-15` | `0` | V = (80*40 - 2*pi*25)*10; A = 2*A2d + (240 + 20*pi)*10; C = [40,20,5] _(Closed-form multi-hole plate prism)_ |
| 11 | `rev-sphere-r15` | `revolve` | PASS | `1.80e-15` | `2.25e-15` | `1.11e-15` | V = (4/3)*pi*R^3; A = 4*pi*R^2; C = [0,0,0] _(Closed-form sphere geometry)_ |
| 12 | `rev-hemisphere-r12` | `revolve` | PASS | `3.90e-15` | `6.70e-16` | `4.97e-14` | V = (2/3)*pi*R^3; A = 3*pi*R^2; C = [0, 3R/8, 0] _(Closed-form hemisphere geometry)_ |
| 13 | `rev-cone-r10-h24` | `revolve` | PASS | `1.99e-15` | `2.41e-15` | `3.29e-14` | V = (1/3)*pi*R^2*H; A = pi*R*(R + sqrt(R^2+H^2)); C = [0, H/4, 0] _(Closed-form cone geometry)_ |
| 14 | `rev-conical-frustum` | `revolve` | PASS | `3.83e-16` | `2.50e-15` | `1.79e-15` | V = (pi*H/3)(R1^2+R1*R2+R2^2); A = pi*(R1^2+R2^2+(R1+R2)*s); exact COM _(Closed-form conical frustum geometry)_ |
| 15 | `rev-torus-R20-r5` | `revolve` | PASS | `9.22e-16` | `5.07e-15` | `4.35e-15` | V = 2*pi^2*R*r^2; A = 4*pi^2*R*r; C = [0,0,0] _(Pappus-Guldinus 1st & 2nd theorems)_ |
| 16 | `rev-ring-sector-180` | `revolve` | PASS | `1.16e-15` | `1.09e-15` | `3.39e-14` | V = (pi/2)*(R2^2-R1^2)*H; A = 2*(R2-R1)*H + pi*(R1+R2)*H + pi*(R2^2-R1^2) _(Pappus-Guldinus & semicircular annulus centroid)_ |
| 17 | `sweep-straight-rect-bar` | `sweep` | PASS | `0` | `0` | `0` | V = 10*6*30 = 1800; A = 2*60 + 32*30 = 1080; C = [15,0,0] _(Closed-form translational sweep)_ |
| 18 | `sweep-quarter-torus-pipe` | `sweep` | PASS | `7.37e-16` | `5.55e-16` | `1.11e-13` | V = (pi/2)*R*pi*r^2; A = 2*pi*r^2 + pi^2*R*r; C = [(2/pi)(R+r^2/(4R)), same, 0] _(Pappus-Guldinus quarter-torus theorem)_ |
| 19 | `sweep-quarter-arc-duct` | `sweep` | PASS | `4.02e-16` | `2.57e-15` | `1.21e-13` | V = (pi/2)*R*w*h; A = 2*w*h + pi*R*(w+h); C_xy = (2/pi)*(R + w^2/(12*R)) _(Pappus-Guldinus quarter-annular duct)_ |
| 20 | `loft-rectangular-frustum` | `loft` | PASS | `0` | `7.85e-16` | `0` | V = (H/3)(A0 + sqrt(A0*A1) + A1); exact trapezoidal lateral slant areas & COM _(Closed-form similar pyramid frustum)_ |
| 21 | `loft-square-frustum` | `loft` | PASS | `0` | `2.18e-16` | `0` | V = (H/3)(a0^2 + a0*a1 + a1^2) = 6048; A = a0^2+a1^2+2*(a0+a1)*s _(Closed-form square frustum)_ |
| 22 | `loft-circle-to-circle-frustum` | `loft` | PASS | `5.17e-16` | `0` | `1.00e-15` | V = (pi*H/3)(R1^2+R1*R2+R2^2); A = pi*(R1^2+R2^2+(R1+R2)*s) _(Closed-form conical frustum loft)_ |
| 23 | `fillet-box-1edge-r3` | `fillet` | PASS | `1.27e-16` | `4.52e-16` | `7.38e-15` | V = LWH - L*R^2*(1 - pi/4); A = A_box - 2LR + (pi/2)LR - 2*R^2*(1-pi/4) _(Exact circular-spandrel subtraction)_ |
| 24 | `fillet-box-4vertical-r4` | `fillet` | PASS | `7.67e-16` | `1.15e-15` | `4.07e-15` | V = (LW - 4*R^2*(1 - pi/4))*H; A = 2*A_base + (2(L+W) - 8R + 2*pi*R)*H _(Exact rounded-rectangle prism)_ |
| 25 | `fillet-box-12edges-spherical-corners` | `fillet` | PASS | `3.26e-11` | `0` | `8.74e-10` | V = abc + 2R(ab+bc+ca) + pi*R^2(a+b+c) + (4/3)pi*R^3; A = 2(ab+bc+ca) + 2*pi*R(a+b+c) + 4*pi*R^2 _(Minkowski sum of inner box (L-2R)x(W-2R)x(H-2R) + sphere(R))_ |
| 26 | `fillet-cylinder-top-rim-r3` | `fillet` | PASS | `1.90e-14` | `2.87e-14` | `1.83e-13` | V = pi*R^2*H - (V_rev_sq - V_rev_qc); exact quarter-torus surface area & Z-COM _(Pappus-Guldinus quarter-torus rim integral)_ |
| 27 | `chamfer-box-1edge-sym-d3` | `chamfer` | PASS | `0` | `0` | `0` | V = LWH - L*d^2/2; A = A_box - 2Ld + sqrt(2)*L*d - d^2; exact COM _(Exact right-triangle prism subtraction)_ |
| 28 | `chamfer-box-1edge-asym-2x4` | `chamfer` | PASS | `1.28e-16` | `0` | `8.88e-16` | V = LWH - L*d1*d2/2; A = A_box - L(d1+d2) + L*hypot(d1,d2) - d1*d2 _(Exact asymmetric right-triangle prism subtraction)_ |
| 29 | `chamfer-box-4vertical-d4` | `chamfer` | PASS | `0` | `0` | `0` | V = (LW - 2*d^2)*H; A = 2*A_base + (2(L+W) - 8d + 4*sqrt(2)*d)*H _(Exact chamfered-octagon prism)_ |
| 30 | `chamfer-cylinder-top-rim-d2` | `chamfer` | PASS | `1.14e-14` | `1.88e-14` | `1.40e-13` | V = pi*R^2*(H-d) + (pi*d/3)(R^2+R(R-d)+(R-d)^2); exact bevel slant area & COM _(Closed-form cylinder + conical frustum)_ |
| 31 | `shell-closed-box-t2` | `shell` | PASS | `0` | `0` | `0` | V = LWH - (L-2t)(W-2t)(H-2t); A = A_outer + A_inner; C = [15,10,8] _(Exact outer minus inner box cavity)_ |
| 32 | `shell-open-top-box-t2` | `shell` | PASS | `4.82e-16` | `0` | `1.99e-15` | V = LWH - (L-2t)(W-2t)(H-t); A = 2LW + 2(L+W)H + 2(Li+Wi)(H-t) _(Exact open-top box shell decomposition)_ |
| 33 | `shell-open-top-cup-t2` | `shell` | PASS | `5.63e-15` | `5.13e-15` | `2.06e-15` | V = pi*R^2*H - pi*(R-t)^2*(H-t); A = 2*pi*R^2 + 2*pi*R*H + 2*pi*(R-t)*(H-t) _(Exact open-top cylindrical shell)_ |
| 34 | `bool-union-overlapping-boxes` | `boolean` | PASS | `0` | `0` | `0` | V = 30*20*10 = 6000; A = 2*(600+300+200) = 2200; C = [15,10,5] _(Exact analytic Boolean union)_ |
| 35 | `bool-diff-square-through-cut` | `boolean` | PASS | `0` | `0` | `0` | V = (1200 - 100)*12 = 13200; A = 2*1100 + (140 + 40)*12 = 4360; C = [20,15,6] _(Exact analytic Boolean difference)_ |
| 36 | `bool-diff-cylinder-through-bore` | `boolean` | PASS | `2.51e-15` | `3.38e-15` | `0` | V = (1200 - 36*pi)*12; A = 2*A2d + (140 + 12*pi)*12; C = [20,15,6] _(Exact analytic curved Boolean difference)_ |
| 37 | `bool-intersect-steinmetz-bicylinder` | `boolean` | PASS | `4.60e-15` | `8.25e-9` | `1.03e-14` | V = (16/3)*r^3 = 5333.3333...; A = 16*r^2 = 1600; C = [0,0,0] _(Closed-form Steinmetz solid theorem)_ |
| 38 | `bool-union-boss-on-plate` | `boolean` | PASS | `1.39e-15` | `3.30e-15` | `7.11e-15` | V = 40*30*10 + pi*64*12; A = A_plate + 2*pi*8*12; composite Z-COM _(Exact analytic curved Boolean union)_ |
| 39 | `draft-box-4walls-5deg` | `draft` | PASS | `2.18e-16` | `4.28e-16` | `3.97e-15` | d = H*tan(5 deg); V = H*(LW - d(L+W) + (4/3)d^2); exact slant area & Z-COM _(Exact uniform-inset rectangular prismoid integral)_ |
| 40 | `draft-cylinder-10deg` | `draft` | PASS | `1.91e-15` | `9.17e-16` | `5.35e-15` | R1 = R0 - H*tan(10 deg); V = (pi*H/3)(R0^2+R0*R1+R1^2); exact slant area & COM _(Exact conical frustum draft integral)_ |
| 41 | `pattern-linear-3boxes` | `pattern` | PASS | `0` | `0` | `0` | V = 3*800 = 2400; A = 3*520 = 1560; C = [25,5,4] _(Exact multi-body disjoint linear array)_ |
| 42 | `pattern-circular-4cyls` | `pattern` | PASS | `8.04e-16` | `3.83e-15` | `1.08e-14` | V = 4*pi*r^2*h; A = 4*2*pi*r*(r+h); C = [0,0,5] _(Exact 4-fold symmetric circular array)_ |
| 43 | `pattern-mirror-box-yz` | `pattern` | PASS | `0` | `0` | `0` | V = 2*960 = 1920; A = 2*592 = 1184; C = [0,6,4] _(Exact planar mirror transform)_ |
| 44 | `sheet-base-plate-60x40-t2` | `sheet-metal` | PASS | `0` | `0` | `0` | V = 60*40*2 = 4800; A = 2*(2400+120+80) = 5200; C = [30,20,1] _(Exact flat sheet-metal plate)_ |
| 45 | `sheet-l-flange-90deg` | `sheet-metal` | PASS | `2.67e-15` | `2.75e-16` | `2.54e-14` | V = B*T*(L_base + (pi/2)*(R+T/2) + L_leg); exact XZ centroid & total surface area _(Exact sheet-metal flat + quarter-annulus bend geometry)_ |
| 46 | `carve-2view-steinmetz` | `carve` | PASS | `4.43e-15` | `8.25e-9` | `8.27e-15` | V = (16/3)*r^3; A = 16*r^2; C = [0,0,0] _(Closed-form Steinmetz solid via 2-view silhouette intersection)_ |
| 47 | `carve-3view-rect-block` | `carve` | PASS | `0` | `0` | `9.42e-16` | V = 40*30*20 = 24000; A = 2*(1200+800+600) = 5200; C = [0,0,0] _(Exact orthographic 3-view intersection box)_ |
| 48 | `carve-2view-wedge` | `carve` | PASS | `0` | `0` | `0` | V = (1/2)*30*20*20 = 6000; A = 600 + (50 + sqrt(1300))*20; C = [-5,0,-10/3] _(Exact orthographic triangular wedge intersection)_ |
| 49 | `mesh-convert-box` | `mesh-convert` | PASS | `0` | `0` | `0` | V = 30*20*10 = 6000; A = 2*(600+300+200) = 2200; C = [15,10,5] _(Watertight triangle mesh reconstructed to exact analytic planes (#3608))_ |
| 50 | `mesh-convert-cylinder` | `mesh-convert` | PASS | `2.36e-11` | `1.47e-11` | `1.85e-11` | V = pi*10^2*25; A = 2*pi*10^2 + 2*pi*10*25; C = [0,0,12.5] _(Watertight cylinder mesh reconstructed to exact 2-plane + 2-cylinder B-Rep (#3608))_ |
| 51 | `mesh-convert-sphere` | `mesh-convert` | PASS | `5.65e-15` | `1.26e-15` | `1.10e-15` | V = (4/3)*pi*12^3; A = 4*pi*12^2; C = [0,0,0] _(Watertight sphere mesh reconstructed to exact spherical B-Rep (#3608))_ |
| 52 | `mesh-convert-box-with-hole` | `mesh-convert` | PASS | `2.49e-12` | `1.99e-12` | `6.63e-13` | V = 40*30*12 - pi*6^2*12; A = 2*(1200+480+360) - 2*pi*36 + 2*pi*6*12; C = [0,0,6] _(Watertight holed-plate mesh reconstructed to exact 6-plane + 2-cylinder B-Rep (#3608))_ |
| 53 | `mesh-convert-box-plus-cylinder-boss` | `mesh-convert` | PASS | `5.77e-12` | `4.02e-12` | `1.72e-11` | V = 40*30*10 + pi*8^2*15; A = 2*(1200+400+300) + 2*pi*8*15; C = [0,0,cz] _(Watertight box+cylinder union mesh reconstructed to exact 7-plane + 2-cylinder B-Rep (#3608))_ |

---
_Generated deterministically by `pnpm check:oracle -- --write-doc` (`scripts/oracle-suite.mjs`)._
