// Pure lexical-closure composition root tying the mutually recursive assembly/flatten/occurrence/face/mate/edit/flexible cores without runtime SCCs or global mutable state.
import { createFlattenCore } from '../engine/flattenCore';
import { createOccurrencesCore } from '../engine/occurrencesCore';
import { createTablesFor, tableOf } from './facesCore';
import { createMatesSolver } from './matesCore';
import { createEditCore } from './editCore';
import { createFlexibleCore } from './flexibleCore';
import { instanceRigidity, isExplicitlyRigidInstance, isFlexibleInstance, linkOfPart, savedInstanceOf } from '../engine/instanceRigidity';

export { instanceRigidity, isExplicitlyRigidInstance, isFlexibleInstance, linkOfPart, savedInstanceOf };
export type { FlexibleSolveOutput, FlexibleTermInput, InstanceJoint, InstanceJoints, SetInstanceJointsOptions, SetInstanceRigidityOptions } from './flexibleCore';

const flattenCore = createFlattenCore(inst => flexible.bodyDocOf(inst));
const occurrencesCore = createOccurrencesCore(flattenCore.flattenPlan);
const tablesFor = createTablesFor({
  bodyDocOf: inst => flexible.bodyDocOf(inst),
  flatOf: occurrencesCore.flatOf,
  pathTable: occurrencesCore.pathTable,
});
const matesCore = createMatesSolver({
  isFlexibleChildPart: (inst, part) => flexible.isFlexibleChildPart(inst, part),
  reposeFlexibleFace: (inst, part, faceAtQ0, q) => flexible.reposeFlexibleFace(inst, part, faceAtQ0, q),
  unposeFlexibleFace: (inst, part, face) => flexible.unposeFlexibleFace(inst, part, face),
  subassemblyTreeOf: sub => flexible.subassemblyTreeOf(sub),
  solveFlexibleOccurrenceMates: params => flexible.solveFlexibleOccurrenceMates(params),
});
const editCore = createEditCore({
  solveAssembly: matesCore.solveAssembly,
  tablesFor,
  tableOf,
  flatOf: occurrencesCore.flatOf,
  faceOriginOf: occurrencesCore.faceOriginOf,
  isFlexibleChildPart: (inst, part) => flexible.isFlexibleChildPart(inst, part),
  captureLinkHome: matesCore.captureLinkHome,
});
const flexible = createFlexibleCore({
  solveDoc: editCore.solveDoc,
  tablesFor,
});

export const assemblyRuntime = {
  flattenCore,
  occurrencesCore,
  tablesFor,
  matesCore,
  editCore,
  flexible,
};

export const {
  subassemblyTreeOf,
  instanceJointsOf,
  jointsOfInstance,
  poseOf,
  bodyDocOf,
  setInstanceRigidity,
  setInstanceJoints,
  jointProblemsOf,
  isFlexibleChildPart,
  transformFace,
  unposeFlexibleFace,
  reposeFlexibleFace,
  solveFlexibleOccurrenceMates,
} = flexible;
