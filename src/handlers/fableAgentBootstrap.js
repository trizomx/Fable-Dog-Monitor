import {
  FABLE_AGENT_BOOTSTRAP_END,
  FABLE_AGENT_INSTALL_SHA256,
  FABLE_AGENT_INSTALL_URL
} from '../shared/fableAgentRelease.js'

// All values are reviewed release constants. Never interpolate the URL, host,
// headers, or user parameters into the script returned by the request.
// Keep the entire executable body in one compound command: if the HTTPS
// response is truncated before it closes, Bash must not execute any of it.
// The old end marker still supports already-loaded admin pages.
const script = `#!/bin/bash
(
set -euo pipefail
file=$(mktemp)
trap 'rm -f -- "$file"' EXIT
curl -fsSL --proto =https --proto-redir =https --max-time 60 --max-filesize 65536 '${FABLE_AGENT_INSTALL_URL}' -o "$file"
if ! printf '%s  %s\\n' '${FABLE_AGENT_INSTALL_SHA256}' "$file" | sha256sum -c - >/dev/null 2>&1; then
  echo '管理脚本校验失败，未执行。请检查下载或联系站点管理员。' >&2
  exit 1
fi
bash "$file" "$@"
)
${FABLE_AGENT_BOOTSTRAP_END}
`

export function fableAgentBootstrapResponse(request, url) {
  if (url.protocol !== 'https:' || url.search) return new Response('HTTPS GET without query parameters required', { status: 400 })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  return new Response(request.method === 'HEAD' ? null : script, {
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store'
    }
  })
}
