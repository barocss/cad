import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { projectBreps, projectFourViews, renderSvg, renderPng } from '@barocss/cad-projection';
import { buildRobot, ROBOT_POSES } from './robot-fixture.js';

const directory = resolve(process.argv[2] ?? '/tmp/cad-projection-robot');
await mkdir(directory, { recursive: true });
const summary = [];
for (const pose of ROBOT_POSES) {
  const fixture = buildRobot(pose);
  const camera = { position: [320, -440, 280], target: [45, 0, 85], up: [0, 0, 1] } as const;
  const single = projectBreps(fixture.breps, { prefixes: fixture.prefixes, camera });
  const four = projectFourViews(fixture.breps, { prefixes: fixture.prefixes });
  // The primary output is one auto-fitted orthographic camera image (500 × 500).
  await writeFile(resolve(directory, `robot-${pose}-camera.svg`), renderSvg(single));
  await writeFile(resolve(directory, `robot-${pose}-camera.png`), await renderPng(single));
  await writeFile(resolve(directory, `robot-${pose}-camera-hidden.svg`), renderSvg(single, { hiddenLines: true }));
  await writeFile(resolve(directory, `robot-${pose}-camera-hidden.png`), await renderPng(single, { hiddenLines: true }));
  // Four standard directions are a separate, explicitly requested output.
  await writeFile(resolve(directory, `robot-${pose}-four.svg`), renderSvg(four));
  await writeFile(resolve(directory, `robot-${pose}-four.png`), await renderPng(four));
  await writeFile(resolve(directory, `robot-${pose}-four-hidden.svg`), renderSvg(four, { hiddenLines: true }));
  await writeFile(resolve(directory, `robot-${pose}-four-hidden.png`), await renderPng(four, { hiddenLines: true }));
  summary.push({ pose, camera, bodies: fixture.parts.map(p => p.name), diagnostics: [...single.diagnostics, ...four.diagnostics], notes: single.notes, views: [...single.views, ...four.views].map(({ id, projection }) => ({ id, min: projection.min, max: projection.max, visible: projection.edges.flatMap(e => e.pieces).filter(p => p.ink !== false && p.visible).length, hidden: projection.edges.flatMap(e => e.pieces).filter(p => p.ink !== false && !p.visible).length })) });
}
await writeFile(resolve(directory, 'robot-summary.json'), JSON.stringify(summary, null, 2) + '\n');
process.stdout.write(JSON.stringify({ directory, poses: ROBOT_POSES }) + '\n');
