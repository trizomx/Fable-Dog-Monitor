<template>
  <div>
    <AdminLogin
      v-if="!isLoggedIn"
      :trans="trans"
      :brand-icon="adminBrandIcon"
      @brand-icon-error="handleBrandIconError"
      :is-multiple-mode="isMultipleMode"
      :api-bases="apiBases"
      :selected-api-index="selectedApiIndex"
      :login-form="loginForm"
      :totp-step="!!totpChallenge"
      @cancel-totp="cancelTotpLogin"
      :password-visible="passwordVisible"
      :login-error="loginError"
      :login-loading="loginLoading"
      :passkey-available="passkeyAvailable"
      :passkey-status="passkeyLoginStage"
      :turnstile-site-key="turnstileSiteKey"
      :turnstile-login-enabled="turnstileLoginEnabled"
      :turnstile-enabled="turnstileEnabled"
      :turnstile-verified="turnstileVerified"
      @login="handleLogin"
      @passkey-login="handlePasskeyLogin"
      @toggle-password="togglePassword"
      @api-index-change="handleApiIndexChange"
    />

    <div v-else ref="adminRoot" class="nz-admin" id="admin-content">
      <header class="nz-admin-header">
        <div class="nz-admin-header-inner">
          <a class="nz-admin-brand" href="/">
            <span class="nz-admin-brand-logo"><img :src="adminBrandIcon" alt="" @error="handleBrandIconError" /></span>
            <span class="nz-admin-brand-name">{{ settings.site_title || 'Fable Dog Monitor' }}</span>
            <span class="nz-admin-brand-badge">{{ trans.adminPanel }}</span>
          </a>

          <div class="nz-admin-header-actions">
            <a class="nz-admin-home" href="/">
              <span>{{ trans.backToHome }}</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M7 17 17 7" /><path d="M7 7h10v10" />
              </svg>
            </a>
            <select
              v-if="isMultipleMode"
              v-model.number="selectedApiIndex"
              class="nz-site-select"
              :disabled="adminSiteLoading"
              :aria-label="trans.apiEndpoint"
              @change="handleAdminApiIndexChange"
            >
              <option v-for="(base, index) in apiBases" :key="index" :value="index">[{{ index }}] {{ base }}</option>
            </select>
            <HelpTooltip v-if="isMultipleMode" :text="trans.apiEndpoint" />
            <button
              type="button"
              class="nz-icon-btn"
              :disabled="adminSiteLoading"
              :aria-label="trans.refresh"
              :title="trans.refresh"
              @click="refreshServers"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
              </svg>
            </button>
            <TerminalHeader controls-only class="nz-admin-preferences" />
            <button type="button" class="nz-avatar-btn" :title="trans.logout" @click="logout">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" />
              </svg>
              <span>{{ trans.logout }}</span>
            </button>
          </div>
        </div>

        <div class="nz-admin-nav-wrap">
          <nav class="nz-admin-nav" aria-label="Admin navigation">
            <button class="nz-nav-tab" :class="{ active: activeTab === 'servers' }" @click="activeTab = 'servers'">{{ trans.servers }}</button>
            <button class="nz-nav-tab" :aria-pressed="activeTab === 'monitoring'" :class="{ active: activeTab === 'monitoring' }" @click="activeTab = 'monitoring'">{{ monitoringTitle }}</button>
            <button class="nz-nav-tab" :aria-pressed="activeTab === 'notifications'" :class="{ active: activeTab === 'notifications' }" @click="activeTab = 'notifications'">{{ trans.notifications }}</button>
            <button class="nz-nav-tab" :class="{ active: activeTab === 'settings' }" @click="activeTab = 'settings'">{{ trans.settings }}</button>
            <button class="nz-nav-tab" :class="{ active: activeTab === 'database' }" @click="activeTab = 'database'">{{ trans.dbManagement }}</button>
            <button class="nz-nav-tab" :class="{ active: activeTab === 'themeStore' }" @click="activeTab = 'themeStore'">{{ trans.themeStore }}</button>
            <button class="nz-nav-tab" :class="{ active: activeTab === 'plugins' }" @click="activeTab = 'plugins'">{{ trans.plugins }}</button>
            <button class="nz-nav-tab" :aria-pressed="activeTab === 'security'" :class="{ active: activeTab === 'security' }" @click="activeTab = 'security'">{{ trans.securityNav }}</button>
          </nav>
          <span v-if="isMultipleMode" class="nz-admin-nav-meta">{{ selectedApiBase }}</span>
        </div>
      </header>

      <main class="nz-admin-main">
        <div v-if="adminSiteLoading" class="admin-loading-overlay">
          <MonitorSpinner v-if="activeTab === 'monitoring'" :label="trans.switchingSite" />
          <div v-else class="loading-content">
            <div class="loading-spinner"></div>
            <div class="loading-text">{{ trans.switchingSite }}</div>
          </div>
        </div>

        <div v-if="activeTab !== 'settings' && activeTab !== 'plugins' && activeTab !== 'monitoring' && activeTab !== 'notifications' && activeTab !== 'security'" class="nz-page-head">
          <div>
            <h1>{{ activeTabTitle }}</h1>
            <p v-if="isMultipleMode">{{ selectedApiBase }}</p>
          </div>
        </div>

        <div v-if="activeTab === 'servers'" class="nz-stat-grid" id="stats-panel">
          <div class="nz-stat-card">
            <div class="nz-stat-label">{{ trans.totalServers }}</div>
            <div class="nz-stat-value" id="stat-total">{{ stats.total }}</div>
          </div>
          <div class="nz-stat-card accent">
            <div class="nz-stat-label">{{ trans.online }}</div>
            <div class="nz-stat-value" id="stat-online">{{ stats.online }}</div>
          </div>
          <div class="nz-stat-card">
            <div class="nz-stat-label">{{ trans.offline }}</div>
            <div class="nz-stat-value" id="stat-offline">{{ stats.offline }}</div>
          </div>
          <div class="nz-stat-card">
            <div class="nz-stat-label">{{ trans.avgCpu }}</div>
            <div class="nz-stat-value" id="stat-avg-cpu">{{ stats.avg_cpu }}%</div>
          </div>
        </div>

        <div class="nz-content">
          <ServerTable
            v-model:new-server-name="newServerName"
            v-model:new-server-group="newServerGroup"
            :trans="trans"
            :servers="servers"
            :selected-servers="selectedServers"
            :groups="groups"
            :active-tab="activeTab"
            :selected-api-index="selectedApiIndex"
            :latest-agent-version="latestAgentVersion"
            :cache-refreshing="cacheRefreshing"
            :order-saving="serverOrderSaving"
            :copied-server-id="copiedServerId"
            :copied-note-server-id="copiedNoteServerId"
            :copied-spec-key="copiedSpecKey"
            @add-server="addServer"
            @auto-discovery-cmd="openAutoDiscoveryModal"
            @batch-edit="openBatchEditModal"
            @batch-delete="batchDelete"
            @toggle-select-all="toggleSelectAll"
            @refresh-cache="refreshServersCache"
            @select-all="handleSelectAll"
            @reorder="saveServerOrder"
            @toggle-server="toggleServer"
            @copy-note="copyServerNote"
            @copy-spec="copyServerSpec"
            @copy-cmd="copyCmd"
            @edit="openEditModal"
            @upgrade-agent="agentUpgradeNode = $event"
            @delete="openDeleteModal"
          >
            <template #batch-actions-end>
              <AgentBatchUpgradePanel :visible="activeTab === 'servers' && !adminSiteLoading"
                :selected-ids="selectedServers" :servers="servers" :api-index="selectedApiIndex"
                @updated="loadServers({ refresh: true })" />
              <AgentMigrationPanel v-if="activeTab === 'servers' && !adminSiteLoading"
                :selected-ids="selectedServers" :api-index="selectedApiIndex" :trans="trans" />
              <AgentOfflineHistoryPanel v-if="activeTab === 'servers' && !adminSiteLoading"
                :selected-ids="selectedServers" :servers="servers" :api-index="selectedApiIndex" :trans="trans"
                @updated="loadServers({ refresh: true })" />
            </template>
          </ServerTable>

          <SettingsPanel
            ref="settingsPanelRef"
            :trans="trans"
            :settings="settings"
            :servers="servers"
            :password-visible="passwordVisible"
            :active-tab="activeTab"
            :selected-api-base="selectedApiBase"
            :selected-api-index="selectedApiIndex"
            :passkey-available="passkeyAvailable"
            :current-origin="currentOrigin"
            :saving="saving"
            :change-admin-password="changeAdminPassword"
            :test-notification-loading="testNotificationLoading"
            :notification-saving="notificationSaving"
            :d1-usage-loading="d1UsageLoading"
            :d1-usage-observed-at="d1UsageCached?.observed_at || 0"
            @toggle-password="togglePassword"
            @toggle-admin-password-change="toggleAdminPasswordChange"
            @save-settings-card="saveSettingsCard"
            @upload-bg="uploadBg"
            @upload-bg-mobile="uploadBgMobile"
            @upload-favicon="uploadFavicon"
            @send-test-notification="sendTestNotification"
            @save-notification-card="saveNotificationCard"
            @query-d1-usage="queryD1Usage"
            @load-d1-usage="loadCachedD1Usage"
            @view-d1-usage="d1UsageResult = d1UsageCached"
          />

          <DatabasePanel
            :trans="trans"
            :active-tab="activeTab"
            :db-loading="dbLoading"
            :selected-api-index="selectedApiIndex"
            @open-db-modal="openDbModal"
          />

          <ThemeStorePanel
            :trans="trans"
            :active-tab="activeTab"
            :selected-api-index="selectedApiIndex"
            :current-theme-url="settings.theme_url"
            :settings="settings"
            @theme-applied="settings.theme_url = $event"
            @theme-options-applied="handleThemeOptionsApplied"
            @notify="notifyAdmin"
          />
          <MonitoringPanel
            v-if="activeTab === 'monitoring' && !adminSiteLoading"
            :key="selectedApiIndex"
            ref="monitoringPanelRef"
            :trans="trans"
            :servers="servers"
            :request="adminApiForSite"
            :api-base="isMultipleMode ? selectedApiBase : ''"
            @notify="notifyAdmin"
          />
          <PluginsPanel v-if="activeTab === 'plugins' && !adminSiteLoading"
            :key="selectedApiIndex" :trans="trans" :selected-api-index="selectedApiIndex" @notify="notifyAdmin" />
        </div>
      </main>

      <AdminVersionFooter :upstream="upstreamVersions" />

      <AgentUpgradeDialog :node="agentUpgradeNode" :api-index="selectedApiIndex"
        @close="agentUpgradeNode = null" @notify="notifyAdmin" @updated="loadServers({ refresh: true })" />

      <EditServerModal
        :trans="trans"
        :show="showEditModal"
        v-model:edit-form="editForm"
        :current-server-name="currentServerName"
        :settings="settings"
        :manual-saving="manualRenewalSaving"
        @record-renewal="recordManualRenewal"
        @undo-renewal="undoManualRenewal"
        @save="saveEdit"
        @close="closeEditModal"
        @toggle-auto-update="handleAutoUpdateToggle"
      />

      <BatchEditServersModal
        v-model:form="batchEditForm"
        v-model:enabled="batchEditEnabled"
        :trans="trans"
        :show="showBatchEditModal"
        :selected-count="selectedServers.length"
        :is-wss-report-enabled="isWssReportEnabled"
        :saving="batchEditing"
        @save="saveBatchEdit"
        @close="closeBatchEditModal"
      />

      <div v-if="showAutoUpdateWarning" id="autoUpdateWarningModal" class="modal-overlay auto-update-warning-modal active">
        <div class="modal-dialog">
          <div class="modal-header">
            <div class="modal-title">{{ trans.autoUpdateRiskTitle }}</div>
            <button class="modal-close" @click="cancelAutoUpdateWarning">×</button>
          </div>

          <div class="danger-box mb-4">
            <div class="flex-center-gap-sm mb-2">
              <span class="danger-icon text-xl">!</span>
              <span class="danger-label">{{ trans.autoUpdateRiskTitle }}</span>
            </div>
            <p class="text-secondary text-sm line-height-1-6">
              {{ trans.autoUpdateRiskDesc }}
            </p>
          </div>

          <div class="modal-footer flex-justify-between">
            <button @click="confirmAutoUpdateWarning" class="btn btn-primary">{{ trans.autoUpdateRiskConfirm }}</button>
            <button @click="cancelAutoUpdateWarning" class="btn">{{ trans.autoUpdateRiskCancel }}</button>
          </div>
        </div>
      </div>

      <DeleteServerModal
        :trans="trans"
        :api-index="selectedApiIndex"
        @managed-removed="managedAgentRemoved"
        :show="showDeleteModal"
        :delete-server-id="deleteServerId"
        :current-server-name="currentServerName"
        :delete-target-os="deleteTargetOs"
        :delete-version="deleteVersion"
        :delete-install-mode="deleteInstallMode"
        :delete-gh-proxy="deleteGhProxy"
        :delete-instance="deleteInstance"
        :delete-all-instances="deleteAllInstances"
        :uninstall-command="getUninstallCommand()"
        :uninstall-copied="uninstallCopied"
        @close="closeDeleteModal"
        @confirm-delete="confirmDelete"
        @copy-uninstall="copyUninstallCmd"
        @update:delete-target-os="deleteTargetOs = $event"
        @update:delete-version="deleteVersion = $event"
        @update:delete-install-mode="deleteInstallMode = $event"
        @update:delete-gh-proxy="deleteGhProxy = $event"
        @update:delete-instance="deleteInstance = $event"
        @update:delete-all-instances="deleteAllInstances = $event"
      />

      <CopyCommandModal
        :trans="trans"
        :settings="settings"
        :show="showCopyModal"
        :current-server-name="currentServerName"
        :target-os="targetOs"
        :install-mode="installMode"
        :install-gh-proxy="installGhProxy"
        :install-version="installVersion"
        :install-instance="installInstance"
        :ping-source="pingSource"
        :collect-interval="collectInterval"
        :report-interval="reportInterval"
        :wss-report-interval="wssReportInterval"
        :connection-mode="connectionMode"
        :ping-mode="pingMode"
        :custom-ct="customCt"
        :custom-cu="customCu"
        :custom-cm="customCm"
        :custom-bd="customBd"
        :node-1="node1"
        :node-2="node2"
        :node-3="node3"
        :node-4="node4"
        :network-interface="networkInterface"
        :reset-day="resetDay"
        :rx-correction="rxCorrection"
        :tx-correction="txCorrection"
        :auto-update="autoUpdate"
        v-model:block-panel-upgrade="blockPanelUpgrade"
        :install-command="getCustomInstallCommand()"
        :copied-cmd="copiedCmd"
        @close="closeCopyModal"
        @copy-cmd="copyCustomCmd"
        @update:target-os="targetOs = $event"
        @update:install-mode="installMode = $event"
        @update:install-gh-proxy="installGhProxy = $event"
        @update:install-version="installVersion = $event"
        @update:install-instance="installInstance = $event"
        @update:ping-source="pingSource = $event"
        @open-edit-from-copy="openEditModalFromCopy"
      />

      <AutoDiscoveryCommandModal
        :trans="trans"
        :show="showAutoDiscoveryModal"
        :target-os="autoDiscoveryTargetOs"
        :install-mode="autoDiscoveryInstallMode"
        :name="autoDiscoveryName"
        :instance="autoDiscoveryInstance"
        :version="autoDiscoveryVersion"
        :auto-update="autoDiscoveryAutoUpdate"
        :gh-proxy="autoDiscoveryGhProxy"
        v-model:block-panel-upgrade="autoDiscoveryBlockPanelUpgrade"
        :install-command="getAutoDiscoveryInstallCommand()"
        :copied="autoDiscoveryCopied"
        @close="closeAutoDiscoveryModal"
        @copy-cmd="copyAutoDiscoveryCmd"
        @update:target-os="autoDiscoveryTargetOs = $event"
        @update:install-mode="autoDiscoveryInstallMode = $event"
        @update:name="autoDiscoveryName = $event"
        @update:instance="autoDiscoveryInstance = $event"
        @update:version="autoDiscoveryVersion = $event"
        @update:auto-update="autoDiscoveryAutoUpdate = $event"
        @update:gh-proxy="autoDiscoveryGhProxy = $event"
      />

      <div id="dbModal" class="modal-overlay" :class="{ active: showDbModal }">
        <div class="modal-dialog">
          <div class="modal-header">
            <div class="modal-title">{{ dbOperation === 'clearHistory' ? trans.clearHistory : trans.upgradeDatabase }}</div>
            <button class="modal-close" @click="closeDbModal" :disabled="dbLoading">×</button>
          </div>

          <div v-if="dbOperation === 'clearHistory'" class="mb-4">
            <div class="flex-center-gap-sm mb-3">
              <span class="danger-icon text-xl">!</span>
              <span class="danger-label">{{ trans.dangerOperation }}</span>
            </div>
            <p class="text-secondary text-sm line-height-1-6">
              {{ trans.clearHistoryWarning }}
            </p>
          </div>

          <div v-if="dbOperation === 'upgrade'" class="mb-4">
            <div class="flex-center-gap-sm mb-3">
              <span class="warning-icon text-xl">i</span>
              <span style="color: var(--accent-yellow); font-weight: 600;">{{ trans.upgradeDatabase }}</span>
            </div>
            <p class="text-secondary text-sm line-height-1-6">
              {{ trans.upgradeDesc }}
            </p>
          </div>

          <div class="modal-footer flex-justify-between">
            <button
              @click="runDbOperation"
              class="btn btn-red"
              :disabled="dbLoading"
            >
              {{ dbLoading ? (dbOperation === 'clearHistory' ? trans.clearing : trans.upgrading) : (dbOperation === 'clearHistory' ? trans.confirmClear : trans.upgradeDatabase) }}
            </button>
            <button @click="closeDbModal" class="btn" :disabled="dbLoading">{{ trans.cancel }}</button>
          </div>
        </div>
      </div>

      <div v-if="d1UsageResult" id="d1UsageModal" class="modal-overlay active">
        <div class="modal-dialog">
          <div class="modal-header">
            <div class="modal-title">D1 / Workers / Durable Objects</div>
            <button class="modal-close" @click="d1UsageResult = null">×</button>
          </div>

          <div class="mb-4">
            <div class="mb-4 text-muted text-sm">
              {{ trans.cfUsageLastChecked || 'Last query' }}：{{ formatCloudflareQueryTime(d1UsageResult.observed_at, currentLang) }}
            </div>
            <div v-if="d1UsageResult.usage.today" class="quota-section">
              <div class="quota-section-title">{{ trans.todayUsage }}（{{ d1UsageResult.usage.today_date }} UTC）</div>
              <div class="quota-progress-list">
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.d1RowsRead }}：{{ formatNumber(d1UsageResult.usage.today.rowsRead) }} / {{ formatNumber(5000000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.today.rowsRead, 5000000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.today.rowsRead, 5000000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.d1RowsWritten }}：{{ formatNumber(d1UsageResult.usage.today.rowsWritten) }} / {{ formatNumber(100000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.today.rowsWritten, 100000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.today.rowsWritten, 100000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.workersRequests }}：{{ formatNumber(d1UsageResult.usage.today.workersRequests) }} / {{ formatNumber(100000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.today.workersRequests, 100000) }}%</span>
                  </div>
                  <div v-if="d1UsageResult.usage.today.workersRequests" class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.today.workersRequests, 100000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span class="quota-label-with-help">
                      <span>{{ trans.durableObjectsRequests }}：{{ formatNumber(d1UsageResult.usage.today.durableObjectsRequests) }} / {{ formatNumber(100000) }}</span>
                      <HelpTooltip>
                        <template #default>
                          <span v-for="row in getDurableObjectsUsageRows(d1UsageResult.usage.today)" :key="row.key" class="quota-help-row">
                            <span class="quota-help-label">{{ row.label }}</span>
                            <span class="quota-help-value">{{ row.value }}</span>
                          </span>
                        </template>
                      </HelpTooltip>
                    </span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.today.durableObjectsRequests, 100000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.today.durableObjectsRequests, 100000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span class="quota-label-with-help">
                      <span>{{ trans.durableObjectsDuration }}：{{ formatNumber(d1UsageResult.usage.today.durableObjectsDuration, 2) }} / {{ formatNumber(13000) }}</span>
                      <HelpTooltip :text="trans.durableObjectsDurationTip">
                        <template #default>
                          <span class="quota-help-row">{{ trans.durableObjectsDurationTip }}</span>
                        </template>
                      </HelpTooltip>
                    </span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.today.durableObjectsDuration, 13000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.today.durableObjectsDuration, 13000) + '%' }"></div>
                  </div>
                  <DurableObjectsDurationDetails :breakdown="d1UsageResult.usage.today.doDurationBreakdown" :locale="currentLang" :trans="trans" />
                </div>
              </div>
            </div>

            <div v-if="d1UsageResult.usage.yesterday" class="quota-section mt-4">
              <div class="quota-section-title">{{ trans.yesterdayUsage }}（{{ d1UsageResult.usage.yesterday_date }} UTC）</div>
              <div class="quota-progress-list">
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.d1RowsRead }}：{{ formatNumber(d1UsageResult.usage.yesterday.rowsRead) }} / {{ formatNumber(5000000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.yesterday.rowsRead, 5000000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.yesterday.rowsRead, 5000000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.d1RowsWritten }}：{{ formatNumber(d1UsageResult.usage.yesterday.rowsWritten) }} / {{ formatNumber(100000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.yesterday.rowsWritten, 100000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.yesterday.rowsWritten, 100000) + '%' }"></div>
                  </div>
                </div>
                <div v-if="d1UsageResult.usage.yesterday.workersRequests" class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span>{{ trans.workersRequests }}：{{ formatNumber(d1UsageResult.usage.yesterday.workersRequests) }} / {{ formatNumber(100000) }}</span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.yesterday.workersRequests, 100000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.yesterday.workersRequests, 100000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span class="quota-label-with-help">
                      <span>{{ trans.durableObjectsRequests }}：{{ formatNumber(d1UsageResult.usage.yesterday.durableObjectsRequests) }} / {{ formatNumber(100000) }}</span>
                      <HelpTooltip>
                        <template #default>
                          <span v-for="row in getDurableObjectsUsageRows(d1UsageResult.usage.yesterday)" :key="row.key" class="quota-help-row">
                            <span class="quota-help-label">{{ row.label }}</span>
                            <span class="quota-help-value">{{ row.value }}</span>
                          </span>
                        </template>
                      </HelpTooltip>
                    </span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.yesterday.durableObjectsRequests, 100000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.yesterday.durableObjectsRequests, 100000) + '%' }"></div>
                  </div>
                </div>
                <div class="quota-progress-item">
                  <div class="flex-justify-between text-sm mb-1">
                    <span class="quota-label-with-help">
                      <span>{{ trans.durableObjectsDuration }}：{{ formatNumber(d1UsageResult.usage.yesterday.durableObjectsDuration, 2) }} / {{ formatNumber(13000) }}</span>
                      <HelpTooltip :text="trans.durableObjectsDurationTip">
                        <template #default>
                          <span class="quota-help-row">{{ trans.durableObjectsDurationTip }}</span>
                        </template>
                      </HelpTooltip>
                    </span>
                    <span>{{ getUsagePercent(d1UsageResult.usage.yesterday.durableObjectsDuration, 13000) }}%</span>
                  </div>
                  <div class="quota-progress-bar">
                    <div class="quota-progress-fill" :style="{ width: getUsageBarPercent(d1UsageResult.usage.yesterday.durableObjectsDuration, 13000) + '%' }"></div>
                  </div>
                  <DurableObjectsDurationDetails :breakdown="d1UsageResult.usage.yesterday.doDurationBreakdown" :locale="currentLang" :trans="trans" />
                </div>
              </div>
            </div>
          </div>

          <div class="modal-footer flex-justify-between">
            <div></div>
            <button @click="d1UsageResult = null" class="btn">{{ trans.close }}</button>
          </div>
        </div>
      </div>

      <AdminToastStack
        :toasts="adminToasts"
        :trans="trans"
        @dismiss="toastQueue.dismiss"
        @pause-change="toastQueue.setPaused"
      />

    </div>
  </div>
