// Fixed strings only: never reflect transport errors, URLs, or credentials.
export const SUBSCRIPTION_USER_AGENT = 'Clash Verge';
export const SUBSCRIPTION_USER_AGENT_MAX_LENGTH = 256;
export const normalizeSubscriptionUserAgent = value =>
  typeof value === 'string' && value.length <= SUBSCRIPTION_USER_AGENT_MAX_LENGTH && !/[^\x20-\x7e]/.test(value)
    ? value.trim() || SUBSCRIPTION_USER_AGENT : null;
const failures = Object.freeze({
  subscription_config: '无法读取订阅配置，请重新保存订阅链接和代理地址。',
  subscription_dns: '订阅域名无法解析为公网地址。',
  socks5_dns: 'SOCKS5 代理地址无法解析为公网地址。',
  socks5_connect: 'Worker 无法连接 SOCKS5 代理，请检查公网地址、端口和防火墙。',
  socks5_auth: 'SOCKS5 认证失败，请核对代理用户名和密码。',
  socks5_target: 'SOCKS5 代理未能连到订阅服务器。',
  socks5_protocol: '代理未完成 SOCKS5 握手，请确认该端口提供 SOCKS5 服务。',
  subscription_tls: '已连接代理，但订阅服务器的 HTTPS 握手或证书验证失败。',
  subscription_redirect: '订阅链接返回了跳转，请填写最终的 HTTPS 订阅地址。',
  subscription_forbidden: '订阅服务拒绝了请求，请核对订阅链接是否有效。',
  subscription_http: '订阅服务未返回成功响应。',
  subscription_timeout: '查询订阅用量超时。',
  subscription_no_header: '订阅响应没有 Subscription-Userinfo 用量头。',
  subscription_bad_header: '订阅响应的 Subscription-Userinfo 用量头格式无效。',
  subscription_incomplete_header: '订阅响应缺少完整的上传和下载用量，无法重新校准估算。',
  subscription_unavailable: '未取得订阅用量。',
});
export const safeSubscriptionCode = code => Object.hasOwn(failures, code) ? code : 'subscription_unavailable';
export const subscriptionFailureText = code => failures[safeSubscriptionCode(code)];
export class SubscriptionFailure extends Error {
  constructor(code) {
    super('Subscription usage request failed');
    this.code = safeSubscriptionCode(code);
  }
}
export function checkSubscriptionResponse(response) {
  if (response.ok) return;
  const status = response.status;
  throw new SubscriptionFailure([301,302,303,307,308].includes(status) ? 'subscription_redirect' :
    [401,403,404,410].includes(status) ? 'subscription_forbidden' : 'subscription_http');
}
