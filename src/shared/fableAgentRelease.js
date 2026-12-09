export const FABLE_AGENT_RELEASE_VERSION = '1.1.5k'
export const FABLE_AGENT_INSTALL_SCRIPT_VERSION = '1.1.5k.1'
export const FABLE_AGENT_INSTALL_TARGET = 'fable-linux'
export const FABLE_AGENT_ALPINE_INSTALL_TARGET = 'fable-alpine'
const scriptTag = FABLE_AGENT_INSTALL_SCRIPT_VERSION === FABLE_AGENT_RELEASE_VERSION
  ? `agent-v${FABLE_AGENT_RELEASE_VERSION}`
  : `agent-script-v${FABLE_AGENT_INSTALL_SCRIPT_VERSION}`
export const FABLE_AGENT_INSTALL_URL =
  `https://github.com/trizomx/Fable-Dog-Monitor/releases/download/${scriptTag}/fable-dog-agent.sh`

// Digest of the generated installer in that fixed release; never trust a
// downloaded checksum alongside the unexecuted script.
export const FABLE_AGENT_INSTALL_SHA256 = '052e8d0fe6cfd3c24ddebbfae0e577c30fc9d3e8510f5b9f7da9253e424e8bab'
export const FABLE_AGENT_BOOTSTRAP_PATH = '/agent/install'
export const FABLE_AGENT_BOOTSTRAP_END = '# FABLE_DOG_BOOTSTRAP_V1_END'
export const FABLE_AGENT_ALPINE_PREREQUISITES = 'apk add --no-cache bash ca-certificates curl coreutils flock'

// Recognize this Fable release family independently of the installation pin.
// Do not interpret arbitrary upstream suffix releases as Fable capabilities.
const FABLE_AGENT_RELEASE_FORMAT = /^1\.1\.5[c-z]$/i

export const normalizeAgentReleaseVersion = (version) => String(version ?? '').trim().replace(/^v/i, '')
export const isFableAgentReleaseVersion = (version) =>
  FABLE_AGENT_RELEASE_FORMAT.test(normalizeAgentReleaseVersion(version))

export const isFableAgentInstallTarget = (target) =>
  target === FABLE_AGENT_INSTALL_TARGET || target === FABLE_AGENT_ALPINE_INSTALL_TARGET

export const fableAgentInstallTargetForOS = (os) =>
  /(?:^|\W)alpine(?:$|\W)/i.test(String(os ?? '')) ? FABLE_AGENT_ALPINE_INSTALL_TARGET : FABLE_AGENT_INSTALL_TARGET