</template>

<script setup>
import { ref, computed, onBeforeMount, onMounted, onUnmounted, onScopeDispose, watch, nextTick, inject } from 'vue'
import { startAuthentication, WebAuthnAbortService } from '@simplewebauthn/browser'
import { useRoute, useRouter } from 'vue-router'
import '../../styles/admin-nezha.css'
import { observeAdminDialogs } from './adminDialogScroll.js'
import TerminalHeader from '../../components/TerminalHeader.vue'
import AdminVersionFooter from './components/AdminVersionFooter.vue'
import HelpTooltip from '../../components/HelpTooltip.vue'
import DurableObjectsDurationDetails from './components/DurableObjectsDurationDetails.vue'
import AdminLogin from './components/AdminLogin.vue'
import AdminToastStack from './components/AdminToastStack.vue'
import { createAdminToastQueue } from './adminToastQueue.js'
import ServerTable from './components/ServerTable.vue'
import AgentUpgradeDialog from './components/AgentUpgradeDialog.vue'
import AgentBatchUpgradePanel from './components/AgentBatchUpgradePanel.vue'
import AgentMigrationPanel from './components/AgentMigrationPanel.vue'
import AgentOfflineHistoryPanel from './components/AgentOfflineHistoryPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import { notificationDeliveryDraft, normalizeRuleChannelIds } from '../../../shared/notification-channels.js'
import MonitoringPanel from './components/MonitoringPanel.vue'
import MonitorSpinner from '../../components/MonitorSpinner.vue'
import { monitorLabels, moveMonitorTask } from './monitoring.js'
import { currentLang } from '../../utils/i18n.js'
import { CLOUDFLARE_USAGE_DEFAULT_DISPLAY_TIMEZONE, formatCloudflareQueryTime } from '../../../shared/cloudflare-usage.js'
import DatabasePanel from './components/DatabasePanel.vue'
import ThemeStorePanel from './components/ThemeStorePanel.vue'
import PluginsPanel from './components/PluginsPanel.vue'
import EditServerModal from './components/EditServerModal.vue'
import BatchEditServersModal from './components/BatchEditServersModal.vue'
import DeleteServerModal from './components/DeleteServerModal.vue'
import CopyCommandModal from './components/CopyCommandModal.vue'
import AutoDiscoveryCommandModal from './components/AutoDiscoveryCommandModal.vue'
import { adminApi, login, logout as apiLogout, upgradeDatabase, clearHistory, fetchConfig } from '../../utils/api'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../utils/http.js'
import { createPasskeyLoginOptions } from '../../utils/passkeyLogin.js'
import { hasMultipleApiBases, getApiBases } from '../../utils/config.js'
import { copyTextToClipboard } from '../../utils/clipboard.js'
import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand,
  buildUninstallCommand
} from '../../utils/install-command.js'
import { readStableAgentTag, UPSTREAM_AGENT_RELEASE_URL } from '../../../shared/adminVersion.js'
import { FABLE_AGENT_INSTALL_TARGET, fableAgentInstallTargetForOS, isFableAgentReleaseVersion } from '../../../shared/fableAgentRelease.js'
import { normalizeLanguagePreference, normalizeNotificationLanguagePreference, t, useTranslation } from '../../utils/i18n'
import { PING_NODE_FIELDS, validatePingNode } from '../../utils/pingNode.js'
import { normalizeDisplayMode, resolveDisplayMode } from '../../utils/displayMode.js'
import { applyMikusThemeOptions } from '../../utils/themeOptions.js'
import { FRONTEND_WS_TIMEOUT_MINUTES_MAX, HISTORY, STORAGE } from '../../utils/constants.js'
import { usePasswordVisibility } from '../../composables/usePasswordVisibility'
import { useTurnstile } from './composables/useTurnstile'
import { DEFAULT_TRAFFIC_BILLING_ZONE, isUnchangedLegacyTrafficReset, trafficBillingZone } from '../../utils/traffic-reset-form.js'
import { normalizeTrafficRecurrence } from '../../../shared/traffic-reset-schedule.js'
import { expiryWallTime, expiryWallDisambiguation, parseExpiryWallTime } from '../../../shared/expiry-schedule.js'
import { parseRenewalSchedule } from '../../../features/renewal/schedule.js'
import { detectBillingCycle, detectCurrencySymbol, normalizeBillingCycle, normalizeCurrency, normalizePrice } from '../../utils/server.js'

const trans = useTranslation()
const route = useRoute()
const router = useRouter()
const appConfig = inject('appConfig', {})
let startupConfigConsumed = false
const AGENT_RELEASE_FAILURE_TTL = 30 * 1000

let cachedAgentReleaseVersion = ''
let cachedAgentReleaseFailureAt = 0
let agentReleasePromise = null

const normalizeVersion = (version) => String(version || '').trim()

