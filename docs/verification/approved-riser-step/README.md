# Approved riser and gauge STEP exchange

Refs #793 and #1476. The input is the 6 mm riser checkpoint. Its native Save has SHA-256 `527cf024a2f08b686fab32f56d87721bd318748f3373728c51058f0ee3fec465`. Keep the file name `approved-riser.bcad` when reproducing the export. Studio uses the document name for the STEP root product ID.

The two local workers in #1476 used spec `70a6cc5a0dfe` and baseline `2cf39456304a`. Each owned the local Z height of one extrusion and had no work prerequisites. Each extrusion depends on its sketch. The drawing reads both placed bodies. The automated Studio approval integrated the 6 mm riser. It retired the 4 mm gauge candidate. The gauge stayed 3 mm high, so its original height requirement still failed by 1 mm.

Open the pinned native file in a fresh desktop Studio. Use **Export STEP**, keep the default body scope, read the caveats and click **Export**. Measure the actual downloaded bytes. Use the assembly Part 21 reader to check the product graph, unit, transforms and root validation property. Use the prism reader on the eight local vertices per definition. The root validation property is a value supplied by the writer. For a separate volume measurement, read the planar face loops, triangulate each loop and sum the tetrahedra between the triangles and an interior point of each convex block.

The native file retains the sketch and the driving extrusion for each part. #1476 reopened the approval checkpoint and edited the riser from 6 to 8 mm. Its second native Save reopened with the 8 mm value. The later edit fails the original 6 mm requirement. This STEP check uses the earlier 6 mm approval. The historical worker, SVG, and stale/Stop/refusal checks are reused from #1476. A person did not perform the approval in that run.

## Desktop result

At `f453ab72d`, **Export → Export STEP → Export** downloaded one 14,417-byte AP214 file. Its SHA-256 was `7ca3183bbf20359f95053e4a22519203104058193d9f46619978ca13729d6c72`. Studio reported zero root bodies and two placed bodies. The preview listed the loss of native feature history, sheets, drawing dimensions, annotations and semantic PMI.

| STEP product | Local dimensions (mm) | World min → max (mm) | Measured volume (mm³) |
| --- | --- | --- | ---: |
| p1, Mounting riser | 28 × 14 × 6 | (0, 0, 0) → (28, 14, 6) | 2,352 |
| p2, Gauge block | 12 × 8 × 3 | (45, 0, 0) → (57, 8, 3) | 288 |

The independent readers found one millimetre length unit, one assembly product, two leaf products, two occurrences and two manifold solids. The prism reader followed eight topological vertices per solid and matched both local bounding boxes. Both placements had identity rotation. The maximum matrix and offset errors were zero. The sum of the measured volumes matched the root validation property of 2,640 mm³.

Fresh Open of the download showed two placed parts and two definitions. Each leaf contained one import node. The drawing and approval history were absent. The native baseline and checkpoint in #1476 carry the evidence for editing the driving height.

## Reproduce the independent checks

From the repository root, set `STEP` to the download path and `HERE` to the directory containing this note. Use the original `approved-riser.bcad` filename for the input.

```sh
python3 -I packages/barocss-cad/test/step-assembly-independent-check.py "$STEP" "$HERE/assembly-expected.json"
python3 -I apps/cad-studio/test/part21-prism-check.py "$STEP" "$HERE/prisms-expected.json"
python3 -I apps/cad-studio/test/approved-riser-step-measure.py "$STEP"
```

The desktop run took 12.12 s, including startup and cleanup and excluding queue time and the independent readers. It used Node 22.19.0, desktop Chrome with WebGPU and local dependencies. It dispatched no workers and made zero provider calls. The first driver timed out looking for an old toolbar button. The successful run used the current Export menu.

This result qualifies the approved two-prism AP214 case under #793. Human approval, other exchange formats, AP242, external CAD applications and the D406 OCCT transfer remain unverified for this input. The historical OCCT executable and libraries were unavailable locally. Issue closure and broader profile coverage remain with the integration owner.
