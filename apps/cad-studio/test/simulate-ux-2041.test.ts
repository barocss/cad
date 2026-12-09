import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { rectanglePart } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { SimulateWorkspacePanel } from '../src/ui/SimulateWorkspacePanel.tsx';

test('#2041 SimulateWorkspacePanel renders non-wrapping Digital Twin protocol and strategy badges and editable Force input', () => {
  const doc = rectanglePart(64, 32, 12);
  const res = evaluateDoc(doc, 1, 8, false);
  assert.ok(res.ok);

  const twinHtml = renderToStaticMarkup(createElement(SimulateWorkspacePanel, {
    doc: {
      ...doc,
      simulation: {
        material: 'aluminum-6061',
        fixedFaces: [],
        loads: [],
        telemetryBindings: [{
          id: 'twin-1',
          label: 'Hub Vibration',
          protocol: 'opcua',
          topic: 'ns=2;s=Spindle.VibRMS',
          unit: '°C',
          target: { bodyKey: 'b1', face: 'n1.top', centroid: [32, 16, 12], normal: [0, 0, 1] },
          minValue: 25,
          maxValue: 95,
          warningThreshold: 70,
          criticalThreshold: 84,
        }],
      },
    },
    bodies: res.bodies,
    selectedFaces: [],
    mode: 'twin',
    onMode: () => {},
    outcome: null,
    digitalTwinSession: {
      frames: [{
        elapsedSec: 1.0,
        maxTempC: 56.6,
        hasAnomaly: false,
        channels: [{ channelId: 'twin-1', value: 56.6, unit: '°C', severity: 'normal', colorHex: '#4ade80' }],
        scalarMap: null,
      }],
      anchorResolutions: [{ id: 'twin-1', strategy: 'exact-id', resolved: true, bodyKey: 'b1', faceName: 'n1.top' }],
      packetsIngested: 42,
      anomalyCount: 0,
      sparklinePoints: '8,40 292,20',
    } as never,
    twinReplayIndex: 0,
    onTwinReplayIndex: () => {},
    overlayEnabled: true,
    onOverlayEnabled: () => {},
    onCommitStudy: () => {},
    onSolve: () => {},
    onClearResults: () => {},
  }));

  assert.match(twinHtml, /whitespace-nowrap shrink-0[^>]*>exact-id/);
  assert.match(twinHtml, /grid-template-columns:1fr 96px/);
  assert.match(twinHtml, /aria-label="Telemetry protocol"/);
});
