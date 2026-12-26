// The physical five-minute archive block is not the graph resolution.
// Direct events are already identity-deduplicated by the authorized writer.
// Expand them once in the Worker (not through a D1 virtual-table join).
const STEP=30_000;
const SLOTS=10;
const round=(value)=>{
  const scaled=value*100,nearest=Math.round(scaled);
  if (Math.abs(Math.abs(scaled-nearest)-0.5)>1e-9) return nearest/100;
  // SQLite ROUND honors the binary value at a decimal tie (e.g. 1.005
  // belongs below the half-cent). toFixed does likewise for positive probes.
  return Number(value.toFixed(2));
};

export function appendDirectFinePoints(blocks,roster,byTask,start,until) {
  const targets=new Map(roster.map(row=>[row.task_id,{series:row.series_id,data:byTask.get(row.task_id)}]));
  for (const {at,events} of blocks) {
    const bySeries=new Map();
    const parsed=JSON.parse(events);
    for (const key of Object.keys(parsed)) {
      const r=parsed[key], target=targets.get(r[0]);
      if (!target?.data || target.series!==r[1]) continue;
      const stamp=r[3],index=Math.floor((stamp-at)/STEP),bucket=at+index*STEP;
      if (index<0 || index>=SLOTS || bucket<start || stamp>until) continue;
      let slots=bySeries.get(target);
      if (!slots) bySeries.set(target,slots=Array(SLOTS));
      let acc=slots[index];
      if (!acc) slots[index]=acc=[0,0,0,0,0];
      if (r[4]===1) {
        const sum=acc[0],v=r[5],next=sum+v;
        // Retain the compensation used by SQLite sum for fractional latency.
        acc[1]+=Math.abs(sum)>=Math.abs(v)?(sum-next)+v:(v-next)+sum;
        acc[0]=next;acc[2]++;
      }
      acc[3]+=r[6]??0;acc[4]+=r[7]??0;
    }
    for (const [target,slots] of bySeries) for(let i=0;i<SLOTS;i++){
      const acc=slots[i];
      if (!acc) continue; // no observation is not a failed probe
      const [sum,extra,ok,sent,lost]=acc;
      target.data.points.push({bucket_start:at+i*STEP,avg_latency_ms:ok?round((sum+extra)/ok):null,
        packet_loss_pct:target.data.kind==='icmp'&&sent?round(100*lost/sent):null});
    }
  }
}
