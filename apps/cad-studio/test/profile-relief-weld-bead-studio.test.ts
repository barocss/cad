import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commandById } from '@barocss/cad-model/app';
import { emptyDoc, featureLabel, withNode, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { detectDocumentDomainPacks, DOMAIN_PACKS, domainPackForCommand } from '../src/app/workspaceIa';
import { CAD_ICONS, CadIcon } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { NodeEditor } from '../src/ui/NodeEditor';

test('profile-relief and weld-bead register distinct CAD icons, commands, and Frames domain pack', () => {
  for (const [id, icon] of [['profile-relief', 'cad-profile-relief'], ['weld-bead', 'cad-weld-bead']] as const) {
    assert.ok(Object.hasOwn(CAD_ICONS, icon), `missing CAD_ICONS[${icon}]`);
    assert.equal(commandIconName(id, 'fallback'), icon);
    assert.equal(iconFor({ kind: id } as ModelNode), icon);
    const svg = renderToStaticMarkup(createElement(CadIcon, { name: icon }));
    assert.match(svg, /^<svg\b[^>]*class="cad-icon"/);
    assert.ok(commandById(id), `command ${id} must be registered`);
  }

  assert.equal(domainPackForCommand('weld-bead'), 'frames');
  const framesPack = DOMAIN_PACKS.find(p => p.id === 'frames')!;
  assert.ok(framesPack.commandIds.includes('weld-bead'));

  let weldDoc: StudioDoc = emptyDoc();
  weldDoc = withNode(weldDoc, {
    kind: 'frame',
    points: [[0, 0, 0], [300, 0, 0]],
    segments: [[0, 1]],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 },
  });
  weldDoc = withNode(weldDoc, {
    kind: 'weld-bead',
    frame: 0,
    on: { member: 0, end: 'end' },
    leg: 3,
  });
  assert.ok(detectDocumentDomainPacks(weldDoc).includes('frames'));
  assert.equal(featureLabel(weldDoc.nodes[1], 1, weldDoc.nodes), "Weld bead 3 on member 1's end");
});

test('NodeEditor renders and updates editable inspector fields for profile-relief and weld-bead', () => {
  let reliefDoc: StudioDoc = emptyDoc();
  reliefDoc = withNode(reliefDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  reliefDoc = withNode(reliefDoc, { kind: 'extrude', sketch: 0, height: 10 });
  reliefDoc = withNode(reliefDoc, { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 20] });
  reliefDoc = withNode(reliefDoc, { kind: 'profile-relief', parent: { node: 1, side: 'solid' }, faces: ['n1.top'], sketches: [2], depth: 3, mode: 'emboss', clearance: 0.2 });

  const prHtml = renderToStaticMarkup(createElement(NodeEditor, {
    nodes: reliefDoc.nodes,
    index: 3,
    parameters: reliefDoc.parameters,
    doc: reliefDoc,
    onApply: () => {},
    onClose: () => {},
    onRefuse: () => {},
  }));
  assert.match(prHtml, /Operation/);
  assert.match(prHtml, /Depth/);
  assert.match(prHtml, /Clearance/);

  let weldDoc: StudioDoc = emptyDoc();
  weldDoc = withNode(weldDoc, {
    kind: 'frame',
    points: [[0, 0, 0], [300, 0, 0]],
    segments: [[0, 1]],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 0 },
  });
  weldDoc = withNode(weldDoc, {
    kind: 'weld-bead',
    frame: 0,
    on: { member: 0, end: 'end' },
    leg: 3,
  });
  const wbHtml = renderToStaticMarkup(createElement(NodeEditor, {
    nodes: weldDoc.nodes,
    index: 1,
    parameters: weldDoc.parameters,
    doc: weldDoc,
    onApply: () => {},
    onClose: () => {},
    onRefuse: () => {},
  }));
  assert.match(wbHtml, /Leg size/);
  assert.match(wbHtml, /Member end/);
  assert.match(wbHtml, /Inner bore fillet/);
});
