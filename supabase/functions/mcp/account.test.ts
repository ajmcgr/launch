import assert from 'node:assert/strict';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createLaunchMcpHandler} from './server.ts';
import {createAccountBackend, createConnectionManagementHandler, LAUNCH_PROJECT, MCP_TOKEN, tokenHash} from './connections.ts';

const token='launch_mcp_'+'a'.repeat(43);
const catalog={read:()=>Promise.resolve({items:[]}),allowRequest:()=>Promise.resolve(true)};
const jwt=(changes:Record<string,unknown>={})=>'test.'+btoa(JSON.stringify({sub:'11111111-1111-4111-8111-111111111111',role:'authenticated',exp:Math.floor(Date.now()/1000)+60,...changes})).replace(/=+$/,'')+'.test';
const req=(body:unknown,bearer=jwt())=>new Request(LAUNCH_PROJECT+'/functions/v1/mcp-access',{method:'POST',headers:{Authorization:`Bearer ${bearer}`,'Content-Type':'application/json'},body:JSON.stringify(body)});

Deno.test('opaque connection exposes five owner tools; anonymous catalog remains nine tools',async()=>{
  const calls:Array<{tool:string;args:Record<string,unknown>}>=[];
  const account={authenticate:(value:string)=>Promise.resolve(value===token),call:(_token:string,tool:string,args:Record<string,unknown>)=>{calls.push({tool,args});return Promise.resolve({status:'draft'});}};
  const server=Deno.serve({hostname:'127.0.0.1',port:0,onListen(){}},createLaunchMcpHandler(catalog,account));
  const client=new Client({name:'submission-regression',version:'1.0.0'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.addr.port}`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    const list=await client.listTools();assert.equal(list.tools.length,14);
    assert.equal(list.tools.find(t=>t.name==='submit_launch')?.annotations?.readOnlyHint,false);
    assert.equal((await client.callTool({name:'create_draft',arguments:{request_id:'33333333-3333-4333-8333-333333333333',fields:{name:'Draft'}}})).isError,undefined);
    for(const args of [
      {product_id:'33333333-3333-4333-8333-333333333333',expected_revision:'a'.repeat(32),plan:'free'},
      {product_id:'33333333-3333-4333-8333-333333333333',expected_revision:'a'.repeat(32),fields:{owner_id:'other'}},
    ])assert.equal((await client.callTool({name:'fields' in args?'update_draft':'submit_launch',arguments:args})).isError,true);
    assert.equal(calls.length,1);
  }finally{await client.close();await server.shutdown();}
});

Deno.test('Supabase session tokens, invalid and revoked MCP tokens are rejected',async()=>{
  const handler=createLaunchMcpHandler(catalog,{authenticate:()=>Promise.resolve(false),call:()=>Promise.reject(new Error('must not run'))});
  for(const value of [jwt(),token,'not-a-token']){
    const response=await handler(new Request('https://launch.test/mcp',{method:'POST',headers:{Authorization:`Bearer ${value}`,'Content-Type':'application/json'},body:'{}'}));
    assert.equal(response.status,401);await response.body?.cancel();
  }
});

Deno.test('connection verification failures fail closed without tools running',async()=>{
  const response=await createLaunchMcpHandler(catalog,{authenticate:()=>Promise.reject(new Error('database credentials')),call:()=>Promise.reject(new Error('must not run'))})(new Request('https://launch.test/mcp',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:'{}'}));
  assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/database credentials/);
});

Deno.test('connection management verifies normal Launch identity and stores only a hash',async()=>{
  const calls:Array<{url:string;body:string}>=[];
  const handler=createConnectionManagementHandler(LAUNCH_PROJECT,'anon-test',(url,options)=>{
    calls.push({url:String(url),body:String(options?.body||'')});
    if(String(url).endsWith('/auth/v1/user'))return Promise.resolve(Response.json({id:'11111111-1111-4111-8111-111111111111'}));
    return Promise.resolve(Response.json({id:'connection',name:'Client',expires_at:'2027-01-01'}));
  });
  const response=await handler(req({action:'create',name:'Client'}));assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const data=await response.json();assert(MCP_TOKEN.test(data.token));
  const body=JSON.parse(calls[1].body);assert.equal(body.p_hash,await tokenHash(data.token));assert(!calls[1].body.includes(data.token));assert.equal(body.user_id,undefined);
});

Deno.test('anonymous, expired, OAuth-delegated or mismatched sessions cannot create a token',async()=>{
  let requests=0;
  const handler=createConnectionManagementHandler(LAUNCH_PROJECT,'anon-test',()=>{requests++;return Promise.resolve(Response.json({id:'wrong-user'}));});
  for(const bearer of [token,jwt({role:'anon'}),jwt({exp:1}),jwt({client_id:'delegated-client'}),jwt({is_anonymous:true})])assert.equal((await handler(req({action:'create',name:'Client'},bearer))).status,401);
  assert.equal(requests,0);
  assert.equal((await handler(req({action:'create',name:'Client'}))).status,401);assert.equal(requests,1);
});

Deno.test('management rejects cross-project configuration and sensitive injected arguments',async()=>{
  let calls=0;
  const bad=createConnectionManagementHandler('https://other.supabase.co','anon',()=>{calls++;return Promise.resolve(Response.json({}));});
  assert.equal((await bad(req({action:'list'}))).status,503);assert.equal(calls,0);
  const handler=createConnectionManagementHandler(LAUNCH_PROJECT,'anon',()=>Promise.resolve(Response.json({id:'11111111-1111-4111-8111-111111111111'})));
  assert.equal((await handler(req({action:'create',name:'Client',user_id:'other'}))).status,400);
});

Deno.test('account backend hashes incoming tokens and never forwards native sessions',async()=>{
  let observed='';
  const backend=createAccountBackend(LAUNCH_PROJECT,'service-test',(_url,options)=>{observed=String(options?.body);return Promise.resolve(Response.json({connected:true}));});
  assert.equal(await backend.authenticate(token),true);assert(!observed.includes(token));assert.match(JSON.parse(observed).p_hash,/^[a-f0-9]{64}$/);
  assert.equal(await backend.authenticate(jwt()),false);
});
