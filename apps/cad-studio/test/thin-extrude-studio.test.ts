import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import { commands } from '@barocss/cad-model/app';
import { paletteList } from '../src/ui/paletteList';
import { iconFor } from '../src/ui/featureIcon';
import { commandIconName } from '../src/ui/commandIcons';
import { commandNumberRule, historyNumberRule } from '../src/app/featureNumberInput';
import { commandLaunchContext } from '../src/app/commandLaunchContext';

test('thin-extrude is registered in Studio palette, icons, auto-finish launch, and numeric input validation', () => {
  const cmd = commands.find(c => c.id === 'thin-extrude');
  assert.ok(cmd);
  assert.equal(commandIconName(cmd.id, cmd.icon), 'cad-thin-extrude');

  assert.equal(commandNumberRule('thin-extrude', 'wallThickness'), 'positive');
  assert.equal(commandNumberRule('thin-extrude', 'h'), 'nonzero');
  assert.equal(commandNumberRule('thin-extrude', 'height2'), 'nonnegative-mm');

  const doc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch' as const, profile: 'polygon' as const, points: [[0, 0], [30, 0]] as [number, number][], closed: false as const },
      { kind: 'thin-extrude' as const, sketch: 0, wallThickness: 3, extent: 'blind' as const, height: 10 },
    ],
  };
  assert.equal(iconFor(doc.nodes[1]), 'cad-thin-extrude');
  assert.equal(historyNumberRule(doc.nodes, 1, 'wallThickness'), 'positive');
  assert.equal(historyNumberRule(doc.nodes, 1, 'h'), 'nonzero');

  const selection = { faces: [], edges: [], bodies: [] };
  const ctx = { doc: emptyDoc(), bodies: [], selection };
  const items = paletteList('Thin extrude', ctx, commands, { hasGeometry: true });
  const thinEntry = items.find(i => i.c.id === 'thin-extrude');
  assert.ok(thinEntry && thinEntry.a.ok);

  const launchCtx = commandLaunchContext({
    command: cmd,
    ctx,
    doc,
    shownDoc: doc,
    selection,
    hasDirectSelection: false,
    nativePlaneReady: false,
    snapStep: 1,
  });
  assert.ok(launchCtx);
});
