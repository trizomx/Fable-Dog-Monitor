<template>
  <footer class="footer status-bar nz-admin-footer">
    <div class="nz-admin-versions">
      <div class="nz-version-group">
        <span class="nz-version-label">CF Server Monitor:</span>
        <span
          class="footer-version nz-version-item" data-version="panel"
          :tabindex="panelTip ? 0 : undefined"
          :aria-describedby="panelTip ? 'nz-panel-version-tip' : undefined"
        >
          <span>{{ trans.adminVersionPanel }} V{{ UPSTREAM_PANEL_BASE_VERSION }}</span>
          <span v-if="panelUpdate" class="version-update-dot" aria-hidden="true"></span>
          <span v-else-if="panelStatus" class="nz-version-status">{{ panelStatus }}</span>
          <span v-if="panelTip" id="nz-panel-version-tip" class="version-update-tooltip" role="tooltip">{{ panelTip }}</span>
        </span>
        <span
          class="footer-version nz-version-item" data-version="agent"
          :tabindex="agentTip ? 0 : undefined"
          :aria-describedby="agentTip ? 'nz-agent-version-tip' : undefined"
        >
          <span>Agent {{ UPSTREAM_AGENT_BASE_VERSION }}</span>
          <span v-if="agentUpdate" class="version-update-dot" aria-hidden="true"></span>
          <span v-else-if="agentStatus" class="nz-version-status">{{ agentStatus }}</span>
          <span v-if="agentTip" id="nz-agent-version-tip" class="version-update-tooltip" role="tooltip">{{ agentTip }}</span>
        </span>
      </div>
      <div class="nz-version-group nz-version-ours">
        <span class="nz-version-label">Fable Dog Monitor:</span>
        <span class="nz-version-item" data-version="build">
          {{ trans.adminVersionPanel }} V{{ CURRENT_VERSION }}
          <span v-if="build" class="nz-version-build">#{{ build.number }}</span>
        </span>
        <span class="nz-version-item" data-version="fable-agent">Agent {{ FABLE_AGENT_RELEASE_VERSION }}</span>
      </div>
    </div>
    <span>Powered by <a href="https://github.com/huilang-me/CF-Server-Monitor" target="_blank" rel="noopener noreferrer">CF-Server-Monitor</a></span>
  </footer>
</template>

<script setup>
import { computed } from 'vue'
import { useTranslation } from '../../../utils/i18n'
import { CURRENT_VERSION } from '../../../../utils/config.js'
import { FABLE_AGENT_RELEASE_VERSION } from '../../../../shared/fableAgentRelease.js'
import { hasNewerUpstreamVersion, UPSTREAM_AGENT_BASE_VERSION, UPSTREAM_PANEL_BASE_VERSION } from '../../../../shared/adminVersion.js'

const build = __FABLE_ADMIN_BUILD__
const trans = useTranslation()
const props = defineProps({ upstream: { type: Object, default: null } })
const panel = computed(() => props.upstream?.workers)
const agent = computed(() => props.upstream?.agent)
const panelUpdate = computed(() => panel.value?.status === 'fresh' && hasNewerUpstreamVersion(
  UPSTREAM_PANEL_BASE_VERSION, panel.value.version, { panel: true }
))
const agentUpdate = computed(() => agent.value?.status === 'fresh' && hasNewerUpstreamVersion(
  UPSTREAM_AGENT_BASE_VERSION, agent.value.version
))

function indicator(release) {
  if (!props.upstream) return trans.value.adminVersionChecking
  if (release?.status !== 'fresh') return trans.value.adminVersionUnverified
  return ''
}

function hint(release, updated, label, normalize) {
  if (updated) return `${trans.value.adminVersionLatest} ${label} ${normalize(release.version)}`
  if (!props.upstream || release?.status === 'fresh') return ''
  if (release?.status === 'stale' && release.version) {
    return `${trans.value.adminVersionLastConfirmed} ${label} ${normalize(release.version)} (${trans.value.adminVersionCheckFailed})`
  }
  return trans.value.adminVersionCheckFailed
}

const panelVersion = value => 'V' + String(value).replace(/^v/i, '')
const agentVersion = value => String(value).replace(/^v/i, '')
const panelStatus = computed(() => indicator(panel.value))
const agentStatus = computed(() => indicator(agent.value))
const panelTip = computed(() => hint(panel.value, panelUpdate.value, trans.value.adminVersionPanel, panelVersion))
const agentTip = computed(() => hint(agent.value, agentUpdate.value, 'Agent', agentVersion))
</script>

<style scoped>
.nz-admin-versions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, max-content));
  min-width: 0;
  align-items: baseline;
}

.nz-version-group {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding-inline-end: 12px;
}

.nz-version-ours {
  border-inline-start: 1px solid var(--nz-border);
  padding-inline: 12px 0;
}

.nz-version-label {
  font-weight: 600;
  white-space: nowrap;
}

.nz-version-item {
  white-space: nowrap;
}

.nz-version-item + .nz-version-item::before {
  content: '';
  display: inline-block;
  height: .7em;
  border-inline-start: 1px solid var(--nz-border);
  margin-inline-end: 8px;
  vertical-align: -.025em;
}

@media (max-width: 480px) {
  .nz-version-item + .nz-version-item::before { display: none; }
}

.nz-version-status {
  color: var(--nz-muted-fg);
  margin-inline-start: 1px;
}

.nz-version-build {
  color: var(--nz-muted-fg);
  white-space: normal;
}

.version-update-dot {
  background: var(--nz-danger);
  box-shadow: none;
  animation: none;
}

.version-update-tooltip {
  width: max-content;
  max-width: min(240px, calc(100vw - 48px));
  white-space: normal;
}

.footer-version:focus-visible {
  outline: 1px solid var(--nz-info);
  outline-offset: 2px;
  border-radius: 2px;
}

@media (max-width: 820px) {
  .nz-admin-versions {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .nz-version-ours {
    border-inline-start: none;
    padding-inline-start: 0;
  }
}

@media (max-width: 440px) {
  .nz-version-item[data-version='agent'] .version-update-tooltip {
    inset-inline-start: auto;
    inset-inline-end: 0;
  }

  .nz-version-ours {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 8px;
  }

  .nz-version-ours .nz-version-label {
    grid-row: 1 / span 2;
  }

  .nz-version-ours .nz-version-item {
    grid-column: 2;
    white-space: normal;
  }

  .nz-version-ours .nz-version-item + .nz-version-item::before {
    content: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .version-update-tooltip { transition: none; }
}
</style>
