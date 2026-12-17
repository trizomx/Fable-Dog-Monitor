<template>
  <div id="tab-settings" class="tab-content" :class="{ active: activeTab === 'settings' || isNotificationsView || isSecurityView, 'nz-notification-page': isNotificationsView, 'nz-security-page': isSecurityView, 'nz-advanced-page': activeTab === 'settings' && settingsSubTab === 'advanced' }">
    <div v-if="isNotificationsView" class="nz-notification-toolbar">
      <div class="nz-settings-subnav nz-settings-subnav-compact" role="group" :aria-label="trans.notifications">
        <button type="button" class="nz-settings-subnav-item" :aria-pressed="notificationSubTab === 'delivery'" :class="{ active: notificationSubTab === 'delivery' }" @click="notificationSubTab = 'delivery'">{{ trans.notifications }}</button>
        <button type="button" class="nz-settings-subnav-item" :aria-pressed="notificationSubTab === 'rules'" :class="{ active: notificationSubTab === 'rules' }" @click="notificationSubTab = 'rules'">{{ trans.notificationAlertRules }}</button>
        <button type="button" class="nz-settings-subnav-item" :aria-pressed="notificationSubTab === 'public-notices'" :class="{ active: notificationSubTab === 'public-notices' }" @click="notificationSubTab = 'public-notices'">{{ trans.publicNotices }}</button>
      </div>
    </div>
    <div v-else-if="isSecurityView" class="nz-settings-subnav nz-security-subnav" role="group" :aria-label="trans.securityNav">
      <button
        v-for="section in securitySections"
        :key="section.key"
        type="button"
        class="nz-settings-subnav-item"
        :aria-pressed="securitySubTab === section.key"
        :class="{ active: securitySubTab === section.key }"
        @click="securitySubTab = section.key"
      >{{ section.label }}</button>
    </div>
    <div v-else class="nz-settings-subnav nz-settings-subnav-compact" role="group" :aria-label="trans.settings">
      <button type="button" class="nz-settings-subnav-item" :aria-pressed="settingsSubTab === 'general'" :class="{ active: settingsSubTab === 'general' }" @click="settingsSubTab = 'general'">{{ trans.basicInfo }}</button>
      <button type="button" class="nz-settings-subnav-item" :aria-pressed="settingsSubTab === 'advanced'" :class="{ active: settingsSubTab === 'advanced' }" @click="settingsSubTab = 'advanced'">{{ trans.advancedSettings }}</button>
    </div>

    <div class="settings-grid">
      <div class="settings-section" data-settings-card="appearance-settings" v-if="canEditSiteSettings" v-show="settingsSubTab === 'general'">
        <div class="section-title"><span>▸</span> {{ trans.appearance }} 1</div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">{{ trans.siteTitle }}</label>
            <input type="text" v-model="settings.site_title" class="form-input" :placeholder="'Cloudflare Server Monitor'">
          </div>

          <div class="form-group flex-1">
            <label class="form-label">{{ trans.displayMode }}</label>
            <select v-model="settings.display_mode" class="form-select">
              <option value="bar">{{ trans.displayModeBar }}</option>
              <option value="ring">{{ trans.displayModeRing }}</option>
              <option value="table">{{ trans.displayModeTable }}</option>
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">{{ trans.defaultTheme }}</label>
            <select v-model="settings.preferred_theme" class="form-select">
              <option value="auto">{{ trans.themeAuto }}</option>
              <option value="dark">{{ trans.themeDark }}</option>
              <option value="light">{{ trans.themeLight }}</option>
            </select>
          </div>

          <div class="form-group flex-1">
            <label class="form-label">{{ trans.defaultLanguage }}</label>
            <select v-model="settings.default_language" class="form-select">
              <option value="auto">{{ trans.languageAuto }}</option>
              <option v-for="language in languages" :key="language.code" :value="language.code">{{ language.nativeLabel }}</option>
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group ">
            <label class="form-label">
              {{ trans.bgImage }}
              <HelpTooltip :text="trans.remoteImageTip" />
            </label>
            <div class="flex" style="gap:8px;">
              <div class="input-clear-wrap">
                <input type="text" v-model="settings.custom_bg" class="form-input" placeholder="https://...">
                <button
                  v-if="settings.custom_bg"
                  type="button"
                  class="input-clear-btn"
                  @click="settings.custom_bg = ''"
                >×</button>
              </div>
              <div class="upload-btn-wrapper">
                <button class="btn btn-margin-0">{{ trans.upload }}</button>
                <input type="file" accept="image/*" @change="$emit('upload-bg', $event)">
              </div>
            </div>
            <img v-if="settings.custom_bg" :src="settings.custom_bg" class="bg-preview">
          </div>

          <div class="form-group">
            <label class="form-label">
              {{ trans.mobileBgImage }}
              <HelpTooltip :text="trans.remoteImageTip" />
            </label>
            <div class="flex" style="gap:8px;">
              <div class="input-clear-wrap">
                <input type="text" v-model="settings.custom_bg_mobile" class="form-input" placeholder="https://...">
                <button
                  v-if="settings.custom_bg_mobile"
                  type="button"
                  class="input-clear-btn"
                  @click="settings.custom_bg_mobile = ''"
                >×</button>
              </div>
              <div class="upload-btn-wrapper">
                <button class="btn btn-margin-0">{{ trans.upload }}</button>
                <input type="file" accept="image/*" @change="$emit('upload-bg-mobile', $event)">
              </div>
            </div>
            <img v-if="settings.custom_bg_mobile" :src="settings.custom_bg_mobile" class="bg-preview">
          </div>

          <div class="form-group">
            <label class="form-label">
              {{ trans.favicon }}
              <HelpTooltip :text="trans.remoteImageTip" />
            </label>
            <div class="flex" style="gap:8px;">
              <div class="input-clear-wrap">
                <input type="text" v-model="settings.favicon" class="form-input" placeholder="https://...">
                <button
                  v-if="settings.favicon"
                  type="button"
                  class="input-clear-btn"
                  @click="settings.favicon = ''"
                >×</button>
              </div>
              <div class="upload-btn-wrapper">
                <button class="btn btn-margin-0">{{ trans.upload }}</button>
                <input type="file" accept="image/*,.ico" @change="$emit('upload-favicon', $event)">
              </div>
            </div>
            <img v-if="settings.favicon" :src="settings.favicon" class="bg-preview">
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.cspStatic }}
              <HelpTooltip :text="trans.cspStaticTip" />
            </label>
            <input type="text" v-model="settings.csp_static" class="form-input" placeholder="https://unpkg.com,https://cdn.jsdelivr.net" @blur="validateCspField('csp_static')">
            <p v-if="cspErrors.csp_static" class="text-danger text-sm">{{ cspErrors.csp_static }}</p>
          </div>

          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.cspApi }}
              <HelpTooltip :text="trans.cspApiTip" />
            </label>
            <input type="text" v-model="settings.csp_api" class="form-input" placeholder="https://api.example.com" @blur="validateCspField('csp_api')">
            <p v-if="cspErrors.csp_api" class="text-danger text-sm">{{ cspErrors.csp_api }}</p>
          </div>
        </div>
        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'appearance')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <div class="settings-section" data-settings-card="appearance-extra-settings" v-if="canEditSiteSettings" v-show="settingsSubTab === 'general'">
        <div class="section-title"><span>▸</span> {{ trans.appearance }} 2</div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.customHead }}
              <HelpTooltip :text="trans.cspWarning" />
            </label>
            <textarea v-model="settings.custom_head" class="form-textarea" rows="3" placeholder="<link rel='stylesheet' href='...'">
            </textarea>
          </div>

          <div class="form-group flex-1">
            <label class="form-label">{{ trans.customScript }}</label>
            <textarea v-model="settings.custom_script" class="form-textarea" rows="3" placeholder="console.log('Hello');">
            </textarea>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.themeOptions }}
              <HelpTooltip :text="trans.themeOptionsTip" />
            </label>
            <textarea v-model="settings.theme_options" class="form-textarea" rows="5" placeholder='{"mikus":1}'></textarea>
          </div>
        </div>

        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'appearance-extra')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <div class="settings-section" data-settings-card="display-settings" v-show="settingsSubTab === 'general'">
        <h2 class="section-title">{{ trans.displayOptions }}</h2>
        <div class="nz-basic-switch-list">
          <div v-for="option in displaySwitches" :key="option.key" class="nz-basic-switch-row">
            <div class="nz-basic-switch-label">
              <span>{{ trans[option.label] }}</span>
              <HelpTooltip v-if="option.tip" :text="trans[option.tip]" />
            </div>
            <button
              :id="`cfg_${option.key}`"
              type="button"
              class="nz-basic-switch"
              role="switch"
              :aria-label="trans[option.label]"
              :aria-checked="Boolean(settings[option.key])"
              @click="settings[option.key] = !settings[option.key]"
            ><span aria-hidden="true"></span></button>
          </div>
        </div>

        <div class="form-row nz-basic-history">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.longHistoryPoints }}
              <HelpTooltip :text="trans.longHistoryPointsTip" />
            </label>
            <select v-model="settings.long_history_points" class="form-select">
              <option v-for="option in longHistoryPointOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </div>
        </div>
        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'display')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <div class="settings-section" data-settings-card="wss-settings" v-show="settingsSubTab === 'general'">
        <h2 class="section-title">{{ trans.wssSettings }}</h2>
        <div class="nz-basic-switch-row nz-wss-toggle">
          <div class="nz-basic-switch-label">
            <span>{{ trans.wssReportEnabled }}</span>
            <HelpTooltip :text="trans.wssReportTip" />
          </div>
          <button
            id="cfg_wss_report_enabled"
            type="button"
            class="nz-basic-switch"
            role="switch"
            :aria-label="trans.wssReportEnabled"
            :aria-checked="settings.wss_report_enabled"
            @click="settings.wss_report_enabled = !settings.wss_report_enabled"
          ><span aria-hidden="true"></span></button>
        </div>

        <div v-if="settings.wss_report_enabled" class="wss-schedule">
          <div class="wss-schedule-header">
            <div>
              <div class="form-label wss-schedule-title">
                {{ trans.wssReportHours }}
                <HelpTooltip :text="trans.wssReportHoursTip" />
              </div>
              <div class="wss-schedule-meta">
                {{ localTimezoneLabel }} · {{ wssReportHours.length }}/24 {{ trans.hoursSelected }} · {{ trans.agentWssMinVersion }}
              </div>
            </div>
            <div class="wss-schedule-actions">
              <button type="button" class="btn btn-sm" @click="selectAllWssReportHours">{{ trans.selectAll }}</button>
              <button type="button" class="btn btn-sm" @click="clearWssReportHours">{{ trans.clear }}</button>
            </div>
          </div>
          <div class="wss-hour-grid" role="group" :aria-label="trans.wssReportHours">
            <label v-for="hour in 24" :key="hour - 1" class="wss-hour-option" :title="formatWssHourRange(hour - 1)">
              <input
                type="checkbox"
                :checked="isLocalWssReportHourSelected(hour - 1)"
                @change="toggleLocalWssReportHour(hour - 1, $event.target.checked)"
              >
              <span>{{ String(hour - 1).padStart(2, '0') }}</span>
            </label>
          </div>
        </div>

        <div class="form-row nz-wss-timeout">
          <div class="form-group flex-1">
            <label class="form-label" for="cfg_frontend_ws_timeout_minutes">
              {{ trans.frontendWsTimeoutMinutes }}
              <HelpTooltip :text="trans.frontendWsTimeoutMinutesTip" />
            </label>
            <input
              id="cfg_frontend_ws_timeout_minutes"
              v-model.number="settings.frontend_ws_timeout_minutes"
              type="number"
              min="0"
              :max="FRONTEND_WS_TIMEOUT_MINUTES_MAX"
              step="1"
              class="form-input"
            >
          </div>
        </div>
        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'wss')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <section v-if="isNotificationsView && settingsSubTab === 'public-notices'" class="settings-section" aria-labelledby="public-notices-title">
        <h2 id="public-notices-title" class="section-title">{{ trans.publicNotices }}</h2>
        <div class="nz-basic-switch-list">
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.publicNoticeBell }}</span><HelpTooltip :text="trans.publicNoticeHint" /></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticeBell" :aria-checked="Boolean(settings.public_notice_enabled)" @click="settings.public_notice_enabled = !settings.public_notice_enabled"><span aria-hidden="true"></span></button>
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.publicNoticeGuestEnabled }}</span></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticeGuestEnabled" :aria-checked="settings.public_notice_guest_enabled" :disabled="!settings.public_notice_enabled" @click="settings.public_notice_guest_enabled = !settings.public_notice_guest_enabled"><span aria-hidden="true"></span></button>
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.publicNoticeGuestShared }}</span><HelpTooltip :text="trans.publicNoticeGuestHint" /></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticeGuestShared" :aria-checked="settings.public_notice_guest_shared" :disabled="!settings.public_notice_enabled || !settings.public_notice_guest_enabled" @click="settings.public_notice_guest_shared = !settings.public_notice_guest_shared"><span aria-hidden="true"></span></button>
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.publicNoticeGuestDetails }}</span><HelpTooltip :text="trans.publicNoticeGuestDetailsHint" /></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticeGuestDetails" :aria-checked="settings.public_notice_guest_details" :disabled="!settings.public_notice_enabled || !settings.public_notice_guest_enabled" @click="settings.public_notice_guest_details = !settings.public_notice_guest_details"><span aria-hidden="true"></span></button>
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.publicNoticeAutoCleanup }}</span><HelpTooltip :text="trans.publicNoticeAutoCleanupHint" /></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticeAutoCleanup" :aria-checked="settings.public_notice_auto_cleanup" :disabled="!settings.public_notice_enabled" @click="settings.public_notice_auto_cleanup = !settings.public_notice_auto_cleanup"><span aria-hidden="true"></span></button>
          </div>
          <div v-if="settings.public_notice_auto_cleanup && settings.public_notice_enabled" class="form-group mb-0">
            <label for="notice-retention-hours" class="form-label">{{ trans.publicNoticeRetentionHours }}</label>
            <input id="notice-retention-hours" v-model.number="settings.public_notice_retention_hours" type="number"
              min="1" max="8760" step="1" required class="form-input">
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.cloudflareUsageFront || 'CF usage in notification bell' }}</span></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.cloudflareUsageFront || 'CF usage in notification bell'" :aria-checked="!!settings.cloudflare_usage_front_enabled" @click="settings.cloudflare_usage_front_enabled = !settings.cloudflare_usage_front_enabled"><span aria-hidden="true"></span></button>
          </div>
          <div class="nz-basic-switch-row">
            <div class="nz-basic-switch-label"><span>{{ trans.cloudflareUsageGuest || 'Allow visitors to see CF usage' }}</span><HelpTooltip :text="trans.cloudflareUsageGuestTip || 'Publishes account-wide usage and limits, but never the credentials. Visitor notifications and a public site must also be enabled.'" /></div>
            <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.cloudflareUsageGuest || 'Allow visitors to see CF usage'" :aria-checked="!!settings.cloudflare_usage_guest_enabled" :disabled="!settings.cloudflare_usage_front_enabled || !settings.public_notice_enabled || !settings.public_notice_guest_enabled" @click="settings.cloudflare_usage_guest_enabled = !settings.cloudflare_usage_guest_enabled"><span aria-hidden="true"></span></button>
          </div>
          <div class="form-group mb-0">
            <label for="cf-usage-display-timezone" class="form-label">{{ trans.cloudflareUsageDisplayTimezone || 'CF display time zone' }}</label>
            <NotificationTimezoneInput id="cf-usage-display-timezone" v-model="settings.cloudflare_usage_display_timezone" />
            <p class="text-muted text-sm">{{ trans.cloudflareUsageDisplayTimezoneTip || 'Changes public notice and bell timestamps only. The Cloudflare usage day still resets at 00:00 UTC.' }}</p>
          </div>
        </div>
        <div class="nz-settings-card-actions"><button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'public-notices')">{{ saving ? trans.saving : trans.saveConfig }}</button></div>
      </section>

      <PublicNoticeList v-if="isNotificationsView && settingsSubTab === 'public-notices'" :key="selectedApiIndex" :api-index="selectedApiIndex" :trans="trans" :options-saving="saving" />

      <section class="settings-section" v-show="settingsSubTab === 'delivery'" aria-labelledby="notification-delivery-title">
        <div class="nz-notify-heading">
          <h2 id="notification-delivery-title" class="section-title">{{ trans.notificationChannel }}</h2>
          <button type="button" class="btn btn-primary btn-sm" :disabled="channels.length >= MAX_NOTIFICATION_CHANNELS" @click="addChannel">+ {{ trans.notificationAddChannel }}</button>
        </div>
        <p v-if="!channels.length" class="nz-notify-empty">{{ trans.notificationNoChannels }}</p>
        <div v-for="channel in channels" :key="channel.id" class="nz-notify-card">
          <div class="nz-notify-list-row">
            <button type="button" class="nz-notify-item" :aria-expanded="selectedChannelId === channel.id" @click="selectedChannelId = selectedChannelId === channel.id ? '' : channel.id">
              <span class="nz-notify-caret" aria-hidden="true">{{ selectedChannelId === channel.id ? '▾' : '▸' }}</span>
              <strong>{{ channel.name || trans.notificationChannel }}</strong>
              <span class="nz-notify-badge">{{ channelTypeNames[channel.type] }}</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="testNotificationLoading" @click="testChannel(channel)">{{ trans.sendTestNotification }}</button>
          </div>
          <div v-show="selectedChannelId === channel.id" class="nz-notify-card-body">
            <div class="form-row">
              <label class="form-group flex-1">
                <span class="form-label">{{ trans.notificationChannelName }}</span>
                <input v-model.trim="channel.name" class="form-input" maxlength="64">
              </label>
              <label class="form-group flex-1">
                <span class="form-label">{{ trans.notificationChannelType }}</span>
                <select :value="channel.type" class="form-select" @change="changeChannelType(channel, $event.target.value)">
                  <option v-for="type in NOTIFICATION_CHANNEL_TYPES" :key="type" :value="type">{{ channelTypeNames[type] }}</option>
                </select>
              </label>
            </div>
            <NotificationChannelFields :key="channel.type" :ref="el => setChannelInput(channel.id, el)" :trans="trans" :channel="channel" />
            <div class="form-row nz-notify-preferences">
              <div class="form-group flex-1">
                <label class="form-label" :for="`channel-timezone-${channel.id}`">{{ trans.notificationTimezone }}</label>
                <NotificationTimezoneInput :id="`channel-timezone-${channel.id}`" v-model="channel.notification_timezone" :label="trans.notificationTimezone" />
              </div>
              <label class="form-group flex-1">
                <span class="form-label">{{ trans.notificationLanguage }}</span>
                <select v-model="channel.notification_language" class="form-select">
                  <option v-for="language in notificationLanguages" :key="language.code" :value="language.code">{{ language.nativeLabel }}</option>
                </select>
              </label>
            </div>
            <label class="form-group">
              <span class="form-label">{{ trans.notificationTemplate }}</span>
              <textarea v-model="channel.notification_template" class="form-textarea" rows="4" maxlength="4000"></textarea>
            </label>
            <div class="nz-notify-actions">
              <button type="button" class="btn btn-red btn-sm" :disabled="notificationSaving" @click="removeChannel(channel.id)">{{ trans.delete }}</button>
              <button type="button" class="btn btn-primary btn-sm" :disabled="notificationSaving" @click="saveChannel(channel)">{{ trans.saveConfig }}</button>
            </div>
          </div>
        </div>
      </section>

      <section class="settings-section" v-show="settingsSubTab === 'rules'" aria-labelledby="notification-rules-title">
        <div class="nz-notify-heading">
          <h2 id="notification-rules-title" class="section-title">{{ trans.notificationAlertRules }}</h2>
          <details v-if="availableAlertTypes.length" ref="addAlertMenu" class="nz-notify-add">
            <summary class="btn btn-primary btn-sm">+ {{ trans.notificationAddAlert }}</summary>
            <div class="nz-notify-add-menu">
              <button v-for="category in availableAlertTypes" :key="category" type="button" class="btn btn-secondary btn-sm" @click="addAlert(category)">{{ alertTypeNames[category] }}</button>
            </div>
          </details>
        </div>
        <p v-if="!visibleAlertTypes.length" class="nz-notify-empty">{{ trans.notificationNoAlerts }}</p>
        <div v-for="category in visibleAlertTypes" :key="category" class="nz-notify-card">
          <button type="button" class="nz-notify-item nz-notify-list-row" :aria-expanded="selectedAlert === category" @click="selectedAlert = selectedAlert === category ? '' : category">
            <span class="nz-notify-caret" aria-hidden="true">{{ selectedAlert === category ? '▾' : '▸' }}</span>
            <strong>{{ alertTypeNames[category] }}</strong>
            <span class="nz-notify-badge">{{ category === 'billing' ? trans.publicNotices : channelSummary(category) }}</span>
          </button>
          <div v-show="selectedAlert === category" class="nz-notify-card-body">
            <fieldset v-if="category !== 'billing'" class="nz-notify-targets">
              <legend>{{ trans.notificationSendTo }}</legend>
              <div v-if="!savedChannels.length" class="text-muted text-sm">{{ trans.notificationNoChannels }}</div>
              <label v-for="channel in savedChannels" :key="channel.id" class="nz-notify-target">
                <input type="checkbox" :value="channel.id" :checked="settings.notificationDraft.routes[category]?.includes(channel.id)" @change="setAlertChannel(category, channel.id, $event.target.checked)" />
                {{ channel.name || trans.notificationChannel }}
              </label>
              <p v-if="!settings.notificationDraft.routes[category]?.length" class="text-muted text-sm">{{ trans.notificationNoRecipients }}</p>
            </fieldset>

            <div v-if="category !== 'resource' && category !== 'billing' && category !== 'cloudflare'" class="nz-basic-switch-row">
              <span>{{ trans.publicNoticePublishRule }}</span>
              <button type="button" role="switch" class="nz-basic-switch" :aria-label="trans.publicNoticePublishRule" :aria-checked="!!settings.publicAlertDraft[category]" @click="settings.publicAlertDraft[category] = !settings.publicAlertDraft[category]"><span aria-hidden="true"></span></button>
            </div>

            <div v-if="category === 'offline'" class="form-row">
              <div class="form-group flex-1">
                <label class="form-label">{{ trans.offlineAlert }}</label>
                <select v-model="settings.tg_notify" class="form-select">
                  <option v-for="option in offlineNotifyOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                </select>
              </div>

            </div>
            <div v-else-if="category === 'expiry'" class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">{{ trans.expireReminder }}</label>
            <select v-model="selectedExpireReminder" class="form-select">
              <option v-for="option in expireReminderOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
              <option :value="CUSTOM_EXPIRE_REMINDER_VALUE">{{ trans.custom || 'Custom' }}</option>
            </select>
            <input
              v-if="showCustomExpireReminder"
              type="number"
              v-model.number="settings.expire_reminder"
              @focus="markCustomExpireReminder"
              class="form-input mt-2"
              min="1"
              :max="EXPIRE_REMINDER_DAYS_MAX"
              step="1"
              :placeholder="trans.expireReminderCustomPlaceholder || 'Days before expiration'"
            >
          </div>
              <div class="form-group flex-1">
                <label class="form-label">
                  {{ trans.expireNotificationTime || 'Expiration Notification Time' }}
                  <HelpTooltip :text="trans.expireNotificationTimeTip || 'Check expiration and send reminders daily at this hour in the notification timezone. Use 0-23.'" />
                </label>
                <select v-model="settings.expire_notification_time" class="form-select">
                  <option v-for="hour in expireNotificationHourOptions" :key="hour" :value="hour">{{ hour }}</option>
                </select>
              </div>
              <div class="form-group flex-1">
                <label class="form-label" for="expiry-timezone">{{ trans.notificationTimezone }}</label>
                <NotificationTimezoneInput id="expiry-timezone" v-model="settings.expire_notification_timezone" :label="trans.notificationTimezone" />
              </div>

            </div>
            <div v-else-if="category === 'billing'">
              <div class="form-row">
                <label class="form-group flex-1">
                  <span class="form-label">{{ trans.billingNoticeDays }}</span>
                  <input v-model.number="settings.billing_notice_days" type="number" min="0" :max="EXPIRE_REMINDER_DAYS_MAX" step="1" class="form-input">
                </label>
              </div>
              <fieldset class="nz-notify-targets">
                <legend>{{ trans.billingNodeOverrides }}</legend>
                <p class="text-muted text-sm billing-node-hint">{{ trans.billingOverrideHint }}</p>
                <div v-for="[nodeId, days] in billingOverrideRows" :key="nodeId" class="billing-node-row">
                  <span class="billing-node-name">{{ billingNodeNames.get(nodeId) || nodeId }}</span>
                  <input :value="days" @input="setBillingDays(nodeId, $event.target.value)" :aria-label="`${billingNodeNames.get(nodeId) || nodeId}: ${trans.billingNodeDays}`" class="form-input" type="number" min="0" :max="EXPIRE_REMINDER_DAYS_MAX" step="1">
                  <button type="button" class="btn btn-secondary btn-sm" @click="removeBillingOverride(nodeId)">{{ trans.billingUseDefault }}</button>
                </div>
                <select v-if="availableBillingNodes.length" value="" class="form-select billing-node-add" :aria-label="trans.billingAddNode" @change="addBillingOverride">
                  <option value="" disabled>+ {{ trans.billingAddNode }}</option>
                  <option v-for="node in availableBillingNodes" :key="node.id" :value="node.id">{{ node.name }}</option>
                </select>
              </fieldset>
            </div>
            <div v-else-if="category === 'cloudflare' && settings.cloudflare_usage_rule" class="form-group">
              <p class="text-muted text-sm">{{ trans.cloudflareUsageAlertTip || 'Account-wide UTC daily usage. Limits default to Workers Free and can be edited.' }}</p>
              <label class="form-group cf-usage-threshold">
                <span class="form-label">{{ trans.cloudflareUsageThreshold || 'Threshold (%)' }}</span>
                <input v-model.number="settings.cloudflare_usage_rule.percent" type="number" min="1" max="100" class="form-input">
              </label>
              <fieldset class="nz-notify-targets cf-usage-limits">
                <legend>{{ trans.cloudflareUsageLimits || 'Metrics and daily reference limits' }}</legend>
                <div class="cf-usage-color-guide" aria-label="CF usage severity">
                  <span><i aria-hidden="true"></i>&lt; 70%</span>
                  <span><i aria-hidden="true"></i>70%–&lt;90%</span>
                  <span><i aria-hidden="true"></i>≥ 90%</span>
                </div>
                <div v-for="metric in CLOUDFLARE_USAGE_METRICS" :key="metric" class="cf-usage-limit-row">
                  <label class="cf-usage-limit-label">
                    <input v-model="settings.cloudflare_usage_rule.metrics" type="checkbox" :value="metric">
                    <span>{{ trans.cloudflareUsageMetric?.[metric] || CLOUDFLARE_USAGE_LABELS[metric] }}</span>
                  </label>
                  <input v-model.number="settings.cloudflare_usage_rule.limits[metric]" :aria-label="trans.cloudflareUsageMetric?.[metric] || CLOUDFLARE_USAGE_LABELS[metric]" type="number" min="1" step="1" class="form-input">
                </div>
              </fieldset>
              <div class="nz-basic-switch-row">
                <span>{{ trans.publicNoticePublishRule }}</span>
                <button type="button" class="nz-basic-switch" role="switch" :aria-label="trans.publicNoticePublishRule" :aria-checked="settings.cloudflare_usage_rule.publicNotice" @click="settings.cloudflare_usage_rule.publicNotice = !settings.cloudflare_usage_rule.publicNotice"><span aria-hidden="true"></span></button>
              </div>
            </div>
            <div v-else-if="category === 'traffic'" class="form-row">
              <div class="form-group flex-1">
                <label class="form-label">
                  {{ trans.trafficAlertThreshold }} (%)
                  <HelpTooltip :text="trans.trafficAlertThresholdTip" />
                </label>
                <input type="number" v-model.number="settings.traffic_alert_threshold" class="form-input" min="0" max="100" step="1" placeholder="0">
              </div>
            </div>
            <div v-else>
              <div class="resource-alert-header">
                <button
                  type="button"
                  class="resource-alert-toggle"
                  :aria-expanded="resourceAlertExpanded"
                  @click="toggleResourceAlertExpanded"
                >
                  <span class="resource-alert-caret" :class="{ expanded: resourceAlertExpanded }">▸</span>
                  <span class="section-subtitle">{{ trans.resourceAlert }}</span>
                  <span class="resource-alert-count">[{{ resourceAlertRules.length }}]</span>
                  <span class="resource-alert-toggle-text">{{ resourceAlertToggleText }}</span>
                </button>
                <HelpTooltip :text="trans.resourceAlertTip" />
                <button type="button" class="btn btn-primary btn-sm" @click="addResourceAlertRule">+ {{ trans.resourceAlertAddRule }}</button>
              </div>

              <div v-if="resourceAlertExpanded" class="resource-alert-body">
                <div v-if="resourceAlertRules.length === 0" class="resource-alert-empty text-muted text-sm">
                  {{ trans.resourceAlertEmpty }}
                </div>

                <div v-for="(rule, index) in resourceAlertRules" :key="rule.id || index" class="resource-alert-rule">
                  <div class="resource-alert-rule-title">
                    <span>{{ trans.resourceAlertRule }} #{{ index + 1 }}</span>
                  </div>

                  <fieldset class="nz-notify-targets">
                    <legend>{{ trans.notificationSendTo }}</legend>
                    <label class="nz-notify-target">
                      <input type="checkbox" :checked="rule.notificationChannelIds === undefined" @change="setResourceRouting(rule, $event.target.checked)" />
                      {{ trans.notificationUseCategoryChannels }}
                    </label>
                    <div v-if="rule.notificationChannelIds !== undefined">
                      <label v-for="channel in savedChannels" :key="channel.id" class="nz-notify-target">
                        <input type="checkbox" :value="channel.id" v-model="rule.notificationChannelIds" />
                        {{ channel.name || trans.notificationChannel }}
                      </label>
                      <p v-if="!rule.notificationChannelIds.length" class="text-muted text-sm">{{ trans.notificationNoRecipients }}</p>
                    </div>
                  </fieldset>

                  <div class="nz-basic-switch-row">
                    <span>{{ trans.publicNoticePublishRule }}</span>
                    <button type="button" role="switch" class="nz-basic-switch" :aria-label="trans.publicNoticePublishRule" :aria-checked="!!settings.publicAlertDraft['resource:' + rule.id]" @click="settings.publicAlertDraft['resource:' + rule.id] = !settings.publicAlertDraft['resource:' + rule.id]"><span aria-hidden="true"></span></button>
                  </div>

                  <div class="form-row">
                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertRuleName }}</label>
                      <input
                        :ref="el => setResourceAlertRuleNameInput(rule.id, el)"
                        type="text"
                        v-model="rule.name"
                        class="form-input"
                        :placeholder="trans.resourceAlertRuleNamePlaceholder"
                      >
                    </div>

                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertMetric }}</label>
                      <select :value="rule.metric" class="form-select" @change="onResourceAlertMetricChange(rule, $event)">
                        <option v-for="option in resourceAlertMetricOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                      </select>
                    </div>

                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertThreshold }}</label>
                      <input type="number" min="0" :max="resourceAlertThresholdMax(rule.metric)" step="1" v-model="rule.threshold" class="form-input" :placeholder="resourceAlertThresholdPlaceholder(rule.metric)">
                    </div>
                  </div>

                  <div class="form-row">
                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertServers }}</label>
                      <details class="resource-alert-server-dropdown">
                        <summary class="form-select resource-alert-server-summary">
                          {{ resourceAlertServerSelectLabel(rule) }}
                        </summary>
                        <div class="resource-alert-server-menu">
                          <label v-for="server in resourceAlertServerOptions" :key="server.id" class="resource-alert-server-option">
                            <input
                              type="checkbox"
                              :checked="resourceAlertRuleHasServer(rule, server.id)"
                              :disabled="isLastResourceAlertRuleServer(rule, server.id)"
                              @change="toggleResourceAlertRuleServer(rule, server.id, $event.target.checked)"
                            >
                            <span>{{ server.name }}</span>
                          </label>
                        </div>
                      </details>
                    </div>

                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertInterval }}</label>
                      <select v-model="rule.intervalMinutes" class="form-select">
                        <option v-for="option in resourceAlertIntervalOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                      </select>
                    </div>

                    <div class="form-group flex-1">
                      <label class="form-label">{{ trans.resourceAlertMode }}</label>
                      <select v-model="rule.mode" class="form-select">
                        <option value="average">{{ trans.resourceAlertModeAverage }}</option>
                        <option value="continuous">{{ trans.resourceAlertModeContinuous }}</option>
                      </select>
                    </div>
                  </div>
                  <div class="nz-notify-actions">
                    <button type="button" class="btn btn-red btn-sm" :disabled="notificationSaving" @click="removeResourceAlertRule(index)">{{ trans.delete }}</button>
                    <button type="button" class="btn btn-primary btn-sm" :disabled="notificationSaving" @click="saveResourceRule(rule)">{{ trans.saveConfig }}</button>
                  </div>
                </div>
              </div>
            </div>
            <div class="nz-notify-actions nz-notify-actions-end">
              <button v-if="category !== 'resource'" type="button" class="btn btn-red btn-sm" :disabled="notificationSaving" @click="deleteAlertCategory(category)">{{ trans.delete }}</button>
              <button type="button" class="btn btn-primary btn-sm" :disabled="notificationSaving" @click="saveAlertCategory(category)">{{ trans.saveConfig }}</button>
            </div>
          </div>
        </div>
      </section>

      <div class="settings-section" data-settings-card="cloudflare-settings" v-if="activeTab === 'settings' && settingsSubTab === 'advanced'">
        <div class="section-title"><span>▸</span> {{ trans.cloudflareSettings }}</div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">Cloudflare Account ID</label>
            <input type="text" name="cloudflare_account_id" autocomplete="off" v-model="settings.cloudflare_account_id" class="form-input" :placeholder="trans.cloudflareAccountIdPlaceholder">
          </div>

          <div class="form-group flex-1">
            <label class="form-label">
              Cloudflare API Token
              <HelpTooltip :text="trans.cloudflareTokenTip" />
            </label>
            <div class="password-input-wrapper">
              <input type="text" name="cloudflare_token" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="settings.cloudflare_token" :class="['form-input', { 'secret-input-masked': !passwordVisible.cloudflareToken }]" :placeholder="trans.cloudflareTokenPlaceholder">
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.cloudflareToken" :label="trans.cloudflareTokenPlaceholder" @toggle="$emit('toggle-password', 'cloudflareToken')" />
            </div>
          </div>
        </div>

        <div class="nz-settings-card-actions nz-settings-card-actions-split">
          <div class="nz-notify-actions">
            <button type="button" @click="$emit('query-d1-usage')" class="btn btn-sm" :disabled="d1UsageLoading">{{ d1UsageObservedAt ? (trans.cfUsageRefresh || 'Refresh usage') : trans.queryD1Quota }}</button>
            <button v-if="d1UsageObservedAt" type="button" @click="$emit('view-d1-usage')" class="btn btn-sm">{{ trans.cfUsageView || 'View usage' }}</button>
          </div>
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'cloudflare')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
        <div v-if="d1UsageObservedAt" class="mt-2 text-muted text-sm">
          {{ trans.cfUsageLastChecked || 'Last query' }}：{{ formatCloudflareQueryTime(d1UsageObservedAt) }}
        </div>
      </div>

      <div class="settings-section" data-settings-card="account-settings" v-if="isSecurityView && settingsSubTab === 'account'">
        <h2 class="section-title">{{ trans.adminLoginSettings }}</h2>

        <div class="form-group">
          <label class="form-label">{{ trans.username }}</label>
          <input
            type="text"
            name="settings_admin_user"
            autocomplete="off"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
            v-model="settings.username"
            class="form-input"
            placeholder="admin"
          >
        </div>

        <div class="inline-help-action mb-3">
          <button type="button" class="btn btn-sm" @click="$emit('toggle-admin-password-change')">
            {{ changeAdminPassword ? trans.cancelPasswordChange : trans.changePassword }}
          </button>
          <HelpTooltip :text="trans.apiSecretTip" />
        </div>

        <div v-if="changeAdminPassword" class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">{{ trans.password }}</label>
            <div class="password-input-wrapper">
              <input
                :type="passwordVisible.password ? 'text' : 'password'"
                name="settings_admin_passphrase"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                v-model="settings.password"
                class="form-input"
                :placeholder="settings.password_configured ? '••••••••' : ''"
              >
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.password" :label="trans.password" @toggle="$emit('toggle-password', 'password')" />
            </div>
          </div>

          <div class="form-group flex-1">
            <label class="form-label">{{ trans.confirmPassword }}</label>
            <div class="password-input-wrapper">
              <input
                :type="passwordVisible.confirmPassword ? 'text' : 'password'"
                name="settings_admin_passphrase_confirm"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                v-model="settings.confirm_password"
                class="form-input"
                :placeholder="settings.password_configured ? '••••••••' : ''"
              >
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.confirmPassword" :label="trans.confirmPassword" @toggle="$emit('toggle-password', 'confirmPassword')" />
            </div>
          </div>
        </div>

        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'account')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <MonitorDirectSettings v-if="activeTab === 'settings' && settingsSubTab === 'advanced'"
        :api-index="selectedApiIndex" />
      <div class="settings-section" data-settings-card="credential-settings" v-if="activeTab === 'settings' && settingsSubTab === 'advanced'">
        <h2 class="section-title">{{ trans.securityCredentials }}</h2>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.jwtSecret }}
              <HelpTooltip :text="trans.jwtSecretTip" />
            </label>
            <div class="password-input-wrapper">
              <input type="text" name="jwt_secret" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="settings.jwt_secret" :class="['form-input', { 'secret-input-masked': !passwordVisible.jwtSecret }]" placeholder="••••••••••••••••••••••••••••••••">
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.jwtSecret" :label="trans.jwtSecret" @toggle="$emit('toggle-password', 'jwtSecret')" />
            </div>
          </div>

          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.customUserAgent }}
              <HelpTooltip>
                <span class="help-tooltip-text">{{ trans.customUserAgentTip }}</span>
                <a class="help-tooltip-link" :href="CUSTOM_USER_AGENT_DOC_URL" target="_blank" rel="noopener noreferrer">{{ trans.customUserAgentDocs }}</a>
              </HelpTooltip>
            </label>
            <div class="password-input-wrapper">
              <input
                v-model.trim="settings.ua"
                type="text"
                name="ua"
                autocomplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                maxlength="100"
                :class="['form-input', { 'secret-input-masked': !passwordVisible.ua, 'input-invalid': userAgentInvalid }]"
                placeholder="cfsm"
              >
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.ua" :label="trans.customUserAgent" @toggle="$emit('toggle-password', 'ua')" />
            </div>
            <p v-if="userAgentInvalid" class="text-red text-sm mt-1">{{ trans.customUserAgentInvalid }}</p>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.appPassword }}
              <HelpTooltip :text="trans.appPasswordTip" />
            </label>
            <div class="password-input-wrapper">
              <input
                v-model.trim="settings.app_password"
                type="text"
                name="app_password"
                autocomplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                :class="['form-input', { 'secret-input-masked': !passwordVisible.appPassword, 'input-invalid': appPasswordInvalid }]"
                :placeholder="trans.appPasswordPlaceholder"
              >
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.appPassword" :label="trans.appPassword" @toggle="$emit('toggle-password', 'appPassword')" />
            </div>
            <p v-if="appPasswordInvalid" class="text-red text-sm mt-1">{{ trans.appPasswordInvalid }}</p>
          </div>
        </div>

        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving || userAgentInvalid || appPasswordInvalid" @click="$emit('save-settings-card', 'credentials')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <TotpPanel v-if="isSecurityView && securitySubTab === 'totp'" :trans="trans" :api-index="selectedApiIndex" />

      <div class="settings-section" data-settings-card="turnstile-settings" v-if="isSecurityView && settingsSubTab === 'turnstile'">
        <h2 class="section-title">Turnstile</h2>

        <div class="form-row">
          <div class="form-group flex-1">
            <div class="checkbox-item">
              <input type="checkbox" id="cfg_turnstile_enabled" v-model="settings.turnstile_enabled">
              <label for="cfg_turnstile_enabled"><b>{{ trans.enableTurnstile }}</b></label>
            </div>
          </div>
          <div class="form-group flex-1">
            <div class="checkbox-item">
              <input type="checkbox" id="cfg_turnstile_login_enabled" v-model="settings.turnstile_login_enabled">
              <label for="cfg_turnstile_login_enabled">{{ trans.enableTurnstileLogin }}</label>
              <HelpTooltip :text="trans.turnstileLoginTip" />
            </div>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">
              {{ trans.turnstileSiteKey }}
              <HelpTooltip :text="trans.turnstileTip" />
            </label>
            <input type="text" name="turnstile_site_key" autocomplete="off" v-model="settings.turnstile_site_key" class="form-input" :placeholder="trans.turnstileSiteKeyPlaceholder">
          </div>

          <div class="form-group flex-1">
            <label class="form-label">{{ trans.turnstileSecretKey }}</label>
            <div class="password-input-wrapper">
              <input type="text" name="turnstile_secret_key" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="settings.turnstile_secret_key" :class="['form-input', { 'secret-input-masked': !passwordVisible.turnstileSecret }]" :placeholder="trans.turnstileSecretKeyPlaceholder">
              <PasswordToggleButton class="password-toggle" :visible="passwordVisible.turnstileSecret" :label="trans.turnstileSecretKey" @toggle="$emit('toggle-password', 'turnstileSecret')" />
            </div>
          </div>
        </div>

        <div class="nz-settings-card-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="$emit('save-settings-card', 'turnstile')">{{ saving ? trans.saving : trans.saveConfig }}</button>
        </div>
      </div>

      <PasskeyManager
        v-if="isPasskeyView"
        :trans="trans"
        :api-index="selectedApiIndex"
        :active="isPasskeyView"
        :available="passkeyAvailable"
      />


    </div>

  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import MonitorDirectSettings from './MonitorDirectSettings.vue'
