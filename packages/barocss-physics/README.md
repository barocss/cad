# @barocss/physics

**CAD Engineering Verification Engine** for assembly kinematics, clearance, and stability verification, built on top of a renderer-independent fixed-step rigid-body solver.

> **Architectural Scope Pivot ([#893](https://github.com/barocss/cad/issues/893)):** `@barocss/physics` is focused on AI-native CAD engineering verification (`@barocss/physics/engineering`), CAD proxy admission (`@barocss/physics/cad-proxy`), and deterministic rigid-body simulation (`@barocss/physics`, `@barocss/physics/replay`). Game-engine and visual-effects modules (`character-controller` / `capsule-query`, `cloth`, `fluid`) and indefinite stationary cube-stack proofs (`rigid-stationary-cube-stack-v1`) are **frozen / legacy** — their existing exports remain intact for backwards compatibility, but no new features will be added to them.

## Active Engineering Surface

| Import | Status | Purpose |
| --- | --- | --- |
| `@barocss/physics/engineering` | **Active** | CAD assembly stability (`checkAssemblyStability`), articulated motion clearance (`checkMotionClearance`), and datum-plane drop/settle verification (`simulateDropSettle`). Integrates directly with `@barocss/cad` `brepMassProperties` and `tessellateBrep`. |
| `@barocss/physics/cad-proxy` | **Active** | Admit supported CAD geometry as collision proxies and derive rigid poses. |
| `@barocss/physics` | **Active (rigid core)** | Create a deterministic fixed-step `PhysicsWorld` and read accepted rigid-body states. |
| `@barocss/physics/replay` | **Active** | Record, serialize, restore, and continue a supported rigid-body world. |

### Frozen / Legacy Surface (Backwards-Compatible Only)

- **Character controller & upright capsule query** (`createUprightCapsuleController`, `createUprightCapsuleQuery` on root export)
- **Visual cloth & fluid profiles** (`cloth-*`, `fluid-*` profiles and `src/cloth/*`, `src/fluid/*`)
- **Stationary cube-stack proofs** (`rigid-stationary-cube-stack-v1` and `src/stack/*`)

## Engineering Verification Quick Start

```ts
import {
  checkAssemblyStability,
  checkMotionClearance,
  simulateDropSettle,
} from '@barocss/physics/engineering';

const stability = checkAssemblyStability({
  bodies: [
    { id: 'base', massKg: 2.0, comMM: [50, 50, 20] },
    { id: 'arm', massKg: 1.5, comMM: [120, 50, 80] },
  ],
  supportPointsMM: [
    [0, 0, 0],
    [100, 0, 0],
    [100, 100, 0],
    [0, 100, 0],
  ],
});
// stability.stable, stability.marginMM, stability.tippingDirection, stability.tippingEdge
```

All `@barocss/physics/engineering` entrypoints accept CAD-native millimetres (`mm`) and kilograms (`kg`) — or `@barocss/cad` `Brep` solids with material density (`g/cm³` or `kg/m³`) via `brepMassProperties` — and handle SI conversion internally when invoking `createPhysicsWorld`.

## Low-Level Rigid-Body World

Add `"@barocss/physics": "workspace:*"` to a workspace consumer. Start with a complete `PhysicsModel` from the [free-body example](https://github.com/barocss/cad/blob/main/apps/library-docs/samples/physics-docs.test.mjs) and select a profile that supports your inputs.

```ts
import { createPhysicsWorld, type PhysicsModel } from '@barocss/physics';

export function stepOnce(model: PhysicsModel) {
  const world = createPhysicsWorld(model, {
    profile: 'rigid-discrete-v1',
    fixedStepSeconds: 1 / 120,
    broadPhase: 'direct',
  });

  try {
    return world.step();
  } finally {
    world.dispose();
  }
}
```

The low-level world uses SI inputs: metres, kilograms, seconds, and radians. Keep CAD-to-SI conversion at the host boundary or use `@barocss/physics/engineering` / `@barocss/physics/cad-proxy`.

```sh
pnpm --filter @barocss/physics build:library
pnpm --filter @barocss/physics type-check
pnpm --filter @barocss/physics test
```

[Profiles and lifecycle](https://github.com/barocss/cad/blob/main/apps/library-docs/docs/packages/physics/profiles-and-lifecycle.md) · [Host integration](https://github.com/barocss/cad/blob/main/apps/library-docs/docs/packages/physics/host-integration.md) · [Examples](https://github.com/barocss/cad/tree/main/examples) · [License](LICENSE)
