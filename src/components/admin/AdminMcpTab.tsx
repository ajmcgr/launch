import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {supabase} from '@/integrations/supabase/client';
import {mcpTrackerSchema} from '@/lib/mcpTracker';
import {Card,CardContent,CardDescription,CardHeader,CardTitle} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';

const date=(value:string)=>new Date(value).toLocaleString();
const number=(value:number)=>value.toLocaleString();

export default function AdminMcpTab(){
  const [days,setDays]=useState<7|30>(7);
  const query=useQuery({
    queryKey:['admin-mcp-tracker',days],
    queryFn:async()=>{
      const {data,error}=await supabase.rpc('admin_mcp_tracker',{p_days:days}).abortSignal(AbortSignal.timeout(15000));
      if(error)throw new Error('Could not load MCP activity. Admin access is required.');
      return mcpTrackerSchema.parse(data);
    },
    staleTime:30000,refetchInterval:60000,retry:1,
  });
  const data=query.data;
  return <div className="container mx-auto max-w-6xl space-y-6 px-4 py-8">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><h2 className="text-2xl font-bold">MCP activity</h2><p className="mt-2 text-sm text-muted-foreground">Tool executions, connected members and launches submitted through MCP.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="mcp-tracking-period">Reporting period</label>
        <select id="mcp-tracking-period" className="h-10 rounded-md border bg-background px-3 text-sm" value={days} onChange={e=>setDays(Number(e.target.value) as 7|30)}>
          <option value={7}>Past 7 UTC days</option><option value={30}>Past 30 UTC days</option>
        </select>
        <Button variant="outline" onClick={()=>void query.refetch()} disabled={query.isFetching}>{query.isFetching?'Refreshing...':'Refresh'}</Button>
      </div>
    </div>
    <p className="text-sm leading-6 text-muted-foreground">Usage tracking starts with this deployment; earlier calls cannot be reconstructed. Counts are best-effort validated tool executions, including retries, not unique people or HTTP requests. Invalid arguments and connection handshakes are excluded. No prompts, arguments, tokens or IP addresses are stored.</p>
    {query.isPending&&<p role="status">Loading MCP activity...</p>}
    {query.isError&&<p role="alert" className="rounded-md border border-destructive p-4 text-sm text-destructive">Could not refresh MCP activity. {data?'Previously loaded figures are shown below. ':''}Please retry.</p>}
    {data&&<>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[
          ['Tool executions',number(data.summary.calls),`${number(data.summary.authenticated)} authenticated / ${number(data.summary.calls-data.summary.authenticated)} anonymous`],
          ['Successful results',data.summary.calls?`${Math.round(data.summary.success/data.summary.calls*100)}%`:'No calls yet',`${number(data.summary.errors)} errors / ${number(data.summary.not_found)} not found`],
          ['Mean execution time',data.summary.calls?`${number(data.summary.avg_ms)} ms`:'No calls yet','Tool backend time, excluding connection setup'],
          ['Active connections',number(data.summary.active_connections),'Unexpired and unrevoked, across all dates'],
          ['Connected members',number(data.summary.connected_members),'Distinct members with active connections'],
          ['Free launches submitted',number(data.summary.free_submissions),`MCP free-order receipts in the selected ${days} UTC days`],
        ].map(([title,value,detail])=><Card key={title}><CardHeader><CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{value}</p><p className="mt-2 text-xs leading-5 text-muted-foreground">{detail}</p></CardContent></Card>)}
      </div>
      <Card><CardHeader><CardTitle>Usage by tool</CardTitle><CardDescription>Successful Pro/Grow handoffs are tool results, not paid purchases or fulfilled launches.</CardDescription></CardHeader><CardContent>
        {!data.tools.length?<p className="text-sm text-muted-foreground">No recorded tool executions in this period.</p>:<div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-sm"><thead><tr className="border-b">{['Tool','Calls','Success','Not found','Errors','Authenticated','Mean ms'].map(h=><th className="p-2 font-medium" key={h}>{h}</th>)}</tr></thead><tbody>{data.tools.map(row=><tr key={row.tool} className="border-b"><td className="p-2 font-mono text-xs">{row.tool}</td>{[row.calls,row.success,row.not_found,row.errors,row.authenticated,row.avg_ms].map((value,i)=><td className="p-2" key={i}>{number(value)}</td>)}</tr>)}</tbody></table></div>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Daily activity</CardTitle><CardDescription>Calendar days in UTC; the current day is incomplete.</CardDescription></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full min-w-[480px] text-left text-sm"><thead><tr className="border-b">{['UTC day','Calls','Success','Not found','Errors'].map(h=><th className="p-2 font-medium" key={h}>{h}</th>)}</tr></thead><tbody>{[...data.daily].reverse().map(row=><tr key={row.day} className="border-b"><td className="p-2">{row.day}</td>{[row.calls,row.success,row.not_found,row.errors].map((value,i)=><td className="p-2" key={i}>{number(value)}</td>)}</tr>)}</tbody></table></div></CardContent></Card>
      <Card><CardHeader><CardTitle>Recent MCP submissions</CardTitle><CardDescription>Latest 20 free submissions in the selected period. Paid browser continuations are not counted here.</CardDescription></CardHeader><CardContent>
        {!data.submissions.length?<p className="text-sm text-muted-foreground">No MCP free submissions in this period.</p>:<ul className="divide-y">{data.submissions.map(row=><li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div>{row.status==='launched'&&row.slug?<Link className="font-medium underline" to={`/launch/${row.slug}`}>{row.product_name}</Link>:<p className="font-medium">{row.product_name}</p>}<p className="text-xs text-muted-foreground">{row.username?`@${row.username}`:'Member unavailable'} : {date(row.created_at)}</p></div><Badge variant="secondary">{row.status||'Removed'}</Badge></li>)}</ul>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Recent connections</CardTitle><CardDescription>Latest 20 across all dates. Credentials and token hashes are never returned.</CardDescription></CardHeader><CardContent>
        {!data.connections.length?<p className="text-sm text-muted-foreground">No MCP connections created yet.</p>:<ul className="divide-y">{data.connections.map(row=><li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div className="min-w-0"><p className="break-words font-medium">{row.name}</p><p className="text-xs text-muted-foreground">{row.username?`@${row.username}`:'Member unavailable'} : created {date(row.created_at)}</p><p className="text-xs text-muted-foreground">Expires {date(row.expires_at)}</p></div><Badge variant="secondary">{row.revoked_at?'Revoked':new Date(row.expires_at)>new Date()?'Active':'Expired'}</Badge></li>)}</ul>}
      </CardContent></Card>
      {query.dataUpdatedAt>0&&<p className="text-xs text-muted-foreground">Last loaded {date(new Date(query.dataUpdatedAt).toISOString())}. Refreshes every minute while this tab is open.</p>}
    </>}
  </div>;
}