const fetchLatestAgentReleaseVersion = async () => {
  if (cachedAgentReleaseVersion) return cachedAgentReleaseVersion
  if (cachedAgentReleaseFailureAt && Date.now() - cachedAgentReleaseFailureAt < AGENT_RELEASE_FAILURE_TTL) return ''
  if (agentReleasePromise) return agentReleasePromise

  agentReleasePromise = fetch(UPSTREAM_AGENT_RELEASE_URL, {
    headers: { Accept: 'application/vnd.github+json' }
  }).then(async (res) => {
    if (!res.ok) throw new Error(`GitHub release request failed: ${res.status}`)
    const release = await res.json()
    const version = readStableAgentTag(release)
    if (version) {
      cachedAgentReleaseVersion = version
      cachedAgentReleaseFailureAt = 0
    } else {
      cachedAgentReleaseFailureAt = Date.now()
    }
    return version
  }).catch((e) => {
    cachedAgentReleaseFailureAt = Date.now()
    console.error('[ERROR] Load latest agent release failed:', e)
    return ''
  }).finally(() => {
    agentReleasePromise = null
  })

  return agentReleasePromise
}

const getMessage = (msg) => {
  if (typeof msg === 'string') {
    const translated = t(msg)
    return translated !== msg ? translated : msg
  }
  return ''
}

const normalizeTgNotifySetting = (value) => {
  if (value === true || value === 'true') return '5'
  if (value === false || value === 'false' || value === undefined || value === null || value === '') return '0'

  const minutes = Number(value)
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 30) return '0'
  if (minutes === 0) return '0'
  // 最小 5 分钟：低于 5 的历史值（如 2、3、4）统一提升到 5
  return String(Math.max(minutes, 5))
}


const EXPIRE_REMINDER_DAYS_MAX = 365
const normalizeExpireReminderSetting = (value) => {
  if (value === true || value === 'true') return '7'
  if (value === false || value === 'false' || value === undefined || value === null || value === '') return '0'

  const days = Number(value)
  if (Number.isInteger(days) && days >= 0 && days <= EXPIRE_REMINDER_DAYS_MAX) {
    return String(days)
  }

  return '0'
}


const isValidNotificationTimezone = (value) => {
  const timezone = String(value || '').trim()
  if (!timezone || timezone.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0))
    return true
  } catch (_) {
    return false
  }
}

const normalizeNotificationTimezoneSetting = (value) => {
  const timezone = String(value || '').trim()
  return isValidNotificationTimezone(timezone) ? timezone : 'UTC'
}

const normalizeExpireNotificationTimeSetting = (value) => {
  const raw = String(value ?? '').trim()
  if (!raw) return '12'
  const legacyTimeMatch = raw.match(/^([01]?\d|2[0-3]):[0-5]\d$/)
  const hour = Number(legacyTimeMatch ? legacyTimeMatch[1] : raw)
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? String(hour) : '12'
}

const normalizeLongHistoryPointsSetting = (value) => {
  const points = Number(value)
  return String(
    HISTORY.LONG_RANGE_POINT_OPTIONS.includes(points)
      ? points
      : HISTORY.DEFAULT_LONG_RANGE_POINTS
  )
}

const normalizeFrontendWsTimeoutMinutesSetting = (value) => {
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= FRONTEND_WS_TIMEOUT_MINUTES_MAX
    ? minutes
    : 0
}

const normalizeWssReportHoursSetting = (value) => {
  if (value === undefined || value === null || value === '') {
    return Array.from({ length: 24 }, (_, hour) => hour)
  }

  let source = value
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source)
    } catch (_) {
      source = source.split(',').map(item => item.trim()).filter(Boolean)
    }
  }
  if (!Array.isArray(source)) return Array.from({ length: 24 }, (_, hour) => hour)

  return Array.from(new Set(source
    .map(hour => {
      if (typeof hour === 'number') return hour
      if (typeof hour === 'string' && /^\d{1,2}$/.test(hour.trim())) return Number(hour)
      return NaN
    })
    .filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23)))
    .sort((a, b) => a - b)
}

const normalizeResourceAlertModeSetting = (value) => {
  const mode = String(value || '').trim().toLowerCase()
  return mode === 'continuous' ? 'continuous' : 'average'
}

const normalizeResourceAlertIntervalSetting = (value) => {
  const minutes = Number(value)
  if (Number.isInteger(minutes) && minutes >= 5 && minutes <= 10) {
    return String(minutes)
  }
  return '5'
}

const normalizeResourceAlertMetricSetting = (value) => {
  const metric = String(value || '').trim()
  return ['cpu', 'ram', 'disk', 'netIn', 'netOut', 'tcpConn', 'udpConn'].includes(metric) ? metric : 'cpu'
}

const isConnectionAlertMetricSetting = (metric) => metric === 'tcpConn' || metric === 'udpConn'

const defaultResourceAlertThreshold = (metric) => {
  if (isConnectionAlertMetricSetting(metric)) return '1000'
  return metric === 'netIn' || metric === 'netOut' ? '100' : '80'
}

const normalizeResourceAlertThresholdSetting = (value, metric) => {
  if (value === undefined || value === null || value === '') return defaultResourceAlertThreshold(metric)
  const number = Number(value)
  if (isConnectionAlertMetricSetting(metric)) {
    if (!Number.isFinite(number) || number <= 0 || number > 10000000) return defaultResourceAlertThreshold(metric)
    return String(Math.round(number))
  }
  const max = metric === 'netIn' || metric === 'netOut' ? 100000 : 100
  if (!Number.isFinite(number) || number <= 0 || number > max) return defaultResourceAlertThreshold(metric)
  return String(Math.round(number * 100) / 100)
}