import HelpTooltip from '../../../components/HelpTooltip.vue'
import TotpPanel from './TotpPanel.vue'
import PasskeyManager from './PasskeyManager.vue'
import NotificationChannelFields from './NotificationChannelFields.vue'
import NotificationTimezoneInput from './NotificationTimezoneInput.vue'
import { CLOUDFLARE_USAGE_METRICS, CLOUDFLARE_USAGE_LABELS, formatCloudflareQueryTime, newCloudflareUsageRule, normalizeCloudflareUsageRule } from '../../../../shared/cloudflare-usage.js'
import {
  blankNotificationChannel, MAX_NOTIFICATION_CHANNELS, NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNEL_TYPES, normalizeNotificationDelivery, notificationChannelPreferences
} from '../../../../shared/notification-channels.js'
import PublicNoticeList from './PublicNoticeList.vue'
import PasswordToggleButton from './PasswordToggleButton.vue'
import { FRONTEND_WS_TIMEOUT_MINUTES_MAX, HISTORY } from '../../../utils/constants.js'
import { LANGUAGES, LANGUAGE_MAP } from '../../../locales'
import { NOTIFICATION_LANGUAGE_CODES } from '../../../../shared/languages.js'

const languages = LANGUAGES

// 自定义 UA 与 Cloudflare 放行规则的说明见 README「安全建议」章节。
const CUSTOM_USER_AGENT_DOC_URL = 'https://github.com/huilang-me/CF-Server-Monitor#cloudflare-安全规则拦截'

