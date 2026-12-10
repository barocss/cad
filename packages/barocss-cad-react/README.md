# @barocss/cad-react

Headless declarative JSX CAD compiler and embeddable React CAD SDK for BaroCSS.

## Compatibility

Requires React and React DOM **`^19.0.0`** (`peerDependencies`). Add `"@barocss/cad-react": "workspace:*"` in a workspace consumer.

## Entry points

| Import | Purpose |
| --- | --- |
| `@barocss/cad-react/dsl` | **Headless JSX CAD compiler** (`compileCadElement`, `evaluateCadElement`) running in pure Node, Workers, and AI sandboxes without DOM/jsdom. Supports `Part`, `Box`, `Cylinder`, `Extrude`, `Revolve`, `Hole`, `Union`, `Difference`, `Intersect`, `Translate`, `Rotate`, `Fillet`, `Chamfer`, `Shell`, `LinearPattern`, and `CircularPattern`. |
| `@barocss/cad-react/sdk` | **Embeddable React CAD SDK**: `useCadDocument`, `useCadSelection`, `<CadDrawing />` (2D HLR SVG via `@barocss/cad-projection`), and `<CadViewport />` (3D WebGPU host via `@barocss/viewer`). |
| `@barocss/cad-react` | Legacy synchronous React `<Part>` components and `CompositionCompiler` (retained for backward compatibility). |
| `@barocss/cad-react/engine` | `ModelHost` and contracts for a host-supplied engine. |
| `@barocss/cad-react/viewer` | `ExistingViewerHost` adapter for displaying result meshes. |

## Headless JSX CAD (`@barocss/cad-react/dsl`)

Compile and evaluate parametric JSX parts directly into `@barocss/cad` `CadPartDocument` and exact B-rep geometry with zero DOM dependencies:

```tsx
import {
  Part, Box, Fillet, Shell, Hole, evaluateCadElement, param,
} from '@barocss/cad-react/dsl';

const snapshot = evaluateCadElement(
  <Part parameters={{ width: 60, depth: 40, height: 20 }}>
    <Hole center={[30, 20]} radius={4}>
      <Shell thickness={2} openFaces={['+z']}>
        <Fillet radius={3} selector={{ along: 'z' }}>
          <Box width={param('width')} depth={param('depth')} height={param('height')} />
        </Fillet>
      </Shell>
    </Hole>
  </Part>,
);
```

## Embeddable React CAD SDK (`@barocss/cad-react/sdk`)

```tsx
import {
  useCadDocument,
  useCadSelection,
  CadDrawing,
  CadViewport,
} from '@barocss/cad-react/sdk';

export function PartInspector({ initialDoc }) {
  const { snapshot, setParameter, undo, redo } = useCadDocument(initialDoc);
  const selection = useCadSelection();
  return (
    <>
      <CadViewport
        snapshot={snapshot}
        width={640}
        height={480}
        autoFit
        fallbackTo2D
        budget="production"
        onPick={hit => console.log(hit?.ref)}
      />
      <CadDrawing snapshot={snapshot} view="iso" hiddenLines width={500} height={400} />
    </>
  );
}
```

`<CadViewport />` automatically falls back to `<CadDrawing view="iso" hiddenLines />` when WebGPU is unavailable (`fallbackTo2D={true}`), keeps the WebGPU context alive across theme/background and `interactive` toggles, and defaults snapshot uploads to the `'production'` display-mesh budget.

## Scripts

```sh
pnpm --filter @barocss/cad-react build:library
pnpm --filter @barocss/cad-react test
pnpm --filter @barocss/cad-react test:types
pnpm --filter @barocss/cad-react type-check
pnpm --filter @barocss/cad-react lint
```

[Component catalog](https://github.com/barocss/cad/blob/main/apps/library-docs/docs/packages/cad-react/components.md) · [Engine and Viewer setup](https://github.com/barocss/cad/blob/main/apps/library-docs/docs/packages/cad-react/engine-viewer.md) · [Examples](https://github.com/barocss/cad/tree/main/packages/barocss-cad-react/examples) · [License](LICENSE)
