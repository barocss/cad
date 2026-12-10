import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BRACKET_GUSSET_OPTIONS,
  CATALOG_SIZE_OPTIONS,
  evaluateFrameCatalogBracket,
  FRAME_CATALOG_BRACKET_DEFAULTS,
} from '../src/ui/frameCatalogBracketPanelModel';

describe('frameCatalogBracketPanelModel', () => {
  it('looks up structural tube sections and builds valid 3D B-Rep corner brackets', () => {
    for (const size of CATALOG_SIZE_OPTIONS) {
      const res = evaluateFrameCatalogBracket({
        ...FRAME_CATALOG_BRACKET_DEFAULTS,
        sectionSize: size,
      });
      assert.equal(res.valid, true);
      assert.ok(res.sectionAreaMM2 > 200);
      assert.ok(res.outerPerimeterMM > 120);
      assert.ok(res.unitMassKgPerM > 1);
      assert.ok(res.bracketVolumeCm3 > 5);
      assert.ok(res.bracketFaceCount >= 6);
      assert.ok(res.bracketBrep);
      assert.ok(res.schematicSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.schematicSvg), false);
    }
  });

  it('adds solid material volume when switching from plain L-bracket to twin-side gussets', () => {
    const plain = evaluateFrameCatalogBracket({
      ...FRAME_CATALOG_BRACKET_DEFAULTS,
      gussetStyle: 'none',
    });
    const twin = evaluateFrameCatalogBracket({
      ...FRAME_CATALOG_BRACKET_DEFAULTS,
      gussetStyle: 'twin-side',
    });
    assert.ok(twin.bracketVolumeCm3 > plain.bracketVolumeCm3);
    assert.equal(BRACKET_GUSSET_OPTIONS.length, 3);
  });
});
