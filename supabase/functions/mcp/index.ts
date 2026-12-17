import { createCatalogBackend } from './catalog.ts';
import { createLaunchMcpHandler } from './server.ts';
import { createAccountBackend } from './connections.ts';

const backend = createCatalogBackend(
  Deno.env.get('SUPABASE_URL') || '',
  Deno.env.get('SUPABASE_ANON_KEY') || '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
);
Deno.serve(createLaunchMcpHandler(backend, createAccountBackend(
  Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
)));
