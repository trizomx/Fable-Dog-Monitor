export const FABLE_AGENT_RELEASE_VERSION = '1.1.5c'
export const FABLE_AGENT_INSTALL_TARGET = 'fable-linux'
export const FABLE_AGENT_ALPINE_INSTALL_TARGET = 'fable-alpine'
export const FABLE_AGENT_INSTALL_URL =
  `https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v${FABLE_AGENT_RELEASE_VERSION}/install-fable-agent.sh`

export const normalizeAgentReleaseVersion = (version) => String(version ?? '').trim().replace(/^v/i, '')
export const isFableAgentReleaseVersion = (version) =>
  normalizeAgentReleaseVersion(version) === FABLE_AGENT_RELEASE_VERSION

export const isFableAgentInstallTarget = (target) =>
  target === FABLE_AGENT_INSTALL_TARGET || target === FABLE_AGENT_ALPINE_INSTALL_TARGET

export const fableAgentInstallTargetForOS = (os) =>
  /(?:^|\W)alpine(?:$|\W)/i.test(String(os ?? '')) ? FABLE_AGENT_ALPINE_INSTALL_TARGET : FABLE_AGENT_INSTALL_TARGET
