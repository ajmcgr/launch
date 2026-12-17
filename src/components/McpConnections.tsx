import {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {supabase} from '@/integrations/supabase/client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {LAUNCH_MCP_ENDPOINT} from '@/lib/launchMcp';

type Connection = {id:string;name:string;created_at:string;expires_at:string;revoked_at:string|null};

export default function McpConnections() {
  const [signedIn,setSignedIn]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [connections,setConnections]=useState<Connection[]>([]),[name,setName]=useState('My AI client');
  const [consented,setConsented]=useState(false),[token,setToken]=useState(''),[createdId,setCreatedId]=useState('');
  const [message,setMessage]=useState(''),[error,setError]=useState('');
  const generation=useRef(0);
  const mounted=useRef(true);
  async function request(body:Record<string,unknown>) {
    const {data,error}=await supabase.functions.invoke('mcp-access',{body,signal:AbortSignal.timeout(15000)});
    if(error||data?.error)throw new Error(data?.error||'Could not manage this connection. Sign in again or retry.');
    return data;
  }
  useEffect(()=>{
    mounted.current=true;
    let alive=true;
    const refresh=async(hasUser:boolean)=>{
      const version=++generation.current;
      setSignedIn(hasUser);setToken('');setCreatedId('');setConsented(false);setError('');setMessage('');setBusy(false);setConnections([]);
      if(!hasUser){setLoading(false);return;}
      setLoading(true);
      try {const data=await request({action:'list'});if(alive&&version===generation.current)setConnections(data.connections||[]);}
      catch {if(alive&&version===generation.current)setError('Could not load connections. Try signing in again.');}
      finally {if(alive&&version===generation.current)setLoading(false);}
    };
    void supabase.auth.getSession().then(({data:{session}})=>{if(alive)void refresh(!!session?.user&&!session.user.is_anonymous);});
    const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{
      if(event==='SIGNED_IN'||event==='SIGNED_OUT'||event==='USER_UPDATED')void refresh(!!session?.user&&!session.user.is_anonymous);
    });
    return()=>{alive=false;mounted.current=false;subscription.unsubscribe();};
  },[]);

  const create=async()=>{
    if(busy||!consented)return;
    const version=generation.current;setBusy(true);setError('');setMessage('');setToken('');
    try {
      const data=await request({action:'create',name:name.trim()});
      if(!mounted.current||version!==generation.current)return;
      setToken(data.token);setCreatedId(data.connection.id);setConnections(old=>[data.connection,...old]);setConsented(false);
      setMessage('Connection created. The token is shown only now; store it securely in your MCP client.');
    }catch(e){if(version===generation.current)setError(e instanceof Error?e.message:'Could not create connection.');}
    finally{if(version===generation.current)setBusy(false);}
  };
  const revoke=async(id:string)=>{
    const version=generation.current;setBusy(true);setError('');setMessage('');
    try {
      const data=await request({action:'revoke',id});if(!mounted.current||version!==generation.current)return;
      if(!data.revoked)throw new Error('Connection was not found.');
      setConnections(old=>old.map(item=>item.id===id?{...item,revoked_at:new Date().toISOString()}:item));
      if(id===createdId){setToken('');setCreatedId('');}setMessage('Connection revoked. Its token can no longer be used.');
    }catch(e){if(version===generation.current)setError(e instanceof Error?e.message:'Could not revoke connection.');}
    finally{if(version===generation.current)setBusy(false);}
  };
  const copyConfig=async()=>{
    try {
      await navigator.clipboard.writeText(JSON.stringify({mcpServers:{launch:{url:LAUNCH_MCP_ENDPOINT,headers:{Authorization:`Bearer ${token}`}}}},null,2));
      setMessage('Authenticated configuration copied. It contains a secret: do not commit it or share it.');
    }catch{setError('Could not copy. Copy the token from the field and add it as a Bearer Authorization header in your client.');}
  };

  return <section aria-labelledby="mcp-submission-heading" className="rounded-lg border p-5 sm:p-6 ph-no-capture" data-ph-no-capture data-hj-suppress>
    <h2 id="mcp-submission-heading" className="text-2xl font-bold tracking-tight">Submit your products</h2>
    <p className="mt-4 text-sm leading-7 text-muted-foreground">Sign in to your existing Launch account, then explicitly connect a client. Submission connections can read your products, create and edit your drafts, and submit a completed free launch after your confirmation. Pro/Grow purchases continue in Launch's normal browser checkout. They cannot access billing, admin actions or other users' drafts.</p>
    <p className="mt-3 text-sm leading-7 text-muted-foreground">This beta uses revocable connection tokens, not automatic OAuth sign-in. Your client must support custom Bearer headers, such as Cursor or Claude Code. Reconnect after adding the authenticated configuration to discover the five submission tools. Tokens expire after 30 days. Never use a Supabase key, password or Launch session token.</p>
    {loading?<p role="status" className="mt-5 text-sm text-muted-foreground">Loading connections...</p>:!signedIn?
      <Button asChild className="mt-5"><Link to="/auth?mode=signin&returnTo=%2Fmcp">Sign in to connect a client</Link></Button>:
      <div className="mt-6 space-y-5">
        <div className="max-w-md space-y-2"><Label htmlFor="mcp-client-name">Connection name</Label><Input id="mcp-client-name" value={name} maxLength={80} onChange={e=>setName(e.target.value)} disabled={busy}/></div>
        <label className="flex items-start gap-3 text-sm leading-6"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={consented} onChange={e=>setConsented(e.target.checked)} disabled={busy}/><span>I authorize this client to manage my product drafts and submit launches when I explicitly ask it to.</span></label>
        <Button onClick={create} disabled={busy||!consented||!name.trim()}>Create submission-only connection</Button>
        {token&&<div className="space-y-3 rounded-md border bg-muted/20 p-4" data-private>
          <Label htmlFor="mcp-connection-token">One-time connection token</Label>
          <Input id="mcp-connection-token" type="password" readOnly value={token} autoComplete="off" spellCheck={false} onFocus={e=>e.currentTarget.select()} className="font-mono"/>
          <p className="text-xs leading-5 text-muted-foreground">Use this as the Bearer token in your MCP client. It will not be displayed again after you leave this page. The copied configuration contains the secret; keep it out of source control and chat.</p>
          <Button variant="outline" size="sm" onClick={copyConfig}>Copy authenticated configuration</Button>
        </div>}
        {connections.length>0&&<div><h3 className="mb-3 font-semibold">Your connections</h3><ul className="divide-y rounded-md border">{connections.map(item=>{
          const active=!item.revoked_at&&new Date(item.expires_at)>new Date();
          return <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div className="min-w-0"><p className="break-words text-sm font-medium">{item.name}</p><p className="text-xs text-muted-foreground">{item.revoked_at?'Revoked':active?`Expires ${new Date(item.expires_at).toLocaleDateString()}`:'Expired'}</p></div>{active&&<Button variant="outline" size="sm" disabled={busy} aria-label={`Revoke ${item.name}`} onClick={()=>void revoke(item.id)}>Revoke</Button>}</li>;
        })}</ul></div>}
      </div>}
    <p role="status" aria-live="polite" className="mt-4 text-sm text-muted-foreground">{message}</p>
    {error&&<p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    <div className="mt-6 border-t pt-5"><h3 className="font-semibold">Five authenticated tools</h3><p className="mt-3 break-words font-mono text-xs leading-7">list_my_products / get_my_product / create_draft / update_draft / submit_launch</p><p className="mt-3 text-sm leading-6 text-muted-foreground">Start with: "Create a draft for my product. Show me the saved draft and ask before submitting it." Images must be supplied as HTTPS URLs. A new import never reuses another product's images.</p></div>
  </section>;
}
