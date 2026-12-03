# Drawing export profiles (#819)

## Fixture and procedure

Use the plain drawing preset. Open the counterbore fixture as two landscape A4 sheets at 1:1. The plate measures 80 × 40 mm. Its thickness starts at 12 mm. The drawing shows millimetres to three decimal places and inches to four. Export both sheets and section A–A through the Draw workspace. Edit the thickness parameter to 14.625 mm in Studio. Save the native document, open it in a fresh browser context and repeat all exports. Compare the reopened document with the edited source by value.

## Acceptance

| Draw export | File profile | Independent acceptance for this fixture |
| --- | --- | --- |
| Current sheet SVG | UTF-8 XML, SVG namespace, mm lengths and matching viewBox | Each sheet measures 297 × 210 mm. The front and isometric views belong to sheet 1. The top view and hole callout belong to sheet 2. At 1:1 the front outline changes from 80 × 12 to 80 × 14.625 mm. The top outline stays 80 × 40 mm. Check all six dimension labels against the fixture. |
| All sheets PDF, Text | PDF 1.4, selectable text | Open two A4 pages in sheet order. Measure the mm-to-point transform and compare the front and top outline coordinates with the corresponding SVG. Extract the sheet number and all dimension labels from each page. |
| All sheets PDF, Outline | PDF 1.4, stroked text | Check both page boxes, the physical transform and the same drawing edges. Check for glyph strokes and an empty text extraction. Render page 1 of both revisions and visually read the thickness. |
| Current sheet DXF, 2000 | AC1015 | Check millimetre header, native dimensions, printed values, paper coordinates and four native isometric ellipse arcs. Compare the radii with the two hole radii. |
| Current sheet DXF, R12 | AC1009 | Check that the unit header is absent. Measure the mm coordinates against the sheet and verify the same printed values. Match all four polylines to the AC1015 ellipses by their endpoints. Measure every chord against the 0.001 mm deviation limit. |
| Section A–A DXF, 2000 and R12 | AC1015 and AC1009 | Check the selected section in model mm, its absolute bounds and the 4 mm counterbore depth. Confirm native hatching in 2000 and hatch lines in R12. The section contains no sheet title block or dimensions. |

Both DXF versions must open with zero ezdxf audit errors and fixes. The edited thickness must read `14.625 [.5758]`. The width, top dimensions and hole callout must retain their original values.

## Repeat the check

From the repository root, select the installed Chrome executable with `CHROME` and the installed Playwright directory with `PW_DIR`. Use Node 22.19.0 and a new output directory outside the worktree. Keep the checkout frozen while Studio runs. On a shared Mac run the browser command under the active serial runner.

```sh
DRAWING_PROFILES_FROZEN=1 node apps/cad-studio/test/drawing-export-profiles-browser.mjs "$OUTPUT"
"$PDF_PYTHON" -I apps/cad-studio/test/drawing-profile-reader.py sheets "$OUTPUT"
"$DXF_PYTHON" -I apps/cad-studio/test/drawing-profile-reader.py dxf "$OUTPUT"
```

The checked environment used Chrome 158.0.8127.89, Python ElementTree 1.3.0 with Expat 2.9.0, pypdf 6.21.4, PDFium through pypdfium2 5.13.0, and ezdxf 1.4.5. Inspect the browser receipt and the independent reader results separately. The outline visual check uses the actual exported PDFs. The ASME PDF and H12 holds, historical PDF golden mismatch, manufacturing qualification and separate Projection work retain their existing status.
