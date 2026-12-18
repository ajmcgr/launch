import {z} from 'zod';

const count=z.number().int().nonnegative();
const totals={calls:count,success:count,not_found:count,errors:count,authenticated:count};
export const mcpTrackerSchema=z.object({
  period_days:z.union([z.literal(7),z.literal(30)]),
  summary:z.object({...totals,avg_ms:count,active_connections:count,connected_members:count,free_submissions:count}),
  daily:z.array(z.object({...totals,day:z.string()})),
  tools:z.array(z.object({...totals,tool:z.string(),avg_ms:count})),
  connections:z.array(z.object({id:z.string(),name:z.string(),username:z.string().nullable(),created_at:z.string(),expires_at:z.string(),revoked_at:z.string().nullable()})),
  submissions:z.array(z.object({id:z.string(),product_name:z.string(),slug:z.string().nullable(),status:z.string().nullable(),username:z.string().nullable(),created_at:z.string()})),
});
export type McpTrackerData=z.infer<typeof mcpTrackerSchema>;
