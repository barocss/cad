import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DockTab,
  DockTabs,
  Input,
  InspectorAccordion,
  InspectorSection,
  MetricCard,
  MetricGrid,
  NativeSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  ToggleGroup,
  ToggleGroupItem,
  TogglePill,
  TogglePillBar,
  ToolIconButton,
  UnitInput,
  cn,
} from '../src/index';

test('cn merges Tailwind classes deterministically with last-win override', () => {
  assert.equal(cn('px-2 py-1', 'px-4', false && 'hidden', undefined), 'py-1 px-4');
});

test('Button renders semantic button, variant/size slots, focus-visible ring, and asChild slot', () => {
  const html = renderToStaticMarkup(
    <Button variant="destructive" size="xs" disabled>Delete</Button>,
  );
  assert.match(html, /data-slot="button"/);
  assert.match(html, /bg-destructive/);
  assert.match(html, /focus-visible:ring-2/);
  assert.match(html, /disabled=""/);

  const linkHtml = renderToStaticMarkup(
    <Button asChild variant="ghost"><a href="#help">Docs</a></Button>,
  );
  assert.match(linkHtml, /^<a /);
  assert.match(linkHtml, /href="#help"/);
});

test('ToolIconButton defaults to type="button" and reflects idle/on/off states with aria-pressed', () => {
  const html = renderToStaticMarkup(
    <ToolIconButton state="on" aria-label="Section view" aria-pressed={true}>S</ToolIconButton>,
  );
  assert.match(html, /data-slot="tool-button"/);
  assert.match(html, /type="button"/);
  assert.match(html, /aria-label="Section view"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /focus-visible:ring-1/);
});

test('UnitInput wires accessible aria-describedby to inline unit badge and exposes invalid/disabled states', () => {
  const html = renderToStaticMarkup(
    <UnitInput aria-label="Extrude depth" defaultValue="24.5" unit="mm" invalid />,
  );
  assert.match(html, /data-slot="unit-input"/);
  assert.match(html, /data-invalid="true"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /inputMode="decimal"/i);
  assert.match(html, /tabular-nums/);
  const badgeIdMatch = html.match(/id="([^"]+-unit)"/);
  assert.ok(badgeIdMatch, 'expected generated unit badge id');
  assert.match(html, new RegExp(`aria-describedby="[^"]*${badgeIdMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(html, />mm<\/span>/);
});

test('Input, NativeSelect, and Badge expose focus-visible rings and semantic data-slot markers', () => {
  const inputHtml = renderToStaticMarkup(<Input aria-label="Part name" placeholder="Bracket" />);
  assert.match(inputHtml, /data-slot="input"/);
  assert.match(inputHtml, /focus-visible:ring-2/);

  const selectHtml = renderToStaticMarkup(
    <NativeSelect aria-label="Drawing standard" defaultValue="iso">
      <option value="iso">ISO</option>
      <option value="asme">ASME</option>
    </NativeSelect>,
  );
  assert.match(selectHtml, /data-slot="native-select"/);
  assert.match(selectHtml, /aria-label="Drawing standard"/);

  const badgeHtml = renderToStaticMarkup(<Badge variant="warn">3 issues</Badge>);
  assert.match(badgeHtml, /data-slot="badge"/);
  assert.match(badgeHtml, /3 issues/);
});

test('Table, Collapsible, and ToggleGroup render accessible ARIA structures', () => {
  const tableHtml = renderToStaticMarkup(
    <Table>
      <TableHeader>
        <TableRow><TableHead>Feature</TableHead><TableHead>Status</TableHead></TableRow>
      </TableHeader>
      <TableBody>
        <TableRow><TableCell>Extrude 1</TableCell><TableCell>OK</TableCell></TableRow>
      </TableBody>
    </Table>,
  );
  assert.match(tableHtml, /<table/);
  assert.match(tableHtml, /<th/);
  assert.match(tableHtml, /Extrude 1/);

  const collapsibleHtml = renderToStaticMarkup(
    <Collapsible defaultOpen>
      <CollapsibleTrigger>Details</CollapsibleTrigger>
      <CollapsibleContent>Hidden content</CollapsibleContent>
    </Collapsible>,
  );
  assert.match(collapsibleHtml, /aria-expanded="true"/);
  assert.match(collapsibleHtml, /Hidden content/);

  const toggleHtml = renderToStaticMarkup(
    <ToggleGroup type="single" defaultValue="mm" aria-label="Units">
      <ToggleGroupItem value="mm">mm</ToggleGroupItem>
      <ToggleGroupItem value="in">in</ToggleGroupItem>
    </ToggleGroup>,
  );
  assert.match(toggleHtml, /role="radiogroup"/);
  assert.match(toggleHtml, /role="radio"/);
  assert.match(toggleHtml, /aria-checked="true"/);
  assert.match(toggleHtml, /aria-label="Units"/);
});

test('CAD Inspector primitives render semantic tabs, metric grids, toggle pills, and accordions', () => {
  const html = renderToStaticMarkup(
    <div>
      <DockTabs aria-label="Inspector sections">
        <DockTab active cadTabId="inspect">Properties</DockTab>
        <DockTab cadTabId="display" badge={2}>Display</DockTab>
      </DockTabs>
      <InspectorSection title="Material & Mass" meta={<span>2.7 g/cm³</span>}>
        <MetricGrid>
          <MetricCard label="Mass" value="43.2 g" />
          <MetricCard label="Bounds" value="64 × 32 × 8 mm" wide />
        </MetricGrid>
        <TogglePillBar aria-label="Body visibility">
          <TogglePill label="Visible" checked onChange={() => {}} />
          <TogglePill label="Ghost" checked={false} onChange={() => {}} />
        </TogglePillBar>
        <InspectorAccordion summary="Inertia details">
          <span>Ixx 100</span>
        </InspectorAccordion>
      </InspectorSection>
    </div>,
  );
  assert.match(html, /role="tablist"/);
  assert.match(html, /data-cad-tab="inspect"/);
  assert.match(html, /data-slot="dock-tab-badge"[^>]*>2</);
  assert.match(html, /data-slot="metric-card" data-wide="true"/);
  assert.match(html, /data-slot="toggle-pill" data-state="on"/);
  assert.match(html, /data-slot="inspector-accordion"/);
});
