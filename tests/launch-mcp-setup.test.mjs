import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  checkLaunchMcpConnection, LAUNCH_MCP_COMMAND, LAUNCH_MCP_CONFIG,
  LAUNCH_MCP_ENDPOINT, LAUNCH_MCP_PAGE, LAUNCH_MCP_TOOLS,
} from '../src/lib/launchMcp.ts';

const initialized = { serverInfo: { name: 'launch' }, protocolVersion: '2025-06-18' };
const tools = LAUNCH_MCP_TOOLS.map(tool => ({ name: tool.name, annotations: { readOnlyHint: true } }));
const message = (id, result) => ({ jsonrpc: '2.0', id, result });

test('setup instructions use the real endpoint and match the deployed tool registry', async () => {
  const server = await readFile(new URL('../supabase/functions/mcp/server.ts', import.meta.url), 'utf8');
  const names = [...server.matchAll(/\{ name: '([^']+)'\s*, description:/g)].map(match => match[1]);
  assert.deepEqual(LAUNCH_MCP_TOOLS.map(tool => tool.name), names);
  assert.equal(LAUNCH_MCP_ENDPOINT, 'https://mcp.trylaunch.ai/functions/v1/mcp');
  assert.equal(JSON.parse(LAUNCH_MCP_CONFIG).mcpServers.launch.url, LAUNCH_MCP_ENDPOINT);
  assert(LAUNCH_MCP_COMMAND.endsWith(LAUNCH_MCP_ENDPOINT));
  assert.notEqual(LAUNCH_MCP_ENDPOINT, LAUNCH_MCP_PAGE);
});

test('connection test initializes and lists tools without credentials or user actions', async () => {
  const calls = [];
  const count = await checkLaunchMcpConnection(async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    return Response.json(message(body.id, body.method === 'initialize' ? initialized : { tools }));
  });
  assert.equal(count, 9);
  assert.deepEqual(calls.map(call => call.body.method), ['initialize', 'tools/list']);
  for (const call of calls) {
    assert.equal(call.url, LAUNCH_MCP_ENDPOINT);
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.credentials, 'omit');
    assert.equal(new Headers(call.options.headers).has('authorization'), false);
    assert.equal(new Headers(call.options.headers).has('apikey'), false);
    assert(call.options.signal instanceof AbortSignal);
  }
  assert.equal(new Headers(calls[1].options.headers).get('MCP-Protocol-Version'), initialized.protocolVersion);
});

test('connection test supports the Streamable HTTP SSE envelope and CRLF', async () => {
  const count = await checkLaunchMcpConnection(async (_url, options) => {
    const body = JSON.parse(options.body);
    const result = body.method === 'initialize' ? initialized : { tools };
    return new Response(`: heartbeat\r\n\r\nevent: message\r\ndata: ${JSON.stringify(message(body.id, result))}\r\n\r\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  assert.equal(count, 9);
});

test('unavailable and rate-limited servers never report success', async () => {
  await assert.rejects(() => checkLaunchMcpConnection(() => Promise.resolve(new Response('', { status: 429 }))), /wait a minute/);
  await assert.rejects(() => checkLaunchMcpConnection(() => Promise.resolve(new Response('', { status: 503 }))), /Could not reach/);
  await assert.rejects(() => checkLaunchMcpConnection(() => Promise.reject(new TypeError('Failed to fetch'))), /Failed to fetch/);
});

test('wrong server, invalid protocol and RPC errors are rejected', async () => {
  for (const result of [
    { ...initialized, serverInfo: { name: 'another-app' } },
    { ...initialized, protocolVersion: 'invalid\r\nheader' },
  ]) await assert.rejects(() => checkLaunchMcpConnection(() => Promise.resolve(Response.json(message(1, result)))), /verify/);
  await assert.rejects(() => checkLaunchMcpConnection(() => Promise.resolve(Response.json({ id: 1, error: { message: 'internal' } }))), /unexpected response/);
  await assert.rejects(() => checkLaunchMcpConnection(() => Promise.resolve(Response.json(message(100, initialized)))), /unexpected response/);
});

test('missing or non-read-only tools do not produce a healthy connection result', async () => {
  for (const reported of [[], tools.slice(1), tools.map(tool => ({ ...tool, annotations: { readOnlyHint: false } }))]) {
    await assert.rejects(() => checkLaunchMcpConnection((_url, options) => {
      const body = JSON.parse(options.body);
      return Promise.resolve(Response.json(message(body.id, body.method === 'initialize' ? initialized : { tools: reported })));
    }), /expected read-only tools/);
  }
});

test('page route and footer link are present; submission access is explicitly separated from public discovery', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const footer = await readFile(new URL('../src/components/Footer.tsx', import.meta.url), 'utf8');
  const page = await readFile(new URL('../src/pages/Mcp.tsx', import.meta.url), 'utf8');
  assert.match(app, /path="\/mcp" element=\{<Mcp \/>\}/);
  assert.match(footer, /to="\/mcp"/);
  assert.match(page, /Submission tools require an explicitly authorized connection/);
  assert.match(page, /This page is the setup guide, not the protocol endpoint/);
});

test('page introduces submissions without implying anonymous publishing or MCP payments', async () => {
  const page = await readFile(new URL('../src/pages/Mcp.tsx', import.meta.url), 'utf8');
  assert.match(page, /<title>Launch MCP: Discover Products and Submit Launches<\/title>/);
  assert.match(page, /og:title" content="Launch MCP: Discover Products and Submit Launches"/);
  assert.match(page, /og:description" content="[^"\n]*submit free launches/);
  assert.match(page, /Launch your product via MCP<\/h1>/);
  assert.match(page, /Discover products, create drafts, and submit launches from your AI workspace\./);
  assert.match(page, /Public discovery needs no account\. Sign in and authorize a submission connection/);
  assert.match(page, /confirm before submitting a free launch/);
  assert.match(page, /Pro\/Grow purchases continue through Launch's browser checkout/);
  assert.match(page, /Connect for public discovery/);
  assert.match(page, /For public discovery, select no authentication/);
});

test('submission page offers MCP setup on the first step without changing checkout or rescheduling', async () => {
  const page = await readFile(new URL('../src/pages/Submit.tsx', import.meta.url), 'utf8');
  assert.match(page, /import \{ LAUNCH_MCP_ENDPOINT \} from '@\/lib\/launchMcp'/);
  const panel = page.match(/\{!isRescheduling && step === 1 && \([\s\S]*?<\/section>\s*\)\}/)?.[0];
  assert.ok(panel, 'MCP details are limited to the initial submission step');
  assert.ok(page.indexOf(panel) > page.indexOf('onClick={handleNext}'), 'MCP details follow the Basic Information form and its navigation');
  assert.match(panel, /aria-labelledby="submit-mcp-heading"/);
  assert.match(panel, />Launch MCP<\/h2>/);
  assert.match(panel, /Launch from your AI assistant/);
  assert.match(panel, /select-all break-all[^>]*>\{LAUNCH_MCP_ENDPOINT\}/);
  assert.match(panel, /<Link to="\/mcp"[^>]*>How to set it up<\/Link>/);
  assert.match(panel, /await navigator\.clipboard\.writeText\(LAUNCH_MCP_ENDPOINT\)/);
  assert.match(panel, /aria-label=\{mcpUrlCopied \? 'Server URL copied' : 'Copy MCP server URL'\}/);
  assert.match(panel, /role="status"/);
  assert.match(panel, /Could not copy\. Select the server URL and copy it manually/);
});