// 通知语言只支持后端已有文案的语种；选项固定显示各语言原生名称，不随界面语言翻译。
const notificationLanguages = NOTIFICATION_LANGUAGE_CODES
  .map((code) => LANGUAGE_MAP[code])
  .filter(Boolean)

const props = defineProps({
  selectedApiIndex: { type: Number, default: 0 },
  passkeyAvailable: { type: Boolean, default: false },
  trans: { type: Object, required: true },
  settings: { type: Object, required: true },
  servers: { type: Array, default: () => [] },
  passwordVisible: { type: Object, required: true },
  activeTab: { type: String, default: 'settings' },
  selectedApiBase: { type: String, default: '' },
  currentOrigin: { type: String, default: '' },
  saving: { type: Boolean, default: false },
  changeAdminPassword: { type: Boolean, default: false },
  testNotificationLoading: { type: Boolean, default: false },
  notificationSaving: { type: Boolean, default: false },
  d1UsageLoading: { type: Boolean, default: false },
  d1UsageObservedAt: { type: Number, default: 0 }
})

// Keep settings drafts shared across top-level pages.
const isNotificationsView = computed(() => props.activeTab === 'notifications')
const generalSubTab = ref('general')
const notificationSubTab = ref('delivery')
const isSecurityView = computed(() => props.activeTab === 'security')
const securitySubTab = ref('account')
const securitySections = computed(() => [
  { key: 'account', label: props.trans.securityAccount },
  { key: 'totp', label: 'TOTP' },
  { key: 'turnstile', label: 'Turnstile' },
  { key: 'passkey', label: 'Passkey' }
])
const isPasskeyView = computed(() => isSecurityView.value && securitySubTab.value === 'passkey')
const settingsSubTab = computed({
  get: () => isSecurityView.value ? securitySubTab.value : isNotificationsView.value ? notificationSubTab.value : generalSubTab.value,
  set: (value) => { generalSubTab.value = value }
})