const normalizeResourceAlertServersSetting = (value) => {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  return value.map(item => String(item || '').trim()).filter(id => {
    if (!id || id.length > 64 || !/^[A-Za-z0-9._:-]+$/.test(id) || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

const normalizeResourceAlertRulesSetting = (value) => {
  let rules = Array.isArray(value) ? value : []
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      rules = Array.isArray(parsed) ? parsed : []
    } catch (_) {
      rules = []
    }
  }
  return rules.map((rule, index) => {
    const metric = normalizeResourceAlertMetricSetting(rule?.metric)
    const notificationChannelIds = normalizeRuleChannelIds(rule?.notificationChannelIds)
    return {
      id: String(rule?.id || `rule_${index + 1}`).replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64) || `rule_${index + 1}`,
      name: String(rule?.name || '').trim().slice(0, 80) || `Resource Alert ${index + 1}`,
      metric,
      threshold: normalizeResourceAlertThresholdSetting(rule?.threshold, metric),
      servers: normalizeResourceAlertServersSetting(rule?.servers || rule?.serverIds),
      intervalMinutes: normalizeResourceAlertIntervalSetting(rule?.intervalMinutes || rule?.windowMinutes),
      mode: normalizeResourceAlertModeSetting(rule?.mode),
      ...(notificationChannelIds !== undefined ? { notificationChannelIds } : {})
    }
  }).slice(0, 20)
}



const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const normalizePreferredThemeSetting = (value) => {
  const theme = String(value || '').trim().toLowerCase()
  return ['dark', 'light', 'auto'].includes(theme) ? theme : 'auto'
}

const normalizeDefaultLanguageSetting = (value) => normalizeLanguagePreference(value)

const normalizeNotificationLanguageSetting = (value) => normalizeNotificationLanguagePreference(value)

const formatThemeOptions = (value) => {
  const normalized = value === undefined || value === null ? {} : value
  try {
    return JSON.stringify(normalized, null, 2)
  } catch (_) {
    return '{}'
  }
}

const parseThemeOptions = (value) => {
  const raw = String(value || '').trim()
  if (!raw) return { valid: true, value: {} }
  try {
    const parsed = JSON.parse(raw)
    if (!isPlainObject(parsed)) {
      return { valid: false }
    }
    return { valid: true, value: parsed }
  } catch (_) {
    return { valid: false }
  }
}

const formatNumber = (value, maximumFractionDigits = 0) => (
  Number(value || 0).toLocaleString(undefined, { maximumFractionDigits })
)
const getDurableObjectsUsageRows = (usage = {}) => ([
  {
    key: 'http',
    label: trans.value.durableObjectsHttpRequests,
    value: `${formatNumber(usage.durableObjectsHttpRequests)} · ${trans.value.billingRatioOneToOne}`
  },
  {
    key: 'hibernation',
    label: trans.value.durableObjectsHibernationWakeups,
    value: `${formatNumber(usage.durableObjectsHibernationWakeups)} · ${trans.value.billingRatioOneToOne}`
  },
  {
    key: 'inbound-ws',
    label: trans.value.durableObjectsInboundWebSocketMessages,
    value: `${formatNumber(usage.durableObjectsInboundWebSocketMessages)} · ${trans.value.billingRatioWebSocketIncoming}`
  },
  {
    key: 'outbound-ws',
    label: trans.value.durableObjectsOutboundWebSocketMessages,
    value: `${formatNumber(usage.durableObjectsOutboundWebSocketMessages)} · ${trans.value.billingRatioNotBilled}`
  }
])
const getUsagePercent = (used, limit) => {
  if (!limit) return 0
  return Number(((Number(used || 0) / Number(limit)) * 100).toFixed(2))
}
const getUsageBarPercent = (used, limit) => {
  return Math.min(100, Math.max(0, getUsagePercent(used, limit)))
}

const isMultipleMode = computed(() => hasMultipleApiBases())
const apiBases = getApiBases()
const normalizeApiIndex = (value) => {
  const index = parseInt(value, 10)
  if (Number.isNaN(index) || index < 0 || index >= apiBases.length) return 0
  return index
}
const selectedApiIndex = ref(normalizeApiIndex(route.query.apiIndex))
const selectedApiBase = computed(() => apiBases[selectedApiIndex.value] || apiBases[0])
const currentOrigin = computed(() => window.location.origin)
const passkeyAvailable = computed(() => {
  try {
    return window.isSecureContext && !!window.PublicKeyCredential && new URL(selectedApiBase.value, window.location.href).origin === window.location.origin
  } catch (_) {
    return false
  }
})

const syncApiIndexQuery = () => {
  if (!isMultipleMode.value) return
  if (String(route.query.apiIndex ?? '') === String(selectedApiIndex.value)) return
  router.replace({
    path: '/admin',
    query: {
      ...route.query,
      apiIndex: String(selectedApiIndex.value)
    }
  })
}

const adminApiForSite = (data) => adminApi(data, selectedApiIndex.value)

const isLoggedIn = ref(false)
const loginForm = ref({ username: '', password: '', code: '' })
const totpChallenge = ref('')
let credentialContext = 0
watch(selectedApiIndex, () => { credentialContext++; totpChallenge.value=''; loginForm.value.password=''; loginForm.value.code='' }, { flush:'sync' })
const loginError = ref('')
const loginLoading = ref(false)
const adminSiteLoading = ref(false)
const activeTab = ref('servers')
const monitoringPanelRef = ref(null)
const monitoringTitle = computed(() => monitorLabels(currentLang.value).title)
const activeTabTitle = computed(() => {
  const labels = {
    servers: trans.value.servers,
    monitoring: monitoringTitle.value,
    notifications: trans.value.notifications,
    settings: trans.value.settings,
    database: trans.value.dbManagement,
    themeStore: trans.value.themeStore,
    plugins: trans.value.plugins
  }
  return labels[activeTab.value] || trans.value.adminPanel
})
const servers = ref([])
const selectedServers = ref([])
const stats = ref({ total: '-', online: 0, offline: 0, avg_cpu: 0 })
const groups = ref(['Default'])
const latestAgentVersion = ref('')
const upstreamVersions = ref(null)
let versionCheckSequence = 0
const adminBrandIcon = computed(() => (isLoggedIn.value && settings.value.favicon) || appConfig.favicon || '/favicon.png')
const handleBrandIconError = ({ target }) => {
  if (target.getAttribute('src') !== '/favicon.png') target.src = '/favicon.png'
}

const newServerName = ref('')
const newServerGroup = ref('')

const settings = ref({
  site_title: '',
  custom_bg: '',
  custom_bg_mobile: '',
  favicon: '',
  custom_head: '',
  custom_script: '',
  display_mode: 'bar',
  preferred_theme: 'auto',
  default_language: 'auto',
  theme_options: '{}',
  auto_discovery: false,
  is_public: false,
  show_price: true,
  show_expire: true,
  public_notice_enabled: false,
  public_notice_guest_enabled: true,
  public_notice_guest_shared: true,
  public_notice_guest_details: false,
  public_notice_auto_cleanup: false,
  public_notice_retention_hours: 24,
  cloudflare_usage_front_enabled: false,
  cloudflare_usage_guest_enabled: false,
  cloudflare_usage_display_timezone: CLOUDFLARE_USAGE_DEFAULT_DISPLAY_TIMEZONE,
  cloudflare_usage_rule: null,
  show_tf: true,
  show_three_net_details: true,
  wss_report_enabled: true,
  wss_report_hours: Array.from({ length: 24 }, (_, hour) => hour),
  frontend_ws_timeout_minutes: 0,
  long_history_points: String(HISTORY.DEFAULT_LONG_RANGE_POINTS),
  tg_notify: '0',
  expire_reminder: '0',
  billing_notice_days: '0',
  billing_notice_overrides: {},
  resource_alert_rules: [],
  traffic_alert_threshold: 0,
  notificationDraft: { channels: [], routes: {} },
  publicAlertDraft: {},
  notificationSavedChannelIds: [],
  notificationSavedResourceIds: [],
  expire_notification_timezone: 'UTC',
  tg_bot_token: '',
  tg_chat_id: '',
  notification_timezone: 'UTC',
  notification_language: 'zh',
  expire_notification_time: '12',
  notification_webhook_enabled: false,
  notification_webhook_url: '',
  notification_webhook_method: 'POST',
  notification_webhook_format: 'json',
  notification_webhook_headers: '',
  notification_webhook_body: '{\n  "title": "{{emoji}} {{event}}",\n  "content": "{{notification}}"\n}',
  notification_template: '{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n{{time}}',
  turnstile_enabled: false,
  turnstile_login_enabled: false,
  turnstile_site_key: '',
  turnstile_secret_key: '',
  cloudflare_account_id: '',
  cloudflare_token: '',
  jwt_secret: '',
  username: '',
  password_configured: false,
  password: '',
  confirm_password: '',
  custom_ct: '',
  custom_cu: '',
  custom_cm: '',
  custom_bd: '',
  custom_ct_name: '电信',
  custom_cu_name: '联通',
  custom_cm_name: '移动',
  custom_bd_name: 'BGP',
  theme_url: '',
  csp_static: '',
  csp_api: '',
  ua: 'cfsm',
  app_password: ''
})
const apiSecret = ref('')
const cacheRefreshing = ref(false)
const savedAutoDiscovery = ref(false)
const changeAdminPassword = ref(false)

const clearAdminPasswordInputs = () => {
  settings.value.password = ''
  settings.value.confirm_password = ''
}

const isAdminUsernameEmpty = () => !String(settings.value.username || '').trim()

const toggleAdminPasswordChange = () => {
  if (isAdminUsernameEmpty()) {
    changeAdminPassword.value = true
    return
  }
  changeAdminPassword.value = !changeAdminPassword.value
  if (!changeAdminPassword.value) {
    clearAdminPasswordInputs()
  }
}

const { visibility: passwordVisible, toggle: togglePassword } = usePasswordVisibility([
  'login', 'tgBotToken', 'tgChatId', 'notificationWebhookUrl', 'smtpPassword', 'turnstileSecret', 'cloudflareToken', 'jwtSecret', 'ua', 'appPassword', 'password', 'confirmPassword'
])

const {
  turnstileEnabled, turnstileLoginEnabled, turnstileSiteKey,
  turnstileToken, turnstileVerified,
  hasSharedTurnstileVerified, loadTurnstileConfig: loadTurnstileConfigBase,
  renderTurnstile, resetTurnstile, clearTurnstile
} = useTurnstile()

const loginConfigReady = ref(false)
let loginConfigRequestVersion = 0
const passkeyLoginStage = ref('')
let passkeyLoginContext = 0
let passkeyPromptActive = false
const fetchPasskeyLoginOptions = async (apiIndex, includeTurnstile = true) => {
  const result = await http.postByIndex('/admin/api', { action: 'passkey_login_options' }, apiIndex, {
    autoRedirect: false, includeAuth: false, includeTurnstile, includeTurnstileVerified: false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS
  })
  if (result.status === 429) throw new Error('passkeyRateLimited')
  if (result.error || !result.data?.options || !result.data?.challengeId) throw new Error(result.error || 'options')
  return result.data
}
const preparedPasskeyOptions = createPasskeyLoginOptions(() => fetchPasskeyLoginOptions(selectedApiIndex.value, false))
const canPreparePasskey = computed(() => loginConfigReady.value && !isLoggedIn.value && passkeyAvailable.value && !turnstileEnabled.value && !turnstileLoginEnabled.value)
watch(selectedApiIndex, () => { loginConfigReady.value = false }, { flush: 'sync' })
watch(() => [selectedApiIndex.value, isLoggedIn.value, passkeyAvailable.value, loginConfigReady.value, turnstileEnabled.value, turnstileLoginEnabled.value], () => {
  passkeyLoginContext++
  preparedPasskeyOptions.clear()
  if (passkeyPromptActive) WebAuthnAbortService.cancelCeremony()
  passkeyPromptActive = false
  // Turnstile tokens are single use. Never consume one speculatively: the user
  // may choose password login instead. There is no polling or automatic retry.
  if (canPreparePasskey.value) preparedPasskeyOptions.prepare().catch(() => {})
}, { flush: 'sync' })
onScopeDispose(() => {
  passkeyLoginContext++
  preparedPasskeyOptions.clear()
  if (passkeyPromptActive) WebAuthnAbortService.cancelCeremony()
})

const showEditModal = ref(false)
const showBatchEditModal = ref(false)
const batchEditing = ref(false)
const editForm = ref({
  id: '',
  name: '',
  server_group: '',
  region: '',
  tags: '',
  note: '',
  price: '',
  billing_cycle: 'month',
  auto_renewal: false,
  currency: '¥',
  expire_date: '',
  expire_mode: 'date',
  expire_time: '00:00:00',
  expire_timezone: 'UTC',
  expire_disambiguation: '',
  traffic_limit: '',
  traffic_calc_type: 'total',
  traffic_alert_percent: null,
  interface: '',
  reset_day: 1,
  traffic_reset_precise: false,
  traffic_reset_time: '',
  traffic_reset_timezone: '',
  collect_interval: 0,
  report_interval: 60,
  wss_report_interval: 2,
  connection_mode: 'auto',
  ping_mode: 'tcp',
  custom_ct: '',
  custom_cu: '',
  custom_cm: '',
  custom_bd: '',
  node_1: '', node_2: '', node_3: '', node_4: '',
  rx_correction: '',
  tx_correction: '',
  auto_update: false,
  is_hidden: false,
  offline_notify_disabled: false
})

const createBatchEditDefaults = () => ({
  server_group: '',
  region: '',
  tags: '',
  price: '',
  billing_cycle: 'month',
  auto_renewal: false,
  currency: '¥',
  expire_date: '',
  traffic_limit: '',
  traffic_calc_type: 'total',
  traffic_alert_percent: null,
  interface: '',
  reset_day: 1,
  collect_interval: 0,
  report_interval: 60,
  wss_report_interval: 2,
  connection_mode: 'auto',
  ping_mode: 'tcp',
  custom_ct: '',
  custom_cu: '',
  custom_cm: '',
  custom_bd: '',
  node_1: '', node_2: '', node_3: '', node_4: '',
  rx_correction: '',
  tx_correction: '',
  auto_update: false,
  is_hidden: false,
  offline_history: false,
  offline_notify_disabled: false
})

const batchEditForm = ref(createBatchEditDefaults())
const batchEditEnabled = ref(Object.fromEntries(Object.keys(createBatchEditDefaults()).map(field => [field, false])))

const agentUpgradeNode = ref(null)
const showDeleteModal = ref(false)
const deleteServerId = ref('')

const copiedServerId = ref(null)
const copiedNoteServerId = ref(null)
const copiedSpecKey = ref(null)
const deleteTargetOs = ref('linux')
const deleteVersion = ref('go')
const deleteInstallMode = ref('current-user')
const deleteGhProxy = ref('')
const deleteInstance = ref('')
const deleteAllInstances = ref(false)
const uninstallCopied = ref(false)
const saving = ref(false)


const showDbModal = ref(false)
const dbOperation = ref('')
const dbLoading = ref(false)
const d1UsageLoading = ref(false)
const d1UsageResult = ref(null)
const d1UsageState = ref(null)
let d1UsageReadGeneration = 0
const d1UsageScope = () => [selectedApiIndex.value, String(settings.value.cloudflare_account_id || '').trim(), String(settings.value.cloudflare_token || '').trim()]
const sameD1UsageScope = (a, b) => a.every((value,index) => value === b[index])
const d1UsageCached = computed(() => d1UsageState.value && sameD1UsageScope(d1UsageState.value.scope,d1UsageScope()) ? d1UsageState.value.data : null)
watch(d1UsageScope, (current,previous) => {
  if (!sameD1UsageScope(current,previous)) {
    ++d1UsageReadGeneration
    d1UsageResult.value = null
    d1UsageState.value = null
  }
})
const adminToasts = ref([])
const toastQueue = createAdminToastQueue({ onChange: (toasts) => { adminToasts.value = toasts } })
const notifyAdmin = toastQueue.push
const notifySuccess = (message) => notifyAdmin({ type: 'success', message })
const notifyError = (message) => notifyAdmin({ type: 'error', message: message || trans.value.operationFailed })
const notifyWarning = (message) => notifyAdmin({ type: 'warning', message })
onScopeDispose(toastQueue.dispose)

const showAutoUpdateWarning = ref(false)
const autoUpdatePendingEnable = ref(false)

const testNotificationLoading = ref(false)
const notificationSaving = ref(false)

const settingsPanelRef = ref(null)

const blockPanelUpgrade = ref(false)
const autoDiscoveryBlockPanelUpgrade = ref(false)
const showCopyModal = ref(false)
const copyServerId = ref('')
const currentServerName = ref('')
const targetOs = ref(FABLE_AGENT_INSTALL_TARGET)
const installMode = ref('current-user')
const installGhProxy = ref('')
const installVersion = ref('')
const installInstance = ref('')
const pingSource = ref('')
const collectInterval = ref(0)
const reportInterval = ref(60)
const wssReportInterval = ref(2)
const connectionMode = ref('auto')
const pingMode = ref('tcp')
const customCt = ref('')
const customCu = ref('')
const customCm = ref('')
const customBd = ref('')
const node1 = ref('')
const node2 = ref('')
const node3 = ref('')
const node4 = ref('')
const explicitEmptyNodes = ref({})
const networkInterface = ref('')
const resetDay = ref(1)
const rxCorrection = ref('')
const txCorrection = ref('')
const autoUpdate = ref(false)
const copiedCmd = ref(false)
const showAutoDiscoveryModal = ref(false)
const autoDiscoveryTargetOs = ref(FABLE_AGENT_INSTALL_TARGET)
const autoDiscoveryInstallMode = ref('current-user')
const autoDiscoveryName = ref('')
const autoDiscoveryInstance = ref('')
const autoDiscoveryVersion = ref('')
const autoDiscoveryAutoUpdate = ref(false)
const autoDiscoveryGhProxy = ref('')
const autoDiscoveryCopied = ref(false)

const isWssReportEnabled = computed(() => settings.value.wss_report_enabled === true)
const getEffectiveConnectionMode = (value) => {
  const connectionMode = value === 'http' ? 'http' : 'auto'
  return isWssReportEnabled.value ? connectionMode : 'http'
}

const getEffectivePingMode = (value) => value === 'icmp' ? 'icmp' : 'tcp'

watch(isWssReportEnabled, (enabled) => {
  if (!enabled) {
    editForm.value.connection_mode = 'http'
    connectionMode.value = 'http'
  }
})

const getPingNodeLabel = (field) => ({
  custom_ct: settings.value.custom_ct_name || trans.value.customCt,
  custom_cu: settings.value.custom_cu_name || trans.value.customCu,
  custom_cm: settings.value.custom_cm_name || trans.value.customCm,
  custom_bd: settings.value.custom_bd_name || 'BGP'
  ,node_1: settings.value.node_1_name || 'Node 1', node_2: settings.value.node_2_name || 'Node 2', node_3: settings.value.node_3_name || 'Node 3', node_4: settings.value.node_4_name || 'Node 4'
})[field] || field

const getPingNodeValidation = (source) => {
  const values = {}
  for (const field of PING_NODE_FIELDS) {
    const result = validatePingNode(source[field])
    if (!result.valid) {
      return { valid: false, field }
    }
    values[field] = result.value
  }
  return { valid: true, values }
}

const buildPingNodeError = (field) => `${getPingNodeLabel(field)}: ${trans.value.invalidPingNodeFormat}`

const copyServerNote = async (server) => {
  const note = String(server?.note || '')
  if (!note.trim()) return

  try {
    const copied = await copyTextToClipboard(note)
    if (!copied) {
      notifyWarning(trans.value.httpsRequired)
      return
    }
    copiedNoteServerId.value = server.id
    setTimeout(() => {
      if (copiedNoteServerId.value === server.id) {
        copiedNoteServerId.value = null
      }
    }, 1500)
  } catch (e) {
    console.error('[ERROR] Copy note failed:', e)
  }
}

const copyServerSpec = async ({ key, text } = {}) => {
  const value = String(text || '').trim()
  if (!key || !value || value === '-') return

  try {
    const copied = await copyTextToClipboard(value)
    if (!copied) {
      notifyWarning(trans.value.httpsRequired)
      return
    }
    copiedSpecKey.value = key
    setTimeout(() => {
      if (copiedSpecKey.value === key) {
        copiedSpecKey.value = null
      }
    }, 1500)
  } catch (e) {
    console.error('[ERROR] Copy spec failed:', e)
  }
}

const cancelTotpLogin = async () => {
  totpChallenge.value = ''; loginForm.value.code = ''; loginError.value = ''; clearTurnstile()
  await nextTick()
  if (turnstileSiteKey.value) renderTurnstile('#admin-turnstile-container', turnstileSiteKey.value)
}

const completeLogin = async () => {
  totpChallenge.value = ''; loginForm.value.code = ''
  loginForm.value.password = ''
  isLoggedIn.value = true
  syncApiIndexQuery()
  clearTurnstile()
  turnstileVerified.value = hasSharedTurnstileVerified()
  await loadAdminPageData()
}

const handleLogin = async () => {
  if (loginLoading.value) return
  preparedPasskeyOptions.clear()
  loginError.value = ''
  loginLoading.value = true

  const apiIndex = selectedApiIndex.value, context = credentialContext
  try {
    if (totpChallenge.value) {
      const result = await http.postByIndex('/admin/api', {
        action: 'totp_login_verify', challenge: totpChallenge.value, code: loginForm.value.code
      }, apiIndex, { autoRedirect: false, includeAuth: false, includeTurnstile: false, includeTurnstileVerified:false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })
      if (context !== credentialContext) return
      loginForm.value.code = ''
      if (!result.error && result.data?.token) {
        localStorage.setItem(STORAGE.JWT_TOKEN, result.data.token)
        await completeLogin()
      } else if (result.status === 410) {
        await cancelTotpLogin()
        loginError.value = trans.value.totpExpired
      } else loginError.value = result.status === 429 ? trans.value.passkeyRateLimited : result.status === 422 ? trans.value.totpInvalid : trans.value.totpUnavailable
      return
    }
    if ((turnstileLoginEnabled.value || (turnstileEnabled.value && !turnstileVerified.value)) && !turnstileToken.value) {
      loginError.value = 'Please complete the verification'
      return
    }
    const result = await login(loginForm.value.username, loginForm.value.password, turnstileToken.value, apiIndex)
    if (context !== credentialContext) return
    loginForm.value.password = ''
    if (!result.error && result.data?.totpRequired && result.data.challenge) {
      totpChallenge.value = result.data.challenge
      clearTurnstile()
      await nextTick(); document.getElementById('nz-totp-code')?.focus()
    } else if (!result.error && result.data?.token) {
      localStorage.setItem(STORAGE.JWT_TOKEN, result.data.token)
      await completeLogin()
    } else {
      loginError.value = result.status === 403 ? 'Please complete the verification' : result.status === 429 ? trans.value.passkeyRateLimited : result.status === 401 ? trans.value.errorInvalidUsername : trans.value.totpUnavailable
      clearTurnstile()
      if (turnstileSiteKey.value) resetTurnstile('#admin-turnstile-container')
    }
  } catch {
    if (context === credentialContext) loginError.value = trans.value.totpUnavailable
  } finally { loginLoading.value = false }
}

const handlePasskeyLogin = async () => {
  if (loginLoading.value || !passkeyAvailable.value) return
  loginError.value = ''
  if ((turnstileLoginEnabled.value || (turnstileEnabled.value && !turnstileVerified.value)) && !turnstileToken.value) {
    loginError.value = 'Please complete the verification'
    return
  }
  loginLoading.value = true
  const apiIndex = selectedApiIndex.value
  const context = passkeyLoginContext
  try {
    let prepared = canPreparePasskey.value ? preparedPasskeyOptions.take() : null
    if (!prepared) {
      passkeyLoginStage.value = 'preparing'
      if (turnstileToken.value) localStorage.setItem(STORAGE.TURNSTILE_TOKEN, turnstileToken.value)
      if (canPreparePasskey.value) {
        await preparedPasskeyOptions.prepare()
        prepared = preparedPasskeyOptions.take()
      } else {
        prepared = await fetchPasskeyLoginOptions(apiIndex)
      }
    }
    if (context !== passkeyLoginContext) return
    if (!prepared) throw new Error('options')
    passkeyLoginStage.value = 'browser'
    passkeyPromptActive = true
    const credential = await startAuthentication({ optionsJSON: prepared.options })
    if (context !== passkeyLoginContext) return
    passkeyPromptActive = false
    passkeyLoginStage.value = 'verifying'
    const result = await http.postByIndex('/admin/api', {
      action: 'passkey_login_verify', challengeId: prepared.challengeId, credential
    }, apiIndex, { autoRedirect: false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })
    if (context !== passkeyLoginContext) return
    if (result.error || !result.data?.token) throw new Error(result.error || 'authentication')
    localStorage.setItem(STORAGE.JWT_TOKEN, result.data.token)
    await completeLogin()
  } catch (error) {
    if (context !== passkeyLoginContext) return
    loginError.value = error?.message === 'passkeyRateLimited' ? trans.value.passkeyRateLimited : trans.value.passkeyFailed
    clearTurnstile()
    resetTurnstile('#admin-turnstile-container')
  } finally {
    preparedPasskeyOptions.clear()
    passkeyPromptActive = false
    passkeyLoginStage.value = ''
    loginLoading.value = false
  }
}

const logout = async () => {
  try {
    await adminApiForSite({ action: 'logout' })
  } catch (_) {
  }
  apiLogout()
  isLoggedIn.value = false
  latestAgentVersion.value = ''
  upstreamVersions.value = null
  versionCheckSequence++
  clearTurnstile()
  toastQueue.clear()
  await loadTurnstileConfig()
}

const checkLoginStatus = () => {
  const token = localStorage.getItem(STORAGE.JWT_TOKEN)
  return !!token || appConfig?.authorization === true
}

const initAdmin = async () => {
  const hasCreds = checkLoginStatus()
  if (hasCreds) {
    isLoggedIn.value = true
    syncApiIndexQuery()
    const savedTurnstileToken = localStorage.getItem(STORAGE.TURNSTILE_TOKEN)
    if (savedTurnstileToken) {
      turnstileToken.value = savedTurnstileToken
    }
    await loadAdminPageData()
  } else {
    await loadTurnstileConfig()
  }
}

const loadTurnstileConfig = async () => {
  const version = ++loginConfigRequestVersion
  const apiIndex = selectedApiIndex.value
  loginConfigReady.value = false
  const ready = await loadTurnstileConfigBase(apiIndex, isMultipleMode.value, loginError)
  if (version !== loginConfigRequestVersion || apiIndex !== selectedApiIndex.value) return
  loginConfigReady.value = ready
  if (turnstileSiteKey.value && (turnstileLoginEnabled.value || (turnstileEnabled.value && !turnstileVerified.value))) {
    await nextTick()
    renderTurnstile('#admin-turnstile-container', turnstileSiteKey.value)
  }
}

const handleApiIndexChange = async (newIndex) => {
  selectedApiIndex.value = newIndex
  syncApiIndexQuery()
  await nextTick()
  await loadTurnstileConfig()
}

const resetAdminContext = () => {
  selectedServers.value = []
  showEditModal.value = false
  showDeleteModal.value = false
  showCopyModal.value = false
  showDbModal.value = false
  toastQueue.clear()
}

const switchAdminSite = async () => {
  resetAdminContext()
  adminSiteLoading.value = true
  try {
    await loadAdminPageData()
  } finally {
    adminSiteLoading.value = false
  }
}

const handleAdminApiIndexChange = async () => {
  syncApiIndexQuery()
  await switchAdminSite()
}

const loadAdminPageData = async () => {
  const index = selectedApiIndex.value
  await Promise.all([loadSettings(), loadServers()])
  if (isLoggedIn.value && selectedApiIndex.value === index) void loadLatestAgentVersion()
}

const getStartupConfigForCurrentSite = () => {
  if (startupConfigConsumed) return null
  if (selectedApiIndex.value !== 0) return null
  // An anonymous startup snapshot has no upstream version. Recheck with the
  // newly established session rather than treating an unchecked version as current.
  if (appConfig?.authorization !== true || !appConfig.upstream_version_checks) return null
  startupConfigConsumed = true
  return appConfig
}

const loadLatestAgentVersion = async () => {
  const sequence = ++versionCheckSequence
  const index = selectedApiIndex.value
  upstreamVersions.value = null
  try {
    const startupConfig = getStartupConfigForCurrentSite()
    const config = startupConfig || await fetchConfig(index, { versionOnly: true })
    let checks = config?.upstream_version_checks
    let agentVersion = normalizeVersion(config?.last_agent_version)

    // Older Workers do not report check status. Preserve their agent update
    // compatibility, but don't verify the footer against an unqualified value.
    if (!checks) {
      const directAgent = config && !agentVersion ? await fetchLatestAgentReleaseVersion() : ''
      if (!agentVersion) agentVersion = directAgent
      checks = {
        workers: { status: 'unavailable' },
        agent: { status: directAgent ? 'fresh' : 'unavailable', version: directAgent }
      }
    }
    if (sequence !== versionCheckSequence || index !== selectedApiIndex.value) return
    upstreamVersions.value = checks
    latestAgentVersion.value = agentVersion
  } catch (e) {
    if (sequence !== versionCheckSequence || index !== selectedApiIndex.value) return
    console.error('[ERROR] Load latest agent version failed:', e)
    upstreamVersions.value = { workers: { status: 'unavailable' }, agent: { status: 'unavailable' } }
  }
}

const loadSettings = async () => {
  try {
    const result = await adminApiForSite({ action: 'get_settings' })
    if (!result.error) {
      const data = result.data
      const settingsData = data.settings || {}
      const notificationDraft = notificationDeliveryDraft(settingsData, trans.value.notificationLegacyChannel)
      settings.value = {
        site_title: settingsData.site_title || '',
        custom_bg: settingsData.custom_bg || '',
        custom_bg_mobile: settingsData.custom_bg_mobile || '',
        favicon: settingsData.favicon || '',
        custom_head: settingsData.custom_head || '',
        custom_script: settingsData.custom_script || '',
        display_mode: resolveDisplayMode(settingsData),
        preferred_theme: normalizePreferredThemeSetting(settingsData.preferred_theme),
        default_language: normalizeDefaultLanguageSetting(settingsData.default_language),
        theme_options: formatThemeOptions(settingsData.theme_options),
        auto_discovery: settingsData.auto_discovery === 'true' || settingsData.auto_discovery === true,
        is_public: settingsData.is_public === 'true',
        show_price: settingsData.show_price === 'true',
        show_expire: settingsData.show_expire === 'true',
        public_notice_enabled: settingsData.public_notice_enabled === 'true',
        public_notice_guest_enabled: settingsData.public_notice_guest_enabled !== 'false',
        public_notice_guest_shared: settingsData.public_notice_guest_shared !== 'false',
        public_notice_guest_details: settingsData.public_notice_guest_details === 'true',
        public_notice_auto_cleanup: settingsData.public_notice_auto_cleanup === 'true',
        public_notice_retention_hours: Number(settingsData.public_notice_retention_hours) || 24,
        cloudflare_usage_front_enabled: settingsData.cloudflare_usage_front_enabled === 'true',
        cloudflare_usage_guest_enabled: settingsData.cloudflare_usage_guest_enabled === 'true',
        cloudflare_usage_display_timezone: settingsData.cloudflare_usage_display_timezone || CLOUDFLARE_USAGE_DEFAULT_DISPLAY_TIMEZONE,
        cloudflare_usage_rule: settingsData.cloudflare_usage_rule || null,
        show_tf: settingsData.show_tf === 'true',
        show_three_net_details: settingsData.show_three_net_details === 'true' || settingsData.show_three_net_details === true,
        wss_report_enabled: settingsData.wss_report_enabled === 'true' || settingsData.wss_report_enabled === true,
        wss_report_hours: normalizeWssReportHoursSetting(settingsData.wss_report_hours),
        frontend_ws_timeout_minutes: normalizeFrontendWsTimeoutMinutesSetting(settingsData.frontend_ws_timeout_minutes),
        long_history_points: normalizeLongHistoryPointsSetting(settingsData.long_history_points),
        tg_notify: normalizeTgNotifySetting(settingsData.tg_notify),
        expire_reminder: normalizeExpireReminderSetting(settingsData.expire_reminder),
        billing_notice_days: normalizeExpireReminderSetting(settingsData.billing_notice_days),
        billing_notice_overrides: settingsData.billing_notice_overrides || {},
        resource_alert_rules: normalizeResourceAlertRulesSetting(settingsData.resource_alert_rules),
        traffic_alert_threshold: Number(settingsData.traffic_alert_threshold) || 0,
        notificationDraft,
        publicAlertDraft: Object.fromEntries(Object.keys(notificationDraft.publicAlerts || {}).map(key => [key, true])),
        notificationSavedChannelIds: notificationDraft.channels.map(channel => channel.id),
        notificationSavedResourceIds: normalizeResourceAlertRulesSetting(settingsData.resource_alert_rules).map(rule => rule.id),
        expire_notification_timezone: normalizeNotificationTimezoneSetting(settingsData.expire_notification_timezone || settingsData.notification_timezone),
        tg_bot_token: settingsData.tg_bot_token || '',
        tg_chat_id: settingsData.tg_chat_id || '',
        notification_timezone: normalizeNotificationTimezoneSetting(settingsData.notification_timezone),
        notification_language: normalizeNotificationLanguageSetting(settingsData.notification_language),
        expire_notification_time: normalizeExpireNotificationTimeSetting(settingsData.expire_notification_time),
        notification_webhook_enabled: settingsData.notification_webhook_enabled === 'true' || settingsData.notification_webhook_enabled === true,
        notification_webhook_url: settingsData.notification_webhook_url || '',
        notification_webhook_method: String(settingsData.notification_webhook_method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
        notification_webhook_format: ['json', 'form', 'text'].includes(String(settingsData.notification_webhook_format || '').toLowerCase()) ? String(settingsData.notification_webhook_format).toLowerCase() : 'json',
        notification_webhook_headers: settingsData.notification_webhook_headers || '',
        notification_webhook_body: settingsData.notification_webhook_body || '{\n  "title": "{{emoji}} {{event}}",\n  "content": "{{notification}}"\n}',
        notification_template: settingsData.notification_template || '{{emoji}}【CF Server Monitor】{{event}}\n\n{{message}}\n\n{{time}}',
        turnstile_enabled: settingsData.turnstile_enabled === 'true',
        turnstile_login_enabled: settingsData.turnstile_login_enabled === 'true',
        turnstile_site_key: settingsData.turnstile_site_key || '',
        turnstile_secret_key: settingsData.turnstile_secret_key || '',
        cloudflare_account_id: settingsData.cloudflare_account_id || '',
        cloudflare_token: settingsData.cloudflare_token || '',
        jwt_secret: '',
        username: settingsData.username || '',
        password_configured: settingsData.password_configured === true,
        password: '',
        confirm_password: '',
        custom_ct: settingsData.custom_ct || '',
        custom_cu: settingsData.custom_cu || '',
        custom_cm: settingsData.custom_cm || '',
        custom_bd: settingsData.custom_bd || '',
        node_1: settingsData.node_1 || '', node_2: settingsData.node_2 || '', node_3: settingsData.node_3 || '', node_4: settingsData.node_4 || '',
        custom_ct_name: settingsData.custom_ct_name || '电信',
        custom_cu_name: settingsData.custom_cu_name || '联通',
        custom_cm_name: settingsData.custom_cm_name || '移动',
        custom_bd_name: settingsData.custom_bd_name || 'BGP',
        node_1_name: settingsData.node_1_name || 'Node 1', node_2_name: settingsData.node_2_name || 'Node 2', node_3_name: settingsData.node_3_name || 'Node 3', node_4_name: settingsData.node_4_name || 'Node 4',
        theme_url: settingsData.theme_url || '',
        csp_static: settingsData.csp_static || '',
        csp_api: settingsData.csp_api || '',
        ua: settingsData.ua || 'cfsm',
        app_password: settingsData.app_password || ''
      }
      applyMikusThemeOptions(settingsData.theme_options)
      changeAdminPassword.value = !settings.value.password_configured || !String(settings.value.username || '').trim()
      apiSecret.value = data.api_secret || ''
      // 只有已保存到服务端的自动发现开关才提供复制安装命令，避免复制出当前并未生效的命令
      savedAutoDiscovery.value = settings.value.auto_discovery
      if (activeTab.value === 'settings') void nextTick(loadCachedD1Usage)
    }
  } catch (e) {
    console.error('[ERROR] Load settings failed:', e)
  }
}

const handleThemeOptionsApplied = (themeOptions) => {
  settings.value.theme_options = formatThemeOptions(themeOptions)
  applyMikusThemeOptions(themeOptions)
}

watch(
  () => settings.value.username,
  () => {
    if (isAdminUsernameEmpty()) {
      changeAdminPassword.value = true
    }
  }
)

const saveSettingsCard = async (section) => {
  if (notificationSaving.value || saving.value) return
  let fields
  let changedPassword = false
  let themeOptions
  if (section === 'account') {
    const username = String(settings.value.username ?? '').trim()
    if (!username) return notifyWarning(trans.value.usernameRequired)
    const { password, confirm_password, password_configured } = settings.value
    changedPassword = changeAdminPassword.value && Boolean(password || confirm_password)
    if (!password_configured && !changedPassword) {
      changeAdminPassword.value = true
      return notifyWarning(trans.value.passwordRequired)
    }
    if (changedPassword && password !== confirm_password) return notifyWarning(trans.value.passwordMismatch)
    fields = { username, ...(changedPassword && password ? { password } : {}) }
  } else if (section === 'turnstile') {
    const current = settings.value
    if ((current.turnstile_enabled || current.turnstile_login_enabled) && !String(current.turnstile_site_key || '').trim()) {
      return notifyWarning(trans.value.turnstileSiteKeyRequired)
    }
    if ((current.turnstile_enabled || current.turnstile_login_enabled) && !String(current.turnstile_secret_key || '').trim()) {
      return notifyWarning(trans.value.turnstileSecretKeyRequired)
    }
    fields = {
      turnstile_enabled: current.turnstile_enabled ? 'true' : 'false',
      turnstile_login_enabled: current.turnstile_login_enabled ? 'true' : 'false',
      turnstile_site_key: current.turnstile_site_key,
      turnstile_secret_key: current.turnstile_secret_key
    }
  } else if (section === 'credentials') {
    const jwtSecret = settings.value.jwt_secret
    if (jwtSecret && jwtSecret.length < 32) return notifyWarning(trans.value.jwtSecretMinLength)
    if (jwtSecret && /\s/.test(jwtSecret)) return notifyWarning(trans.value.jwtSecretNoWhitespace)
    fields = {
      ua: String(settings.value.ua ?? '').trim(),
      app_password: String(settings.value.app_password ?? '').trim(),
      ...(jwtSecret ? { jwt_secret: jwtSecret } : {})
    }
  } else if (section === 'cloudflare') {
    fields = { cloudflare_account_id: settings.value.cloudflare_account_id, cloudflare_token: settings.value.cloudflare_token }
  } else if (section === 'appearance') {
    if (settingsPanelRef.value) {
      const staticValid = settingsPanelRef.value.validateCspField('csp_static')
      const apiValid = settingsPanelRef.value.validateCspField('csp_api')
      if (!staticValid || !apiValid) return
    }
    const current = settings.value
    fields = {
      site_title: current.site_title,
      custom_bg: current.custom_bg,
      custom_bg_mobile: current.custom_bg_mobile,
      favicon: current.favicon,
      display_mode: normalizeDisplayMode(current.display_mode),
      preferred_theme: normalizePreferredThemeSetting(current.preferred_theme),
      default_language: normalizeDefaultLanguageSetting(current.default_language),
      csp_static: current.csp_static || '',
      csp_api: current.csp_api || ''
    }
  } else if (section === 'appearance-extra') {
    const current = settings.value
    const options = parseThemeOptions(current.theme_options)
    if (!options.valid) return notifyWarning(trans.value.invalidThemeOptionsFormat)
    themeOptions = options.value
    fields = {
      custom_head: current.custom_head,
      custom_script: current.custom_script,
      appearance_options: { theme_options: themeOptions }
    }
  } else if (section === 'public-notices') {
    const retentionInput = document.getElementById('notice-retention-hours')
    if (retentionInput && !retentionInput.reportValidity()) return
    fields = {
      public_notice_enabled: String(settings.value.public_notice_enabled),
      public_notice_guest_enabled: String(settings.value.public_notice_guest_enabled),
      public_notice_guest_shared: String(settings.value.public_notice_guest_shared),
      public_notice_guest_details: String(settings.value.public_notice_guest_details),
      public_notice_auto_cleanup: String(settings.value.public_notice_auto_cleanup),
      public_notice_retention_hours: settings.value.public_notice_retention_hours,
      cloudflare_usage_front_enabled: String(settings.value.cloudflare_usage_front_enabled),
      cloudflare_usage_guest_enabled: String(settings.value.cloudflare_usage_guest_enabled),
      cloudflare_usage_display_timezone: settings.value.cloudflare_usage_display_timezone,
    }
  } else if (section === 'display') {
    const current = settings.value
    fields = {
      auto_discovery: current.auto_discovery ? 'true' : 'false',
      is_public: current.is_public ? 'true' : 'false',
      show_price: current.show_price ? 'true' : 'false',
      show_expire: current.show_expire ? 'true' : 'false',
      show_tf: current.show_tf ? 'true' : 'false',
      show_three_net_details: current.show_three_net_details ? 'true' : 'false',
      long_history_points: normalizeLongHistoryPointsSetting(current.long_history_points)
    }
  } else if (section === 'wss') {
    const current = settings.value
    const timeout = Number(current.frontend_ws_timeout_minutes)
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > FRONTEND_WS_TIMEOUT_MINUTES_MAX) {
      return notifyWarning(trans.value.invalidFrontendWsTimeoutMinutes)
    }
    fields = {
      wss_report_enabled: current.wss_report_enabled ? 'true' : 'false',
      wss_report_hours: normalizeWssReportHoursSetting(current.wss_report_hours),
      frontend_ws_timeout_minutes: String(timeout)
    }
  } else return

  const draft = settings.value
  const index = selectedApiIndex.value
  saving.value = true
  try {
    const result = await adminApiForSite({ action: 'save_settings', settings: fields })
    if (settings.value !== draft || index !== selectedApiIndex.value) return
    if (result.error) return notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
    if (section === 'account') {
      if (changedPassword) settings.value.password_configured = true
      if (settings.value.password === (fields.password || '') && settings.value.confirm_password === (fields.password || '')) {
        clearAdminPasswordInputs()
        changeAdminPassword.value = false
      }
    }
    if (section === 'credentials' && settings.value.jwt_secret === fields.jwt_secret) settings.value.jwt_secret = ''
    if (section === 'appearance-extra') applyMikusThemeOptions(themeOptions)
    notifySuccess(trans.value.saveSuccess)
    if (section === 'cloudflare') void loadCachedD1Usage()
  } catch (error) {
    if (settings.value === draft && index === selectedApiIndex.value) notifyError(error.message)
  } finally {
    saving.value = false
  }
}

const loadServers = async (options = {}) => {
  try {
    const result = await adminApiForSite(options.refresh ? { action: 'list', refresh: true } : { action: 'list' })
    if (!result.error) {
      const data = result.data
      servers.value = data.servers || []
      stats.value = data.stats || { total: servers.value.length, online: 0, offline: servers.value.length, avg_cpu: 0 }

      // ?edit=<serverId> 深链：列表加载完成后直接打开对应编辑弹窗，并移除参数避免重复弹出
      const editId = route.query.edit
      if (editId) {
        const server = servers.value.find(s => String(s.id) === String(editId))
        if (server) openEditModal(server)
        // 无论是否匹配到都清理参数，避免过期 ID 留在地址栏导致后续列表刷新反复尝试
        const query = { ...route.query }
        delete query.edit
        router.replace({ path: '/admin', query })
      }

      const serverGroups = [...new Set(servers.value.map(s => s.server_group || trans.value.default))]
      groups.value = serverGroups
    }
    return result
  } catch (e) {
    console.error('[ERROR] Load servers failed:', e)
    return { error: e.message }
  }
}

// 清除 Workers 端服务器列表缓存并就地重新拉取（list 带 refresh 时服务端先清缓存再读 D1）
const refreshServersCache = async () => {
  if (cacheRefreshing.value) return
  cacheRefreshing.value = true
  try {
    const result = await loadServers({ refresh: true })
    if (result?.error) {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
      return
    }
    notifySuccess(trans.value.cacheCleared)
  } finally {
    cacheRefreshing.value = false
  }
}

const refreshServers = async () => {
  await Promise.all([
    loadServers(),
    loadLatestAgentVersion(),
    monitoringPanelRef.value?.loadTasks()
  ])
}

const addServer = async () => {
  const name = newServerName.value.trim()
  if (!name) {
    notifyWarning(trans.value.enterServerName)
    return
  }

  try {
    const result = await adminApiForSite({ action: 'add', name, server_group: newServerGroup.value })
    if (!result.error) {
      notifySuccess(getMessage(result.data?.message) || trans.value.serverAdded)
      newServerName.value = ''
      newServerGroup.value = ''
      loadServers()
    } else {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
    }
  } catch (e) {
    notifyError(e.message)
  }
}

const resolveServerPingNode = (server, field) => {
  const value = server?.[field]
  const explicitEmpty = value === 0 || value === '0'
  return {
    value: explicitEmpty ? '' : (value || settings.value[field] || ''),
    explicitEmpty
  }
}

const getUninstallCommand = () => buildUninstallCommand({
  host: selectedApiBase.value,
  targetOs: deleteTargetOs.value,
  version: deleteVersion.value,
  ghProxy: deleteGhProxy.value,
  installMode: deleteInstallMode.value,
  instance: deleteInstance.value,
  all: deleteAllInstances.value,
  trans: trans.value
})

const copyCmd = (serverId) => {
  const server = servers.value.find(s => s.id === serverId)
  copyServerId.value = serverId
  currentServerName.value = server?.name || ''
  targetOs.value = fableAgentInstallTargetForOS(server?.os)
  installMode.value = 'current-user'
  installGhProxy.value = ''
  installVersion.value = ''
  installInstance.value = ''
  pingSource.value = ''
  collectInterval.value = server?.collect_interval ?? 0
  reportInterval.value = server?.report_interval || 60
  wssReportInterval.value = server?.wss_report_interval || 2
  connectionMode.value = getEffectiveConnectionMode(server?.connection_mode)
  pingMode.value = getEffectivePingMode(server?.ping_mode)
  const customCtNode = resolveServerPingNode(server, 'custom_ct')
  const customCuNode = resolveServerPingNode(server, 'custom_cu')
  const customCmNode = resolveServerPingNode(server, 'custom_cm')
  const customBdNode = resolveServerPingNode(server, 'custom_bd')
  const node1Value = resolveServerPingNode(server, 'node_1')
  const node2Value = resolveServerPingNode(server, 'node_2')
  const node3Value = resolveServerPingNode(server, 'node_3')
  const node4Value = resolveServerPingNode(server, 'node_4')
  explicitEmptyNodes.value = {
    custom_ct: customCtNode.explicitEmpty, custom_cu: customCuNode.explicitEmpty,
    custom_cm: customCmNode.explicitEmpty, custom_bd: customBdNode.explicitEmpty,
    node_1: node1Value.explicitEmpty, node_2: node2Value.explicitEmpty,
    node_3: node3Value.explicitEmpty, node_4: node4Value.explicitEmpty
  }
  customCt.value = customCtNode.value
  customCu.value = customCuNode.value
  customCm.value = customCmNode.value
  customBd.value = customBdNode.value
  node1.value = node1Value.value
  node2.value = node2Value.value
  node3.value = node3Value.value
  node4.value = node4Value.value
  networkInterface.value = server?.interface || ''
  resetDay.value = server?.reset_day ?? 1
  rxCorrection.value = server?.rx_correction ?? ''
  txCorrection.value = server?.tx_correction ?? ''
  autoUpdate.value = server?.auto_update === '1' || server?.auto_update === 1 || server?.auto_update === true
  copiedCmd.value = false
  blockPanelUpgrade.value = false
  showCopyModal.value = true
}

// 站点 UA 不是默认值时，安装命令必须带上：否则首次上报就会被 /update 的防火墙规则拦截，
// 连自动发现都无法完成。
const installUserAgent = () => {
  const ua = String(settings.value.ua ?? '').trim()
  return ua && ua !== 'cfsm' ? ua : ''
}

const getCustomInstallCommand = () => buildCustomInstallCommand({
  host: selectedApiBase.value,
  targetOs: targetOs.value,
  installMode: installMode.value,
  ghProxy: installGhProxy.value,
  version: installVersion.value,
  instance: installInstance.value,
  pingSource: pingSource.value,
  autoUpdate: autoUpdate.value,
  blockPanelUpgrade: blockPanelUpgrade.value,
  serverId: copyServerId.value,
  secret: apiSecret.value,
  ua: installUserAgent(),
  trans: trans.value
})

const getAutoDiscoveryInstallCommand = () => buildAutoDiscoveryInstallCommand({
  host: selectedApiBase.value,
  targetOs: autoDiscoveryTargetOs.value,
  installMode: autoDiscoveryInstallMode.value,
  ghProxy: autoDiscoveryGhProxy.value,
  name: autoDiscoveryName.value,
  instance: autoDiscoveryInstance.value,
  version: autoDiscoveryVersion.value,
  autoUpdate: autoDiscoveryAutoUpdate.value,
  blockPanelUpgrade: autoDiscoveryBlockPanelUpgrade.value,
  secret: apiSecret.value,
  ua: installUserAgent(),
  trans: trans.value
})

const openAutoDiscoveryModal = () => {
  if (!savedAutoDiscovery.value) {
    notifyAdmin({ type: 'info', message: trans.value.autoAddDisabledTip })
    return
  }

  autoDiscoveryCopied.value = false
  autoDiscoveryBlockPanelUpgrade.value = false
  showAutoDiscoveryModal.value = true
}

const closeAutoDiscoveryModal = () => {
  showAutoDiscoveryModal.value = false
}

const copyAutoDiscoveryCmd = async () => {
  const copied = await copyTextToClipboard(getAutoDiscoveryInstallCommand())
  if (!copied) {
    notifyWarning(trans.value.httpsRequired)
    return
  }

  autoDiscoveryCopied.value = true
  setTimeout(() => {
    autoDiscoveryCopied.value = false
  }, 1500)
}

const copyCustomCmd = async () => {
  const cmd = getCustomInstallCommand()
  const copied = await copyTextToClipboard(cmd)
  if (!copied) {
    notifyWarning(trans.value.httpsRequired)
    return
  }

  copiedCmd.value = true
  setTimeout(() => {
    copiedCmd.value = false
  }, 1500)
}

const closeCopyModal = () => {
  showCopyModal.value = false
}

const openEditModalFromCopy = () => {
  const server = servers.value.find(s => s.id === copyServerId.value)
  if (server) {
    showCopyModal.value = false
    openEditModal(server)
  }
}

const copyUninstallCmd = async () => {
  const cmd = getUninstallCommand()
  const copied = await copyTextToClipboard(cmd)
  if (!copied) {
    notifyWarning(trans.value.httpsRequired)
    return
  }

  uninstallCopied.value = true
  setTimeout(() => {
    uninstallCopied.value = false
  }, 1500)
}

// 逐台月流量告警阈值：空/未设置 → null（跟随全局）；否则夹取 0..100 整数（0 = 该服务器显式关闭）
const normalizeTrafficAlertPercentField = (value) => {
  if (value === '' || value === null || value === undefined) return null
  const n = parseInt(value, 10)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, n))
}

