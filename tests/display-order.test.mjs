import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

async function loadModule(file, stubs = {}) {
  const source = await readFile(new URL(file, import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = vm.createContext({
    exports: {},
    require: (id) => {
      if (stubs[id]) return stubs[id];
      throw new Error(`unstubbed require: ${id}`);
    },
  });
  vm.runInContext(js, context);
  return context.exports;
}

const { orderForDisplay } = await loadModule('../src/lib/displayOrder.ts');

const platforms = ['lovable', 'cursor', 'bolt', 'replit', 'claude-code', 'codex', 'google-ai-studio', 'base44', 'clonk', 'rork', 'v0']
  .map((slug) => ({ slug }));

test('shuffle returns every platform exactly once', () => {
  const ordered = orderForDisplay(platforms, { shuffle: true });
  assert.equal(ordered.length, platforms.length);
  assert.deepEqual([...ordered.map((p) => p.slug)].sort(), [...platforms.map((p) => p.slug)].sort());
});

test('without shuffle the curated order is preserved', () => {
  assert.deepEqual(orderForDisplay(platforms).map((p) => p.slug), platforms.map((p) => p.slug));
});

test('limit caps the shuffled selection without duplicating items', () => {
  const ordered = orderForDisplay(platforms, { shuffle: true, limit: 3 });
  assert.equal(ordered.length, 3);
  assert.equal(new Set(ordered.map((p) => p.slug)).size, 3);
});

test('shuffled order actually varies between calls', () => {
  const first = orderForDisplay(platforms, { shuffle: true }).map((p) => p.slug).join(',');
  const sawDifferent = Array.from({ length: 20 }, () =>
    orderForDisplay(platforms, { shuffle: true }).map((p) => p.slug).join(','),
  ).some((order) => order !== first);
  assert.ok(sawDifferent, 'shuffle produced the same order 21 times in a row');
});

test('the source array is never mutated', () => {
  const before = platforms.map((p) => p.slug).join(',');
  orderForDisplay(platforms, { shuffle: true });
  assert.equal(platforms.map((p) => p.slug).join(','), before);
});
