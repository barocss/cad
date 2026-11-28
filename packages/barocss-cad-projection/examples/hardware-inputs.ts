import type { CadPartDocument } from '@barocss/cad';

export const hardwareCaseIds = ['r12b-internal-m2-z40', 'r12c-connector-usb-c-opening', 'r12c-shaft-steps-fillets'] as const;
export type HardwareCaseId = typeof hardwareCaseIds[number];

/** Only the three specified literal cases are registered. Other hardware modes remain future work. */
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
, "r12c-connector-usb-c-opening": {
  "kind": "connector-body",
  "source": "packages/barocss-cad/conformance/r12c/connector-usb-c-opening.json",
  "sourceSha256": "027d8082d141611ef3903b3a06f8d66ef0561844f0f229a6fecee197992f9a0e",
  "oracle": "The stadium (w \u2212 h)h + \u03c0h\u00b2/4: the panel 8000 less A_o\u00b76.2, its centroid by moments; the body A_b\u00b76.51 from z 3.8 to 10.31 (0.31 out of the face).",
  "expect": {
    "outputs": [
      {
        "volume": {
          "value": 7876.347290497422,
          "relTol": 1e-10
        },
        "centroid": {
          "value": [
            20,
            10,
            4.970171433611321
          ],
          "absTol": 1e-07
        },
        "bodies": 1,
        "topology": [
          {
            "shells": 1,
            "genus": 0
          }
        ]
      },
      {
        "volume": {
          "value": 120.85094617181214,
          "relTol": 1e-10
        },
        "centroid": {
          "value": [
            20,
            10,
            7.055
          ],
          "absTol": 1e-07
        },
        "bodies": 1,
        "topology": [
          {
            "shells": 1,
            "genus": 0
          }
        ]
      }
    ],
    "stepRoundTrip": {
      "relTol": 1e-06
    }
  },
  "selection": "conformance-part-document",
  "selectionBasis": "Exact positive FINAL-feature literal input.partDocument; retain both native outputs",
  "preparedInputSha256": "5c7632a8b9a060e30a52fe1c0e587ad9314cbc6aba5a4b3b77dc02a8270ef380",
  "portableInputSha256": "29dfad14d0160a3b7154979581864cebfbdb5c21cc2c61343ba8461bc5316ef9"
}
, "r12c-shaft-steps-fillets": {
  "kind": "shaft",
  "source": "packages/barocss-cad/conformance/r12c/shaft-steps-fillets.json",
  "sourceSha256": "c1eb7f005c6fa7d0790e17275e5956a7788f297b05e1380dc11b8c787946d5b3",
  "oracle": "Pappus: \u03c0\u222br(z)\u00b2dz and \u03c0\u222bz\u00b7r(z)\u00b2dz over the half-section (the fillets r_s + \u03c1 \u2212 \u221a(\u03c1\u00b2 \u2212 (z \u2212 z_c)\u00b2), the chamfers linear), by Simpson on 200 000 intervals a piece.",
  "expect": {
    "outputs": [
      {
        "volume": {
          "value": 34356.43700341109,
          "relTol": 1e-08
        },
        "centroid": {
          "value": [
            0,
            0,
            40.196651745497945
          ],
          "absTol": 1e-06
        },
        "bodies": 1,
        "topology": [
          {
            "shells": 1,
            "genus": 0
          }
        ],
        "faceNames": [
          "sh.chamfer0",
          "sh.chamfer1",
          "sh.end0",
          "sh.end1",
          "sh.fillet1",
          "sh.fillet2",
          "sh.seat1",
          "sh.seat2",
          "sh.seat3",
          "sh.shoulder1",
          "sh.shoulder2"
        ]
      }
    ],
    "stepRoundTrip": {
      "relTol": 1e-06
    }
  },
  "selection": "conformance-part-document",
  "selectionBasis": "Exact positive FINAL-feature literal input.partDocument",
  "preparedInputSha256": "05d1a053488766cea22ff6b7e1fc7cccf29d601704345c30ad353919e49e49ef",
  "portableInputSha256": "b845e953022721038d45fd3b45dba4fb619077fc6091a4cb35eb782441b3ef6e"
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
, "r12c-connector-usb-c-opening": {
  "format": "barocss-cad-part",
  "version": 1,
  "units": "mm",
  "parameters": {},
  "features": [
    {
      "id": "ps",
      "kind": "sketch",
      "profile": "rectangle",
      "min": [
        0,
        0
      ],
      "max": [
        40,
        20
      ]
    },
    {
      "id": "p",
      "kind": "extrude",
      "sketch": "ps",
      "height": 10
    },
    {
      "id": "o",
      "kind": "connector-opening",
      "target": "p",
      "face": "p.top",
      "row": {
        "id": "usb-c",
        "name": "USB-C receptacle opening",
        "opening": {
          "shape": "stadium",
          "width": 8.34,
          "height": 2.56,
          "depth": 6.2
        },
        "body": {
          "shape": "stadium",
          "width": 8.25,
          "height": 2.4,
          "length": 6.51
        },
        "keepOut": {
          "margin": 1,
          "depth": 15
        },
        "source": "U1 (D139): Wikipedia, \"USB hardware\", the connector dimensions table"
      },
      "center": [
        20,
        10,
        10
      ]
    },
    {
      "id": "b",
      "kind": "connector-body",
      "opening": "o"
    }
  ]
}
, "r12c-shaft-steps-fillets": {
  "format": "barocss-cad-part",
  "version": 1,
  "units": "mm",
  "parameters": {},
  "features": [
    {
      "id": "sh",
      "kind": "shaft",
      "steps": [
        {
          "diameter": 25,
          "length": 30,
          "fillet": 1
        },
        {
          "diameter": 20,
          "length": 40,
          "fillet": 1.5
        },
        {
          "diameter": 30,
          "length": 10
        }
      ],
      "chamfers": [
        1,
        0.5
      ],
      "generator": "shaft@0"
    }
  ]
}
};

export function hardwareInput(id: HardwareCaseId): CadPartDocument {
  const document = documents[id];
  if (!document) throw new Error(`Unknown hardware case: ${id}`);
  return structuredClone(document);
}
