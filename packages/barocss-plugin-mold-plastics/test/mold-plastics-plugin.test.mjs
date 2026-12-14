import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPluginHostV3, PLUGIN_SPI_V3_VERSION } from '@barocss/cad/plugin';
import * as legacyCad from '@barocss/cad';
import {
  HEAT_SET_INSERT_PRESETS,
  MOLD_PLASTICS_ACTION_IDS,
  MOLD_PLASTICS_PLUGIN_ID,
  MOLD_PLASTICS_VIEW_IDS,
  analyzeDraftTangentChain,
  buildMoldToolingSplit,
  classifyMoldFaces,
  createMoldPlasticsPlugin,
  draftWallsNeutralPlane,
  moldPlasticsPlugin,
  plasticMountingBoss,
} from '../src/index.ts';

function makeBoxBrep(id, w = 40, d = 30, h = 20) {
  const hw = w / 2;
  const hd = d / 2;
  const raw = legacyCad.extrudeProfileWithHoles({
    id,
    height: h,
    outer: [
      { kind: 'line', start: [-hw, -hd] },
      { kind: 'line', start: [hw, -hd] },
      { kind: 'line', start: [hw, hd] },
      { kind: 'line', start: [-hw, hd] },
    ],
  });
  const namedFaces = raw.faces.map((f, idx) => ({
    ...f,
    name: f.name ?? (f.id.split('/').pop() ?? `face_${idx}`),
  }));
  return { ...raw, faces: namedFaces };
}

function makeShelledBoxEnclosure(w = 80, d = 50, h = 20, wall = 2.5) {
  const outer = legacyCad.brepFromPrismatic(
    legacyCad.prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, d / 2] },
        { kind: 'line', start: [-w / 2, d / 2] },
      ],
      from: 0,
      height: h,
      tag: 'box',
    }),
    { id: 'box_outer' },
  );
  const cavity = legacyCad.brepFromPrismatic(
    legacyCad.prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-w / 2 + wall, -d / 2 + wall] },
        { kind: 'line', start: [w / 2 - wall, -d / 2 + wall] },
        { kind: 'line', start: [w / 2 - wall, d / 2 - wall] },
        { kind: 'line', start: [-w / 2 + wall, d / 2 - wall] },
      ],
      from: wall,
      height: h,
      tag: 'cavity',
    }),
    { id: 'box_cavity' },
  );
  return legacyCad.booleanAnalytic(outer, cavity, 'difference');
}

test('CadPluginV3 manifest registers, exposes actions & lazy views, and disposes atomically on CadPluginHostV3', async () => {
  assert.equal(moldPlasticsPlugin.apiVersion, PLUGIN_SPI_V3_VERSION);
  assert.equal(moldPlasticsPlugin.id, MOLD_PLASTICS_PLUGIN_ID);
  assert.equal(moldPlasticsPlugin.channel, 'stable');
  assert.equal(Object.isFrozen(moldPlasticsPlugin), true);

  const host = new CadPluginHostV3();
  const dispose = host.register(createMoldPlasticsPlugin());

  assert.equal(host.getPlugin(MOLD_PLASTICS_PLUGIN_ID)?.id, MOLD_PLASTICS_PLUGIN_ID);
  const faceActions = host.getActionsForSelection({ entity: 'face', count: 1 });
  assert.deepEqual(
    faceActions.map((a) => a.id),
    [
      MOLD_PLASTICS_ACTION_IDS.moldToolingSplit,
      MOLD_PLASTICS_ACTION_IDS.plasticEnclosureDfm,
      MOLD_PLASTICS_ACTION_IDS.generalDraftWalls,
    ],
  );
  for (const act of faceActions) {
    const res = act.execute?.({ entity: 'face', count: 1 });
    assert.equal(res?.ready, true);
    assert.equal(res?.pluginId, MOLD_PLASTICS_PLUGIN_ID);
  }

  const views = host.listViews();
  assert.deepEqual(
    views.map((v) => v.id),
    [
      MOLD_PLASTICS_VIEW_IDS.moldTooling,
      MOLD_PLASTICS_VIEW_IDS.plasticSuite,
      MOLD_PLASTICS_VIEW_IDS.draftEngine,
    ],
  );
  const moldMod = await views[0].load();
  const plasticMod = await views[1].load();
  const draftMod = await views[2].load();
  assert.equal(typeof moldMod.buildMoldToolingSplit, 'function');
  assert.equal(typeof plasticMod.plasticMountingBoss, 'function');
  assert.equal(typeof draftMod.draftWallsNeutralPlane, 'function');

  dispose();
  assert.equal(host.getPlugin(MOLD_PLASTICS_PLUGIN_ID), undefined);
  assert.equal(host.listViews().length, 0);
});

