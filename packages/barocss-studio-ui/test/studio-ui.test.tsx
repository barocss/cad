import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  Badge,
  Button,
  CheckboxField,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ColorField,
  ColorSwatchGrid,
  DockTab,
  DockTabs,
  EmptyState,
  FieldRow,
  FloatingBar,
  Input,
  InspectorAccordion,
  InspectorSection,
  Kbd,
  KpiGrid,
  MetricCard,
  MetricGrid,
  NativeSelect,
  PanelCard,
  PanelHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
  PropertyRow,
  ReportExportBar,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SliderField,
  StatusBanner,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  TogglePill,
  TogglePillBar,
  ToolIconButton,
  TreeRow,
  UnitInput,
  Vec3Input,
  cn,
  formatReportCsv,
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

test('CAD Field, Panel, and KPI primitives render accessible controls, status roles, and CSV output', () => {
  const html = renderToStaticMarkup(
    <PanelCard variant="inset">
      <PanelHeader title="Send to Slicer" badge={<Badge>3MF</Badge>} />
      <FieldRow label="Package" htmlFor="pkg">
        <NativeSelect id="pkg" defaultValue="3mf">
          <option value="3mf">Component 3MF (.3mf)</option>
        </NativeSelect>
      </FieldRow>
      <PropertyRow label="Min Safety Factor" value="2.45×" tone="ok" />
      <CheckboxField label="Auto-launch URI" checked={false} onChange={() => {}} />
      <SliderField label="Roughness" value={0.6} min={0} max={1} step={0.01} onValueChange={() => {}} />
      <ColorField label="Colour" value="#3b82f6" showHex onValueChange={() => {}} />
      <StatusBanner tone="danger">Solver failed to converge.</StatusBanner>
      <KpiGrid
        metrics={[
          { id: 'sf', label: 'Safety', value: '2.45×', badge: 'PASS', tone: 'ok' },
          { id: 'vm', label: 'Von Mises', value: '42.1 MPa', tone: 'neutral' },
        ]}
        columns={2}
      />
      <ReportExportBar
        scopeLabel="simulate"
        scopeId="simulate"
        jsonFilename="fea.json"
        csvFilename="fea.csv"
        buildJson={() => ({ ok: true })}
        buildCsv={() => 'a,b\n1,2\n'}
      />
    </PanelCard>,
  );
  assert.match(html, /data-slot="panel-card" data-variant="inset"/);
  assert.match(html, /data-slot="panel-header"/);
  assert.match(html, /data-slot="field-row"/);
  assert.match(html, /data-slot="property-row" data-tone="ok"/);
  assert.match(html, /data-slot="checkbox-field"/);
  assert.match(html, /data-slot="slider-field"/);
  assert.match(html, /data-slot="color-field"/);
  assert.match(html, /role="alert" data-slot="status-banner" data-tone="danger"/);
  assert.match(html, /data-slot="kpi-grid"/);
  assert.match(html, /data-kpi-card="sf" data-kpi-tone="ok"/);
  assert.match(html, /data-slot="report-export-bar" data-workspace-report-export="simulate"/);
  assert.equal(formatReportCsv([{ metric: 'SF', value: '2.45,ok' }]), 'metric,value\nSF,"2.45,ok"\n');
});

test('Radix Select renders accessible combobox trigger and custom-chevron NativeSelect matches tokens', () => {
  const html = renderToStaticMarkup(
    <div>
      <Select defaultValue="3mf">
        <SelectTrigger aria-label="Slicer package format">
          <SelectValue placeholder="Choose format">Component 3MF (.3mf)</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="3mf">Component 3MF (.3mf)</SelectItem>
          <SelectItem value="stl">Oriented STL (.stl)</SelectItem>
        </SelectContent>
      </Select>
      <NativeSelect aria-label="Material" defaultValue="al6061">
        <option value="al6061">Aluminum 6061-T6</option>
      </NativeSelect>
    </div>,
  );
  assert.match(html, /role="combobox"/);
  assert.match(html, /data-slot="select-trigger"/);
  assert.match(html, /aria-label="Slicer package format"/);
  assert.match(html, /Component 3MF \(\.3mf\)/);
  assert.match(html, /data-slot="native-select"/);
});

test('Foundation primitives (Popover, Textarea, Kbd, SearchInput, EmptyState, StatusPill) render accessible markup', () => {
  const html = renderToStaticMarkup(
    <div>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="xs" variant="outline">Options</Button>
        </PopoverTrigger>
        <PopoverContent>Popover body</PopoverContent>
      </Popover>
      <SearchInput value="bracket" onChange={() => {}} onClear={() => {}} placeholder="Filter bodies" />
      <SearchInput value="" onChange={() => {}} shortcut="⌘K" placeholder="Search commands" />
      <Textarea variant="code" aria-label="WGSL shader" defaultValue="@fragment fn main() {}" />
      <EmptyState title="No selection" description="Click any body or face in the viewport." action={<Kbd>Esc</Kbd>} />
      <StatusPill tone="ok" dot>PASS</StatusPill>
    </div>,
  );
  assert.match(html, /data-slot="popover-trigger"/);
  assert.match(html, /data-slot="search-input"/);
  assert.match(html, /aria-label="Clear search"/);
  assert.match(html, /data-slot="kbd"[^>]*>⌘K</);
  assert.match(html, /data-slot="textarea" data-variant="code"/);
  assert.match(html, /data-slot="empty-state"/);
  assert.match(html, /data-slot="status-pill" data-tone="ok"/);
});

test('CAD Workbench primitives (Vec3Input, TreeRow, ColorSwatchGrid, FloatingBar) render semantic CAD markup', () => {
  const html = renderToStaticMarkup(
    <div>
      <Vec3Input
        label="Position"
        unit="mm"
        ariaLabelPrefix="Offset"
        value={[10, 20, 30]}
        onChange={() => {}}
      />
      <TreeRow label="Bracket Body" meta="solid" depth={1} selected expandable expanded onSelect={() => {}} />
      <ColorSwatchGrid
        swatches={['#c7cbd1', '#3b82f6']}
        value="#3b82f6"
        allowReset
        showCustomPicker
        onSelect={() => {}}
        onReset={() => {}}
      />
      <FloatingBar tone="ok" density="compact">
        <span>Proposal ready</span>
      </FloatingBar>
    </div>,
  );
  assert.match(html, /data-slot="vec3-input"/);
  assert.match(html, /aria-label="Offset X"/);
  assert.match(html, /data-axis="z"/);
  assert.match(html, /role="treeitem"[^>]*aria-selected="true"/);
  assert.match(html, /data-slot="color-swatch-grid"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /data-slot="floating-bar" data-tone="ok" data-density="compact"/);
});