const emit = defineEmits([
  'toggle-password', 'toggle-admin-password-change',
  'save-settings-card', 'upload-bg', 'upload-bg-mobile', 'upload-favicon',
  'send-test-notification', 'save-notification-card', 'query-d1-usage', 'view-d1-usage', 'load-d1-usage',
])

watch(() => [props.activeTab === 'settings' && settingsSubTab.value === 'advanced', props.selectedApiIndex], ([visible], _, onCleanup) => {
  if (!visible) return
  emit('load-d1-usage')
  const timer = setInterval(() => emit('load-d1-usage'), 60_000)
  onCleanup(() => clearInterval(timer))
})

const displaySwitches = [
  { key: 'is_public', label: 'publicAccess' },
  { key: 'show_price', label: 'showPrice' },
  { key: 'show_expire', label: 'showExpire' },
  { key: 'show_tf', label: 'showTf' },
  { key: 'show_three_net_details', label: 'showThreeNetDetails' },
  { key: 'auto_discovery', label: 'autoDiscovery', tip: 'autoDiscoveryTip' }
]

const channels = computed(() => props.settings.notificationDraft?.channels || [])
const savedChannels = computed(() => channels.value.filter(channel => props.settings.notificationSavedChannelIds.includes(channel.id)))
const channelTypeNames = computed(() => ({
  builtin: props.trans.builtinNotification, smtp: props.trans.smtpNotification, webhook: props.trans.customWebhook
}))
const alertTypeNames = computed(() => ({
  offline: props.trans.offlineAlert, expiry: props.trans.expireReminder,
  cloudflare: props.trans.cloudflareUsageAlert || 'Cloudflare usage alert', traffic: props.trans.trafficAlertThreshold, resource: props.trans.resourceAlert, billing: props.trans.billingNoticeRule || 'Bill reminder'
}))
const alertCategories = [...NOTIFICATION_CATEGORIES, 'billing']
const showBillingDraft = ref(false)
const selectedChannelId = ref('')
const selectedAlert = ref('')
const addAlertMenu = ref(null)
const channelInputs = new Map()
const setChannelInput = (id, el) => el ? channelInputs.set(id, el) : channelInputs.delete(id)
watch(() => props.settings.notificationDraft, () => {
  selectedChannelId.value = ''
  selectedAlert.value = ''
  showBillingDraft.value = false
})
const visibleAlertTypes = computed(() => {
  if (!props.settings.notificationDraft) return []
  const settings = props.settings
  const enabled = {
    offline: Number(settings.tg_notify) > 0, expiry: Number(settings.expire_reminder) > 0,
    billing: showBillingDraft.value || Number(settings.billing_notice_days) > 0 || Object.keys(settings.billing_notice_overrides || {}).length > 0,
    cloudflare: !!settings.cloudflare_usage_rule, traffic: Number(settings.traffic_alert_threshold) > 0, resource: Boolean(settings.resource_alert_rules?.length)
  }
  return alertCategories.filter(category => enabled[category] ||
    Object.hasOwn(settings.notificationDraft.routes, category))
})
const availableAlertTypes = computed(() => alertCategories.filter(category => category === 'resource' || !visibleAlertTypes.value.includes(category)))
const channelSummary = category => {
  const ids = props.settings.notificationDraft.routes[category] || []
  return channels.value.filter(channel => ids.includes(channel.id)).map(channel => channel.name).join('、') ||
    props.trans.notificationNoRecipientsShort
}
function setAlertChannel(category, id, enabled) {
  const ids = new Set(props.settings.notificationDraft.routes[category] || [])
  if (enabled) ids.add(id)
  else ids.delete(id)
  props.settings.notificationDraft.routes[category] = [...ids]
}
function addAlert(category) {
  if (category !== 'billing') props.settings.notificationDraft.routes[category] ??= []
  else {
    showBillingDraft.value = true
    if (!Number(props.settings.billing_notice_days)) props.settings.billing_notice_days = 7
  }
  if (category === 'offline' && Number(props.settings.tg_notify) === 0) props.settings.tg_notify = '5'
  if (category === 'expiry' && Number(props.settings.expire_reminder) === 0) props.settings.expire_reminder = '7'
  if (category === 'traffic' && Number(props.settings.traffic_alert_threshold) === 0) props.settings.traffic_alert_threshold = 80
  if (category === 'cloudflare' && !props.settings.cloudflare_usage_rule) {
    props.settings.cloudflare_usage_rule = newCloudflareUsageRule()
  }
  if (category === 'resource') addResourceAlertRule()
  selectedAlert.value = category
  if (addAlertMenu.value) addAlertMenu.value.open = false
}
function addChannel() {
  if (channels.value.length >= MAX_NOTIFICATION_CHANNELS) return
  const id = globalThis.crypto?.randomUUID?.() || `channel-${Date.now()}-${channels.value.length}`
  const names = new Set(channels.value.map(channel => channel.name))
  let index = 1
  while (names.has(`${props.trans.notificationChannel} ${index}`)) index++
  channels.value.push({
    ...blankNotificationChannel(id, `${props.trans.notificationChannel} ${index}`),
    ...notificationChannelPreferences(props.settings)
  })
  selectedChannelId.value = id
}
function changeChannelType(channel, type) {
  if (type === channel.type) return
  if (channel.type === 'smtp' || type === 'smtp') channel.tg_bot_token = ''
  channel.type = type
}
function setResourceRouting(rule, inherit) {
  if (inherit) delete rule.notificationChannelIds
  else rule.notificationChannelIds = [...(props.settings.notificationDraft.routes.resource || [])]
}
function removeChannel(id) {
  if (props.settings.notificationSavedChannelIds.includes(id)) {
    emit('save-notification-card', { kind: 'delete-channel', id }, () => {
      props.settings.notificationSavedChannelIds = props.settings.notificationSavedChannelIds.filter(item => item !== id)
      discardChannel(id)
    })
  } else discardChannel(id)
}

