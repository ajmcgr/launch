import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {mcpTrackerSchema} from '../src/lib/mcpTracker.ts';
const zero={calls:0,success:0,not_found:0,errors:0,authenticated:0};
const empty={period_days:7,summary:{...zero,avg_ms:0,active_connections:0,connected_members:0,free_submissions:0},daily:[],tools:[],connections:[],submissions:[]};
test('empty tracker state is valid but missing/malformed data fails instead of displaying false zeros',()=>{
  assert.deepEqual(mcpTrackerSchema.parse(empty),empty);
  for(const value of [null,{}, {...empty,period_days:365},{...empty,summary:{...empty.summary,calls:-1}}])assert.equal(mcpTrackerSchema.safeParse(value).success,false);
});
test('tracker is a protected admin tab with error, loading and historical-data disclosure',async()=>{
  const admin=await readFile(new URL('../src/pages/Admin.tsx',import.meta.url),'utf8');
  const component=await readFile(new URL('../src/components/admin/AdminMcpTab.tsx',import.meta.url),'utf8');
  assert.match(admin,/<TabsTrigger value="mcp">MCP/);assert.match(admin,/<TabsContent value="mcp"[^>]*><AdminMcpTab/);
  assert.match(component,/supabase.rpc\('admin_mcp_tracker'/);assert.doesNotMatch(component,/\.from\(/);
  assert.match(component,/role="alert"/);assert.match(component,/Loading MCP activity/);
  assert.match(component,/earlier calls cannot be reconstructed/);assert.match(component,/not unique people or HTTP requests/);
});
