export const FABLE_AGENT_RELEASE_VERSION = '1.1.5d'
export const FABLE_AGENT_INSTALL_TARGET = 'fable-linux'
export const FABLE_AGENT_ALPINE_INSTALL_TARGET = 'fable-alpine'
export const FABLE_AGENT_INSTALL_URL =
  `https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v${FABLE_AGENT_RELEASE_VERSION}/install-fable-dog-agent.sh`

// Digest of the generated installer in that fixed release; never trust a
// downloaded checksum alongside the unexecuted script.
export const FABLE_AGENT_INSTALL_SHA256 = 'ac1ca62c77e7d40c142557497939443dcb248f3fb5cc8f3fb28ab31fd95671da'
export const FABLE_AGENT_ALPINE_PREREQUISITES = 'apk add --no-cache bash ca-certificates curl coreutils flock'

export const normalizeAgentReleaseVersion = (version) => String(version ?? '').trim().replace(/^v/i, '')
export const isFableAgentReleaseVersion = (version) =>
  [FABLE_AGENT_RELEASE_VERSION, '1.1.5c'].includes(normalizeAgentReleaseVersion(version))

export const isFableAgentInstallTarget = (target) =>
  target === FABLE_AGENT_INSTALL_TARGET || target === FABLE_AGENT_ALPINE_INSTALL_TARGET

export const fableAgentInstallTargetForOS = (os) =>
  /(?:^|\W)alpine(?:$|\W)/i.test(String(os ?? '')) ? FABLE_AGENT_ALPINE_INSTALL_TARGET : FABLE_AGENT_INSTALL_TARGET
