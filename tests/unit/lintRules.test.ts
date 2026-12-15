import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// Lint rules that back invariants of CLAUDE.md in application code (#27, baseline rule TS-016)
const eslint = new ESLint({ cwd: fileURLToPath(new URL('../..', import.meta.url)) });

// The type-aware rules only parse files of the TypeScript project, so the code stands in for an existing file
const ruleIdsFor = async (code: string): Promise<(string | null)[]> => {
  const [result] = await eslint.lintText(code, { filePath: 'src/data/result.ts' });
  return (result?.messages ?? []).map((m) => m.ruleId);
};

describe('type assertions in src/', () => {
  it('rejects a type asserted onto the result of JSON.parse: file content is untrusted until validated', async () => {
    const ids = await ruleIdsFor("type Settings = { theme: string };\nexport const read = (text: string) => JSON.parse(text) as Settings;\n");
    expect(ids).toContain('no-restricted-syntax');
  }, 30_000);

  it('accepts JSON.parse as unknown, the start of a validation', async () => {
    const ids = await ruleIdsFor("export const a = (text: string) => JSON.parse(text) as unknown;\nexport const b = (text: string): unknown => JSON.parse(text);\n");
    expect(ids).toEqual([]);
  }, 30_000);

  it('rejects an object literal asserted to a type instead of annotated', async () => {
    const ids = await ruleIdsFor("type Point = { x: number; y: number };\nexport const p = { x: 1 } as Point;\n");
    expect(ids).toContain('@typescript-eslint/consistent-type-assertions');
  }, 30_000);
});