function discardChannel(id) {
  const draft = props.settings.notificationDraft
  draft.channels.splice(draft.channels.findIndex(channel => channel.id === id), 1)
  for (const category of Object.keys(draft.routes)) draft.routes[category] = draft.routes[category].filter(item => item !== id)
  for (const rule of props.settings.resource_alert_rules || []) {
    if (Array.isArray(rule.notificationChannelIds)) rule.notificationChannelIds = rule.notificationChannelIds.filter(item => item !== id)
  }
  if (selectedChannelId.value === id) selectedChannelId.value = ''
}
function saveChannel(channel) {
  if (channelInputs.get(channel.id)?.validate() === false) return
  const valid = normalizeNotificationDelivery({ channels: [channel], routes: {} })?.channels[0]
  emit('save-notification-card', { kind: 'channel', channel: valid }, () => {
    if (!props.settings.notificationSavedChannelIds.includes(channel.id)) props.settings.notificationSavedChannelIds.push(channel.id)
  })
}

function deleteAlertCategory(category) {
  if (!['offline', 'expiry', 'traffic', 'billing', 'cloudflare'].includes(category)) return
  const prompt = `${props.trans.confirmDelete || 'Confirm deletion'}: ${alertTypeNames.value[category]}?`
  if (!window.confirm(prompt)) return
  emit('save-notification-card', { kind: 'delete-alert-category', category }, () => {
    const settings = props.settings
    delete settings.notificationDraft.routes[category]
    delete settings.publicAlertDraft[category]
    if (category === 'offline') settings.tg_notify = '0'
    if (category === 'expiry') settings.expire_reminder = '0'
    if (category === 'traffic') settings.traffic_alert_threshold = '0'
    if (category === 'cloudflare') settings.cloudflare_usage_rule = null
    if (category === 'billing') {
      settings.billing_notice_days = '0'
      settings.billing_notice_overrides = {}
      showBillingDraft.value = false
    }
    if (selectedAlert.value === category) selectedAlert.value = ''
  })
}

