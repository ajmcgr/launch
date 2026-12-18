import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
const exec=promisify(execFile),bin=process.env.PG_TEST_BIN;
test('MCP admin tracker authorization and aggregates',{skip:!bin},async t=>{
  const dir=await mkdtemp('/private/tmp/launch-mcp-tracker-pg-'),data=`${dir}/data`,env={...process.env,PGHOST:dir,PGPORT:'55476',PGDATABASE:'postgres'};let started=false;
  const admin='11111111-1111-4111-8111-111111111111',member='22222222-2222-4222-8222-222222222222';
  const sql=async q=>{try{return(await exec(`${bin}/psql`,['-XAt','-v','ON_ERROR_STOP=1','-c',q],{env})).stdout.trim().split('\n').at(-1);}catch(e){throw new Error(e.stderr||'Database test failed');}};
  const read=async(days=7)=>JSON.parse(await sql(`set role authenticated;set request.jwt.claims='{"sub":"${admin}","role":"authenticated"}';select public.admin_mcp_tracker(${days})`));
  try{
    execFileSync(`${bin}/initdb`,['-D',data,'-A','trust','--no-locale'],{stdio:'ignore'});
    execFileSync(`${bin}/pg_ctl`,['-D',data,'-l',`${dir}/log`,'-o',`-h '' -k ${dir} -p 55476`,'-w','start'],{stdio:'ignore'});started=true;
    await sql(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
      create type public.app_role as enum('admin','user');create table public.user_roles(user_id uuid,role public.app_role);
      insert into public.user_roles values('${admin}','admin');
      create function public.has_role(_user_id uuid,_role public.app_role) returns boolean language sql stable as $$select exists(select 1 from public.user_roles where user_id=_user_id and role=_role)$$;
      create table public.users(id uuid,username text);insert into public.users values('${admin}','admin'),('${member}','member');
      create table public.launch_mcp_connections(id uuid default gen_random_uuid(),user_id uuid,name text,token_hash text,created_at timestamptz default now(),expires_at timestamptz,revoked_at timestamptz);
      insert into public.launch_mcp_connections(user_id,name,token_hash,expires_at) values('${member}','Client','hidden-token-hash',now()+interval '1 day');
      create table public.products(id uuid,name text,slug text,status text);
      create table public.orders(id uuid default gen_random_uuid(),user_id uuid,product_id uuid,plan text,stripe_session_id text,created_at timestamptz default now());
      insert into public.orders(user_id,plan,stripe_session_id) values('${member}','free','mcp_free_fixture'),('${member}','free','normal_free'),('${member}','skip','stripe_paid');
      grant usage on schema public,auth to anon,authenticated,service_role;`);
    await sql(await readFile(new URL('../supabase/migrations/20261218082024_launch_mcp_admin_tracker.sql',import.meta.url),'utf8'));
    await t.test('only real admins can read; public/client writes and raw reads are denied',async()=>{
      await assert.rejects(()=>sql('set role anon;select public.admin_mcp_tracker(7)'));
      await assert.rejects(()=>sql(`set role authenticated;set request.jwt.claims='{"sub":"${member}","role":"authenticated"}';select public.admin_mcp_tracker(7)`));
      await assert.rejects(()=>sql(`set role authenticated;set request.jwt.claims='{"sub":"${admin}","role":"authenticated","client_id":"other-app"}';select public.admin_mcp_tracker(7)`));
      await assert.rejects(()=>sql('set role authenticated;select * from public.launch_mcp_tool_usage'));
      await assert.rejects(()=>sql("set role authenticated;select public.launch_mcp_record_tool_usage('search_products',false,'success',10)"));
      const result=await read();assert.equal(result.summary.calls,0);assert.equal(result.daily.length,7);assert.equal(result.summary.active_connections,1);assert.equal(result.summary.connected_members,1);assert.equal(result.summary.free_submissions,1);assert.doesNotMatch(JSON.stringify(result),/hidden-token-hash|token_hash/);
      await assert.rejects(()=>read(365));
    });
    await t.test('success, failure, authentication and timing metrics are accurate',async()=>{
      for(const [tool,auth,outcome,ms] of [['search_products',false,'success',50],['search_products',false,'success',100],['get_product',false,'not_found',40],['create_draft',true,'success',20],['update_draft',true,'error',10]])await sql(`set role service_role;select public.launch_mcp_record_tool_usage('${tool}',${auth},'${outcome}',${ms})`);
      const result=await read();assert.equal(result.summary.calls,5);assert.equal(result.summary.success,3);assert.equal(result.summary.errors,1);assert.equal(result.summary.not_found,1);assert.equal(result.summary.authenticated,2);assert.equal(result.summary.avg_ms,44);assert.equal(result.tools.find(t=>t.tool==='search_products').avg_ms,75);
      await assert.rejects(()=>sql("set role service_role;select public.launch_mcp_record_tool_usage('private prompt',false,'success',10)"));
    });
    await t.test('concurrent increments are atomic and periods exclude old activity',async()=>{
      await Promise.all(Array.from({length:8},()=>sql("set role service_role;select public.launch_mcp_record_tool_usage('search_products',false,'success',10)")));
      assert.equal((await read()).summary.calls,13);
      await sql("insert into public.launch_mcp_tool_usage values((now() at time zone 'UTC')::date-10,'search_products',false,'success',50,500)");
      assert.equal((await read()).summary.calls,13);assert.equal((await read(30)).summary.calls,63);assert.equal((await read(30)).daily.length,30);
    });
  }finally{if(started)execFileSync(`${bin}/pg_ctl`,['-D',data,'-m','immediate','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
