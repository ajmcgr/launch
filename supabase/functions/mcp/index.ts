import { createCatalogBackend } from './catalog.ts';
import { createLaunchMcpHandler } from './server.ts';
import { createAccountBackend } from './connections.ts';
import {createUsageTracker} from './usage.ts';

declare const EdgeRuntime:{waitUntil(work:Promise<unknown>):void};

const backend = createCatalogBackend(
  Deno.env.get('SUPABASE_URL') || '',
  Deno.env.get('SUPABASE_ANON_KEY') || '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
);
const account=createAccountBackend(
  Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
);
const tracker=createUsageTracker(Deno.env.get('SUPABASE_URL')||'',Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',work=>EdgeRuntime.waitUntil(work));
Deno.serve(createLaunchMcpHandler(backend,account,tracker));
