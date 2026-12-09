export const FABLE_AGENT_RELEASE_VERSION = '1.1.5f'
export const FABLE_AGENT_INSTALL_TARGET = 'fable-linux'
export const FABLE_AGENT_ALPINE_INSTALL_TARGET = 'fable-alpine'
export const FABLE_AGENT_INSTALL_URL =
  `https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v${FABLE_AGENT_RELEASE_VERSION}/fable-dog-agent.sh`

// Digest of the generated installer in that fixed release; never trust a
// downloaded checksum alongside the unexecuted script.
export const FABLE_AGENT_INSTALL_SHA256 = '0e90dbec327d2969d2617cc6afa83f421ce1a03182e59cbba1490ebd30085d72'
export const FABLE_AGENT_BOOTSTRAP_PATH = '/agent/install'
export const FABLE_AGENT_BOOTSTRAP_END = '# FABLE_DOG_BOOTSTRAP_V1_END'
export const FABLE_AGENT_ALPINE_PREREQUISITES = 'apk add --no-cache bash ca-certificates curl coreutils flock'

// Recognize a published-format Agent independently of the installation pin.
const FABLE_AGENT_KNOWN_RELEASES = ['1.1.5c', '1.1.5d', '1.1.5e', '1.1.5f']

export const normalizeAgentReleaseVersion = (version) => String(version ?? '').trim().replace(/^v/i, '')
export const isFableAgentReleaseVersion = (version) =>
  FABLE_AGENT_KNOWN_RELEASES.includes(normalizeAgentReleaseVersion(version))

export const isFableAgentInstallTarget = (target) =>
  target === FABLE_AGENT_INSTALL_TARGET || target === FABLE_AGENT_ALPINE_INSTALL_TARGET

export const fableAgentInstallTargetForOS = (os) =>
  /(?:^|\W)alpine(?:$|\W)/i.test(String(os ?? '')) ? FABLE_AGENT_ALPINE_INSTALL_TARGET : FABLE_AGENT_INSTALL_TARGET
