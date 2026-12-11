/**
 * Limits that forge lint enforces on manifest.yml, checked here so a deploy is not
 * the first to find them: function keys at most 23 characters, action descriptions
 * at most 255 characters; and every reference still points at a defined key.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Manifest {
  modules: {
    function: Array<{ key: string; handler: string }>;
    action: Array<{ key: string; function: string; description: string }>;
    'rovo:mcp'?: Array<{ key: string; tools: string[] }>;
  };
}

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8')) as Manifest;
const { function: functions, action: actions } = manifest.modules;

describe('manifest.yml limits (forge lint)', () => {
  it('every function key is at most 23 characters', () => {
    expect(functions.length).toBeGreaterThan(0);
    expect(functions.filter((f) => f.key.length > 23).map((f) => `${f.key} (${f.key.length})`)).toEqual([]);
  });

  it('every action description is at most 255 characters', () => {
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.filter((a) => a.description.length > 255).map((a) => `${a.key} (${a.description.length})`)).toEqual([]);
  });

  it('actions reference defined functions; MCP tools reference defined actions', () => {
    const functionKeys = new Set(functions.map((f) => f.key));
    expect(actions.filter((a) => !functionKeys.has(a.function)).map((a) => a.key)).toEqual([]);
    const actionKeys = new Set(actions.map((a) => a.key));
    const tools = (manifest.modules['rovo:mcp'] ?? []).flatMap((m) => m.tools);
    expect(tools).toEqual(['get-case-status', 'get-missing-fields', 'get-report-certificate']);
    expect(tools.filter((t) => !actionKeys.has(t))).toEqual([]);
  });
});
