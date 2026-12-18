import { useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Copy, Loader2, Plug, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import McpConnections from '@/components/McpConnections';
import {
  checkLaunchMcpConnection, LAUNCH_MCP_COMMAND, LAUNCH_MCP_CONFIG,
  LAUNCH_MCP_ENDPOINT, LAUNCH_MCP_PAGE, LAUNCH_MCP_TOOLS,
} from '@/lib/launchMcp';

const prompts = [
  'Find recently launched AI productivity tools and link to their Launch pages.',
  'Which technologies are most common across products on Launch?',
  'Show this week\'s launches ranked by current net votes.',
];

function CopyButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setStatus('error');
    }
  };
  return <div className="flex flex-col items-start gap-2">
    <Button variant="outline" size="sm" onClick={copy} aria-label={label}>
      {status === 'copied' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      {status === 'copied' ? 'Copied' : label}
    </Button>
    <span role="status" className="text-xs text-muted-foreground">
      {status === 'error' ? 'Could not copy. Select the text and copy it manually.' : status === 'copied' ? 'Copied to clipboard.' : ''}
    </span>
  </div>;
}

export default function Mcp() {
  const [checking, setChecking] = useState(false);
  const [connection, setConnection] = useState('');
  const [connectionError, setConnectionError] = useState(false);
  const testConnection = async () => {
    if (checking) return;
    setChecking(true);
    setConnection('');
    setConnectionError(false);
    try {
      const count = await checkLaunchMcpConnection();
      setConnection(`Connected: ${count} read-only tools are available.`);
    } catch (error) {
      setConnectionError(true);
      setConnection(error instanceof Error && error.name !== 'TimeoutError' && error.name !== 'TypeError'
        ? error.message : 'Could not connect. Check your network and try again.');
    } finally {
      setChecking(false);
    }
  };

  return <>
    <Helmet>
      <title>Launch MCP: Discover Products and Submit Launches</title>
      <meta name="description" content="Discover products, create drafts and submit launches from your AI workspace. Browse without an account; connect your Launch account to manage drafts and submit free launches." />
      <link rel="canonical" href={LAUNCH_MCP_PAGE} />
      <meta property="og:title" content="Launch MCP: Discover Products and Submit Launches" />
      <meta property="og:description" content="Explore Launch without an account. Connect your Launch account to create and edit drafts and submit free launches. Pro/Grow purchases continue through Launch's browser checkout." />
      <meta property="og:url" content={LAUNCH_MCP_PAGE} />
      <meta property="og:type" content="website" />
      <meta property="og:image" content="https://trylaunch.ai/social-card.png?v=6" />
      <meta name="twitter:card" content="summary_large_image" />
    </Helmet>

    <article className="bg-background text-foreground">
      <section className="relative overflow-hidden border-b">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,hsl(var(--primary)/0.10),transparent_60%)]" />
        <div className="container relative mx-auto max-w-4xl px-4 py-12 md:py-20">
          <div className="mb-6 flex flex-wrap items-center gap-2">
            <Badge variant="secondary">MCP beta</Badge>
            <Badge variant="outline">Public discovery</Badge>
            <Badge variant="outline">Opt-in submissions</Badge>
          </div>
          <h1 className="max-w-3xl text-4xl font-bold tracking-tight md:text-5xl">Discover products. Submit your launch.</h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-muted-foreground">
            Discover products, create drafts, and submit launches from your AI workspace.
          </p>
          <p className="mt-3 max-w-2xl text-sm leading-7 text-muted-foreground">
            Public discovery needs no account. Sign in and authorize a submission connection to create and edit your drafts, then confirm before submitting a free launch. Pro/Grow purchases continue through Launch's browser checkout.
          </p>

          <Card className="mt-8 border-primary/20">
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-lg"><Plug className="h-5 w-5 text-primary" aria-hidden="true" />Server URL</CardTitle></CardHeader>
            <CardContent>
              <code className="block select-all break-all rounded-md bg-muted/50 p-4 text-sm leading-6">{LAUNCH_MCP_ENDPOINT}</code>
              <div className="mt-4 flex flex-wrap items-start gap-3">
                <CopyButton value={LAUNCH_MCP_ENDPOINT} label="Copy server URL" />
                <Button size="sm" variant="outline" disabled={checking} onClick={testConnection}>
                  {checking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {checking ? 'Checking connection' : 'Test connection'}
                </Button>
              </div>
              <p role="status" aria-live="polite" className={`mt-2 text-sm ${connectionError ? 'text-destructive' : 'text-muted-foreground'}`}>{connection}</p>
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                This page is the setup guide, not the protocol endpoint. Paste the server URL above into your client. Transport: Streamable HTTP. Public discovery needs no authentication; submissions require an authorized connection below.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      <div className="container mx-auto max-w-4xl space-y-12 px-4 py-12 md:py-16">
        <section aria-labelledby="mcp-connect-heading">
          <h2 id="mcp-connect-heading" className="text-2xl font-bold tracking-tight">Connect for public discovery</h2>
          <ol className="mt-5 list-decimal space-y-3 pl-5 leading-7 text-muted-foreground">
            <li>Open your AI client's MCP or custom connector settings.</li>
            <li>Add a remote server named <strong className="text-foreground">Launch</strong>, paste the server URL, and choose Streamable HTTP if asked.</li>
            <li>For public discovery, select no authentication, connect, and try a prompt below. To create drafts or submit launches, authorize a submission connection in the section below.</li>
          </ol>
          <p className="mt-4 text-sm text-muted-foreground">Remote MCP support and configuration vary by client and plan.</p>

          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <Card className="min-w-0">
              <CardHeader><CardTitle className="text-base">Cursor / URL-based configuration</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm leading-6 text-muted-foreground">For clients that accept an <code>mcpServers</code> configuration:</p>
                <pre className="overflow-x-auto rounded-md bg-muted/50 p-4 text-xs leading-6" tabIndex={0} aria-label="Launch MCP JSON configuration"><code>{LAUNCH_MCP_CONFIG}</code></pre>
                <CopyButton value={LAUNCH_MCP_CONFIG} label="Copy configuration" />
              </CardContent>
            </Card>
            <Card className="min-w-0">
              <CardHeader><CardTitle className="text-base">Claude Code</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm leading-6 text-muted-foreground">Run this command in your terminal, then check the connection with <code>/mcp</code>:</p>
                <pre className="overflow-x-auto rounded-md bg-muted/50 p-4 text-xs leading-6" tabIndex={0} aria-label="Claude Code MCP command"><code>{LAUNCH_MCP_COMMAND}</code></pre>
                <CopyButton value={LAUNCH_MCP_COMMAND} label="Copy command" />
              </CardContent>
            </Card>
          </div>
        </section>

        <section aria-labelledby="mcp-prompts-heading">
          <h2 id="mcp-prompts-heading" className="text-2xl font-bold tracking-tight">Start with a question</h2>
          <div className="mt-5 space-y-3">{prompts.map(prompt => <p key={prompt} className="rounded-lg border bg-card px-5 py-4 text-sm leading-6">{prompt}</p>)}</div>
        </section>

        <section aria-labelledby="mcp-tools-heading">
          <h2 id="mcp-tools-heading" className="text-2xl font-bold tracking-tight">Nine tools. One public catalog.</h2>
          <div className="mt-5 divide-y rounded-lg border">{LAUNCH_MCP_TOOLS.map(tool => <div key={tool.name} className="grid gap-1 px-5 py-4 sm:grid-cols-[180px_1fr] sm:gap-4">
            <code className="text-sm font-medium">{tool.name}</code><p className="text-sm leading-6 text-muted-foreground">{tool.description}</p>
          </div>)}</div>
        </section>

        <McpConnections />

        <section className="rounded-lg border bg-muted/20 p-6" aria-labelledby="mcp-access-heading">
          <h2 id="mcp-access-heading" className="flex items-center gap-2 text-xl font-bold"><ShieldCheck className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />Public discovery, scoped submissions</h2>
          <p className="mt-4 text-sm leading-7 text-muted-foreground">Without a connection token, MCP only reads launched products and public profiles and collections. Submission tools require an explicitly authorized connection to your Launch account. Private collections, billing and admin operations remain unavailable. Paid access is never granted from an MCP response or return URL.</p>
          <p className="mt-3 text-sm leading-7 text-muted-foreground">Rankings reflect current net votes, not historical award results. Star ratings and upvotes are separate. Results link back to Launch so you can check the source.</p>
          <p className="mt-3 text-sm leading-7 text-muted-foreground">List results are paginated: up to 20 items per request. Rate limits apply; if a request is throttled, wait a minute before retrying.</p>
          <Button asChild variant="link" className="mt-3 h-auto px-0"><Link to="/submit">To submit a product, use Launch <ArrowRight className="h-4 w-4" aria-hidden="true" /></Link></Button>
        </section>
      </div>
    </article>
  </>;
}
