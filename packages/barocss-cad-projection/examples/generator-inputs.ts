import type { CadPartDocument } from '@barocss/cad';

export const generatorCaseIds = ["r12c-coupling-stepped-sleeve", "r12c-pulley-v-two-grooves", "r12c-belt-flat-open", "r12b-rack-filleted-m2-n10", "r12c-sprocket-z17", "r12c-cam-flat-345", "r12c-spring-open", "r12b-bevel-m2-z20-z40"] as const;
export type GeneratorCaseId = typeof generatorCaseIds[number];
/** Source SHA values pin the reviewed conformance files. No file is loaded at runtime. */
export const generatorSources = {
  "r12c-coupling-stepped-sleeve": {
    "kind": "coupling",
    "source": "packages/barocss-cad-parts/conformance/r12c/coupling-stepped-sleeve.json",
    "sha256": "9d3f6ae4da59bc6f430a47dc7e6c7be179151ab3cbfde205d6f03ba5a7ae5c51"
  },
  "r12c-pulley-v-two-grooves": {
    "kind": "pulley",
    "source": "packages/barocss-cad-parts/conformance/r12c/pulley-v-two-grooves.json",
    "sha256": "5dae778f21aefbfd2377df6fa6ff014f09df087296c2a8612c296faa50462365"
  },
  "r12c-belt-flat-open": {
    "kind": "belt",
    "source": "packages/barocss-cad-parts/conformance/r12c/belt-flat-open.json",
    "sha256": "c480686a43022446d34327c7b9824636c0de20a0cc185b09239589b6ba579524"
  },
  "r12b-rack-filleted-m2-n10": {
    "kind": "spur-rack",
    "source": "packages/barocss-cad-parts/conformance/r12b/rack-filleted-m2-n10.json",
    "sha256": "d7aa490d0183f2f458642af8b11904fc551f20f6023d317c87bb16473fa4ec62"
  },
  "r12c-sprocket-z17": {
    "kind": "sprocket",
    "source": "packages/barocss-cad-parts/conformance/r12c/sprocket-z17.json",
    "sha256": "43eadb4fcc5296681c0fe864c2d2d52e3aeed0c79e09db48126bd4640c51a2ad"
  },
  "r12c-cam-flat-345": {
    "kind": "cam",
    "source": "packages/barocss-cad-parts/conformance/r12c/cam-flat-345.json",
    "sha256": "01224d9ebf75f4e74d7a8d5517d734ad66c876425a208ed10bed53fcc7f83873"
  },
  "r12c-spring-open": {
    "kind": "spring",
    "source": "packages/barocss-cad-parts/conformance/r12c/spring-open.json",
    "sha256": "49cb222d301efd9925a3033a90ae1a33bba308491726349cc78881a9b2e80b48"
  },
  "r12b-bevel-m2-z20-z40": {
    "kind": "bevel-gear",
    "source": "packages/barocss-cad-parts/conformance/r12b/bevel-m2-z20-z40.json",
    "sha256": "7d3547dd05b0322c9be312c1fda4c502d691bc4e163ab24a7cf16ee753ac8314"
  }
} as const;
/** Portable literal copies of the eight source input.partDocument values. */
const documents: Record<GeneratorCaseId, CadPartDocument> = {
  "r12c-coupling-stepped-sleeve": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "k",
        "kind": "coupling",
        "row": {
          "kind": "coupling",
          "id": "R20",
          "type": "rigid sleeve",
          "bore": [
            12,
            14
          ],
          "outside": 30,
          "length": 40,
          "boreStep": 18,
          "estimate": true
        }
      }
    ]
  },
  "r12c-pulley-v-two-grooves": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "v",
        "kind": "pulley",
        "row": {
          "kind": "v-belt",
          "id": "v-a",
          "angle": 38,
          "datumWidth": 8.5,
          "aboveDatum": 2,
          "belowDatum": 9,
          "spacing": 12,
          "edge": 8,
          "thickness": 8,
          "estimate": true
        },
        "diameter": 100,
        "grooves": 2,
        "bore": 20
      }
    ]
  },
  "r12c-belt-flat-open": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "b",
        "kind": "belt",
        "row": {
          "kind": "flat-belt",
          "id": "flat-a",
          "width": 40,
          "thickness": 3,
          "estimate": true
        },
        "pitchRadii": [
          40,
          25
        ],
        "centerDistance": 150
      }
    ]
  },
  "r12b-rack-filleted-m2-n10": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "k",
        "kind": "spur-rack",
        "module": 2,
        "teeth": 10,
        "faceWidth": 10,
        "height": 8,
        "generator": "spur-rack@1"
      }
    ]
  },
  "r12c-sprocket-z17": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "s",
        "kind": "sprocket",
        "row": {
          "kind": "chain",
          "id": "chain-a",
          "pitch": 12.7,
          "rollerDiameter": 8.51,
          "innerWidth": 7.75,
          "plateHeight": 11.8,
          "estimate": true
        },
        "teeth": 17,
        "tip": 75,
        "width": 7,
        "seat": 8.8,
        "bore": 20
      }
    ]
  },
  "r12c-cam-flat-345": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "f",
        "kind": "cam",
        "base": 20,
        "follower": "flat",
        "thickness": 8,
        "segments": [
          {
            "angle": 120,
            "to": 8,
            "law": "polynomial-345"
          },
          {
            "angle": 60
          },
          {
            "angle": 120,
            "to": 0,
            "law": "modified-trapezoid"
          },
          {
            "angle": 60
          }
        ]
      }
    ]
  },
  "r12c-spring-open": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "s",
        "kind": "spring",
        "wire": 2,
        "diameter": 20,
        "activeCoils": 6,
        "pitch": 5,
        "ends": "open",
        "generator": "spring@0"
      }
    ]
  },
  "r12b-bevel-m2-z20-z40": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "p",
        "kind": "bevel-gear",
        "module": 2,
        "teeth": 20,
        "mateTeeth": 40,
        "faceWidth": 10
      }
    ]
  }
};
export function generatorInput(id: GeneratorCaseId): CadPartDocument {
  const document = documents[id];
  if (!document) throw new Error(`Unknown generator case ${String(id)}.`);
  return structuredClone(document);
}
