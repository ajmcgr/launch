export const LAUNCH_MCP_ENDPOINT = 'https://gzpypxgdkxdynovploxn.supabase.co/functions/v1/mcp';
export const LAUNCH_MCP_PAGE = 'https://trylaunch.ai/mcp';

export const LAUNCH_MCP_TOOLS = [
  { name: 'search_products', description: 'Find launched products by name, category or technology.' },
  { name: 'get_product', description: 'Read a product description, makers, technologies, ratings and net votes.' },
  { name: 'list_launches', description: 'Browse recent launches or explore a specific date range.' },
  { name: 'get_rankings', description: 'See current net-vote standings within a launch-date cohort.' },
  { name: 'list_categories', description: 'Discover categories and their launched-product counts.' },
  { name: 'list_technologies', description: 'Explore technologies used by products on Launch.' },
  { name: 'list_collections', description: 'Find public community collections with launched products.' },
  { name: 'get_collection', description: 'Explore the launched products in a public collection.' },
  { name: 'get_maker', description: 'Read a public maker profile and discover their launched products.' },
] as const;

export const LAUNCH_MCP_CONFIG = JSON.stringify({
  mcpServers: { launch: { url: LAUNCH_MCP_ENDPOINT } },
}, null, 2);

export const LAUNCH_MCP_COMMAND = `claude mcp add --transport http launch ${LAUNCH_MCP_ENDPOINT}`;

type RpcResult = { id?: number; result?: Record<string, unknown>; error?: unknown };

async function rpc(request: typeof fetch, id: number, method: string, params?: unknown, protocol?: string) {
  const response = await request(LAUNCH_MCP_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(protocol ? { 'MCP-Protocol-Version': protocol } : {}),
    },
    credentials: 'omit',
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 429) throw new Error('The server is busy. Please wait a minute and try again.');
  if (!response.ok) throw new Error('Could not reach Launch MCP. Please try again shortly.');
  const body = await response.text();
  let message: RpcResult | undefined;
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    // Streamable HTTP may return an SSE envelope even for one stateless response.
    message = body.replace(/\r\n/g, '\n').split('\n\n').map(frame => {
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      return data ? JSON.parse(data) as RpcResult : undefined;
    }).find(item => item?.id === id);
  } else {
    message = JSON.parse(body) as RpcResult;
  }
  if (message?.id !== id || message.error || !message.result) throw new Error('Launch MCP returned an unexpected response. Please try again.');
  return message.result;
}

export async function checkLaunchMcpConnection(request: typeof fetch = fetch): Promise<number> {
  const initialized = await rpc(request, 1, 'initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'launch-setup-page', version: '1.0.0' },
  });
  const info = initialized.serverInfo as { name?: string } | undefined;
  const protocol = initialized.protocolVersion;
  if (info?.name !== 'launch' || typeof protocol !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(protocol)) {
    throw new Error('Could not verify the Launch MCP server. Please try again.');
  }
  const result = await rpc(request, 2, 'tools/list', undefined, protocol);
  const tools = result.tools as Array<{ name?: string; annotations?: { readOnlyHint?: boolean } }> | undefined;
  if (!Array.isArray(tools) || !LAUNCH_MCP_TOOLS.every(expected => tools.some(tool => tool.name === expected.name && tool.annotations?.readOnlyHint === true))) {
    throw new Error('The expected read-only tools are not available. Please try again shortly.');
  }
  return LAUNCH_MCP_TOOLS.length;
}
