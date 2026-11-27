import type { CadPartDocument } from '@barocss/cad';

export const bodyOperationCaseIds = ["prep-tagged-revolve", "prep-shell-open-box", "prep-thicken-flat-both", "prep-draft-one-wall"] as const;
export type BodyOperationCaseId = typeof bodyOperationCaseIds[number];
/** Pinned source provenance; test helper expansions are not conformance documents. */
export const bodyOperationSources = {
  "prep-tagged-revolve": {
    "kind": "revolve",
    "source": "packages/barocss-cad/conformance/r10a/tagged-revolve.json",
    "sourceSha256": "870f221a4690f5051c67b4285701c9550374f9cb4becea5bcf85e311d4742dc0",
    "selection": "conformance-part-document",
    "selectionBasis": "Exact existing conformance input.partDocument",
    "owner": "packages/barocss-cad/src/part/part-profile-solid.ts:48",
    "preparedInputSha256": "67c2cb7c8ab6b40dda8f16cc517c372657041d56b1b291e0af7078c8b078f21a",
    "portableInputSha256": "dc32959142bb9049db5fdc706ca8ba43812d2560d99c0dee1a5443e68d705ef7"
  },
  "prep-shell-open-box": {
    "kind": "shell",
    "source": "packages/barocss-cad/test/part-model.test.mjs",
    "sourceSha256": "21e2e53465bc5cc7ece42016dcb48751fcdc656d61192e5327f5d46000562c6a",
    "selection": "literal-test-helper-expansion",
    "selectionBasis": "Literal test helper expansion of the admitted open-box case",
    "owner": "packages/barocss-cad/src/part/part-shell.ts:63",
    "preparedInputSha256": "e2d4113ea047584caa73d84973f4d03d1dbcdadfcb25ed19bade2b79c0cd518c",
    "portableInputSha256": "fcaa70cb58de3baa63dbcff6baa413ebd915e8a03759154eb62fffa46cb53b69",
    "sourceLines": "113\u2013137"
  },
  "prep-thicken-flat-both": {
    "kind": "thicken",
    "source": "packages/barocss-cad/test/thicken-solid.test.mjs",
    "sourceSha256": "0c117595d9e0849353d327f35201c7ea9b49366a4c13870eb48a49ac537508a1",
    "selection": "literal-test-helper-expansion",
    "selectionBasis": "Exact FLAT literal and admitted side-both input",
    "owner": "packages/barocss-cad/src/part/part-shell.ts:40",
    "preparedInputSha256": "6e6396f5c12ecca6a192af9a0368f74155dc38fd3a9dc60f9edadaa69ca3745f",
    "portableInputSha256": "c7348c674dff682aeef4661394f026b2cdea1d29331257d3a1e63692db91863e",
    "sourceLines": "8\u201317"
  },
  "prep-draft-one-wall": {
    "kind": "draft",
    "source": "packages/barocss-cad/test/part-model.test.mjs",
    "sourceSha256": "21e2e53465bc5cc7ece42016dcb48751fcdc656d61192e5327f5d46000562c6a",
    "selection": "literal-test-helper-expansion",
    "selectionBasis": "Literal test helper expansion of the admitted one-wall positive-angle case",
    "owner": "packages/barocss-cad/src/part/part-face-finish.ts:177",
    "preparedInputSha256": "b57a091daf1552311d01e80d703a71d4961f7b2a464b781ef2bf922824108e74",
    "portableInputSha256": "5a19f3d05ae78a1c40f19a6c87aac565420ce30e6d003a2262db9b505b1a3f76",
    "sourceLines": "682\u2013696"
  }
} as const;
/** Exact portable authored inputs. No conformance or external file is loaded at runtime. */
const documents: Record<BodyOperationCaseId, CadPartDocument> = {
  "prep-tagged-revolve": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "s",
        "kind": "sketch",
        "profile": "polygon",
        "points": [
          [
            15,
            0
          ],
          [
            15,
            10
          ],
          [
            5,
            10
          ],
          [
            5,
            0
          ]
        ],
        "sideTags": {
          "outer": [
            "d",
            "c",
            "b",
            "a"
          ]
        }
      },
      {
        "id": "r",
        "kind": "revolve",
        "sketch": "s",
        "axis": {
          "origin": [
            0,
            0
          ],
          "direction": "y"
        }
      }
    ]
  },
  "prep-shell-open-box": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "s",
        "kind": "sketch",
        "profile": "rectangle",
        "min": [
          0,
          0
        ],
        "max": [
          40,
          30
        ]
      },
      {
        "id": "e",
        "kind": "extrude",
        "sketch": "s",
        "height": 20
      },
      {
        "id": "sh",
        "kind": "shell",
        "target": "e",
        "thickness": 2,
        "open": [
          "e.top"
        ]
      }
    ]
  },
  "prep-thicken-flat-both": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "t",
        "kind": "thicken",
        "surface": {
          "degreeU": 1,
          "degreeV": 1,
          "knotsU": [
            0,
            0,
            1,
            1
          ],
          "knotsV": [
            0,
            0,
            1,
            1
          ],
          "controlPoints": [
            [
              [
                0,
                0,
                0
              ],
              [
                0,
                10,
                0
              ]
            ],
            [
              [
                20,
                0,
                0
              ],
              [
                20,
                10,
                0
              ]
            ]
          ],
          "weights": [
            [
              1,
              1
            ],
            [
              1,
              1
            ]
          ]
        },
        "thickness": 2,
        "side": "both"
      }
    ]
  },
  "prep-draft-one-wall": {
    "format": "barocss-cad-part",
    "version": 1,
    "units": "mm",
    "parameters": {},
    "features": [
      {
        "id": "s",
        "kind": "sketch",
        "profile": "rectangle",
        "min": [
          0,
          0
        ],
        "max": [
          20,
          20
        ]
      },
      {
        "id": "e",
        "kind": "extrude",
        "sketch": "s",
        "height": 10
      },
      {
        "id": "d",
        "kind": "draft",
        "target": "e",
        "faces": [
          "e.side0"
        ],
        "angle": 10
      }
    ]
  }
};
export function bodyOperationInput(id: BodyOperationCaseId): CadPartDocument {
  const document = documents[id];
  if (!document) throw new Error(`Unknown body operation case ${String(id)}.`);
  return structuredClone(document);
}
