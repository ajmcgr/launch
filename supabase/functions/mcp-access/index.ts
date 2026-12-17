import { createConnectionManagementHandler } from '../mcp/connections.ts';

Deno.serve(createConnectionManagementHandler(
  Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_ANON_KEY') || '',
));