test('mold-tooling-split, plastic-enclosure-suite & general-draft-engine match legacy @barocss/cad exports', () => {
  // 1) Mold face classification & tooling split
  const box = makeBoxBrep('mold_box', 40, 30, 20);
  const clsPlugin = classifyMoldFaces(box, [0, 0, 1]);
  const clsLegacy = legacyCad.classifyMoldFaces(box, [0, 0, 1]);
  assert.deepEqual(clsPlugin, clsLegacy);

  const splitPlugin = buildMoldToolingSplit({
    id: 'split_p',
    part: box,
    pullDirection: [0, 0, 1],
    partingZ: 10,
  });
  const splitLegacy = legacyCad.buildMoldToolingSplit({
    id: 'split_p',
    part: box,
    pullDirection: [0, 0, 1],
    partingZ: 10,
  });
  assert.equal(splitPlugin.cavitySolid.faces.length, splitLegacy.cavitySolid.faces.length);
  assert.equal(splitPlugin.coreSolid.faces.length, splitLegacy.coreSolid.faces.length);
  assert.equal(legacyCad.checkBrep(splitPlugin.cavitySolid, { strict: true }).valid, true);
  assert.equal(legacyCad.checkBrep(splitPlugin.coreSolid, { strict: true }).valid, true);

  // 2) Plastic enclosure mounting boss with heat-set insert preset
  assert.deepEqual(HEAT_SET_INSERT_PRESETS, legacyCad.HEAT_SET_INSERT_PRESETS);
  const shell = makeShelledBoxEnclosure();
  const floorFace = shell.faces.find((f) => {
    const g = legacyCad.faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.9 && Math.abs(g.o[2] - 2.5) < 0.2;
  });
  assert.ok(floorFace, 'expected interior floor face on shelled box');

  const bossOpts = {
    face: floorFace.name ?? floorFace.id,
    center: [-20, -10],
    boreMode: 'heat-set',
    insertSize: 'M3',
    height: 12,
    draftDeg: 1.5,
    gussetCount: 4,
    gussetThickness: 1.4,
    id: 'm3_boss',
  };
  const bossPlugin = plasticMountingBoss(shell, bossOpts);
  const bossLegacy = legacyCad.plasticMountingBoss(shell, bossOpts);
  assert.equal(legacyCad.checkBrep(bossPlugin.brep, { strict: true }).valid, true);
  assert.equal(
    Math.round(legacyCad.brepMassProperties(bossPlugin.brep, 1).volume * 100),
    Math.round(legacyCad.brepMassProperties(bossLegacy.brep, 1).volume * 100),
  );

  // 3) General draft engine: tangent chain + neutral-plane draft
  const sideFaces = box.faces.filter((f) => {
    const g = legacyCad.faceGeometry(f);
    return g?.kind === 'plane' && Math.abs(g.n[2]) < 0.1;
  });
  assert.equal(sideFaces.length, 4);

  const chainPlugin = analyzeDraftTangentChain(box, {
    seedFaces: [sideFaces[0].id],
    pullDirection: [0, 0, 1],
  });
  const chainLegacy = legacyCad.analyzeDraftTangentChain(box, {
    seedFaces: [sideFaces[0].id],
    pullDirection: [0, 0, 1],
  });
  assert.deepEqual(chainPlugin, chainLegacy);

  const draftOpts = {
    neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
    pullDirection: [0, 0, 1],
    faces: sideFaces.map((f) => f.id),
    angleDeg: 3,
  };
  const draftPlugin = draftWallsNeutralPlane(box, draftOpts);
  const draftLegacy = legacyCad.draftWallsNeutralPlane(box, draftOpts);
  assert.equal(draftPlugin.check.valid, true);
  assert.equal(
    Math.round(legacyCad.brepMassProperties(draftPlugin.brep, 1).volume * 100),
    Math.round(legacyCad.brepMassProperties(draftLegacy.brep, 1).volume * 100),
  );
});
