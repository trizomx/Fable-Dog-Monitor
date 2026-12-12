import { Client, openTunnel } from 'tunnelfetch';
import { checkSubscriptionResponse, SubscriptionFailure, SUBSCRIPTION_USER_AGENT } from '../../shared/subscription-feedback.js';

const transportFailure = (error, phase) => {
  if (error instanceof SubscriptionFailure) return error;
  const code = error?.code;
  if (code === 'PROXY_UNREACHABLE') return new SubscriptionFailure('socks5_connect');
  if (['PROXY_AUTH_REQUIRED','PROXY_AUTH_FAILED','SOCKS5_NO_ACCEPTABLE_AUTH'].includes(code)) return new SubscriptionFailure('socks5_auth');
  if (code === 'SOCKS5_REPLY') return new SubscriptionFailure('socks5_target');
  if (['PROXY_PROTOCOL','SOCKS5_ADDR_TYPE'].includes(code)) return new SubscriptionFailure('socks5_protocol');
  if (typeof code === 'string' && /^(TLS_|CERT_)/.test(code)) return new SubscriptionFailure('subscription_tls');
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return new SubscriptionFailure('subscription_timeout');
  return new SubscriptionFailure(phase === 'proxy' ? 'socks5_connect' : 'subscription_unavailable');
};

// Use a tunnel to the validated origin IP, but verify the TLS certificate
// against the original provider name. Do not use Worker startTls() against
// the proxy socket: it does not reliably identify the tunneled origin.
export async function readProxiedHeader({ url, targetIp, proxy, signal, dial, trust, userAgent = SUBSCRIPTION_USER_AGENT }) {
  let socket;
  try {
    const connect = dial ?? (await import('cloudflare:sockets')).connect;
    socket = await openTunnel({proxy,target:{hostname:targetIp,port:443},connect,signal});
  } catch (error) {
    throw transportFailure(error,'proxy');
  }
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
    const response = await client.fetch(url.href, { method:'GET', redirect:'manual', signal, credentials:'omit', headers:{'User-Agent':userAgent} });
    if (response.body) void response.body.cancel().catch(()=>{});
    checkSubscriptionResponse(response);
    return response.headers.get('subscription-userinfo');
  } catch (error) {
    throw transportFailure(error,'https');
  } finally {
    if(client) await client.close().catch(()=>{});
    if(socket.close) await socket.close().catch(()=>{});
  }
}
