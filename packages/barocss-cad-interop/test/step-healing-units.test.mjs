import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const healingEntry = resolve(testDir, '../src/step-healing.ts');
  const cadEntry = resolve(testDir, '../../barocss-cad/src/index.ts');
  const res = await build({
    stdin: {
      contents: `
        export { brepMassProperties, evaluateCadPart, exportStep, exportStepAssembly, importStepAssembly } from ${JSON.stringify(cadEntry)};
        export { diagnoseAndHealStepSource } from ${JSON.stringify(healingEntry)};
      `,
      resolveDir: testDir,
      loader: 'js',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: false,
  });
  const code = res.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function toInchUnit(stepText) {
  return stepText.replace(
    /#(\d+)=\(LENGTH_UNIT\(\)NAMED_UNIT\(\*\)SI_UNIT\(\.MILLI\.,\.METRE\.\)\);/,
    (_, id) => {
      const base = Number(id) + 50000;
      return [
        `#${id}=(CONVERSION_BASED_UNIT('INCH',#${base})LENGTH_UNIT()NAMED_UNIT(#${base + 2}));`,
        `#${base}=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#${base + 1});`,
        `#${base + 1}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
        `#${base + 2}=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);`,
      ].join('\n');
    },
  );
}

test('step-healing does not double-scale INCH single-part or assembly STEP sources (#4691)', async () => {
  const {
    brepMassProperties,
    evaluateCadPart,
    exportStep,
    exportStepAssembly,
    importStepAssembly,
    diagnoseAndHealStepSource,
  } = await loadModules();

  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [1, 0] },
          { kind: 'line', start: [1, 1] },
          { kind: 'line', start: [0, 1] },
        ],
      },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 1 },
    ],
  });
  const baseBrep = part.outputs[0].brep;
  const expectedInchCubeMm3 = 25.4 ** 3; // 16387.064 mm^3

  // 1) Single-part INCH STEP
  const singleStep = toInchUnit(exportStep([baseBrep], { name: 'inch_cube', validationProperties: false }));
  const singleDiag = diagnoseAndHealStepSource(singleStep);
  assert.equal(singleDiag.detectedUnits, 'inch');
  assert.ok(Math.abs(singleDiag.unitScaleToMM - 25.4) < 1e-6);
  const singleVol = singleDiag.bodyResults[0].after.signedVolumeMM3;
  const singleErr = Math.abs(singleVol - expectedInchCubeMm3) / expectedInchCubeMm3;
  assert.ok(
    singleErr < 0.0025,
    `single-part INCH volume drift ${(singleErr * 100).toFixed(3)}% (got ${singleVol}, expected ${expectedInchCubeMm3})`,
  );

  // 2) Assembly INCH STEP (cube placed at [2, 0, 0] in = [50.8, 0, 0] mm)
  const asmStep = toInchUnit(
    exportStepAssembly(
      {
        schema: 'AP242',
        rootId: 'ROOT',
        definitions: [
          {
            id: 'ROOT',
            name: 'RootAsm',
            breps: [],
            occurrences: [
              {
                id: 'OCC1',
                name: 'Cube1',
                definitionId: 'CUBE',
                placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [2, 0, 0] },
              },
            ],
          },
          { id: 'CUBE', name: 'CubeDef', breps: [baseBrep], occurrences: [] },
        ],
      },
      { name: 'inch_asm', validationProperties: false },
    ),
  );
  const asm = importStepAssembly(asmStep, { id: 'inch_asm_test' });
  const root = asm.definitions.find(d => d.id === asm.rootId);
  const occ = root.occurrences[0];
  assert.ok(Math.abs(occ.placement.offset[0] - 50.8) < 1e-4, `expected placement x=50.8mm, got ${occ.placement.offset[0]}`);
  const cubeDef = asm.definitions.find(d => d.id === 'CUBE');
  const asmCubeVol = brepMassProperties(cubeDef.breps[0], 1).volume;
  assert.ok(
    Math.abs(asmCubeVol - expectedInchCubeMm3) / expectedInchCubeMm3 < 0.0025,
    `assembly INCH cube volume got ${asmCubeVol}`,
  );

  const asmDiag = diagnoseAndHealStepSource(asmStep);
  assert.equal(asmDiag.detectedUnits, 'inch');
  const diagVol = asmDiag.bodyResults[0].after.signedVolumeMM3;
  const diagErr = Math.abs(diagVol - expectedInchCubeMm3) / expectedInchCubeMm3;
  assert.ok(
    diagErr < 0.0025,
    `assembly INCH diagnosis volume drift ${(diagErr * 100).toFixed(3)}% (got ${diagVol}, expected ${expectedInchCubeMm3})`,
  );
});
