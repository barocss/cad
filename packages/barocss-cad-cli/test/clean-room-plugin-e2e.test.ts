import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const CLI_PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const MONOREPO_ROOT = resolve(CLI_PACKAGE_ROOT, '../..');
const CLI_BIN = join(CLI_PACKAGE_ROOT, 'bin', 'barocss-cad.mjs');

interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id?: number | string | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
}

function runCliSync(args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? tmpdir(),
      TMPDIR: process.env.TMPDIR ?? tmpdir(),
    },
  });
}

async function runMcpSession(
  pluginDir: string,
  cwd: string,
  requests: readonly Record<string, unknown>[],
): Promise<JsonRpcResponse[]> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI_BIN, 'mcp', '--plugin', pluginDir], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? tmpdir(),
        TMPDIR: process.env.TMPDIR ?? tmpdir(),
      },
    });

    const responses: JsonRpcResponse[] = [];
    let stderrText = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(new Error(`Clean-room MCP session timed out. stderr=${stderrText}`));
    }, 30_000);

    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf8');
    });

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed) as JsonRpcResponse;
        responses.push(parsed);
        if (responses.length >= requests.length) {
          child.stdin.end();
        }
      } catch (err) {
        clearTimeout(timer);
        child.kill('SIGKILL');
        rejectPromise(new Error(`Invalid JSON-RPC line "${trimmed}": ${String(err)}`));
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      rl.close();
      if (responses.length < requests.length) {
        rejectPromise(
          new Error(
            `Clean-room MCP exited with code ${String(code)} after ${responses.length}/${requests.length} responses. stderr=${stderrText}`,
          ),
        );
        return;
      }
      resolvePromise(responses);
    });

    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
  });
}

