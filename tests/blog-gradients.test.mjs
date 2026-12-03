import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { inflateSync } from 'node:zlib';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const image = fs.readFileSync(new URL('supabase/functions/generate-blog-image/index.ts', root), 'utf8');
const post = fs.readFileSync(new URL('supabase/functions/generate-blog-post/index.ts', root), 'utf8');
const legacy = fs.readFileSync(new URL('supabase/functions/generate-blog-post-/index.ts', root), 'utf8');
const start = image.indexOf('// BEGIN PURE BLOG GRADIENTS:');
const end = image.indexOf('// END PURE BLOG GRADIENTS') + '// END PURE BLOG GRADIENTS'.length;
assert.ok(start >= 0 && end > start);
const helper = image.slice(start, end);
const context = vm.createContext({ crypto, TextEncoder, Uint8Array, Uint32Array, DataView, Blob, Response, CompressionStream });
vm.runInContext(ts.transpileModule(helper, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
const uuid = n => `12345678-1234-4321-8765-${String(n).padStart(12, '0')}`;

function decode(bytes) {
  const b = Buffer.from(bytes);
  assert.deepEqual([...b.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [];
  let offset = 8;
  while (offset < b.length) {
    const length = b.readUInt32BE(offset), type = b.toString('ascii', offset + 4, offset + 8);
    chunks.push({ type, data: b.subarray(offset + 8, offset + 8 + length) });
    offset += length + 12;
  }
  assert.equal(offset, b.length);
  assert.deepEqual(chunks.map(x => x.type), ['IHDR', 'IDAT', 'IEND']);
  const width = chunks[0].data.readUInt32BE(0), height = chunks[0].data.readUInt32BE(4);
  assert.equal(chunks[0].data[8], 8); assert.equal(chunks[0].data[9], 2);
  const scanlines = inflateSync(chunks[1].data), stride = width * 3 + 1;
  assert.equal(scanlines.length, stride * height);
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    assert.equal(scanlines[y * stride], 1);
    for (let i = 0; i < width * 3; i++) pixels[y * width * 3 + i] = (scanlines[y * stride + 1 + i] + (i >= 3 ? pixels[y * width * 3 + i - 3] : 0)) & 255;
  }
  return { width, height, pixels };
}

test('all deployment files have the exact same pure-gradient helper', () => {
  for (const file of [image, post, legacy]) assert.ok(file.includes(helper.trim()));
});
test('all deployment files transpile without syntax errors', () => {
  for (const file of [image, post, legacy]) assert.equal(ts.transpileModule(file, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } }).diagnostics.length, 0);
});
test('no image model or external art API can add artifacts', () => {
  for (const file of [image, post, legacy]) assert.doesNotMatch(file, /GEMINI|generativelanguage|generateBaseImage|buildImagePrompt/);
});
test('design is stable for a post, independent of title or publishing date', async () => {
  assert.equal(JSON.stringify(await context.gradientDesign(uuid(1))), JSON.stringify(await context.gradientDesign(uuid(1))));
});
test('1000 post IDs have distinct compositions and all eight palettes are used', async () => {
  const designs = new Set(), palettes = new Set();
  for (let i = 0; i < 1000; i++) {
    const design = await context.gradientDesign(uuid(i));
    designs.add(JSON.stringify(design)); palettes.add(design.palette);
  }
  assert.equal(designs.size, 1000); assert.equal(palettes.size, 8);
});
test('different posts have distinct PNG pixel hashes', async () => {
  const hashes = new Set();
  for (let i = 0; i < 30; i++) hashes.add((await context.renderGradientPng(uuid(i), 120, 63)).hash);
  assert.equal(hashes.size, 30);
});
test('a real 1200x630 image contains only smooth pastel gradient pixels', async () => {
  const started = Date.now();
  const result = await context.renderGradientPng(uuid(1));
  const { width, height, pixels } = decode(result.bytes);
  assert.equal(width, 1200); assert.equal(height, 630);
  for (let i = 0; i < pixels.length; i++) {
    assert.ok(pixels[i] >= 80);
    if (i % (width * 3) >= 3) assert.ok(Math.abs(pixels[i] - pixels[i - 3]) <= 2);
  }
  console.log(`Full render ${Date.now() - started}ms; ${result.bytes.length} PNG bytes`);
});
test('invalid or missing IDs cannot fall back to a shared generic image', async () => {
  for (const id of ['', 'same-placeholder', '../../path']) await assert.rejects(context.gradientDesign(id));
});
test('upload failure never changes the blog record; successful upload updates all image uses', async () => {
  let fail = true, updated = 0;
  const storage = { upload: async () => ({ error: fail ? { message: 'storage failed' } : null }), getPublicUrl: path => ({ data: { publicUrl: `https://images.test/${path}` } }) };
  const database = { storage: { from: () => storage }, from: () => ({ update: values => {
    updated++; assert.equal(values.cover_image_url, values.card_image_url); assert.equal(values.og_image_url, values.card_image_url);
    assert.match(values.image_prompt, /pure-gradient-v1.*sha256:/);
    return { eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: uuid(3) }, error: null }) }) }) };
  } }) };
  await assert.rejects(context.attachImagesToPost(database, { id: uuid(3) }));
  assert.equal(updated, 0);
  fail = false;
  const result = await context.attachImagesToPost(database, { id: uuid(3) });
  assert.equal(updated, 1); assert.match(result.hero, /pure-gradient-v1/);
});
test('existing authorization and daily cron behavior are retained', () => {
  assert.match(image, /!isCronAuthorized\(req\).*isAdminAuthorized\(req\)/);
  assert.match(post, /await isCronAuthorized\(req\)/);
  assert.match(post, /edgeRuntime\.waitUntil\(observedJob\)/);
  assert.match(post, /attachImagesToPost\(supabase, inserted\)\.catch/);
});