function currentExpiryZone() {
  return normalizeNotificationTimezoneSetting(settings.value.expire_notification_timezone || settings.value.notification_timezone)
}

function renewalFormFields(server) {
  const stored = parseRenewalSchedule(server.renewal_schedule)
  const r = stored?.resume || stored
  return {
    renewal_mode:r?.mode || 'legacy', renewal_interval:r?.interval ?? 1, renewal_day:r?.day ?? '',
    renewal_zone:r?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    original_expiry: { expire_date:server.expire_date ?? null, expire_at_ms:server.expire_at_ms ?? null, expire_timezone:server.expire_timezone ?? null },
    renewal_original:server.renewal_schedule || null,
    auto_renewal: stored ? stored.mode !== 'manual' : server.auto_renewal === '1' || server.auto_renewal === 1 || server.auto_renewal === true
  }
}

function trafficRecurrenceFormFields(server) {
  const r = normalizeTrafficRecurrence(server.traffic_reset_recurrence)
  const wall = r && r.mode !== 'expiry' ? expiryWallTime(r.first * 1000,r.zone) : ''
  const legacyDay = Number(server.reset_day ?? 1)
  const legacyClock = server.traffic_reset_time || '00:00:00'
  const legacyZone = server.traffic_reset_timezone || ''
  return {
    traffic_recurrence_mode:r?.mode || (legacyDay ? 'months' : 'never'), traffic_recurrence_interval:r?.every || 1,
    traffic_recurrence_date:wall.slice(0,10), traffic_recurrence_clock:wall ? wall.slice(11) : legacyClock,
    traffic_follow_zone:server.traffic_expiry_zone || currentExpiryZone(),
    traffic_recurrence_zone:trafficBillingZone(r?.zone, legacyZone),
    traffic_recurrence_choice:wall ? expiryWallDisambiguation(r.first * 1000,r.zone) : '',
    traffic_recurrence_legacy:r ? null : { day:legacyDay, clock:legacyClock, zone:legacyZone }
  }
}