function saveAlertCategory(category) {
  if (category === 'cloudflare') {
    const rule = normalizeCloudflareUsageRule(props.settings.cloudflare_usage_rule)
    emit('save-notification-card', {kind:'cloudflare-usage-rule',rule,ids:[...(props.settings.notificationDraft.routes.cloudflare || [])]})
    return
  }
  if (category === 'billing') {
    emit('save-notification-card', { kind:'billing-rule', value: props.settings.billing_notice_days,
      overrides: Object.fromEntries(billingOverrideRows.value) })
    return
  }
  const payload = { kind: 'category', category, ids: [...(props.settings.notificationDraft.routes[category] || [])] }
  if (category !== 'resource') payload.showPublicNotice = !!props.settings.publicAlertDraft[category]
  if (category === 'offline') payload.value = props.settings.tg_notify
  if (category === 'traffic') payload.value = props.settings.traffic_alert_threshold
  if (category === 'expiry') {
    payload.value = props.settings.expire_reminder
    payload.hour = props.settings.expire_notification_time
    payload.timezone = props.settings.expire_notification_timezone
  }
  emit('save-notification-card', payload)
}

function saveResourceRule(rule) {
  emit('save-notification-card', { kind: 'resource-rule', rule, showPublicNotice: !!props.settings.publicAlertDraft['resource:' + rule.id] }, () => {
    if (!props.settings.notificationSavedResourceIds.includes(rule.id)) props.settings.notificationSavedResourceIds.push(rule.id)
  })
}

