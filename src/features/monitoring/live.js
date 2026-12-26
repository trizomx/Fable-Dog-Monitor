import { MONITOR_ID } from './protocol.js';
import { getWssReportScheduleState } from '../../utils/settings.js';

const HOUR=3_600_000;

/** Preserve the Agent's backend UTC schedule. null means polling only. */
export function taskLatencyStreamUntil(settings,now=Date.now()) {
  if (settings?.is_public!=='true' ||
      ![undefined,null,false,'false',0].includes(settings?.turnstile_enabled) ||
      !getWssReportScheduleState(settings,now).active) return null;
  const next=(Math.floor(now/HOUR)+1)*HOUR;
  for (let i=0;i<24;i++)
    if (!getWssReportScheduleState(settings,next+i*HOUR).active) return next+i*HOUR;
  return next+23*HOUR;
}

export function liveLatencyRows(events,tasks) {
  const plan=new Map(tasks.map(t=>[t.id,t]));
  return events.flatMap(e=>{
    const task=plan.get(e.id);
    if (!task || task.revision!==e.revision || !['tcp','icmp'].includes(task.kind)) return [];
    return [[e.id,task.series_id,e.revision,e.checked_at,e.ok?e.latency_ms:null,
      task.kind==='icmp'?e.packets_sent:null,task.kind==='icmp'?e.packets_lost:null]];
  });
}

export function taskLatencySocketScope(attachment,message) {
  const node=message?.node;
  if (typeof node!=='string'||!MONITOR_ID.test(node)||attachment.latencyScope!==node||
      attachment.scope!==node||!attachment.serverIds?.includes(node)) return null;
  return node;
}
