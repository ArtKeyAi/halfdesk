import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { MINIMAL_EXAMPLE } from './reference';
import { suiteJsonSchema, type JsonSchema } from './schema';

// Unknown keywords (`x-rules`, `patternErrorMessage`) are annotations, as editors read them.
const ajv = new Ajv({ strict: false, allErrors: true });
const schema = suiteJsonSchema();
const validate = ajv.compile(schema);
const examples = join(import.meta.dirname, '..', '..', 'examples');

describe('suite.schema.json', () => {
  it('accepts the worked examples and the minimal one', () => {
    // sample-coordinator is a folder suite (AGENTS.md and agents/) with no suite.yaml.
    const folders = readdirSync(examples).filter((name) => existsSync(join(examples, name, 'suite.yaml')));
    expect(folders).toEqual(['blog', 'release-notes', 'sales', 'sample', 'seo']);
    for (const text of [...folders.map((name) => readFileSync(join(examples, name, 'suite.yaml'), 'utf8')), MINIMAL_EXAMPLE]) {
      expect(validate(parse(text)), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('refuses a broken manifest at the key that is wrong', () => {
    const cases: Array<{ manifest: object; at: string; keyword: string; params?: object }> = [
      { manifest: { name: 'Notes', nmae: 'typo' }, at: '', keyword: 'additionalProperties', params: { additionalProperty: 'nmae' } },
      { manifest: { description: 'No name' }, at: '', keyword: 'required', params: { missingProperty: 'name' } },
      { manifest: { name: 'Notes', actions: { publish: { run: 'a.mjs', gate: { kind: 'spend' } } } }, at: '/actions/publish/gate/kind', keyword: 'enum' },
      { manifest: { name: 'Notes', keys: { '1TOKEN': {} } }, at: '/keys', keyword: 'propertyNames', params: { propertyName: '1TOKEN' } },
      { manifest: { name: 'Notes', inputs: { topic: { type: 'text', required: 'yes' } } }, at: '/inputs/topic/required', keyword: 'type' },
    ];
    for (const { manifest, at, keyword, params } of cases) {
      expect(validate(manifest)).toBe(false);
      const found = validate.errors?.find((error) => error.instancePath === at && error.keyword === keyword);
      expect(found, JSON.stringify(validate.errors)).toBeDefined();
      if (params) expect(found?.params).toMatchObject(params);
    }
  });

  it('describes every key', () => {
    const missing: string[] = [];
    const visit = (node: unknown, path: string): void => {
      if (Array.isArray(node)) return node.forEach((item) => visit(item, path));
      if (typeof node !== 'object' || node === null) return;
      const { properties, examples: _, ...rest } = node as JsonSchema;
      for (const [key, child] of Object.entries((properties ?? {}) as Record<string, JsonSchema>)) {
        if (typeof child['description'] !== 'string' || !child['description']) missing.push(`${path}.${key}`);
        visit(child, `${path}.${key}`);
      }
      for (const [key, child] of Object.entries(rest)) visit(child, key === 'additionalProperties' ? `${path}.<name>` : path);
    };
    visit(schema, '');
    expect(missing).toEqual([]);
  });

  it('has examples that pass their own part of the schema', () => {
    let checked = 0;
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node !== 'object' || node === null) return;
      const { examples: given, ...rest } = node as JsonSchema;
      if (Array.isArray(given)) {
        const check = ajv.compile(rest);
        for (const example of given) {
          expect(check(example), `${JSON.stringify(example)}: ${JSON.stringify(check.errors)}`).toBe(true);
          checked += 1;
        }
      }
      Object.values(rest).forEach(visit);
    };
    visit(schema);
    expect(checked).toBeGreaterThan(20);
  });
});
