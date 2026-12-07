import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { flattenModelTree } from '../src/ui/modelTree/modelTreeModel';

const baseInput = () => ({
  bodies: [{ key: 'b1' }, { key: 'b2' }, { key: 'b3' }, { key: 'b4' }],
  fresh: true,
  expandedBodies: new Set<string>(),
  bodySteps: () => [] as number[],
  planes: [],
  sketches: [],
  skeletons: [],
  instances: [],
  openPaths: new Set<string>(),
  singleSelectedInstance: null,
  cuts: [],
  direct: [],
});

describe('#1912 ModelTree collapsible body groups', () => {
  it('keeps ungrouped documents flat at level 2 for 100% backward compatibility', () => {
    const rows = flattenModelTree({ ...baseInput(), bodyGroupOf: () => undefined });
    assert.deepEqual(
      rows.map(r => [r.key, r.level]),
      [['head:bodies', 1], ['body:b1', 2], ['body:b2', 2], ['body:b3', 2], ['body:b4', 2]],
    );
  });

  it('groups bodies into collapsible folder rows at level 2 with members at level 3 and hides members when collapsed', () => {
    const groups = ['차체', '휠·브레이크', '차체', undefined];
    const expanded = flattenModelTree({
      ...baseInput(),
      bodyGroupOf: i => groups[i],
      collapsedBodyGroups: new Set<string>(),
    });
    assert.deepEqual(
      expanded.map(r => [r.key, r.level, r.expanded]),
      [
        ['head:bodies', 1, true],
        ['group:차체', 2, true],
        ['body:b1', 3, false],
        ['body:b3', 3, false],
        ['group:휠·브레이크', 2, true],
        ['body:b2', 3, false],
        ['body:b4', 2, false],
      ],
    );

    const collapsed = flattenModelTree({
      ...baseInput(),
      bodyGroupOf: i => groups[i],
      collapsedBodyGroups: new Set(['차체']),
    });
    assert.deepEqual(
      collapsed.map(r => [r.key, r.level, r.expanded]),
      [
        ['head:bodies', 1, true],
        ['group:차체', 2, false],
        ['group:휠·브레이크', 2, true],
        ['body:b2', 3, false],
        ['body:b4', 2, false],
      ],
    );
  });
});
