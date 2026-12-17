import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';

const exec=promisify(execFile),pgBin=process.env.PG_TEST_BIN;
test('public MCP catalog and rate limits against isolated Postgres', {skip:!pgBin}, async t=>{
  const dir=await mkdtemp('/private/tmp/launch-mcp-pg-'),data=`${dir}/data`;
  const env={...process.env,PGHOST:dir,PGPORT:'55474',PGDATABASE:'postgres'};let started=false;
  const sql=async q=>(await exec(`${pgBin}/psql`,['-XAt','-v','ON_ERROR_STOP=1','-c',q],{env})).stdout.trim();
  const read=async(tool,args={})=>JSON.parse((await sql(`set role anon; select public.launch_mcp_read('${tool}','${JSON.stringify(args).replaceAll("'","''")}'::jsonb)`)).split('\n').at(-1)||'null');
  try{
    execFileSync(`${pgBin}/initdb`,['-D',data,'-A','trust','--no-locale'],{stdio:'ignore'});
    execFileSync(`${pgBin}/pg_ctl`,['-D',data,'-l',`${dir}/server.log`,'-o',`-h '' -k ${dir} -p 55474`,'-w','start'],{stdio:'ignore'});started=true;
    await sql(`create role anon;create role authenticated;create role service_role bypassrls;
      create table public.public_products(id uuid primary key,name text,slug text,tagline text,description text,domain_url text,status text,launch_date timestamptz,owner_id uuid);
      create table public.public_profiles(id uuid primary key,username text,name text,bio text);
      create table public.product_media(id uuid,product_id uuid,type text,url text);
      create table public.product_vote_counts(product_id uuid,net_votes bigint);
      create table public.product_rating_stats(product_id uuid,average_rating numeric,rating_count integer);
      create table public.product_categories(id int,name text);
      create table public.product_category_map(product_id uuid,category_id int);
      create table public.stack_items(id int,name text,slug text);
      create table public.product_stack_map(product_id uuid,stack_item_id int);
      create table public.product_makers(product_id uuid,user_id uuid);
      create table public.user_collections(id uuid,user_id uuid,name text,slug text,description text,is_public boolean,is_featured boolean,updated_at timestamptz);
      create table public.user_collection_items(collection_id uuid,product_id uuid,added_at timestamptz,note text);
      grant usage on schema public to anon,authenticated,service_role;grant select on all tables in schema public to anon;`);
    await sql(await readFile(new URL('../supabase/migrations/20261217035954_launch_public_mcp_catalog.sql',import.meta.url),'utf8'));
    await sql(`insert into public.public_profiles values('11111111-1111-4111-8111-111111111111','maker','Maker','Public bio');
      insert into public.public_products select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'Public App '||i,'public-'||i,'A public tool','Description','https://example.test','launched',now()-interval '1 hour','11111111-1111-4111-8111-111111111111' from generate_series(1,21)i;
      insert into public.public_products values('00000000-0000-4000-8000-000000000022','Secret Draft','secret-draft','Private','Secret','https://secret.test','draft',now(),null),('00000000-0000-4000-8000-000000000023','Future App','future-app','Future','Future','https://future.test','launched',now()+interval '1 day',null);
      insert into public.product_vote_counts values('00000000-0000-4000-8000-000000000001',9000);
      insert into public.product_rating_stats values('00000000-0000-4000-8000-000000000001',4.5,3);
      insert into public.product_categories values(1,'AI Tools');insert into public.stack_items values(1,'React','react');
      insert into public.product_category_map select id,1 from public.public_products;insert into public.product_stack_map select id,1 from public.public_products;
      insert into public.user_collections values('22222222-2222-4222-8222-222222222222',null,'Public Collection','public-collection','Description',true,false,now()),('33333333-3333-4333-8333-333333333333',null,'Private Collection','private-collection','Secret',false,false,now());
      insert into public.user_collection_items select c.id,p.id,now(),'Private note should not leak' from public.user_collections c cross join public.public_products p;`);
    await t.test('search excludes drafts/future launches and paginates without truncating',async()=>{
      const first=await read('search_products',{limit:20});assert.equal(first.items.length,20);assert.equal(first.has_more,true);
      const next=await read('search_products',{limit:20,offset:20});assert.equal(next.items.length,1);assert.equal(next.has_more,false);
      assert.equal(await read('get_product',{slug:'secret-draft'}),null);assert.equal(await read('get_product',{slug:'future-app'}),null);
      assert.equal((await read('search_products',{query:"') or true --"})).items.length,0);
    });
    await t.test('ratings and votes remain distinct and sensitive fields are omitted',async()=>{
      const product=await read('get_product',{slug:'public-1'});assert.equal(product.ratings.average,4.5);assert.equal(product.ratings.count,3);assert.equal(product.net_votes,9000);
      for(const field of ['owner_id','user_id','email','verified_mrr','stripe_customer_id']) assert.equal(field in product,false);
      assert.equal(product.url,'https://trylaunch.ai/launch/public-1');
    });
    await t.test('taxonomy filters and counts only public launched products',async()=>{
      const cats=await read('list_categories');assert.equal(cats.items[0].product_count,21);assert.equal(cats.items[0].slug,'ai-tools');
      const tech=await read('list_technologies');assert.equal(tech.items[0].product_count,21);
      assert.equal((await read('search_products',{category:'ai-tools',technology:'react'})).items.length,10);
      assert.equal((await read('search_products',{category:'nonexistent'})).items.length,0);
    });
    await t.test('private collections and item notes never leak',async()=>{
      const list=await read('list_collections');assert.deepEqual(list.items.map(x=>x.slug),['public-collection']);
      assert.equal(await read('get_collection',{slug:'private-collection'}),null);
      const collection=await read('get_collection',{slug:'public-collection'});assert.equal(collection.products.length,10);
      assert.doesNotMatch(JSON.stringify(collection),/Private note|owner_id|user_id|Secret Draft/);
    });
    await t.test('rankings are labelled live rather than historical awards',async()=>{
      const ranked=await read('get_rankings',{period:'all'});assert.equal(ranked.items[0].slug,'public-1');assert.equal(ranked.provisional,true);assert.match(ranked.score_basis,/not historical/);
      await assert.rejects(()=>read('get_rankings',{date:'2099-01-01'}));
    });
    await t.test('maker profiles return public launched products only',async()=>{
      const maker=await read('get_maker',{username:'maker'});assert.equal(maker.products.length,10);assert.equal(maker.username,'maker');assert.equal(maker.id,undefined);
    });
    await t.test('invalid limits and unknown RPC tools are rejected',async()=>{
      for(const args of [{limit:21},{offset:501},{query:'x'.repeat(101)}])await assert.rejects(()=>read('search_products',args));
      await assert.rejects(()=>read('execute_sql',{}));
    });
    await t.test('service-only counters enforce client and global caps',async()=>{
      await sql(`set role service_role;do $$ begin for i in 1..60 loop if not public.launch_mcp_allow_request(repeat('a',64)) then raise exception 'Early limit';end if;end loop;if public.launch_mcp_allow_request(repeat('a',64)) then raise exception 'Client limit failed';end if;end;$$;`);
      await sql('truncate public.launch_mcp_rate_windows');
      await sql(`set role service_role;do $$ begin for i in 1..600 loop if not public.launch_mcp_allow_request(lpad(to_hex(i),64,'0')) then raise exception 'Early global limit';end if;end loop;if public.launch_mcp_allow_request(repeat('b',64)) then raise exception 'Global limit failed';end if;end;$$;`);
      assert.equal(await sql("select has_table_privilege('anon','public.launch_mcp_rate_windows','select') or has_function_privilege('anon','public.launch_mcp_allow_request(text)','execute')"),'f');
    });
  }finally{if(started)execFileSync(`${pgBin}/pg_ctl`,['-D',data,'-m','fast','-w','stop'],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
});
