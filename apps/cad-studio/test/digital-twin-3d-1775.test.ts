import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { defaultSimulationStudy, evaluateDoc, checkDocumentSimulation } from '@barocss/cad-model/engine';
import { readStudioDoc } from '@barocss/cad-model/engine/migrate';
import {
  buildAutoTelemetryBindings,
  buildDigitalTwinReplaySession,
  buildDigitalTwinThermalScalarMap,
} from '../src/viewport/simulationDigitalTwin';

function evaluatedBracket(): { doc: StudioDoc; bodies: ReturnType<typeof evaluateDoc> extends infer R ? R extends { ok: true; bodies: infer B } ? B : never : never } {
  const doc = withNode(rectanglePart(64, 32, 8), {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [32, 16],
    radius: 4,
  });
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  return { doc, bodies: res.bodies };
}

test('Digital Twin telemetryBindings persist in .bcad and validate cleanly', () => {
  const { doc, bodies } = evaluatedBracket();
  const bindings = buildAutoTelemetryBindings(bodies);
  assert.equal(bindings.length, 2);
  assert.equal(bindings[0].protocol, 'mqtt');
  assert.equal(bindings[1].protocol, 'opcua');

  const withTwin: StudioDoc = {
    ...doc,
    simulation: {
      ...defaultSimulationStudy(),
      telemetryBindings: bindings,
    },
  };
  const loaded = readStudioDoc(JSON.stringify(withTwin));
  assert.ok('doc' in loaded, JSON.stringify(loaded));
  assert.deepEqual(loaded.doc.simulation?.telemetryBindings, bindings);

  const bad = checkDocumentSimulation({
    simulation: {
      ...defaultSimulationStudy(),
      telemetryBindings: [{ ...bindings[0], minValue: 100, maxValue: 50 }],
    },
  });
  assert.ok(bad.length > 0, 'minValue >= maxValue must fail validation');
});

test('Digital Twin runtime resolves TNP v3 face anchors and projects Time-Travel Replay thermal ScalarMaps onto 3D B-Rep', () => {
  const { bodies } = evaluatedBracket();
  const bindings = buildAutoTelemetryBindings(bodies);
  const session = buildDigitalTwinReplaySession(bodies, bindings);
  assert.ok(session !== null);
  assert.equal(session.frames.length, 17);
  assert.ok(session.packetsIngested >= 80);
  assert.ok(session.anomalyCount >= 1);
  assert.equal(session.anchorResolutions.length, 2);
  assert.equal(session.anchorResolutions[0].strategy, 'exact-id');

  const earlyMap = buildDigitalTwinThermalScalarMap(session, 1);
  const peakMap = buildDigitalTwinThermalScalarMap(session, 12);
  assert.equal(earlyMap.unit, '°C');
  assert.equal(peakMap.unit, '°C');
  assert.ok(peakMap.mesh && peakMap.mesh.indices.length > bodies[0].mesh.indices.length);
  const maxEarly = Math.max(...earlyMap.values);
  const maxPeak = Math.max(...peakMap.values);
  assert.ok(maxPeak > maxEarly + 15, `expected thermal spike at peak (${maxPeak.toFixed(1)}°C) > early (${maxEarly.toFixed(1)}°C)`);
});
