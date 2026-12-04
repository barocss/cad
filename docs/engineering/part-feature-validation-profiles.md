# Native part creation, edits and replay

This is the bounded [#810](https://github.com/barocss/cad/issues/810) qualification transferred from [#174](https://github.com/barocss/cad/issues/174). It does not certify all profile construction, presets for arbitrary commands, or external CAD exchange. Lengths and volumes below are in mm and mm³.

| Requirement | Product boundary and verification |
| --- | --- |
| PART-01: Box | The Studio Box command previews an ordinary closed rectangular solid before Apply. With dimensions 20 × 12 × 8, the native evaluator and Studio accept 1,920 mm³, six planar faces, twelve edges and eight vertices. Editing width to 24 recomputes 2,304 mm³, with the fixed corner, topology, feature and body identities retained on cold Open. The exact primitive model suite also checks bounded cylinder, sphere, cone/frustum, torus, tube, wedge and regular prisms; impossible torus/tube radius relations refuse rather than degrading geometry. |
| PART-02: Extrude | Preserves ordinary signed distances and capped native solids for the rectangular and supported circular/annular profiles. The [oblique Start offset fixture](https://github.com/barocss/cad/pull/1522) independently checked signed start, eccentric bore, zero-distance refusal, Undo/Redo and cold re-edit; existing face-ended, draft and through-all controls remain separate. Displayed height or a closed label alone is not cap proof. |
| PART-03: Revolve | A plain circular ring matches cross-section area times swept path length at 360°, 180° and 90°; 361° refuses and keeps the prior body. The [independent block desktop proof](https://github.com/barocss/cad/pull/1489) covers editable cold Open. An exact Torus recipe reopens with reordered native JSON fields, refuses tube radius ≥ major radius and accepts 5→6→7 at constant major radius 20, with 2π²Rr² volume, strict closure and the original ownership. Generic axis and joined/cut profiles remain bounded by their own tests; no claim of arbitrary crossing-axis inputs. |
| PART-09: Presets | Studio Box presets save width, depth and height only, scoped to this browser and not written to the native document. They do not move the selected placement, commit a command, or replace linked dimensions. Use starts a fresh preview; Cancel changes nothing and Apply authors ordinary editable geometry. Duplicate names, corrupt/stale storage and invalid dimensions cannot overwrite settings. The existing Hole command separately supports supported single-hole options on new faces; its storage and schema are unchanged. General feature/template sharing is outside this qualification. |
| PART-10: Multiple bodies | Supported independently authored Box and Torus keep feature/body IDs n3/b3 and n1/b1. Torus-only and Box-only edits each leave their neighbour's authored inputs and independent native measurements unchanged. Undo/Redo and both saved files preserve ownership. Mirror/pattern boundaries belong to [#812](https://github.com/barocss/cad/issues/812). |

Run these from the repository root with the project's pinned Node on desktop Chrome. Set PW_DIR to the local Playwright package and CHROME to the executable. Choose an output folder outside the repository; the browser harness records source hashes, geometry, and captures without tracking generated files.

```sh
PRIMITIVE_REPLAY_FROZEN=1 node apps/cad-studio/test/primitive-part-replay-browser.mjs /absolute/external/output
node apps/cad-studio/scripts/test.mjs box-presets hole-presets command-hud-actions
node packages/barocss-cad-model/scripts/test.mjs primitives primitive-replay-order tilted-bore-extrude-history revolve-axis face-end-extrude independent-extrude-join
```
