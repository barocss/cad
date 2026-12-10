import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ScrollArea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  UnitInput,
} from '../src/index';

test('Command palette renders accessible searchbox, listbox, and items (#2885)', () => {
  const html = renderToStaticMarkup(
    <Command>
      <CommandInput placeholder="Search CAD tools…" />
      <CommandList>
        <CommandEmpty>No matching tools.</CommandEmpty>
        <CommandItem value="extrude">Extrude</CommandItem>
        <CommandItem value="fillet">Fillet</CommandItem>
      </CommandList>
    </Command>,
  );
  assert.match(html, /Search CAD tools/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /Extrude/);
  assert.match(html, /Fillet/);
});

test('ScrollArea renders viewport wrapper and preserves child content (#2885)', () => {
  const html = renderToStaticMarkup(
    <ScrollArea className="h-40">
      <div>History node 1</div>
    </ScrollArea>,
  );
  assert.match(html, /History node 1/);
  assert.match(html, /h-40/);
});

test('TooltipProvider and TooltipTrigger render accessible trigger cleanly in SSR (#2885)', () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button">Fit view</button>
        </TooltipTrigger>
        <TooltipContent>Fit all bodies (F)</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  assert.match(html, /Fit view/);
  assert.match(html, /data-state="closed"/);
});

test('Dialog and DropdownMenu triggers render semantic ARIA trigger attributes in SSR (#2885)', () => {
  const menuHtml = renderToStaticMarkup(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button">Export</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>CAD Formats</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem>STEP (.step)</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  assert.match(menuHtml, /Export/);
  assert.match(menuHtml, /aria-haspopup="menu"/);

  const dialogClosedHtml = renderToStaticMarkup(
    <Dialog open={false}>
      <DialogContent>
        <DialogTitle>Export STEP</DialogTitle>
        <DialogDescription>Choose AP214 or AP242 schema.</DialogDescription>
        <DialogClose>Close</DialogClose>
      </DialogContent>
    </Dialog>,
  );
  assert.equal(dialogClosedHtml, '', 'closed Dialog should render empty portal markup');
});

test('UnitInput merges external aria-describedby and disabled state cleanly (#2885)', () => {
  const html = renderToStaticMarkup(
    <UnitInput
      aria-label="Fillet radius"
      aria-describedby="radius-hint"
      unit="mm"
      defaultValue="3"
      disabled
    />,
  );
  assert.match(html, /aria-describedby="radius-hint [^"]+-unit"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /data-disabled="true"/);
});
