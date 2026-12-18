import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {createLaunchMcpHandler} from './server.ts';
import {createUsageTracker,type UsageEvent} from './usage.ts';
import {LAUNCH_PROJECT} from './connections.ts';

Deno.test('usage counts validated executions without arguments, tokens or handshake noise',async()=>{
  const events:UsageEvent[]=[];
  const catalog={allowRequest:()=>Promise.resolve(true),read:(_tool:string,args:Record<string,unknown>)=>args.query==='missing'?Promise.resolve(null):args.query==='fail'?Promise.reject(new Error('private database details')):Promise.resolve({items:[]})};
  const token='launch_mcp_'+'b'.repeat(43);
  const account={authenticate:()=>Promise.resolve(true),call:()=>Promise.resolve({status:'draft'})};
  const server=Deno.serve({hostname:'127.0.0.1',port:0,onListen(){}},createLaunchMcpHandler(catalog,account,event=>events.push(event)));
  const client=new Client({name:'usage-test',version:'1.0.0'});
  const authClient=new Client({name:'usage-auth-test',version:'1.0.0'});
  try{
    const url=new URL(`http://127.0.0.1:${server.addr.port}`);
    await client.connect(new StreamableHTTPClientTransport(url));await client.listTools();assert.equal(events.length,0);
    await client.callTool({name:'search_products',arguments:{query:'private search text'}});
    await client.callTool({name:'search_products',arguments:{query:'missing'}});
    await client.callTool({name:'search_products',arguments:{query:'fail'}});
    await client.callTool({name:'search_products',arguments:{limit:0}});assert.equal(events.length,3);
    await authClient.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    await authClient.callTool({name:'create_draft',arguments:{request_id:'33333333-3333-4333-8333-333333333333',fields:{name:'Private product'}}});
    assert.deepEqual(events.map(e=>[e.tool,e.authenticated,e.outcome]),[['search_products',false,'success'],['search_products',false,'not_found'],['search_products',false,'error'],['create_draft',true,'success']]);
    assert(events.every(e=>e.duration_ms>=0));
    assert.doesNotMatch(JSON.stringify(events),/private|Private|launch_mcp_|33333333/);
  }finally{await client.close();await authClient.close();await server.shutdown();}
});

Deno.test('tracker failures cannot change successful tool results',async()=>{
  const server=Deno.serve({hostname:'127.0.0.1',port:0,onListen(){}},createLaunchMcpHandler({allowRequest:()=>Promise.resolve(true),read:()=>Promise.resolve({items:[]})},undefined,()=>{throw new Error('analytics down');}));
  const client=new Client({name:'usage-outage-test',version:'1.0.0'});
  try{await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.addr.port}`)));assert.equal((await client.callTool({name:'search_products',arguments:{}})).isError,undefined);}
  finally{await client.close();await server.shutdown();}
});

Deno.test('background writer sends only aggregate fields and fails safely',async()=>{
  const pending:Promise<unknown>[]=[];let payload:Record<string,unknown>|undefined;let calls=0;
  const tracker=createUsageTracker(LAUNCH_PROJECT,'service-test',p=>pending.push(p),(_url,options)=>{calls++;payload=JSON.parse(String(options?.body));return Promise.resolve(new Response(null,{status:204}));});
  tracker({tool:'search_products',authenticated:false,outcome:'success',duration_ms:12,...{token:'must-not-be-stored',query:'private'}});
  await Promise.all(pending);assert.deepEqual(payload,{p_tool:'search_products',p_authenticated:false,p_outcome:'success',p_duration_ms:12});
  createUsageTracker('https://other.supabase.co','service-test',p=>pending.push(p),()=>{calls++;return Promise.resolve(new Response());})({tool:'search_products',authenticated:false,outcome:'success',duration_ms:0});assert.equal(calls,1);
  const failed:Promise<unknown>[]=[];
  createUsageTracker(LAUNCH_PROJECT,'service-test',p=>failed.push(p),()=>Promise.reject(new Error('secret data')))({tool:'get_product',authenticated:false,outcome:'error',duration_ms:2});
  await Promise.all(failed);
});
