import type { CadPartDocument } from '@barocss/cad';

export const hardwareCaseIds = ['r12b-internal-m2-z40'] as const;
export type HardwareCaseId = typeof hardwareCaseIds[number];

/** Only this accepted literal case is registered. Other hardware modes remain future work. */
export const hardwareSources = {
  "r12b-internal-m2-z40": {
    "kind": "internal-gear",
    "source": "packages/barocss-cad/conformance/r12b/internal-m2-z40.json",
    "sourceSha256": "58268a51d2ac91b47473822fc336de10729ea5834a80a9af39552eabfb2604a5",
    "selection": "conformance-part-document",
    "selectionBasis": "Exact positive FINAL-feature literal input.partDocument",
    "preparedInputSha256": "95ac30dc456f085a51117d3146b1c09fac2532cd930488d511b81db327b1c48d",
    "portableInputSha256": "c789a3901352cad737010e5b70797b4c6ebec49404f3f309683b8249496ca1f9",
    "oracle": "the spaces' area by the shoelace formula over the analytic involute (test/gear-internal.test.mjs ring/outline), apart from gear.ts",
    "expect": {
      "outputs": [
        {
          "volume": {
            "value": 28083.5838,
            "relTol": 2e-05
          },
          "centroid": {
            "value": [
              0,
              0,
              5
            ],
            "absTol": 1e-06
          },
          "bodies": 1,
          "topology": [
            {
              "shells": 1,
              "genus": 1
            }
          ],
          "faceNamePattern": "^r\\.(flankL|flankR|tip|root|rim|face0|face1)$"
        }
      ],
      "stepRoundTrip": {
        "relTol": 1e-06
      }
    }
  }
} as const;

/** Portable authored inputs; consumer execution does not read conformance JSON or evidence files. */
const documents: Record<HardwareCaseId, CadPartDocument> = {
  "r12b-internal-m2-z40": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "r",
        "kind": "internal-gear",
        "module": 2,
        "teeth": 40,
        "faceWidth": 10,
        "rim": 100
      }
    ]
  }
};

export function hardwareInput(id: HardwareCaseId): CadPartDocument {
  const document = documents[id];
  if (!document) throw new Error(`Unknown hardware case: ${id}`);
  return structuredClone(document);
}
