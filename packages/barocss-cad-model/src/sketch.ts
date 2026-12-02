// Curated domain entrypoint (`@barocss/cad-model/sketch`): sketch types, planes, profiles, loops, rules, selection, and DXF import.
export * from './sketch/types';
export * from './sketch/loops';
export * from './sketch/plane';
export * from './sketch/rules';
export * from './sketch/profile';
export * from './sketch/reopen';
export * from './sketch/select';
export * from './sketch/settle';
export * from './sketch/osnap';
export * from './sketch/trim';
export * from './sketch/dxfRead';
export * from './sketch/equationCurve';
export * from './sketch/explodeText';
export * from './sketch/traceImage';
export { drivingDimensions, drivingValue } from './sketch/outlineFields';
export * from './sketch/offset';
export * from './sketch/offsets';
export { nextIdOf, sidesOf, withIds } from './sketch/entityIds';