test('Top-14 #9: clean-room zero-clone external plugin init -> verify -> stdio MCP tools/list & tools/call E2E', async () => {
  const cleanRoom = mkdtempSync(join(tmpdir(), 'barocss-clean-room-'));
  const pluginDir = join(cleanRoom, 'clean-room-bracket');
  const manifestOut = join(cleanRoom, 'community-registry-entry.json');

  try {
    assert.equal(
      dirname(cleanRoom).startsWith(MONOREPO_ROOT),
      false,
      'clean-room workspace must live completely outside the monorepo',
    );

    // 1. barocss-cad plugin init <name> in clean-room /tmp workspace
    const initRes = runCliSync(
      ['plugin', 'init', 'clean-room-bracket', '--dir', pluginDir, '--category', 'features', '--json'],
      cleanRoom,
    );
    assert.equal(initRes.status, 0, `plugin init failed: ${initRes.stderr}\n${initRes.stdout}`);
    const initPayload = JSON.parse(initRes.stdout) as {
      readonly ok: boolean;
      readonly pluginId: string;
      readonly files: readonly string[];
    };
    assert.equal(initPayload.ok, true);
    assert.equal(initPayload.pluginId, 'clean-room-bracket');
    assert.ok(existsSync(join(pluginDir, 'barocss-plugin.json')));
    assert.ok(existsSync(join(pluginDir, 'src', 'index.ts')));

    // Verify zero monorepo path leakage in scaffolded plugin files
    for (const rel of ['package.json', 'barocss-plugin.json', 'src/index.ts']) {
      const content = readFileSync(join(pluginDir, rel), 'utf8');
      assert.equal(
        content.includes(MONOREPO_ROOT),
        false,
        `scaffolded ${rel} must not leak monorepo path`,
      );
    }

    // 2. barocss-cad plugin verify <dir> --json --manifest-out <out>
    const verifyRes = runCliSync(
      ['plugin', 'verify', pluginDir, '--json', '--manifest-out', manifestOut],
      cleanRoom,
    );
    assert.equal(verifyRes.status, 0, `plugin verify failed: ${verifyRes.stderr}\n${verifyRes.stdout}`);
    const verifyPayload = JSON.parse(verifyRes.stdout) as {
      readonly ok: boolean;
      readonly pluginId: string;
      readonly bundleBytes: number;
      readonly sha384: string;
      readonly securityIssues: readonly unknown[];
      readonly runtimeChecks: {
        readonly ok: boolean;
        readonly spiVersion: number;
        readonly operations: ReadonlyArray<{ readonly kind: string; readonly brepValid: boolean; readonly faceCount: number }>;
        readonly mcpToolNames: readonly string[];
        readonly disposerCleanedUp: boolean;
      };
    };
    assert.equal(verifyPayload.ok, true);
    assert.equal(verifyPayload.pluginId, 'clean-room-bracket');
    assert.equal(verifyPayload.securityIssues.length, 0);
    assert.ok(verifyPayload.bundleBytes > 0 && verifyPayload.bundleBytes <= 250 * 1024);
    assert.ok(verifyPayload.sha384.startsWith('sha384-'));
    assert.equal(verifyPayload.runtimeChecks.ok, true);
    assert.equal(verifyPayload.runtimeChecks.spiVersion, 2);
    assert.equal(verifyPayload.runtimeChecks.operations[0]?.brepValid, true);
    assert.ok((verifyPayload.runtimeChecks.operations[0]?.faceCount ?? 0) >= 6);
    assert.equal(verifyPayload.runtimeChecks.disposerCleanedUp, true);
    assert.ok(verifyPayload.runtimeChecks.mcpToolNames.includes('add_clean_room_bracket'));
    assert.ok(existsSync(manifestOut));

    // 3. barocss-cad mcp --plugin <dir> over real stdio JSON-RPC 2.0 from clean-room cwd
    const responses = await runMcpSession(pluginDir, cleanRoom, [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'clean-room-e2e', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'add_clean_room_bracket',
          arguments: { width: 60, depth: 30, height: 12 },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'add_clean_room_bracket',
          arguments: { width: 1 },
        },
      },
    ]);

    assert.equal(responses.length, 4);
    assert.ok(responses[0].result?.serverInfo, 'expected initialize serverInfo');

    const tools = (responses[1].result?.tools ?? []) as Array<{
      readonly name: string;
      readonly inputSchema?: { readonly properties?: Record<string, unknown> };
    }>;
    const discovered = tools.find((t) => t.name === 'add_clean_room_bracket');
    assert.ok(discovered, 'expected add_clean_room_bracket in clean-room MCP tools/list');
    assert.ok(discovered.inputSchema?.properties?.width);
    assert.ok(discovered.inputSchema?.properties?.depth);
    assert.ok(discovered.inputSchema?.properties?.height);

    const callOk = responses[2].result as {
      readonly isError?: boolean;
      readonly structuredContent: {
        readonly ok: boolean;
        readonly pluginId: string;
        readonly brepValid: boolean;
        readonly faceCount: number;
        readonly volumeMm3: number;
        readonly boundingBoxMm: { readonly size: readonly number[] };
      };
    };
    assert.equal(callOk.isError, undefined);
    assert.equal(callOk.structuredContent.ok, true);
    assert.equal(callOk.structuredContent.pluginId, 'clean-room-bracket');
    assert.equal(callOk.structuredContent.brepValid, true);
    assert.equal(callOk.structuredContent.faceCount, 6);
    assert.ok(Math.abs(callOk.structuredContent.volumeMm3 - 21_600) < 1);
    assert.deepEqual(callOk.structuredContent.boundingBoxMm.size, [60, 30, 12]);

    const callInvalid = responses[3].result as {
      readonly isError?: boolean;
      readonly structuredContent: {
        readonly ok: boolean;
        readonly refusal: { readonly code: string };
      };
    };
    assert.equal(callInvalid.isError, true);
    assert.equal(callInvalid.structuredContent.ok, false);
    assert.equal(callInvalid.structuredContent.refusal.code, 'PLUGIN_PARAM_INVALID');
  } finally {
    rmSync(cleanRoom, { recursive: true, force: true });
  }
});
