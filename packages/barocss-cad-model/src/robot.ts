// Curated domain entrypoint (`@barocss/cad-model/robot`): robot joints, kinematics, dynamics, motion, sweep, workspace, preview, and URDF/MJCF outputs.
export * from './robot/joints';
export * from './robot/fk';
export * from './robot/inertia';
export * from './robot/dynamics';
export * from './robot/actuators';
export * from './robot/motion';
export * from './robot/sweep';
export * from './robot/workspace';
export * from './robot/preview';
export * from './robot/units';
export * from './robot/reports';
export * from './robot/urdf';
export * from './robot/urdfCheck';
export * from './robot/mjcfCheck';
export type { Motion } from './robot/motion';
export { motionOf } from './robot/motion';
export type { Motion as RigidMotion } from './robot/fk';
export { motionOf as jointMotionOf } from './robot/joints';
