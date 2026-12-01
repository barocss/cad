import * as React from 'react';
import {
  Part,
  Box,
  Cylinder,
  Rectangle,
  Circle,
  Profile,
  Outer,
  Voids,
  Draft,
  Mirror,
  Split,
  Loft,
  LoftSection,
  Sweep,
  Rib,
  compileCadElement,
  evaluateCadElement,
  param,
  type CadFaceSelector,
  type CadDraftPull,
  type CadMirrorPlane,
  type CadSweepCurvePath,
} from '../../src/dsl.js';

const faceSelector: CadFaceSelector = {
  facing: ['+x', '-x'],
  planar: true,
  sortBy: 'z',
  first: 2,
};

const draftPull: CadDraftPull = '+z';
const mirrorPlane: CadMirrorPlane = 'yz';

const nurbsRail: CadSweepCurvePath = {
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [[0, 0, 0], [0, 0, 20]],
  weights: [1, 1],
};

const drafted = (
  <Part parameters={{ H: 20, N: 0, cut: 10, top: 18, len: 25 }}>
    <Draft angle={5} pull={draftPull} neutral={param('N')} selector={faceSelector}>
      <Mirror plane={mirrorPlane} keep at={10}>
        <Rib min={[0, 5, 2]} max={[15, 8, param('top')]}>
          <Box width={20} depth={20} height={param('H')} />
        </Rib>
      </Mirror>
    </Draft>
  </Part>
);

const draftedByCallback = (
  <Draft angle={-4} pull={[0, 0, 1]} select={q => q.faces().curved().names()}>
    <Cylinder radius={10} height={15} />
  </Draft>
);

const splitByAxis = (
  <Split axis="x" at={10}>
    <Box width={20} depth={20} height={10} />
  </Split>
);

const splitByNormal = (
  <Split normal={[1, 1, 0]} at={20}>
    <Box width={20} depth={20} height={10} />
  </Split>
);

const loftZ = (
  <Loft smooth>
    <LoftSection z={0}>
      <Rectangle min={[-10, -10]} max={[10, 10]} />
    </LoftSection>
    <LoftSection z={10}>
      <Circle center={[0, 0]} radius={8} />
    </LoftSection>
    <LoftSection z={20}>
      <Circle center={[0, 0]} radius={5} />
    </LoftSection>
  </Loft>
);

const loftFramed = (
  <Loft>
    <LoftSection frame={{ origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }}>
      <Rectangle min={[-10, -10]} max={[10, 10]} />
    </LoftSection>
    <LoftSection frame={{ origin: [0, 0, 20], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }}>
      <Rectangle min={[-6, -6]} max={[6, 6]} />
    </LoftSection>
  </Loft>
);

const steppedSweep = (
  <Sweep
    path={[
      { kind: 'straight', length: 20 },
      { kind: 'bend', radius: 12, angle: 90, toward: 'x' },
      { kind: 'straight', length: 15 },
    ]}
  >
    <Circle center={[0, 0]} radius={3} />
  </Sweep>
);

const curveSweep = (
  <Sweep curve={nurbsRail} mode="exact-straight">
    <Profile>
      <Outer>
        <Rectangle min={[-5, -5]} max={[5, 5]} />
      </Outer>
      <Voids>
        <Circle center={[0, 0]} radius={2} />
      </Voids>
    </Profile>
  </Sweep>
);

// Negative type checks
// @ts-expect-error Draft requires angle
const badDraftNoAngle = <Draft faces={['f1']}><Box width={10} depth={10} height={10} /></Draft>;
// @ts-expect-error Mirror plane must be 'xy' | 'xz' | 'yz'
const badMirrorPlane = <Mirror plane="zz"><Box width={10} depth={10} height={10} /></Mirror>;
// @ts-expect-error Split cannot combine axis and normal
const badSplitBoth = <Split axis="x" normal={[1, 0, 0]} at={5}><Box width={10} depth={10} height={10} /></Split>;
// @ts-expect-error Split requires axis or normal
const badSplitNeither = <Split at={5}><Box width={10} depth={10} height={10} /></Split>;
// @ts-expect-error LoftSection cannot combine z and frame
const badLoftSectionBoth = <LoftSection z={0} frame={{ origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }}><Rectangle min={[0, 0]} max={[1, 1]} /></LoftSection>;
// @ts-expect-error Sweep cannot combine path and curve
const badSweepBoth = <Sweep path={[{ kind: 'straight', length: 10 }]} curve={nurbsRail}><Circle center={[0, 0]} radius={2} /></Sweep>;
// @ts-expect-error Sweep mode is only allowed with curve, not stepped path
const badSweepModeWithPath = <Sweep path={[{ kind: 'straight', length: 10 }]} mode="exact"><Circle center={[0, 0]} radius={2} /></Sweep>;
// @ts-expect-error Rib requires both min and max 3-tuples
const badRibMissingMax = <Rib min={[0, 0, 0]}><Box width={10} depth={10} height={10} /></Rib>;

const doc = compileCadElement(drafted);
const snap = evaluateCadElement(splitByAxis);

void [
  doc,
  snap,
  draftedByCallback,
  splitByNormal,
  loftZ,
  loftFramed,
  steppedSweep,
  curveSweep,
  badDraftNoAngle,
  badMirrorPlane,
  badSplitBoth,
  badSplitNeither,
  badLoftSectionBoth,
  badSweepBoth,
  badSweepModeWithPath,
  badRibMissingMax,
];
