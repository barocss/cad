// Standard built-in connector envelope catalog (#4481) compatible with `ConnectorRow` in `./connector.js`.
//
// Each row cites its published mechanical specification (`source`) or explicitly sets `estimate: true`
// (never both, never neither) so `connectorRowProblem(row) === null` holds across the entire catalog.
// Dimensions are panel-cutout / mating-body envelope values in millimetres (mm).
import type { ConnectorRow } from './connector.js';

export const STANDARD_CONNECTOR_ROWS: readonly ConnectorRow[] = [
  {
    id: 'usb-c-receptacle',
    name: 'USB Type-C Receptacle',
    opening: { shape: 'stadium', width: 9.0, height: 3.2, depth: 2.0 },
    body: { shape: 'stadium', width: 8.94, height: 3.16, length: 7.35 },
    keepOut: { margin: 1.5, depth: 20.0 },
    source: 'USB Type-C Cable and Connector Specification Release 2.3 (USB-IF)',
  },
  {
    id: 'usb-a-receptacle',
    name: 'USB Type-A Receptacle',
    opening: { shape: 'rect', width: 13.5, height: 6.0, cornerRadius: 0.4, depth: 2.0 },
    body: { shape: 'rect', width: 12.5, height: 5.1, cornerRadius: 0.2, length: 15.0 },
    keepOut: { margin: 2.0, depth: 25.0 },
    source: 'USB 3.2 Specification Section 5.3.1 (USB-IF)',
  },
  {
    id: 'micro-usb-b',
    name: 'Micro-USB Type-B Receptacle',
    opening: { shape: 'rect', width: 8.2, height: 3.2, cornerRadius: 0.4, depth: 1.6 },
    body: { shape: 'rect', width: 7.9, height: 2.95, cornerRadius: 0.2, length: 5.6 },
    keepOut: { margin: 1.5, depth: 18.0 },
    source: 'USB 2.0 Micro-USB Specification Rev 1.01 (USB-IF)',
  },
  {
    id: 'hdmi-type-a',
    name: 'HDMI Type-A Receptacle',
    opening: { shape: 'rect', width: 15.5, height: 6.0, cornerRadius: 0.5, depth: 2.0 },
    body: { shape: 'rect', width: 15.0, height: 5.5, cornerRadius: 0.3, length: 11.2 },
    keepOut: { margin: 2.0, depth: 28.0 },
    source: 'HDMI Specification v2.1 Section 4.1.2 (Type A Receptacle)',
  },
  {
    id: 'rj45-modular',
    name: 'RJ45 8P8C Modular Jack',
    opening: { shape: 'rect', width: 16.4, height: 13.8, cornerRadius: 0.5, depth: 2.0 },
    body: { shape: 'rect', width: 15.9, height: 13.3, cornerRadius: 0.3, length: 21.3 },
    keepOut: { margin: 2.0, depth: 30.0 },
    source: 'IEC 60603-7 / TIA-968-B 8P8C Modular Jack',
  },
  {
    id: 'dc-barrel-5.5x2.1',
    name: 'DC Power Barrel Jack 5.5x2.1mm',
    opening: { shape: 'round', width: 8.2, height: 8.2, depth: 2.0 },
    body: { shape: 'round', width: 7.9, height: 7.9, length: 14.2 },
    keepOut: { margin: 2.0, depth: 22.0 },
    estimate: true,
  },
  {
    id: 'audio-3.5mm-trs',
    name: '3.5mm TRS Phone Jack',
    opening: { shape: 'round', width: 6.4, height: 6.4, depth: 2.0 },
    body: { shape: 'round', width: 6.0, height: 6.0, length: 12.1 },
    keepOut: { margin: 2.0, depth: 22.0 },
    source: 'EIA-453 / JIS C 6560 3.5mm Phone Jack',
  },
  {
    id: 'microsd-slot',
    name: 'microSD Card Slot',
    opening: { shape: 'rect', width: 12.0, height: 1.8, cornerRadius: 0.2, depth: 1.8 },
    body: { shape: 'rect', width: 11.4, height: 1.4, cornerRadius: 0.1, length: 14.5 },
    keepOut: { margin: 1.0, depth: 15.0 },
    source: 'SD Specifications Part 1 Mechanical Addendum (microSD)',
  },
  {
    id: 'db9-dsub',
    name: 'D-Sub 9-Pin (DE-9)',
    opening: { shape: 'rect', width: 20.5, height: 11.5, cornerRadius: 1.0, depth: 2.0 },
    body: { shape: 'rect', width: 19.6, height: 10.6, cornerRadius: 0.8, length: 12.5 },
    keepOut: { margin: 3.0, depth: 32.0 },
    source: 'MIL-DTL-24308 / IEC 60807-2 DE-9',
  },
];

const CONNECTOR_ALIASES: Readonly<Record<string, string>> = {
  'usb-c': 'usb-c-receptacle',
  'usbc': 'usb-c-receptacle',
  'type-c': 'usb-c-receptacle',
  'usb-a': 'usb-a-receptacle',
  'usba': 'usb-a-receptacle',
  'micro-usb': 'micro-usb-b',
  'microusb': 'micro-usb-b',
  'hdmi': 'hdmi-type-a',
  'rj45': 'rj45-modular',
  'ethernet': 'rj45-modular',
  'dc-barrel': 'dc-barrel-5.5x2.1',
  'barrel-jack': 'dc-barrel-5.5x2.1',
  'audio-3.5mm': 'audio-3.5mm-trs',
  '3.5mm': 'audio-3.5mm-trs',
  'microsd': 'microsd-slot',
  'db9': 'db9-dsub',
  'de-9': 'db9-dsub',
};

/** Returns all built-in standard connector rows. */
export function listStandardConnectorRows(): readonly ConnectorRow[] {
  return STANDARD_CONNECTOR_ROWS;
}

/** Looks up a built-in standard connector row by canonical id or common alias (case-insensitive). */
export function getStandardConnectorRow(id: string): ConnectorRow | undefined {
  const key = id.trim().toLowerCase();
  if (!key) return undefined;
  const canonical = CONNECTOR_ALIASES[key] ?? key;
  return STANDARD_CONNECTOR_ROWS.find(row => row.id.toLowerCase() === canonical);
}