const createEditFormFromServer = (server) => ({
    ...trafficRecurrenceFormFields(server),
    ...renewalFormFields(server),
    id: server.id,
    manual_renewal: server.manual_renewal || null,
    name: server.name || '',
    server_group: server.server_group || '',
    region: server.region_override ?? (server.region || ''),
    tags: server.tags || '',
    note: server.note || '',
    price: normalizePrice(server.price),
    billing_cycle: normalizeBillingCycle(detectBillingCycle(server.price) || server.billing_cycle),
    currency: normalizeCurrency(server.currency || detectCurrencySymbol(server.price) || '¥'),
    expire_date: server.expire_date || '',
    expire_mode: expiryWallTime(server.expire_at_ms, server.expire_timezone) ? 'precise' : 'date',
    expire_time: expiryWallTime(server.expire_at_ms, server.expire_timezone).slice(11) || '00:00:00',
    expire_timezone: server.expire_timezone || parseRenewalSchedule(server.renewal_schedule)?.zone || currentExpiryZone(),
    expire_disambiguation: expiryWallDisambiguation(server.expire_at_ms, server.expire_timezone),
    traffic_limit: server.traffic_limit || '',
    traffic_calc_type: server.traffic_calc_type || 'total',
    traffic_alert_percent: server.traffic_alert_percent ?? '',
    interface: server.interface || '',
    reset_day: server.reset_day ?? 1,
    traffic_reset_precise: !!(server.traffic_reset_time && server.traffic_reset_timezone),
    traffic_reset_time: server.traffic_reset_time || '',
    traffic_reset_timezone: server.traffic_reset_timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    traffic_next_reset_at_ms: server.traffic_next_reset_at_ms ?? null,
    collect_interval: server.collect_interval ?? 0,
    report_interval: server.report_interval || 60,
    wss_report_interval: server.wss_report_interval || 2,
    connection_mode: getEffectiveConnectionMode(server.connection_mode),
    ping_mode: server.ping_mode === 'icmp' ? 'icmp' : 'tcp',
    custom_ct: server.custom_ct ?? '',
    custom_cu: server.custom_cu ?? '',
    custom_cm: server.custom_cm ?? '',
    custom_bd: server.custom_bd ?? '',
    node_1: server.node_1 ?? '', node_2: server.node_2 ?? '', node_3: server.node_3 ?? '', node_4: server.node_4 ?? '',
    rx_correction: server.rx_correction ?? '',
    tx_correction: server.tx_correction ?? '',
    auto_update: server.auto_update === '1' || server.auto_update === 1 || server.auto_update === true,
    is_hidden: server.is_hidden === '1',
    offline_history: String(server.offline_history || 0) === '1',
    offline_notify_disabled: server.offline_notify_disabled === '1'
})

