import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { AccountError, type AccountBackend } from './connections.ts';
import {recordUsage,type UsageTracker} from './usage.ts';

const httpsUrl = z.string().max(2000).url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, 'Use an HTTPS URL without credentials');
const fields = z.object({
  name: z.string().trim().min(1).max(100).optional(), slug: z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).optional(),
  tagline: z.string().max(200).optional(), description: z.string().max(5000).optional(), website_url: httpsUrl.optional(),
  category_slugs: z.array(z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)).max(3).optional(),
  icon_url: httpsUrl.optional(), screenshot_urls: z.array(httpsUrl).max(10).optional(),
}).strict();
const product = { product_id: z.uuid() };
const revision = { expected_revision: z.string().regex(/^[a-f0-9]{32}$/) };

const tools = [
  { name: 'list_my_products', description: 'List only the connected account\'s products. Requires a submission-only connection token created at https://trylaunch.ai/mcp.', read: true,
    schema: z.object({ limit: z.number().int().min(1).max(20).default(10), offset: z.number().int().min(0).max(500).default(0) }).strict() },
  { name: 'get_my_product', description: 'Read an owned product, its draft fields and revision. Read this before editing or submitting; never use another account\'s product ID.', read: true,
    schema: z.object(product).strict() },
  { name: 'create_draft', description: 'Save a draft for the connected account. Generate one request_id UUID per intended product and reuse it for retries to avoid duplicates. Images must be HTTPS URLs; no URL scraping occurs. This does NOT submit or purchase a launch.', read: false,
    schema: z.object({ request_id: z.uuid(), fields: fields.extend({ name: z.string().trim().min(1).max(100) }) }).strict() },
  { name: 'update_draft', description: 'Patch only supplied draft fields. Other fields and images are preserved. Requires the latest revision from get_my_product. Cannot edit scheduled/launched products or change ownership, payment, awards or revenue fields.', read: false,
    schema: z.object({ ...product, ...revision, fields: fields.refine(value => Object.keys(value).length > 0) }).strict() },
  { name: 'submit_launch', description: 'Ask the user to explicitly confirm the exact draft and plan BEFORE calling this tool with confirm=true and its latest revision. Free submissions enter the existing queue, not instant publication. Pro/Grow or existing paid entitlements return a browser continuation for normal Launch checkout/fulfilment; MCP never grants paid access. Repeated calls do not duplicate submissions.', read: false,
    schema: z.object({ ...product, ...revision, plan: z.enum(['free', 'pro', 'grow']), confirm: z.literal(true) }).strict() },
] as const;

export function registerAccountTools(server: McpServer, backend: AccountBackend, token: string, tracker?:UsageTracker) {
  for (const tool of tools) server.registerTool(tool.name, {
    description: tool.description, inputSchema: tool.schema,
    annotations: { readOnlyHint: tool.read, destructiveHint: !tool.read, idempotentHint: true, openWorldHint: false },
  }, async (args: Record<string, unknown>) => {
    const started=performance.now();
    try {
      const result = await backend.call(token, tool.name, args);
      recordUsage(tracker,tool.name,true,'success',started);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      recordUsage(tracker,tool.name,true,'error',started);
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof AccountError ? error.message : 'Account request failed. Your draft may have changed; read get_my_product before retrying. No success is confirmed.' }] };
    }
  });
}
