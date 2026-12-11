#!/usr/bin/env node
/**
 * Demo 3 CLI — Autonomous AI Code-to-STEP Agent Loop.
 * Evaluates declarative JSX CAD via @barocss/cad-react/dsl, enforces strict B-Rep + engineering rules,
 * self-repairs from structured feedback, and writes STEP AP242 + 4-view HLR SVG.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_AGENT_SPEC, runAiCadAgentLoop } from './agent-loop.js';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : '';

const result = runAiCadAgentLoop(DEFAULT_AGENT_SPEC);
console.log(
  JSON.stringify(
    {
      converged: result.converged,
      attempts: result.attempts,
      stepBytes: result.step ? Buffer.byteLength(result.step, 'utf8') : 0,
      svgBytes: result.svg ? Buffer.byteLength(result.svg, 'utf8') : 0,
    },
    null,
    2,
  ),
);

if (result.converged && outDir && result.step && result.svg) {
  const absOut = resolve(process.cwd(), outDir);
  mkdirSync(absOut, { recursive: true });
  writeFileSync(resolve(absOut, 'ai-verified-bracket.step'), result.step, 'utf8');
  writeFileSync(resolve(absOut, 'ai-verified-bracket-4view.svg'), result.svg, 'utf8');
  console.log(`Wrote verified STEP & 4-view HLR SVG to ${absOut}`);
}