const openEditModal = (server) => {
  editForm.value = createEditFormFromServer(server)
  currentServerName.value = server.name || ''
  showEditModal.value = true
}

const closeEditModal = () => {
  cancelAutoUpdateWarning()
  showEditModal.value = false
}

const handleAutoUpdateToggle = (nextValue) => {
  if (!nextValue) {
    editForm.value.auto_update = false
    cancelAutoUpdateWarning()
    return
  }
  autoUpdatePendingEnable.value = true
  showAutoUpdateWarning.value = true
}

const confirmAutoUpdateWarning = () => {
  if (autoUpdatePendingEnable.value) {
    editForm.value.auto_update = true
  }
  autoUpdatePendingEnable.value = false
  showAutoUpdateWarning.value = false
}

const cancelAutoUpdateWarning = () => {
  autoUpdatePendingEnable.value = false
  showAutoUpdateWarning.value = false
}

const buildExpiryPayload = (form) => {
  if (form.expire_date && form.expire_mode === 'precise') {
    const expire_at_local = `${form.expire_date}T${form.expire_time}`
    if (!parseExpiryWallTime(expire_at_local, form.expire_timezone, form.expire_disambiguation)) return null
    return {expire_mode:'precise', expire_date:form.expire_date, expire_at_local, expire_timezone:form.expire_timezone, expire_disambiguation:form.expire_disambiguation}
  }
  return {expire_mode:'date', expire_date:form.expire_date}
}

const buildTrafficResetPayload = (form) => {
  const mode = form.traffic_recurrence_mode || (Number(form.reset_day) ? 'months' : 'never')
  if (mode === 'expiry') return {reset_day:0,traffic_reset_recurrence:'expiry',traffic_reset_time:null,traffic_reset_timezone:null}
  if (mode === 'never') return {reset_day:0,traffic_reset_recurrence:null,traffic_reset_time:null,traffic_reset_timezone:null}
  const legacy = form.traffic_recurrence_legacy
  const clock = String(form.traffic_recurrence_clock || '')
  if (isUnchangedLegacyTrafficReset(form, mode)) {
    return {reset_day:legacy.day}
  }
  const at = parseExpiryWallTime(`${form.traffic_recurrence_date}T${clock}`,form.traffic_recurrence_zone,form.traffic_recurrence_choice)
  if (!at) return null
  const rule = normalizeTrafficRecurrence(`r1|${mode}|${at.expire_at_ms/1000}|${at.expire_timezone}|${mode === 'once' ? 0 : form.traffic_recurrence_interval}`)
  return rule ? {reset_day:0,traffic_reset_recurrence:rule.key,traffic_reset_time:null,traffic_reset_timezone:null} : null
}

const buildEditPayloadFromForm = (form, {updateAutoRenewal = false} = {}) => {
  const pingNodeValidation = getPingNodeValidation(form)
  if (!pingNodeValidation.valid) {
    return { error: buildPingNodeError(pingNodeValidation.field) }
  }

  const trafficResetPayload = buildTrafficResetPayload(form)
  if (!trafficResetPayload) return {error:trans.value.invalidTrafficResetSchedule}
  const normalizedBillingCycle = normalizeBillingCycle(form.billing_cycle)
  const normalizedAutoRenewal = form.auto_renewal ? '1' : '0'
  const normalizedPrice = normalizePrice(form.price)
  const normalizedCurrency = normalizeCurrency(form.currency || detectCurrencySymbol(form.price) || '¥')
  const expiryPayload = buildExpiryPayload(form)
  if (!expiryPayload) return { error: trans.value.invalidPreciseExpiry }
  const existingRenewal = parseRenewalSchedule(form.renewal_original)
  const renewalRule = existingRenewal?.resume || existingRenewal
  const bulkRenewal = updateAutoRenewal && renewalRule && renewalRule.mode !== 'manual'
    ? { ...renewalRule, enabled:form.auto_renewal === true } : null

  return {
    payload: {
      action: 'edit',
      id: form.id,
      name: form.name,
      server_group: form.server_group,
      region: form.region,
      tags: form.tags,
      note: form.note,
      price: normalizedPrice,
      billing_cycle: normalizedBillingCycle,
      auto_renewal: form.renewal_mode === 'manual' ? '0' : normalizedAutoRenewal,
      currency: normalizedCurrency,
      ...expiryPayload,
      expected_expiry: { ...form.original_expiry, renewal_schedule:form.renewal_original },
      ...(bulkRenewal ? {renewal_schedule:bulkRenewal} : {}),
      traffic_limit: form.traffic_limit,
      traffic_calc_type: form.traffic_calc_type,
      traffic_alert_percent: normalizeTrafficAlertPercentField(form.traffic_alert_percent),
      interface: form.interface,
      reset_day: form.reset_day,
      ...trafficResetPayload,
      collect_interval: form.collect_interval,
      report_interval: form.report_interval,
      wss_report_interval: form.wss_report_interval,
      connection_mode: getEffectiveConnectionMode(form.connection_mode),
      ping_mode: form.ping_mode === 'icmp' ? 'icmp' : 'tcp',
      custom_ct: pingNodeValidation.values.custom_ct,
      custom_cu: pingNodeValidation.values.custom_cu,
      custom_cm: pingNodeValidation.values.custom_cm,
      custom_bd: pingNodeValidation.values.custom_bd,
      node_1: pingNodeValidation.values.node_1, node_2: pingNodeValidation.values.node_2, node_3: pingNodeValidation.values.node_3, node_4: pingNodeValidation.values.node_4,
      rx_correction: form.rx_correction,
      tx_correction: form.tx_correction,
      auto_update: form.auto_update ? '1' : '0',
      is_hidden: form.is_hidden ? '1' : '0',
      offline_notify_disabled: form.offline_notify_disabled ? '1' : '0'
    },
    normalized: {
      price: normalizedPrice,
      currency: normalizedCurrency,
      billing_cycle: normalizedBillingCycle,
      expire_date: expiryPayload.expire_date
    }
  }
}

const manualRenewalSaving = ref(false)
async function runManualRenewal(action, extra) {
  if (manualRenewalSaving.value) return
  const form=editForm.value
  const id=form.id, site=selectedApiIndex.value
  manualRenewalSaving.value=true
  try {
    const result=await adminApiForSite({action,id,...extra})
    if (result.error) {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
      return
    }
    if (selectedApiIndex.value!==site) return
    const saved=result.data?.server
    if (saved && showEditModal.value && editForm.value.id===id) {
      const wall=expiryWallTime(saved.expire_at_ms,saved.expire_timezone)
      // Only replace the expiry/renewal portion. Do not consume unrelated drafts.
      Object.assign(editForm.value,renewalFormFields(saved),{
        expire_date:saved.expire_date || '', expire_time:wall.slice(11) || '00:00:00',
        expire_mode:wall ? 'precise' : 'date', expire_timezone:saved.expire_timezone || currentExpiryZone(),
        expire_disambiguation:expiryWallDisambiguation(saved.expire_at_ms,saved.expire_timezone),
        manual_renewal:saved.manual_renewal || null
      })
    }
    notifySuccess(getMessage(result.data?.message) || trans.value.manualRenewalSaved)
    loadServers({refresh:true})
  } catch (error) {
    notifyError(error.message)
  } finally {
    manualRenewalSaving.value=false
  }
}
const recordManualRenewal = (payload) => runManualRenewal('record_manual_renewal',{
  ...payload,expected_expiry:{...editForm.value.original_expiry,renewal_schedule:editForm.value.renewal_original}
})
const undoManualRenewal = (renewalId) => runManualRenewal('undo_manual_renewal',{renewal_id:renewalId})

const saveEdit = async () => {
  if (manualRenewalSaving.value) return
  const pingNodeValidation = getPingNodeValidation(editForm.value)
  if (!pingNodeValidation.valid) {
    notifyWarning(buildPingNodeError(pingNodeValidation.field))
    return
  }

  const trafficResetPayload = buildTrafficResetPayload(editForm.value)
  if (!trafficResetPayload) return notifyWarning(trans.value.invalidTrafficResetSchedule)

  const normalizedBillingCycle = normalizeBillingCycle(editForm.value.billing_cycle)
  const normalizedAutoRenewal = editForm.value.auto_renewal ? '1' : '0'
  const normalizedPrice = normalizePrice(editForm.value.price)
  const normalizedCurrency = normalizeCurrency(editForm.value.currency || detectCurrencySymbol(editForm.value.price) || '¥')
  const expiryPayload = buildExpiryPayload(editForm.value)
  if (!expiryPayload) {
    notifyWarning(trans.value.invalidPreciseExpiry)
    return
  }

  const form = editForm.value
  const mode = form.renewal_mode || 'legacy'
  const renewal = mode === 'legacy' || mode === 'manual' ? {mode} : {
    mode, enabled:form.auto_renewal === true, interval:form.renewal_interval, day:form.renewal_day === '' ? null : form.renewal_day,
    zone: form.expire_mode === 'precise' ? form.expire_timezone : form.renewal_zone
  }
  if (['days','months'].includes(mode) &&
     (!form.expire_date || !Number.isInteger(renewal.interval) || renewal.interval < 1 ||
      renewal.interval > (mode === 'days' ? 36500 : 1200) ||
      (mode === 'months' && renewal.day !== null && (!Number.isInteger(renewal.day) || renewal.day < 1 || renewal.day > 31)))) {
    notifyWarning(trans.value.invalidRenewalSchedule)
    return
  }

  editForm.value.price = normalizedPrice
  editForm.value.currency = normalizedCurrency
  editForm.value.billing_cycle = normalizedBillingCycle

  const data = {
    action: 'edit',
    id: editForm.value.id,
    name: editForm.value.name,
    server_group: editForm.value.server_group,
    region: editForm.value.region,
    tags: editForm.value.tags,
    note: editForm.value.note,
    price: normalizedPrice,
    billing_cycle: normalizedBillingCycle,
    auto_renewal: normalizedAutoRenewal,
    currency: normalizedCurrency,
    ...expiryPayload,
    renewal_schedule: renewal,
    expected_expiry: { ...form.original_expiry, renewal_schedule:form.renewal_original },
    traffic_limit: editForm.value.traffic_limit,
    traffic_calc_type: editForm.value.traffic_calc_type,
    traffic_alert_percent: normalizeTrafficAlertPercentField(editForm.value.traffic_alert_percent),
    interface: editForm.value.interface,
    reset_day: editForm.value.reset_day,
    ...trafficResetPayload,
    collect_interval: editForm.value.collect_interval,
    report_interval: editForm.value.report_interval,
    wss_report_interval: editForm.value.wss_report_interval,
    connection_mode: getEffectiveConnectionMode(editForm.value.connection_mode),
    ping_mode: editForm.value.ping_mode === 'icmp' ? 'icmp' : 'tcp',
    custom_ct: pingNodeValidation.values.custom_ct,
    custom_cu: pingNodeValidation.values.custom_cu,
    custom_cm: pingNodeValidation.values.custom_cm,
    custom_bd: pingNodeValidation.values.custom_bd,
    node_1: pingNodeValidation.values.node_1, node_2: pingNodeValidation.values.node_2, node_3: pingNodeValidation.values.node_3, node_4: pingNodeValidation.values.node_4,
    rx_correction: editForm.value.rx_correction,
    tx_correction: editForm.value.tx_correction,
    auto_update: editForm.value.auto_update ? '1' : '0',
    is_hidden: editForm.value.is_hidden ? '1' : '0',
    offline_history: editForm.value.offline_history ? 1 : 0,
    offline_notify_disabled: editForm.value.offline_notify_disabled ? '1' : '0'
  }

  try {
    const result = await adminApiForSite(data)
    if (!result.error) {
      notifySuccess(getMessage(result.data?.message) || trans.value.serverEdited)
      cancelAutoUpdateWarning()
      showEditModal.value = false
      loadServers()
    } else {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
    }
  } catch (e) {
    notifyError(e.message)
  }
}

