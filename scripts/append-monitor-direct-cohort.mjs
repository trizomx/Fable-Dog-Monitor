import { appendFileSync, readFileSync } from 'node:fs';

const raw=process.env.MONITOR_DIRECT_D1_NODES?.trim()??'';
if (raw) {
  const nodeID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const nodes=raw.split(',').map(id=>id.trim().toLowerCase());
  if (nodes.length>17 || new Set(nodes).size!==nodes.length || nodes.some(id=>!nodeID.test(id)))
    throw new Error('Invalid MONITOR_DIRECT_D1_NODES: use at most 17 unique, comma-separated node UUIDs');
  const path=process.argv[2];
  if (!path || process.argv.length!==3) throw new Error('Expected path to generated wrangler.toml');
  const existing=readFileSync(path,'utf8');
  const tables=[...existing.matchAll(/^\s*(\[\[?[^\]\r\n]+\]\]?)\s*(?:#.*)?$/gm)];
  if (tables.at(-1)?.[1]!=='[vars]' || /^\s*MONITOR_DIRECT_D1_NODES\s*=/m.test(existing))
    throw new Error('Refusing to append direct monitoring cohort outside a fresh [vars] section');
  appendFileSync(path,(existing.endsWith('\n')?'':'\n')+'MONITOR_DIRECT_D1_NODES = '+JSON.stringify(nodes.join(','))+'\n');
}
