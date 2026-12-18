import {LAUNCH_PROJECT} from './connections.ts';

export type UsageEvent = {tool:string;authenticated:boolean;outcome:'success'|'not_found'|'error';duration_ms:number};
export type UsageTracker = (event:UsageEvent)=>void;

export function recordUsage(tracker:UsageTracker|undefined,tool:string,authenticated:boolean,outcome:UsageEvent['outcome'],started:number) {
  try {tracker?.({tool,authenticated,outcome,duration_ms:Math.max(0,Math.min(60000,Math.round(performance.now()-started)))});} catch { /* Analytics must never change a tool result. */ }
}

export function createUsageTracker(url:string,key:string,waitUntil:(work:Promise<unknown>)=>void,request:typeof fetch=fetch):UsageTracker {
  return event=>{
    if(url!==LAUNCH_PROJECT||!key)return;
    const work=(async()=>{
      try {
        const response=await request(`${url}/rest/v1/rpc/launch_mcp_record_tool_usage`,{
          method:'POST',headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
          body:JSON.stringify({p_tool:event.tool,p_authenticated:event.authenticated,p_outcome:event.outcome,p_duration_ms:event.duration_ms}),
          signal:AbortSignal.timeout(2000),
        });
        if(!response.ok)console.warn('MCP usage metric unavailable');
        await response.body?.cancel();
      } catch {console.warn('MCP usage metric unavailable');}
    })();
    try {waitUntil(work);} catch { /* The promise already handles failures without logging request data. */ }
  };
}