watch(selectedApiIndex, () => {
  showDeleteModal.value = false
  deleteServerId.value = ''
}, { flush: 'sync' })

const openDeleteModal = (id) => {
  deleteServerId.value = id
  const server = servers.value.find(s => s.id === id)
  currentServerName.value = server?.name || ''
  deleteTargetOs.value = isFableAgentReleaseVersion(server?.agent_version) ? fableAgentInstallTargetForOS(server?.os) : 'linux'
  deleteVersion.value = 'go'
  deleteInstallMode.value = 'current-user'
  deleteGhProxy.value = ''
  deleteInstance.value = ''
  deleteAllInstances.value = false
  uninstallCopied.value = false
  showDeleteModal.value = true
}

const managedAgentRemoved = (message) => {
  notifySuccess(message)
  void loadServers({ refresh: true })
}

const closeDeleteModal = () => {
  showDeleteModal.value = false
}

const confirmDelete = async () => {
  try {
    const result = await adminApiForSite({ action: 'delete', id: deleteServerId.value })
    if (!result.error) {
      notifySuccess(getMessage(result.data?.message) || trans.value.serverDeleted)
      showDeleteModal.value = false
      loadServers()
    } else {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
    }
  } catch (e) {
    notifyError(e.message)
  }
}

const batchDelete = async () => {
  if (selectedServers.value.length === 0) {
    notifyWarning(trans.value.selectServers)
    return
  }
  if (!confirm(trans.value.confirmDeleteServers + selectedServers.value.length + trans.value.irreversible)) return

  try {
    const result = await adminApiForSite({ action: 'batch_delete', ids: selectedServers.value })
    if (!result.error) {
      notifySuccess(getMessage(result.data?.message) || trans.value.serversDeleted)
      selectedServers.value = []
      loadServers()
    } else {
      notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
    }
  } catch (e) {
    notifyError(e.message)
  }
}

const getSelectedServerRows = () => {
  const selected = new Set(selectedServers.value.map(id => String(id)))
  return servers.value.filter(server => selected.has(String(server.id)))
}

const getCommonBatchValue = (forms, field, fallback) => {
  if (forms.length === 0) return fallback
  const first = forms[0][field]
  return forms.every(form => form[field] === first) ? first : fallback
}

const openBatchEditModal = () => {
  const selected = getSelectedServerRows()
  if (selected.length === 0) {
    notifyWarning(trans.value.selectServersToEdit || trans.value.selectServers)
    return
  }

  const defaults = createBatchEditDefaults()
  const forms = selected.map(createEditFormFromServer)
  batchEditForm.value = Object.fromEntries(
    Object.keys(defaults).map(field => [field, getCommonBatchValue(forms, field, defaults[field])])
  )
  Object.assign(batchEditForm.value, {
    expire_time: getCommonBatchValue(forms, 'expire_time', '00:00:00'),
    expire_timezone: getCommonBatchValue(forms, 'expire_timezone', currentExpiryZone()),
    expire_disambiguation: getCommonBatchValue(forms, 'expire_disambiguation', ''),
    traffic_recurrence_mode: getCommonBatchValue(forms, 'traffic_recurrence_mode', ''),
    traffic_recurrence_interval: getCommonBatchValue(forms, 'traffic_recurrence_interval', 1),
    traffic_recurrence_date: getCommonBatchValue(forms, 'traffic_recurrence_date', ''),
    traffic_recurrence_clock: getCommonBatchValue(forms, 'traffic_recurrence_clock', '00:00:00'),
    traffic_recurrence_zone: getCommonBatchValue(forms, 'traffic_recurrence_zone', DEFAULT_TRAFFIC_BILLING_ZONE) || DEFAULT_TRAFFIC_BILLING_ZONE,
    traffic_recurrence_choice: getCommonBatchValue(forms, 'traffic_recurrence_choice', '')
  })
  batchEditEnabled.value = Object.fromEntries(Object.keys(defaults).map(field => [field, false]))
  showBatchEditModal.value = true
}

const closeBatchEditModal = () => {
  if (batchEditing.value) return
  showBatchEditModal.value = false
}

const saveBatchEdit = async () => {
  if (batchEditing.value) return

  const enabledFields = Object.keys(batchEditEnabled.value).filter(field => batchEditEnabled.value[field])
  if (enabledFields.length === 0) {
    notifyWarning(trans.value.noBatchEditFields || 'Please select fields to update')
    return
  }

  const selected = getSelectedServerRows()
  if (selected.length === 0) {
    notifyWarning(trans.value.selectServersToEdit || trans.value.selectServers)
    return
  }

  if (batchEditEnabled.value.reset_day && !batchEditForm.value.traffic_recurrence_mode) {
    notifyWarning(trans.value.invalidTrafficResetSchedule)
    return
  }

  if (batchEditEnabled.value.auto_update && batchEditForm.value.auto_update) {
    const ok = confirm(trans.value.autoUpdateRiskDesc || trans.value.autoUpdateRiskTitle || 'Enable auto-update?')
    if (!ok) return
  }

  batchEditing.value = true

  try {
    let updated = 0
    for (const server of selected) {
      const form = createEditFormFromServer(server)
      for (const field of enabledFields) {
        form[field] = batchEditForm.value[field]
      }
      if (enabledFields.includes('expire_date')) {
        form.expire_mode = form.expire_date ? 'precise' : 'date'
        form.expire_time = batchEditForm.value.expire_time
        form.expire_timezone = batchEditForm.value.expire_timezone
        form.expire_disambiguation = batchEditForm.value.expire_disambiguation
      }
      if (enabledFields.includes('reset_day')) {
        for (const key of ['mode','interval','date','clock','zone','choice']) {
          form['traffic_recurrence_' + key] = batchEditForm.value['traffic_recurrence_' + key]
        }
        form.traffic_recurrence_legacy = null
      }
      const built = buildEditPayloadFromForm(form, {updateAutoRenewal:enabledFields.includes('auto_renewal')})
      if (built.error) {
        notifyWarning(built.error)
        return
      }
      const result = await adminApiForSite(built.payload)
      if (result.error) {
        notifyError(getMessage(result.error) || result.error || trans.value.operationFailed)
        return
      }
      updated += 1
    }

    notifySuccess((trans.value.batchEditSuccess || 'Batch edit completed').replace('{count}', updated))
    selectedServers.value = []
    showBatchEditModal.value = false
    await loadServers()
  } catch (e) {
    notifyError(e.message)
  } finally {
    batchEditing.value = false
  }
}

const handleSelectAll = (e) => {
  const checked = e.target.checked
  selectedServers.value = checked ? servers.value.map(s => s.id) : []
}

const toggleSelectAll = () => {
  if (selectedServers.value.length === servers.value.length) {
    selectedServers.value = []
  } else {
    selectedServers.value = servers.value.map(s => s.id)
  }
}

const toggleServer = (id) => {
  const index = selectedServers.value.indexOf(id)
  if (index === -1) {
    selectedServers.value.push(id)
  } else {
    selectedServers.value.splice(index, 1)
  }
}

const serverOrderSaving = ref(false)

const saveServerOrder = async (from, slot) => {
  if (serverOrderSaving.value) return
  const site = selectedApiIndex.value
  const previous = servers.value
  const target = previous[slot]
  if (!target) return
  const reordered = moveMonitorTask(previous, from, target.id)
  if (reordered === previous) return
  serverOrderSaving.value = true
  servers.value = reordered
  try {
    const result = await adminApiForSite({ action: 'save_order', orders: reordered.map(server => String(server.id)) })
    if (result?.error || result?.data?.success !== true) throw new Error(result?.error || trans.value.operationFailed)
  } catch (error) {
    if (site !== selectedApiIndex.value) return
    if (servers.value === reordered || servers.value.every((server, i) => server.id === reordered[i]?.id)) {
      servers.value = previous
    }
    await loadServers({ refresh: true })
    if (site === selectedApiIndex.value) notifyError(error.message)
  } finally {
    serverOrderSaving.value = false
  }
}

const uploadImageSetting = (e, field) => {
  const file = e.target.files[0]
  if (!file) return
  if (file.size > 800 * 1024) {
    notifyWarning(trans.value.imageSizeWarning)
    return
  }
  const reader = new FileReader()
  reader.onload = function(event) {
    settings.value[field] = event.target.result
  }
  reader.readAsDataURL(file)
}

const uploadBg = (e) => uploadImageSetting(e, 'custom_bg')

const uploadBgMobile = (e) => uploadImageSetting(e, 'custom_bg_mobile')

const uploadFavicon = (e) => uploadImageSetting(e, 'favicon')

const runDbOperation = async () => {
  if (dbLoading.value) return
  dbLoading.value = true
  try {
    const execute = dbOperation.value === 'clearHistory' ? clearHistory : upgradeDatabase
    const result = await execute(selectedApiIndex.value)
    if (result?.success) {
      notifySuccess(getMessage(result.message) || trans.value.operationSuccess)
    } else {
      const message = result?.error || result?.message
      notifyError(getMessage(message) || message || trans.value.operationFailed)
    }
  } catch (error) {
    notifyError(getMessage(error.message) || error.message || trans.value.operationFailed)
  } finally {
    dbLoading.value = false
    showDbModal.value = false
  }
}

const openDbModal = (operation) => {
  dbOperation.value = operation
  showDbModal.value = true
}

const closeDbModal = () => {
  if (!dbLoading.value) {
    showDbModal.value = false
  }
}

const loadCachedD1Usage = async () => {
  const scope = d1UsageScope()
  if (d1UsageLoading.value || !scope[1] || !scope[2]) return
  const generation = ++d1UsageReadGeneration
  try {
    const result = await adminApiForSite({ action:'d1_usage_cached', cloudflare_account_id:scope[1], cloudflare_token:scope[2] })
    if (generation !== d1UsageReadGeneration || !sameD1UsageScope(scope,d1UsageScope()) || result.error || !result.data?.success) return
    d1UsageState.value = { scope, data:result.data.snapshot }
    if (d1UsageResult.value && result.data.snapshot) d1UsageResult.value = result.data.snapshot
  } catch { /* The last result remains visible if the cached read fails. */ }
}

const queryD1Usage = async () => {
  if (d1UsageLoading.value) return
  const scope = d1UsageScope()
  ++d1UsageReadGeneration
  d1UsageLoading.value = true
  try {
    const result = await adminApiForSite({ action:'d1_usage', cloudflare_account_id:scope[1], cloudflare_token:scope[2] })
    if (!sameD1UsageScope(scope,d1UsageScope())) return
    if (!result.error && result.data?.success) {
      d1UsageState.value = { scope, data:result.data }
      d1UsageResult.value = result.data
    } else {
      const message = result.error || result.data?.error || result.data?.message
      notifyError(getMessage(message) || message || trans.value.operationFailed)
    }
  } catch (e) {
    if (sameD1UsageScope(scope,d1UsageScope())) notifyError(getMessage(e.message) || e.message || trans.value.operationFailed)
  } finally {
    d1UsageLoading.value = false
  }
}

const saveNotificationCard = async (payload, onSaved) => {
  if (notificationSaving.value || saving.value) return
  if (payload.kind === 'channel' && !payload.channel) {
    notifyWarning(trans.value.invalidNotificationChannel)
    return
  }
  const timezone = payload.kind === 'channel' ? payload.channel.notification_timezone : payload.timezone
  if (timezone !== undefined && !isValidNotificationTimezone(timezone)) {
    notifyWarning(trans.value.invalidNotificationTimezone)
    return
  }
  if ((((payload.kind === 'category' && payload.category === 'expiry') || payload.kind === 'billing-rule') && normalizeExpireReminderSetting(payload.value) !== String(payload.value))
      || (payload.kind === 'billing-rule' && Object.values(payload.overrides || {}).some(days =>
        !Number.isInteger(days) || normalizeExpireReminderSetting(days) !== String(days)))) {
    notifyWarning(trans.value.invalidExpireReminder)
    return
  }
  const index = selectedApiIndex.value
  notificationSaving.value = true
  try {
    const result = await adminApiForSite({ ...payload, action: 'save_notification_card' })
    if (index !== selectedApiIndex.value) return
    if (!result.error && result.data?.success) {
      onSaved?.()
      notifySuccess(trans.value.saveSuccess)
    } else notifyError(getMessage(result.error) || trans.value.operationFailed)
  } catch (error) {
    notifyError(getMessage(error.message) || trans.value.operationFailed)
  } finally {
    notificationSaving.value = false
  }
}

const sendTestNotification = async (channel) => {
  if (testNotificationLoading.value) return
  if (!channel) {
    notifyWarning(trans.value.invalidNotificationChannel)
    return
  }
  if (channel.notification_timezone !== undefined && !isValidNotificationTimezone(channel.notification_timezone)) {
    notifyWarning(trans.value.invalidNotificationTimezone)
    return
  }
  testNotificationLoading.value = true
  try {
    const result = await adminApiForSite({
      action: 'send_test_notification',
      notification_channel: channel
    })
    if (!result.error) {
      notifySuccess(getMessage(result.data?.message) || trans.value.testNotificationSent)
    } else {
      notifyError(getMessage(result.error) || trans.value.testNotificationFailed)
    }
  } catch (e) {
    notifyError(trans.value.testNotificationFailed + ': ' + e.message)
  } finally {
    testNotificationLoading.value = false
  }
}

watch(() => route.query.apiIndex, async (value) => {
  const nextIndex = normalizeApiIndex(value)
  if (nextIndex === selectedApiIndex.value) return

  selectedApiIndex.value = nextIndex

  if (isLoggedIn.value) {
    await switchAdminSite()
  } else {
    await loadTurnstileConfig()
  }
})

const adminRoot = ref(null)
watch(adminRoot, (root, _, onCleanup) => {
  if (root) onCleanup(observeAdminDialogs(root))
}, { flush: 'post' })

onBeforeMount(() => {
  document.documentElement.classList.add('nz-admin-route')
})

onMounted(() => {
  initAdmin()
})

onUnmounted(() => {
  document.documentElement.classList.remove('nz-admin-route')
})
</script>
