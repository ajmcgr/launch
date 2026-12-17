import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
const exec=promisify(execFile),bin=process.env.PG_TEST_BIN;
test('scoped MCP credentials and submissions in isolated Postgres',{skip:!bin},async t=>{
  const dir=await mkdtemp('/private/tmp/launch-mcp-submit-pg-'),data=`${dir}/data`,env={...process.env,PGHOST:dir,PGPORT:'55475',PGDATABASE:'postgres'};
  let started=false;
  const sql=async q=>{try{return(await exec(`${bin}/psql`,['-XAt','-v','ON_ERROR_STOP=1','-c',q],{env})).stdout.trim().split('\n').at(-1);}catch(e){throw new Error(e.stderr||'Postgres check failed');}};
  const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
  const pid='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444';
  const hash='a'.repeat(64),otherHash='b'.repeat(64);
  const json=x=>JSON.stringify(x).replaceAll("'","''");
  const account=async(tool,args={},h=hash)=>JSON.parse(await sql(`set role service_role;select public.launch_mcp_account('${h}','${tool}','${json(args)}'::jsonb)`));
  const manage=async(user,action,args={})=>JSON.parse(await sql(`set role authenticated;set request.jwt.claims='${json({sub:user,role:'authenticated',session_id:user})}';select public.launch_mcp_manage_connection('${action}',${args.name?`'${args.name}'`:'null'},${args.hash?`'${args.hash}'`:'null'},${args.id?`'${args.id}'`:'null'})`));
  try {
    execFileSync(`${bin}/initdb`,['-D',data,'-A','trust','--no-locale'],{stdio:'ignore'});
    execFileSync(`${bin}/pg_ctl`,['-D',data,'-l',`${dir}/log`,'-o',`-h '' -k ${dir} -p 55475`,'-w','start'],{stdio:'ignore'});started=true;
    await sql(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
      create table auth.users(id uuid primary key,banned_until timestamptz);
      insert into auth.users values('${a}',null),('${b}',null);
      create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
      insert into auth.sessions values('${a}','${a}',null),('${b}','${b}',null);
      create table public.products(id uuid primary key default gen_random_uuid(),owner_id uuid,name text,slug text unique,status text,submission_type text,submitted_by_user_id uuid,original_submitter_id uuid,tagline text,description text,domain_url text,launch_date timestamptz,created_at timestamptz default now());
      create table public.product_categories(id int primary key,name text);insert into public.product_categories values(1,'AI Tools');
      create table public.product_category_map(product_id uuid references public.products,category_id int,primary key(product_id,category_id));
      create table public.product_media(id uuid primary key default gen_random_uuid(),product_id uuid references public.products,type text,url text);
      create table public.orders(id uuid default gen_random_uuid(),user_id uuid,product_id uuid,plan text,stripe_session_id text);
      grant usage on schema public,auth to authenticated,anon,service_role;
      grant all on all tables in schema public to service_role;`);
    await sql(await readFile(new URL('../supabase/migrations/20261217065105_launch_mcp_submission_access.sql',import.meta.url),'utf8'));
    let connection;
    const fields={name:'My App',slug:'my-app',tagline:'A useful app',description:'An original product.',website_url:'https://example.test',category_slugs:['ai-tools'],icon_url:'https://example.test/icon.png',screenshot_urls:['https://example.test/screen.png']};
    await t.test('normal Launch users create/list only their own connection metadata',async()=>{
      connection=await manage(a,'create',{name:'Test client',hash});await manage(b,'create',{name:'Other client',hash:otherHash});
      const list=await manage(a,'list');assert.equal(list.length,1);assert.equal(list[0].name,'Test client');assert(!JSON.stringify(list).includes(hash));
      assert.equal((await manage(b,'revoke',{id:connection.id})).revoked,false);
      await assert.rejects(()=>sql("set role anon;select public.launch_mcp_manage_connection('list')"));
      assert.equal(await sql("select has_table_privilege('anon','public.launch_mcp_connections','select') or has_table_privilege('authenticated','public.launch_mcp_connections','select') or has_function_privilege('authenticated','public.launch_mcp_account(text,text,jsonb)','execute')"),'f');
      await assert.rejects(()=>sql(`set role authenticated;set request.jwt.claims='${json({sub:a,role:'authenticated',session_id:a,client_id:'other'})}';select public.launch_mcp_manage_connection('list')`));
      await sql(`update auth.sessions set not_after=now()-interval '1 hour' where id='${a}'`);
      await assert.rejects(()=>manage(a,'list'));
      await sql(`update auth.sessions set not_after=null where id='${a}'`);
    });
    await t.test('draft creation retries reuse one product; other owners are isolated',async()=>{
      const p=await account('create_draft',{request_id:pid,fields});assert.equal(p.status,'draft');assert.equal(p.name,fields.name);assert.match(p.revision,/^[a-f0-9]{32}$/);
      assert.equal((await account('create_draft',{request_id:pid,fields:{name:'Do not overwrite'}})).name,fields.name);
      assert.equal(await sql('select count(*) from public.products'),'1');
      await assert.rejects(()=>account('get_my_product',{product_id:pid},otherHash));
      await assert.rejects(()=>account('create_draft',{request_id:pid,fields},otherHash));
      assert.equal((await account('list_my_products',{},otherHash)).items.length,0);
    });
    await t.test('edits preserve omitted images and detect stale revisions',async()=>{
      const p=await account('get_my_product',{product_id:pid});
      const updated=await account('update_draft',{product_id:pid,expected_revision:p.revision,fields:{tagline:'Updated'}});
      assert.equal(updated.icon_url,fields.icon_url);assert.deepEqual(updated.screenshot_urls,fields.screenshot_urls);
      await assert.rejects(()=>account('update_draft',{product_id:pid,expected_revision:p.revision,fields:{name:'Stale overwrite'}}));
      await assert.rejects(()=>account('update_draft',{product_id:pid,expected_revision:updated.revision,fields:{owner_id:b}}));
      await assert.rejects(()=>account('update_draft',{product_id:pid,expected_revision:updated.revision,fields:{website_url:'https://user:pass@example.test'}}));
      await assert.rejects(()=>account('update_draft',{product_id:pid,expected_revision:updated.revision,fields:{category_slugs:['missing']}}));
      assert.equal((await account('get_my_product',{product_id:pid})).name,fields.name);
    });
    await t.test('paid requests return existing browser flow without entitlement activation',async()=>{
      const p=await account('get_my_product',{product_id:pid});
      const result=await account('submit_launch',{product_id:pid,expected_revision:p.revision,plan:'pro',confirm:true});
      assert.equal(result.status,'browser_action_required');assert.match(result.url,/trylaunch.ai\/submit\?draft=/);
      assert.equal(await sql('select count(*) from public.orders'),'0');assert.equal((await account('get_my_product',{product_id:pid})).status,'draft');
    });
    await t.test('free submission requires confirmation and is atomic/idempotent',async()=>{
      const p=await account('get_my_product',{product_id:pid});const args={product_id:pid,expected_revision:p.revision,plan:'free'};
      await assert.rejects(()=>account('submit_launch',args));
      const submitted=await account('submit_launch',{...args,confirm:true});assert.equal(submitted.status,'scheduled');
      assert(new Date(submitted.launch_date)>new Date(Date.now()+2*86400000));
      const again=await account('submit_launch',{...args,confirm:true});assert.equal(again.already_submitted,true);
      assert.equal(await sql('select count(*) from public.orders'),'1');
      await assert.rejects(()=>account('update_draft',{product_id:pid,expected_revision:p.revision,fields:{name:'Cannot edit launched queue'}}));
    });
    await t.test('incomplete/invalid drafts roll back without orders or half-created products',async()=>{
      await assert.rejects(()=>account('create_draft',{request_id:other,fields:{name:'Bad',owner_id:b}}));
      assert.equal(await sql(`select count(*) from public.products where id='${other}'`),'0');
      const p=await account('create_draft',{request_id:other,fields:{name:'Incomplete'}});
      await assert.rejects(()=>account('submit_launch',{product_id:other,expected_revision:p.revision,plan:'free',confirm:true}));
      assert.equal((await account('get_my_product',{product_id:other})).status,'draft');
      assert.equal(await sql('select count(*) from public.orders'),'1');
    });
    await t.test('expired, revoked and suspended connections fail closed',async()=>{
      await sql(`update public.launch_mcp_connections set expires_at=now()-interval '1 minute' where id='${connection.id}'`);
      await assert.rejects(()=>account('authenticate'));await assert.rejects(()=>account('list_my_products'));
      await sql(`update public.launch_mcp_connections set expires_at=now()+interval '1 day' where id='${connection.id}'`);
      await sql(`update auth.users set banned_until=now()+interval '1 day' where id='${a}'`);
      await assert.rejects(()=>account('authenticate'));await sql(`update auth.users set banned_until=null where id='${a}'`);
      assert.equal((await manage(a,'revoke',{id:connection.id})).revoked,true);
      await assert.rejects(()=>account('get_my_product',{product_id:pid}));
    });
  } finally {if(started)execFileSync(`${bin}/pg_ctl`,['-D',data,'-m','fast','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
