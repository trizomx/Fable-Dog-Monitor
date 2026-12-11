import { Client, openTunnel } from 'tunnelfetch';

// Use a tunnel to the validated origin IP, but verify the TLS certificate
// against the original provider name. Do not use Worker startTls() against
// the proxy socket: it does not reliably identify the tunneled origin.
export async function readProxiedHeader({ url, targetIp, proxy, signal, dial, trust }) {
  const connect = dial ?? (await import('cloudflare:sockets')).connect;
  const socket = await openTunnel({
    proxy,
    target: { hostname: targetIp, port: 443 },
    connect,
    signal,
  });
  let client;
  try {
    let opened = false;
    client = new Client({
      connect: ({hostname,port}) => {
        if (opened || hostname !== url.hostname || port !== 443) throw new Error('subscriptionUnavailable');
        opened = true;
        return socket;
      },
      trust: trust ?? { mode: 'system' },
      forceTunnel: true,
      http2: false,
      timeouts: { totalMs: 6500 },
      limits: { maxHeaderBytes: 16384 },
    });
    const response = await client.fetch(url.href, { method:'GET', redirect:'manual', signal, credentials:'omit' });
    if (response.body) void response.body.cancel().catch(()=>{});
    return response.ok ? response.headers.get('subscription-userinfo') : null;
  } finally {
    if(client) await client.close().catch(()=>{});
    if(socket.close) await socket.close().catch(()=>{});
  }
}
