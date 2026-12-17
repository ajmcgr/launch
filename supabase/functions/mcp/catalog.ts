export type CatalogArgs = Record<string, unknown>;
export interface CatalogBackend {
  read(tool: string, args: CatalogArgs): Promise<Record<string, unknown> | null>;
  allowRequest(client: string): Promise<boolean>;
}

export function createCatalogBackend(
  url: string,
  publicKey: string,
  rateKey: string,
  request: typeof fetch = fetch,
): CatalogBackend {
  // Fail closed if this Launch deployment is accidentally linked to another app.
  const configured = url === 'https://gzpypxgdkxdynovploxn.supabase.co' && !!publicKey && !!rateKey;
  async function rpc(name: string, key: string, body: unknown): Promise<unknown> {
    if (!configured) throw new Error('MCP configuration unavailable');
    const response = await request(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Public catalog unavailable');
    return response.json();
  }
  return {
    async read(tool, args) {
      // This path always runs as anon. Caller cookies and bearer tokens are never forwarded.
      const result = await rpc('launch_mcp_read', publicKey, { p_tool: tool, p_args: args });
      if (result !== null && (typeof result !== 'object' || Array.isArray(result))) {
        throw new Error('Invalid public catalog response');
      }
      return result as Record<string, unknown> | null;
    },
    async allowRequest(client) {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(client));
      const p_client_key = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
      // The service key is restricted in code to this operational counter RPC, never catalog reads.
      return await rpc('launch_mcp_allow_request', rateKey, { p_client_key }) === true;
    },
  };
}
