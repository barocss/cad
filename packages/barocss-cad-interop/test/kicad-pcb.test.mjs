import test from 'node:test';
import assert from 'node:assert/strict';
import { importKicadPcb } from '../../barocss-cad/dist/index.js';
import { encodeKicadPcbGlb, kicadPcbToPreviewPackets } from '../dist/index.js';

const SAMPLE_PCB = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (title_block (title "Interop Board") (rev "1.0"))
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" power)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (net 1 "GND")
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.12))
  (footprint "MountingHole:M3" (layer "F.Cu") (at 4 4)
    (property "Reference" "MH1" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu"))
  )
  (footprint "Package_SO:SOIC-8" (layer "F.Cu") (at 20 15)
    (property "Reference" "U1" (at 0 -3))
    (fp_rect (start -2 -2.5) (end 2 2.5) (layer "F.Fab") (width 0.1))
    (pad "1" smd rect (at -2.5 0 0) (size 1.2 0.6) (layers "F.Cu" "F.Mask") (net 1 "GND"))
  )
  (segment (start 17.5 15) (end 10 15) (width 0.4) (layer "F.Cu") (net 1))
  (segment (start 10 15) (end 10 22) (width 0.5) (layer "In1.Cu") (net 1))
  (via (at 10 15) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))
)`;

test('kicadPcbToPreviewPackets & encodeKicadPcbGlb export valid glTF GLB for KiCad PCB', () => {
  const pcb = importKicadPcb(SAMPLE_PCB);
  const packets = kicadPcbToPreviewPackets(pcb);
  assert.ok(packets.some(p => p.surfaceId.startsWith('pcb_board')));
  assert.ok(packets.some(p => p.surfaceId.includes('F_Cu')));
  assert.ok(packets.some(p => p.surfaceId.includes('In1_Cu')));
  assert.ok(packets.some(p => p.surfaceId.includes('U1')));

  const glb = encodeKicadPcbGlb(pcb);
  assert.ok(glb.byteLength > 256);
  const magic = new TextDecoder().decode(new Uint8Array(glb, 0, 4));
  assert.equal(magic, 'glTF');
});
