import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addAnimationTrack,
  buildComposerStepManual,
  createAnimationTimeline,
  evaluateTimelineAt,
  renderComposerManualSvg,
} from '../src/assembly/animationTimeline.ts';

test('animation timeline interpolates explode and camera tracks across easing curves', () => {
  let timeline = createAnimationTimeline('explode-demo', 4, 30);
  timeline = addAnimationTrack(timeline, {
    id: 'lid-explode',
    targetId: 'lid',
    kind: 'explode',
    keyframes: [
      { timeS: 0, value: 0, easing: 'linear' },
      { timeS: 2, value: 80, easing: 'ease-out' },
      { timeS: 4, value: 120 },
    ],
  });
  timeline = addAnimationTrack(timeline, {
    id: 'cam-yaw',
    targetId: 'camera-main',
    kind: 'camera',
    keyframes: [
      { timeS: 0, value: 0, easing: 'ease-in-out' },
      { timeS: 4, value: 90 },
    ],
  });

  const start = evaluateTimelineAt(timeline, 0);
  assert.equal(start.frameIndex, 0);
  assert.equal(start.values['lid-explode'], 0);
  assert.equal(start.values['cam-yaw'], 0);

  const mid = evaluateTimelineAt(timeline, 1);
  assert.equal(mid.frameIndex, 30);
  assert.equal(mid.values['lid-explode'], 40);
  assert.ok(mid.values['cam-yaw'] > 0 && mid.values['cam-yaw'] < 45);

  const clamped = evaluateTimelineAt(timeline, 10);
  assert.equal(clamped.timeS, 4);
  assert.equal(clamped.frameIndex, 120);
  assert.equal(clamped.values['lid-explode'], 120);
  assert.equal(clamped.values['cam-yaw'], 90);
});

test('Composer manual computes delta part callouts and renders vector SVG sheets', () => {
  const steps = [
    {
      stepNumber: 1,
      title: 'Place base housing',
      partIds: ['housing'],
      explodeOffsetMM: [0, 0, 0] as const,
    },
    {
      stepNumber: 2,
      title: 'Install lid and fasteners',
      partIds: ['housing', 'lid', 'bolt-m6'],
      explodeOffsetMM: [0, 0, 50] as const,
      torqueNm: 12,
      toolLabel: '5mm Hex Key',
    },
  ];

  const cards = buildComposerStepManual(steps);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0].deltaPartIds, ['housing']);
  assert.deepEqual(cards[1].deltaPartIds, ['lid', 'bolt-m6']);
  assert.deepEqual(cards[1].callouts[0].arrowDir, [0, 0, 1]);

  const svg = renderComposerManualSvg(steps, 'Gearbox Assembly');
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('Gearbox Assembly'));
  assert.ok(svg.includes('5mm Hex Key'));
  assert.ok(svg.includes('12 N·m'));
  assert.ok(svg.includes('2.1 lid'));
  assert.ok(svg.endsWith('</svg>'));
});

test('timeline rejects invalid durations, duplicate tracks, and out-of-range keyframes', () => {
  assert.throws(() => createAnimationTimeline('bad', 0), /positive/);
  const tl = createAnimationTimeline('ok', 2, 24);
  assert.throws(
    () =>
      addAnimationTrack(tl, {
        id: 't1',
        targetId: 'part',
        kind: 'mate',
        keyframes: [{ timeS: 3, value: 1 }],
      }),
    /out of range/,
  );
  const withTrack = addAnimationTrack(tl, {
    id: 't1',
    targetId: 'part',
    kind: 'mate',
    keyframes: [{ timeS: 0, value: 0 }],
  });
  assert.throws(
    () =>
      addAnimationTrack(withTrack, {
        id: 't1',
        targetId: 'part',
        kind: 'mate',
        keyframes: [{ timeS: 1, value: 1 }],
      }),
    /duplicate track id/,
  );
});
