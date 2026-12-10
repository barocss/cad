# @barocss/cad-parts

Standard mechanical parts, power transmission elements, and hardware generators built on top of `@barocss/cad` and integrated via `PartOperationRegistry` (`#2821` Stage 2).

## Subpaths

- `@barocss/cad-parts/gears`: Spur, internal, bevel, worm, worm-wheel, and rack gears
- `@barocss/cad-parts/drives`: Sprockets, pulleys, belts, and couplings
- `@barocss/cad-parts/shafts`: Stepped shafts, keys, keyways, retaining rings, and pins
- `@barocss/cad-parts/hardware`: Bearings, O-rings & glands, connectors, ISO metric threads, and hexagonal PCB standoffs (`buildHexStandoff`)
- `@barocss/cad-parts/mechanisms`: Compression/hooked springs and disc cams
- `@barocss/cad-parts/fits`: ISO 286 shaft/hole fit tables and tolerance checks
- `@barocss/cad-parts/registry`: `registerCadPartsOperations()` plugin bridge into `@barocss/cad`'s `evaluateCadPart`

## Usage

```ts
import { evaluateCadPart, outputOf } from '@barocss/cad';
import { registerCadPartsOperations } from '@barocss/cad-parts/registry';

const dispose = registerCadPartsOperations();
const result = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'so1', kind: 'hex-standoff', style: 'male-female', acrossFlats: 6, bodyHeight: 12, boreDiameter: 2.5, studDiameter: 3, studLength: 6 } as never,
  ],
});
dispose();
```