function testChannel(channel) {
  selectedChannelId.value = channel.id
  if (channelInputs.get(channel.id)?.validate() === false) return
  // Parent owns request lifecycle and translations for validation/feedback.
  emit('send-test-notification', normalizeNotificationDelivery({ channels: [channel], routes: {} })?.channels[0] || null)
}

const isLocalHostname = (value) => {
  try {
    const raw = String(value || '').trim()
    if (!raw) return false
    const hostname = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.toLowerCase()
    return hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname === '[::1]'
  } catch (_) {
    return false
  }
}

// 站点级设置只允许在当前 API 对应的站点编辑；本地开发时也放行，便于连远端 API 调试。
const canEditSiteSettings = computed(() =>
  props.currentOrigin === props.selectedApiBase ||
  isLocalHostname(props.currentOrigin) ||
  isLocalHostname(props.selectedApiBase)
)

const EXPIRE_REMINDER_DAYS_MAX = 365
const CUSTOM_EXPIRE_REMINDER_VALUE = '__custom__'
const manualCustomExpireReminder = ref(false)

const isPresetExpireReminder = (value) => {
  const reminder = String(value ?? '').trim()
  return reminder === '0' || (Number.isInteger(Number(reminder)) && Number(reminder) >= 1 && Number(reminder) <= 7)
}

const selectedExpireReminder = computed({
  get: () => {
    const currentReminder = String(props.settings.expire_reminder ?? '').trim()
    if (manualCustomExpireReminder.value || !isPresetExpireReminder(currentReminder)) {
      return CUSTOM_EXPIRE_REMINDER_VALUE
    }
    return currentReminder || '0'
  },
  set: (value) => {
    if (value === CUSTOM_EXPIRE_REMINDER_VALUE) {
      manualCustomExpireReminder.value = true
      const currentReminder = Number(props.settings.expire_reminder)
      if (!Number.isInteger(currentReminder) || currentReminder < 1 || currentReminder > EXPIRE_REMINDER_DAYS_MAX) {
        props.settings.expire_reminder = '8'
      }
      return
    }
    manualCustomExpireReminder.value = false
    props.settings.expire_reminder = value
  }
})

const showCustomExpireReminder = computed(() => selectedExpireReminder.value === CUSTOM_EXPIRE_REMINDER_VALUE)

const markCustomExpireReminder = () => {
  manualCustomExpireReminder.value = true
}

// Reset the local custom-mode flag only when switching to a different settings
// object. Changes made while typing must not collapse the input after the
// first digit (for example, typing "12" briefly produces "1").
watch(
  () => props.settings,
  () => {
    manualCustomExpireReminder.value = false
  }
)



const expireNotificationHourOptions = Array.from({ length: 24 }, (_, hour) => String(hour))

const cspErrors = reactive({
  csp_static: '',
  csp_api: ''
})

const offlineNotifyOptions = computed(() => [
  { value: '0', label: `${props.trans.disabled}` },
  ...[5, 6, 7, 8, 9, 10, 15, 20, 30].map(minutes => {
    const label = props.trans.notifyOfflineMinutes
      ? props.trans.notifyOfflineMinutes.replace('{minutes}', minutes)
      : `${minutes} min`

    return {
      value: String(minutes),
      label: `${label}`
    }
  })
])

const expireReminderOptions = computed(() => [
  { value: '0', label: `${props.trans.disabled}` },
  ...Array.from({ length: 7 }, (_, index) => {
    const days = index + 1
    const label = props.trans.notifyExpireDays
      ? props.trans.notifyExpireDays.replace('{days}', days)
      : `Notify within ${days} days before expiration`

    return {
      value: String(days),
      label: `${label}`
    }
  })
])

const longHistoryPointOptions = computed(() => (
  HISTORY.LONG_RANGE_POINT_OPTIONS.map(points => ({
    value: String(points),
    label: props.trans.historyPointCount
      ? props.trans.historyPointCount.replace('{points}', points)
      : `${points} points`
  }))
))

const wssReportHours = computed(() => {
  const source = Array.isArray(props.settings.wss_report_hours)
    ? props.settings.wss_report_hours
    : Array.from({ length: 24 }, (_, hour) => hour)
  return source
    .map(hour => Number(hour))
    .filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23)
    .filter((hour, index, hours) => hours.indexOf(hour) === index)
    .sort((a, b) => a - b)
})

const localHourToUtcHour = hour => new Date(2000, 0, 1, hour, 0, 0, 0).getUTCHours()

const localTimezoneLabel = computed(() => {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const localTime = props.trans.localTime || 'Local time'
  return timezone ? `${localTime} · ${timezone}` : localTime
})

const isLocalWssReportHourSelected = hour => wssReportHours.value.includes(localHourToUtcHour(hour))

const toggleLocalWssReportHour = (hour, checked) => {
  const utcHour = localHourToUtcHour(hour)
  const selected = new Set(wssReportHours.value)
  if (checked) selected.add(utcHour)
  else selected.delete(utcHour)
  props.settings.wss_report_hours = Array.from(selected).sort((a, b) => a - b)
}

const selectAllWssReportHours = () => {
  props.settings.wss_report_hours = Array.from({ length: 24 }, (_, hour) => hour)
}

const clearWssReportHours = () => {
  props.settings.wss_report_hours = []
}

const formatWssHourRange = hour => {
  const utcHour = localHourToUtcHour(hour)
  const localHourText = String(hour).padStart(2, '0')
  const utcHourText = String(utcHour).padStart(2, '0')
  return `${localHourText}:00-${localHourText}:59 ${props.trans.localTime} (${utcHourText}:00-${utcHourText}:59 UTC)`
}

// SMTP 通知复用后端 tg_bot_token 字段，采用前缀协议存储（方案 A）：
// smtp://<user>:<pass>@<host>:<port>?from=<from>&to=<a,b>&secure=<auto|tls|starttls>
const ensureResourceAlertRules = () => {
  if (!Array.isArray(props.settings.resource_alert_rules)) {
    props.settings.resource_alert_rules = []
  }
  const serverIds = props.servers.map(server => String(server.id || '').trim()).filter(Boolean)
  if (serverIds.length > 0) {
    for (const rule of props.settings.resource_alert_rules) {
      if (!Array.isArray(rule.servers) || rule.servers.length === 0) {
        rule.servers = [...serverIds]
      }
    }
  }
  return props.settings.resource_alert_rules
}

const resourceAlertRules = computed(() => ensureResourceAlertRules())
const resourceAlertExpanded = ref(false)
const resourceAlertRuleNameInputs = new Map()
const resourceAlertToggleText = computed(() => resourceAlertExpanded.value ? props.trans.collapse : props.trans.expand)

const toggleResourceAlertExpanded = () => {
  resourceAlertExpanded.value = !resourceAlertExpanded.value
}

const setResourceAlertRuleNameInput = (ruleId, input) => {
  if (!ruleId) return
  if (input) {
    resourceAlertRuleNameInputs.set(ruleId, input)
  } else {
    resourceAlertRuleNameInputs.delete(ruleId)
  }
}

const resourceAlertMetricOptions = computed(() => [
  { value: 'cpu', label: 'CPU (%)' },
  { value: 'ram', label: 'RAM (%)' },
  { value: 'disk', label: 'DISK (%)' },
  { value: 'netIn', label: 'NET In (Mbps)' },
  { value: 'netOut', label: 'NET Out (Mbps)' },
  { value: 'tcpConn', label: 'TCP Conn' },
  { value: 'udpConn', label: 'UDP Conn' }
])

const resourceAlertIntervalOptions = computed(() => (
  Array.from({ length: 6 }, (_, index) => {
    const minutes = index + 5
    const label = props.trans.resourceAlertIntervalMinutes
      ? props.trans.resourceAlertIntervalMinutes.replace('{minutes}', minutes)
      : `${minutes} min`

    return {
      value: String(minutes),
      label
    }
  })
))

const resourceAlertServerOptions = computed(() => (
  props.servers
    .map(server => ({
      id: String(server.id || '').trim(),
      name: server.name || server.id
    }))
    .filter(server => server.id)
))

