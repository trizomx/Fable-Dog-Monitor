// Resolved JSON is scoped to a D1 binding and access class. Never cache
// authorization or cache a Workers Response/D1 promise across requests.
const groups = new WeakMap();
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_ENTRIES = 48;
const MAX_ACTIVE = 8;
const LEASE_MS = 30_000;
const TTL_MS = 25_000;
const WAIT_MS = 100;
const WAIT_TICKS = 20;

export class MonitorLatencyBusyError extends Error {}

function groupFor(binding) {
  let group = groups.get(binding);
  if (!group) {
    group = {ready:new Map(), active:new Map(), bytes:0};
    groups.set(binding,group);
  }
  return group;
}

function remove(group,key) {
  const cell=group.ready.get(key);
  if (!cell) return;
  group.bytes-=cell.bytes;
  group.ready.delete(key);
}

export async function readCachedLatency(binding,key,read,now=Date.now,ttl=TTL_MS,keep=ttl) {
  const group=groupFor(binding);
  const initial=now();
  for (const [k,cell] of group.ready) if (cell.keepUntil<=initial) remove(group,k);
  for (const [k,cell] of group.active) if (cell.until<=initial) group.active.delete(k);
  const owner=group.active.get(key);
  if (owner) {
    for (let tick=0;tick<WAIT_TICKS&&group.active.has(key);tick++) {
      // A fresh timer belongs to this request's I/O context. Awaiting a
      // promise doing the other request's D1 I/O is not portable to Workers.
      await new Promise(resolve=>setTimeout(resolve,WAIT_MS));
    }
    const cached=group.ready.get(key);
    if (cached && (cached.until>now() || (cached.owner===owner && cached.keepUntil>now()))) return cached.body;
    // Failed or slow leaders must not fan out into new D1 reads.
    throw new MonitorLatencyBusyError();
  }

  const cached=group.ready.get(key);
  if (cached && (cached.until>now() || (cached.owner===owner && cached.keepUntil>now()))) return cached.body;
  if (group.active.size>=MAX_ACTIVE) throw new MonitorLatencyBusyError();
  const ticket={until:initial+LEASE_MS};
  group.active.set(key,ticket);
  try {
    const body=JSON.stringify(await read(cached?.body));
    const bytes=2*body.length;
    if (group.active.get(key)===ticket&&bytes<=MAX_BYTES) {
      remove(group,key);
      while (group.bytes+bytes>MAX_BYTES||group.ready.size>=MAX_ENTRIES)
        remove(group,group.ready.keys().next().value);
      group.ready.set(key,{body,bytes,owner:ticket,until:now()+ttl,keepUntil:now()+keep});
      group.bytes+=bytes;
    }
    return body;
  } finally {
    if (group.active.get(key)===ticket) group.active.delete(key);
  }
}
