import type { DrivenSketchNode, SketchNode } from '../doc/types';

export type DrivenSketchResolver = (
  node: DrivenSketchNode,
  params: Readonly<Record<string, number>>,
) => SketchNode;

let registeredResolver: DrivenSketchResolver | null = null;

/**
 * Registers the layer-2 driven-sketch solver for layer-1 engine consumers
 * (inversion of control avoiding upward engine -> sketch dependencies).
 */
export function registerDrivenSketchResolver(resolver: DrivenSketchResolver): void {
  registeredResolver = resolver;
}

export function getDrivenSketchResolver(): DrivenSketchResolver | null {
  return registeredResolver;
}