const billingNodeNames = computed(() => new Map(resourceAlertServerOptions.value.map(node => [node.id, node.name])))
const billingOverrideRows = computed(() => Object.entries(props.settings.billing_notice_overrides || {}))
const availableBillingNodes = computed(() => resourceAlertServerOptions.value.filter(node =>
  !Object.hasOwn(props.settings.billing_notice_overrides || {}, node.id)))
function addBillingOverride(event) {
  const id = event.target.value
  event.target.value = ''
  if (!availableBillingNodes.value.some(node => node.id === id)) return
  setBillingDays(id, String(Number(props.settings.billing_notice_days) || 7))
}
function setBillingDays(id, raw) {
  props.settings.billing_notice_overrides = {
    ...props.settings.billing_notice_overrides,
    [id]: raw === '' ? '' : Number(raw)
  }
}
function removeBillingOverride(id) {
  props.settings.billing_notice_overrides = Object.fromEntries(billingOverrideRows.value.filter(([nodeId]) => nodeId !== id))
}

const getResourceAlertRuleServerIds = (rule) => (
  Array.isArray(rule.servers)
    ? rule.servers.map(item => String(item || '').trim()).filter(Boolean)
    : []
)

const resourceAlertRuleHasServer = (rule, serverId) => (
  getResourceAlertRuleServerIds(rule).includes(String(serverId))
)

const isLastResourceAlertRuleServer = (rule, serverId) => {
  const selected = getResourceAlertRuleServerIds(rule)
  return selected.length === 1 && selected[0] === String(serverId)
}

const toggleResourceAlertRuleServer = (rule, serverId, checked) => {
  const id = String(serverId || '').trim()
  if (!id) return

  const selected = getResourceAlertRuleServerIds(rule)
  const selectedSet = new Set(selected)
  if (checked) {
    selectedSet.add(id)
  } else if (selectedSet.size > 1) {
    selectedSet.delete(id)
  }
  rule.servers = Array.from(selectedSet)
}

const closeResourceAlertServerDropdowns = (event) => {
  const target = event?.target
  if (!(target instanceof Element)) return
  const currentDropdown = target.closest('.resource-alert-server-dropdown')

  document.querySelectorAll('.resource-alert-server-dropdown[open]').forEach(dropdown => {
    if (dropdown === currentDropdown) return
    dropdown.removeAttribute('open')
  })
}

const resourceAlertServerSelectLabel = (rule) => {
  const options = resourceAlertServerOptions.value
  const total = options.length
  if (total === 0) return props.trans.noServers || 'No servers'

  const optionMap = new Map(options.map(server => [server.id, server.name]))
  const selected = getResourceAlertRuleServerIds(rule).filter(id => optionMap.has(id))
  if (selected.length === total) return `${props.trans.all || 'All'} (${total})`
  if (selected.length === 1) return optionMap.get(selected[0])
  return `${selected.length}/${total} ${props.trans.servers || 'Servers'}`
}

const createRuleId = () => `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const isNetworkAlertMetric = metric => metric === 'netIn' || metric === 'netOut'
const isConnectionAlertMetric = metric => metric === 'tcpConn' || metric === 'udpConn'
const resourceAlertThresholdPlaceholder = metric => {
  if (isConnectionAlertMetric(metric)) return '1000'
  return isNetworkAlertMetric(metric) ? '100' : '80'
}
const resourceAlertThresholdMax = metric => {
  if (isConnectionAlertMetric(metric)) return 10000000
  return isNetworkAlertMetric(metric) ? 100000 : 100
}

const normalizeRuleThreshold = (rule) => {
  const threshold = Number(rule.threshold)
  const max = resourceAlertThresholdMax(rule.metric)
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > max) {
    rule.threshold = resourceAlertThresholdPlaceholder(rule.metric)
  }
}

const alertMetricClass = metric => (
  isConnectionAlertMetric(metric) ? 'count' : (isNetworkAlertMetric(metric) ? 'net' : 'percent')
)

// 百分比 / 网速 / 连接数三类的量纲不同，跨类切换时沿用旧阈值会得到 80 个连接这种明显错误的值。
const onResourceAlertMetricChange = (rule, event) => {
  const next = String(event?.target?.value || '')
  const changedClass = alertMetricClass(rule.metric) !== alertMetricClass(next)
  rule.metric = next
  if (changedClass) {
    rule.threshold = resourceAlertThresholdPlaceholder(next)
  } else {
    normalizeRuleThreshold(rule)
  }
}

const addResourceAlertRule = () => {
  resourceAlertExpanded.value = true
  const rules = ensureResourceAlertRules()
  const metric = 'cpu'
  const rule = {
    id: createRuleId(),
    name: `${props.trans.resourceAlertRule || 'Resource Alert'} ${rules.length + 1}`,
    metric,
    threshold: resourceAlertThresholdPlaceholder(metric),
    servers: resourceAlertServerOptions.value.map(server => server.id),
    intervalMinutes: '5',
    mode: 'average'
  }
  rules.push(rule)
  nextTick(() => {
    const input = resourceAlertRuleNameInputs.get(rule.id)
    input?.focus()
    input?.select()
  })
}

const removeResourceAlertRule = (index) => {
  const rules = ensureResourceAlertRules()
  const id = rules[index]?.id
  if (!id) return
  const remove = () => {
    const currentIndex = rules.findIndex(rule => rule.id === id)
    if (currentIndex >= 0) rules.splice(currentIndex, 1)
    props.settings.notificationSavedResourceIds = props.settings.notificationSavedResourceIds.filter(item => item !== id)
  }
  if (props.settings.notificationSavedResourceIds.includes(id)) emit('save-notification-card', { kind: 'delete-resource-rule', id }, remove)
  else remove()
}

// 与服务端 settings.js / agent config.go 保持一致：只允许在请求头、config.conf、
// 安装命令引号下都安全的字符；留空由服务端回退默认 cfsm。
const USER_AGENT_ALLOWED_RE = /^[A-Za-z0-9 _.\-/,:;()+=@#*?~]*$/
const userAgentInvalid = computed(() => {
  const value = String(props.settings.ua ?? '').trim()
  return value.length > 100 || !USER_AGENT_ALLOWED_RE.test(value)
})

// 与服务端 validateAppPassword 保持一致：留空不启用，启用时 16-32 位可见 ASCII。
const APP_PASSWORD_MIN_LENGTH = 16
const APP_PASSWORD_MAX_LENGTH = 32
const APP_PASSWORD_ALLOWED_RE = /^[\x21-\x7E]*$/
const appPasswordInvalid = computed(() => {
  const value = String(props.settings.app_password ?? '').trim()
  if (!value) return false
  return value.length < APP_PASSWORD_MIN_LENGTH ||
    value.length > APP_PASSWORD_MAX_LENGTH ||
    !APP_PASSWORD_ALLOWED_RE.test(value)
})

const isValidCspOrigin = (value) => {
  const raw = String(value || '').trim()
  if (!raw || /[\s;"']/.test(raw)) return false
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return false
    if (url.username || url.password || url.search || url.hash) return false
    if (url.pathname && url.pathname !== '/') return false
    return true
  } catch (_) {
    return false
  }
}

const validateCspField = (field) => {
  const value = props.settings[field] || ''
  if (!value) {
    cspErrors[field] = ''
    return true
  }
  const domains = value.split(',').map(s => s.trim()).filter(Boolean)
  for (const domain of domains) {
    if (!isValidCspOrigin(domain)) {
      cspErrors[field] = props.trans.cspInvalidDomain || 'Each domain must start with https://'
      return false
    }
  }
  cspErrors[field] = ''
  return true
}

onMounted(() => {
  document.addEventListener('click', closeResourceAlertServerDropdowns)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', closeResourceAlertServerDropdowns)
})

defineExpose({ validateCspField })
</script>

<style scoped>
.cf-usage-threshold { width: min(9rem, 100%); }
.cf-usage-limits { box-sizing: border-box; min-width: 0; width: 100%; max-width: 32rem; }
.cf-usage-limit-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(5rem, 8rem); align-items: center; gap: 0.75rem; padding-block: 0.25rem; }
.cf-usage-limit-label { display: flex; min-width: 0; align-items: center; gap: 0.55rem; }
.cf-usage-limit-label input[type="checkbox"] { width: 1rem; height: 1rem; flex: 0 0 1rem; margin: 0; }
.cf-usage-limit-row > .form-input { min-width: 0; width: 100%; }
.cf-usage-color-guide { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; padding: 0.15rem 0 0.45rem; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.cf-usage-color-guide span { display: inline-flex; align-items: center; gap: 0.35rem; white-space: nowrap; }
.cf-usage-color-guide i { display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: #10b981; }
.cf-usage-color-guide span:nth-child(2) i { background: #f97316; }
.cf-usage-color-guide span:nth-child(3) i { background: #ef4444; }
@media (max-width: 440px) {
  .cf-usage-limit-row { grid-template-columns: minmax(0, 1fr) minmax(5rem, 6rem); gap: 0.5rem; }
}

.billing-node-hint { margin: 0 0 10px; }
.billing-node-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(52px, 84px) auto; align-items: center; gap: 8px; margin: 0 0 8px; }
.billing-node-name { overflow-wrap: anywhere; }
.billing-node-row input { min-width: 0; width: 100%; }
.billing-node-add { margin-top: 4px; }
</style>
