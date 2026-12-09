export const UPSTREAM_PANEL_BASE_VERSION = '2.8.8 Beta3'
export const UPSTREAM_AGENT_BASE_VERSION = '1.1.5'
export const UPSTREAM_AGENT_RELEASE_URL = 'https://api.github.com/repos/huilang-me/cfsm-agent/releases/latest'

export function readStableAgentTag(release) {
  if (release?.draft || release?.prerelease) return ''
  const tag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : ''
  return /^v?(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/i.test(tag) ? tag : ''
}

const parseVersion = (value, panel) => {
  const pattern = panel
    ? /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:[ -]+beta[ .]*(\d{1,9}))?$/i
    : /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/i
  const match = pattern.exec(String(value || '').trim())
  return match ? [+match[1], +match[2], +match[3], match[4] === undefined ? Infinity : +match[4]] : null
}

export function hasNewerUpstreamVersion(base, published, { panel = false } = {}) {
  const installed = parseVersion(base, panel)
  const available = parseVersion(published, panel)
  if (!installed || !available) return false
  for (let i = 0; i < installed.length; i++) {
    if (available[i] !== installed[i]) return available[i] > installed[i]
  }
  return false
}

export function readAdminBuild(env) {
  // GitHub Actions sets these variables during the actual frontend build;
  // expose only a run identifier and a short commit, never arbitrary env data.
  const number = env.GITHUB_RUN_NUMBER
  const attempt = env.GITHUB_RUN_ATTEMPT
  const sha = env.GITHUB_SHA
  if (env.GITHUB_ACTIONS !== 'true' || !/^[1-9]\d{0,11}$/.test(number || '') || !/^[a-f0-9]{40}$/i.test(sha || '')) return null
  return { number, attempt: /^(?:[2-9]|[1-9]\d{1,3})$/.test(attempt || '') ? attempt : '', sha: sha.slice(0, 7) }
}
