<template>
  <section id="tab-plugins" ref="panel" class="tab-content active">
    <header class="plugin-page-heading">
      <h1>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v4m6-4v4M5 8h14v4a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5zm7 9v2a2 2 0 0 0 2 2h3M9 12h6"/></svg>
        {{ trans.plugins }}
      </h1>
      <div class="plugin-heading-actions">
        <button type="button" class="btn plugin-store-button plugin-with-icon" :disabled="busy || !confirmed" @click="openCatalog">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l2-4h14l2 4v3a2 2 0 0 1-4 0 2 2 0 0 1-5 0 2 2 0 0 1-5 0 2 2 0 0 1-4 0zM5 13v7h14v-7m-9 7v-5h4v5M3 8h18"/></svg>
          {{ trans.pluginCatalog }}
        </button>
        <button type="button" class="btn btn-primary plugin-with-icon" :disabled="busy || !confirmed" @click="openLocalInstall">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8m-4-4v8"/></svg>
          {{ trans.pluginOpenInstall }}
        </button>
      </div>
    </header>

    <div class="plugin-card">
      <div class="plugin-toolbar">
        <label class="plugin-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
          <input ref="searchInput" v-model="query" type="search" :aria-label="trans.pluginSearch" :placeholder="trans.pluginSearch" />
        </label>
        <div class="plugin-filters">
          <label class="plugin-select">
            <span>{{ trans.status }}</span>
            <select v-model="filter">
              <option value="all">{{ trans.all }}</option>
              <option value="enabled">{{ trans.pluginStateEnabled }}</option>
              <option value="disabled">{{ trans.pluginStateDisabled }}</option>
            </select>
          </label>
          <label class="plugin-select">
            <span>{{ trans.pluginSort }}</span>
            <select v-model="sort">
              <option value="default">{{ trans.pluginSortDefault }}</option>
              <option value="name">{{ trans.pluginSortName }}</option>
              <option value="version">{{ trans.version }}</option>
            </select>
          </label>
          <button type="button" class="plugin-icon-button" :title="trans.refresh" :aria-label="trans.refresh" :disabled="busy" @click="load">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a7 7 0 0 1 12-2l2 6M4 12l2 6a7 7 0 0 0 12-2"/></svg>
          </button>
        </div>
      </div>

      <ul v-if="visiblePlugins.length" class="plugin-list">
        <li v-for="plugin in visiblePlugins" :key="plugin.id" class="plugin-row">
          <div class="plugin-identity">
            <div class="plugin-glyph" :class="{ 'plugin-glyph-imported': plugin.source === 'imported' }">
              <svg v-if="plugin.source === 'built_in'" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18V5m0 13h16M7 13l4-4 4 3 5-6"/></svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14v10H9l-4 3zm3 4h8m-8 3h5"/></svg>
            </div>
            <div class="plugin-title">
              <strong :title="nameOf(plugin)">{{ nameOf(plugin) }}</strong>
              <span :title="descriptionOf(plugin)">{{ descriptionOf(plugin) }}</span>
            </div>
          </div>
          <div class="plugin-metadata">
            <span class="plugin-developer" :title="trans.pluginDeveloper + ': ' + plugin.developer">{{ plugin.developer }}</span>
            <span class="plugin-version">v{{ plugin.version }}</span>
          </div>
          <div class="plugin-row-controls">
            <span class="plugin-status" :class="{ 'plugin-status-on': plugin.enabled }">
              {{ plugin.enabled ? trans.pluginStateEnabled : trans.pluginStateDisabled }}
            </span>
            <button type="button" role="switch" class="plugin-switch" :aria-label="nameOf(plugin)"
              :aria-checked="plugin.enabled" :aria-disabled="busy || !confirmed" @click="toggle(plugin)">
              <span aria-hidden="true"></span>
            </button>
            <details name="plugin-row-menu" class="plugin-menu"
              @keydown.esc.stop="closeMenuFromEvent" @focusout="closeMenuOnBlur">
              <summary class="plugin-icon-button" :title="trans.pluginActions" :aria-label="trans.pluginActions + ': ' + nameOf(plugin)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>
              </summary>
              <div class="plugin-menu-items">
                <button type="button" @click="openPluginDialog(plugin, $event)">{{ trans.pluginDetails }}</button>
                <button v-if="canSwitchPlugin(plugin)" type="button"
                  @click="openPluginDialog(plugin, $event, 'versions')">{{ versionCopy.manage }}</button>
                <button v-if="plugin.id === KOMARI_COMPAT_PACKAGE.id || plugin.id === SERVICE_LINKS_PACKAGE.id || plugin.id === THEME_SYNC_PACKAGE.id" type="button"
                  @click="openPluginDialog(plugin, $event, 'settings')">{{ trans.settings }}</button>
                <button v-if="canRemovePlugin(plugin)" type="button" :disabled="busy || !confirmed"
                  class="plugin-danger-action" @click="openPluginDialog(plugin, $event, 'delete')">{{ trans.pluginRemove }}</button>
              </div>
            </details>
          </div>
        </li>
      </ul>
      <div v-else-if="!hasLoaded && !error" class="plugin-initial-loading" role="status">
        <span class="plugin-spinner" aria-hidden="true"></span>{{ trans.pluginLoading }}
      </div>
      <div v-else-if="hasLoaded && !error" class="plugin-empty" role="status">{{ trans.pluginNoMatches }}</div>
      <div v-if="error" class="plugin-feedback plugin-error plugin-load-error">
        <span role="alert">{{ trans[error] }}</span>
        <button v-if="!hasLoaded || !confirmed" type="button" class="btn" :disabled="busy" @click="load">{{ trans.refresh }}</button>
      </div>
    </div>

    <dialog ref="catalogDialog" class="plugin-dialog plugin-catalog" aria-labelledby="plugin-catalog-heading">
      <div class="plugin-dialog-header">
        <h2 id="plugin-catalog-heading">{{ trans.pluginCatalog }}</h2>
        <button type="button" class="plugin-icon-button" :aria-label="trans.close" @click="catalogDialog.close()">×</button>
      </div>
      <div class="plugin-catalog-toolbar">
        <span class="plugin-subtle">{{ CATALOG_REPO }}</span>
        <button type="button" class="plugin-icon-button plugin-catalog-refresh" :disabled="catalogBusy"
          :aria-label="trans.refresh" :title="trans.refresh" @click="loadCatalog">
          <span v-if="catalogBusy && catalogSource" class="plugin-spinner" aria-hidden="true"></span>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a7 7 0 0 1 12-2l2 6M4 12l2 6a7 7 0 0 0 12-2"/></svg>
        </button>
      </div>
      <span v-if="catalogBusy" class="plugin-catalog-status" role="status">{{ trans.pluginCatalogLoading }}</span>
      <div v-if="catalogBusy && !catalogSource" class="plugin-catalog-loading" aria-hidden="true">
        <span class="plugin-spinner"></span>
      </div>
      <p v-if="catalogError" class="plugin-error" role="alert">{{ trans.pluginCatalogUnavailable }}</p>
      <template v-if="catalogSource">
        <p v-if="catalogSource === 'bundled'" class="plugin-subtle" role="status">{{ trans.pluginCatalogBundled }}</p>
        <ul v-if="catalogEntries.length" class="plugin-catalog-list">
          <li v-for="manifest in catalogEntries" :key="manifest.id" class="plugin-catalog-entry">
            <div>
              <strong>{{ nameOf(manifest) }}</strong>
              <span class="plugin-subtle">{{ manifest.developer }} · v{{ manifest.version }}</span>
              <p>{{ descriptionOf(manifest) }}</p>
            </div>
            <span class="plugin-catalog-actions">
              <span v-if="installedIds.has(manifest.id)" class="plugin-catalog-installed">{{ trans.pluginCatalogInstalled }}</span>
              <button type="button" class="btn" :disabled="catalogBusy || busy || !confirmed" @click="previewCatalogManifest(manifest)">
                {{ trans.pluginCatalogPreview }}
              </button>
            </span>
          </li>
        </ul>
        <p v-else class="plugin-subtle" role="status">{{ trans.pluginCatalogEmpty }}</p>
      </template>
    </dialog>

    <dialog ref="installDialog" class="plugin-dialog" aria-labelledby="plugin-install-heading"
      @cancel="preventCloseWhileBusy" @close="clearInstall" @dragover.prevent @drop.prevent>
      <div class="plugin-dialog-header">
        <h2 id="plugin-install-heading">{{ installDialogTitle }}</h2>
        <button type="button" class="plugin-icon-button" :aria-label="trans.close" :disabled="busy" @click="installDialog.close()">×</button>
      </div>
      <div v-if="!onlineInstall" class="plugin-drop-area" @dragenter.prevent="enterDropzone" @dragleave="leaveDropzone"
        @dragover.prevent="overDropzone" @drop.prevent.stop="dropManifest">
        <input ref="manifestInput" type="file" accept=".json,application/json" hidden @change="selectManifest" />
        <button type="button" class="plugin-dropzone" :class="{ 'plugin-dropzone-active': dragDepth > 0 }"
          :disabled="busy || !confirmed" autofocus @click="manifestInput.click()">
          <span class="plugin-drop-glyph">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-4 4 4-4 4 4M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/></svg>
          </span>
          <span>{{ trans.pluginDropzone }}</span>
        </button>
      </div>
      <PluginPreviewGallery v-if="onlineInstall && preview.images.length" :images="preview.images" :trans="trans" />
      <div v-if="preview" class="plugin-preview">
        <label v-if="onlineInstall && previewVersions.length > 1" class="plugin-release-select">
          <span>{{ versionCopy.select }}</span>
          <select :aria-label="versionCopy.select" :value="preview.manifest.version" :disabled="busy || catalogBusy" @change="selectPreviewVersion($event.target.value)">
            <option v-for="(release, i) in previewVersions" :key="release.version" :value="release.version">
              v{{ release.version }}{{ i === 0 ? ' · ' + versionCopy.latest : '' }}
            </option>
          </select>
        </label>
        <p v-else-if="onlineInstall && catalogVersioned" class="plugin-subtle">{{ versionCopy.only }}</p>
        <strong>{{ nameOf(preview.manifest) }}</strong>
        <p class="plugin-subtle">{{ preview.manifest.developer }} · v{{ preview.manifest.version }}</p>
        <p>{{ descriptionOf(preview.manifest) }}</p>
        <p v-if="preview.manifest.type === ANNOUNCEMENT_TYPE" class="plugin-message">{{ preview.manifest.config.message }}</p>
        <KomariCompatDetails v-if="preview.manifest.id === KOMARI_COMPAT_PACKAGE.id" :copy="komariCopy" />
      </div>
      <p v-if="installError" class="plugin-error" role="alert">{{ pluginErrorText(installError) }}</p>
      <footer class="plugin-import-footer">
        <a v-if="!onlineInstall" class="plugin-example-link" href="/plugin-examples/site-announcement.json" download>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m-4-4 4 4 4-4M5 16v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/></svg>
          {{ trans.pluginExample }}
        </a>
        <div class="plugin-import-actions">
          <button type="button" class="btn" :autofocus="onlineInstall" :disabled="busy" @click="installDialog.close()">{{ previewOnly ? trans.close : trans.cancel }}</button>
          <button v-if="!previewOnly && !confirmed" type="button" class="btn" :disabled="busy" @click="load">{{ trans.refresh }}</button>
          <button v-if="!previewOnly" type="button" class="btn btn-primary" :disabled="!preview || busy || !confirmed" @click="install">{{ trans.pluginInstall }}</button>
        </div>
      </footer>
    </dialog>

    <dialog ref="detailDialog" class="plugin-dialog" aria-labelledby="plugin-detail-heading"
      :aria-describedby="confirmRemove ? 'plugin-delete-description' : undefined"
      @cancel="preventCloseWhileBusy" @close="clearDetails">
      <template v-if="activePlugin">
        <div class="plugin-dialog-header">
          <h2 id="plugin-detail-heading">{{ confirmRemove ? trans.pluginRemove : (editingKomari || editingLinks || editingSync) ? trans.settings : managingVersion ? versionCopy.title : nameOf(activePlugin) }}</h2>
          <button type="button" class="plugin-icon-button" :aria-label="trans.close" :disabled="busy" @click="detailDialog.close()">×</button>
        </div>
        <div v-if="editingSync" class="plugin-detail">
          <p>开启后每 5 分钟检查 Fable 仓库的发布清单。校验或下载失败时继续使用现有主题；关闭后恢复手动设置的主题。</p>
          <p><strong>当前版本：</strong><a v-if="activePlugin.active" :href="activePlugin.active.theme_url" target="_blank" rel="noopener noreferrer">#{{ activePlugin.active.build }}</a><span v-else>尚未同步</span></p>
          <p v-if="activePlugin.paused" role="status">已回退，自动同步暂停。点击「立即同步」可恢复。</p>
          <div class="plugin-heading-actions">
            <button class="btn" type="button" :disabled="busy || !confirmed || !activePlugin.enabled" @click="syncTheme('sync')">立即同步</button>
            <button class="btn" type="button" :disabled="busy || !confirmed || !activePlugin.enabled || activePlugin.paused || !activePlugin.previous || activePlugin.previous.build >= activePlugin.active?.build" @click="syncTheme('rollback')">回退到上一版</button>
            <a class="btn" href="/" target="_blank" rel="noopener noreferrer">打开前台</a>
          </div>
          <div class="theme-sync-webhook">
            <h3>发布推送</h3>
            <p>{{ activePlugin.webhookConfigured ? '已生成密钥' : '未生成密钥' }} · GitHub Actions 发布后可请求立即同步。</p>
            <p><code>POST {{ activePlugin.webhookPath }}</code></p>
            <div v-if="themeHookConfirmation" class="plugin-heading-actions">
              <p>旧密钥将立即失效，配置过的 GitHub Secret 也需要更新。</p>
              <button class="btn" type="button" :disabled="busy" @click="themeHookConfirmation = ''">{{ trans.cancel }}</button>
              <button class="btn btn-red" type="button" :disabled="busy || !confirmed" @click="changeThemeHook(themeHookConfirmation)">{{ themeHookConfirmation === 'revoke_webhook' ? '确认吊销' : '确认重新生成' }}</button>
            </div>
            <div v-else class="plugin-heading-actions">
              <button class="btn" type="button" :disabled="busy || !confirmed" @click="activePlugin.webhookConfigured ? themeHookConfirmation = 'generate_webhook' : changeThemeHook('generate_webhook')">{{ activePlugin.webhookConfigured ? '重新生成' : '生成密钥' }}</button>
              <button v-if="activePlugin.webhookConfigured" class="btn btn-red" type="button" :disabled="busy || !confirmed" @click="themeHookConfirmation = 'revoke_webhook'">吊销密钥</button>
            </div>
            <div v-if="themeHookKey" class="theme-sync-key">
              <label for="theme-sync-key">密钥只显示这一次，请复制到 GitHub Secret。</label>
              <div class="plugin-heading-actions">
                <input id="theme-sync-key" :value="themeHookKey" readonly spellcheck="false" autocomplete="off">
                <button class="btn" type="button" @click="copyThemeHookKey">复制密钥</button>
                <button class="btn" type="button" @click="themeHookKey = ''; themeHookFeedback = ''">隐藏</button>
              </div>
              <p v-if="themeHookFeedback" role="status">{{ themeHookFeedback }}</p>
            </div>
          </div>
          <p v-if="detailError" role="alert" class="plugin-error">{{ themeSyncErrors[detailError] || trans[detailError] }}</p>
        </div>
        <KomariCompatDetails v-else-if="editingKomari" v-model="komariDraft" v-model:allow-any-ip="komariAllowAnyIp"
          :copy="komariCopy" :disabled="busy || !confirmed" :save-label="trans.save"
          :error="detailError === 'komariInvalidAllowlist' ? komariCopy.invalid : trans[detailError]" configurable
          @save="saveKomariSettings" />
        <div v-else-if="editingLinks">
          <p class="plugin-subtle">{{ descriptionOf(activePlugin) }} 仅显示公开节点。</p>
          <label class="service-link-checks-toggle"><input v-model="linkShowChecks" type="checkbox" :disabled="busy || linkNodesLoading" /> 前台允许查看检查详情</label>
          <p class="plugin-subtle">开启后，访客可以查看公开节点的任务名称和最近成功的探测耗时。</p>
          <div v-if="linkNodesLoading" class="plugin-version-loading" role="status" :aria-label="trans.pluginLoading">
            <span class="plugin-spinner" aria-hidden="true"></span>
          </div>
          <p v-else-if="linkNodesError" class="plugin-error" role="alert">{{ pluginErrorText('pluginRequestFailed') }}</p>
          <div v-for="(card, index) in linkDraft" :key="card.draftKey" class="service-link-editor">
            <label>节点
              <span class="service-link-node-select">
                <select v-model="card.nodeId" :disabled="busy || linkNodesLoading">
                  <option value="" disabled>选择节点</option>
                  <option v-if="card.nodeId && !linkNodes.some(node => node.id === card.nodeId)" :value="card.nodeId" disabled>节点已不可公开展示</option>
                  <option v-for="node in linkNodes" :key="node.id" :value="node.id"
                    :disabled="linkDraft.some((entry, i) => i !== index && entry.nodeId === node.id)">{{ node.name }}</option>
                </select>
              </span>
            </label>
            <label>卡片名称<input v-model.trim="card.name" maxlength="60" placeholder="默认使用节点名称" :disabled="busy" /></label>
            <div class="service-link-row-actions">
              <button type="button" class="btn service-link-order-button" :aria-label="`上移第 ${index + 1} 张链路卡片`" title="上移"
                :disabled="busy || linkNodesLoading || index === 0" @click="moveLinkCard(index, -1)">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg>
              </button>
              <button type="button" class="btn service-link-order-button" :aria-label="`下移第 ${index + 1} 张链路卡片`" title="下移"
                :disabled="busy || linkNodesLoading || index === linkDraft.length - 1" @click="moveLinkCard(index, 1)">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
              </button>
              <button type="button" class="btn" :disabled="busy" @click="linkDraft.splice(index, 1)">移除卡片</button>
            </div>
            <ServiceLinkChecks :card="card" :nodes="linkNodes" :tasks="linkTasks" :disabled="busy || linkNodesLoading" @update="value => linkDraft[index] = value" />
          </div>
          <button type="button" class="btn" :disabled="busy || linkNodesLoading || linkDraft.length >= Math.min(24, linkNodes.length)"
            @click="linkDraft.push(makeLinkDraft())">＋ 添加链路</button>
        </div>
        <div v-else-if="managingVersion" class="plugin-version-panel">
          <p><strong>{{ nameOf(activePlugin) }}</strong></p>
          <p>{{ versionCopy.current }}：<strong>v{{ activePlugin.version }}</strong></p>
          <p>{{ versionCopy.manual }}</p>
          <p v-if="catalogSource === 'bundled'" class="plugin-subtle">{{ trans.pluginCatalogBundled }}</p>
          <div v-if="catalogBusy" class="plugin-version-loading" role="status" :aria-label="trans.pluginCatalogLoading">
            <span class="plugin-spinner" aria-hidden="true"></span>
          </div>
          <p v-else-if="catalogError" class="plugin-error" role="alert">{{ trans.pluginCatalogUnavailable }}</p>
          <p v-else-if="!managedReleases.length" class="plugin-subtle">{{ versionCopy.unavailable }}</p>
          <template v-else>
            <p v-if="latestManaged.version === activePlugin.version" class="plugin-subtle">{{ versionCopy.unchanged }}</p>
            <button v-if="hasUpdate" class="btn btn-primary" type="button" :disabled="busy || !confirmed"
              @click="switchVersion(latestManaged)">{{ versionCopy.update }} · v{{ latestManaged.version }}</button>
            <div v-if="managedReleases.some(item => item.version !== activePlugin.version)" class="plugin-version-switch">
              <label class="plugin-release-select">
                <span>{{ versionCopy.select }}</span>
                <select v-model="versionChoice" :aria-label="versionCopy.select" :disabled="busy || !confirmed">
                  <option disabled value="">{{ versionCopy.select }}</option>
                  <option v-for="(release, i) in managedReleases" :key="release.version" :value="release.version"
                    :disabled="release.version === activePlugin.version">
                    v{{ release.version }}{{ i === 0 ? ' · ' + versionCopy.latest : '' }}
                  </option>
                </select>
              </label>
              <button class="btn" type="button" :disabled="!selectedManaged || busy || !confirmed"
                @click="switchVersion(selectedManaged)">{{ versionCopy.apply }}</button>
            </div>
          </template>
        </div>
        <div v-else-if="!confirmRemove">
          <p class="plugin-subtle">{{ trans.pluginDeveloper }}：{{ activePlugin.developer }} · v{{ activePlugin.version }}</p>
          <p>{{ descriptionOf(activePlugin) }}</p>
          <p v-if="activePlugin.id === HISTORY_PACKAGE.id && activePlugin.removable === true && activePlugin.version === HISTORY_PACKAGE.version">
            <a :href="HISTORY_PACKAGE_URL" :download="HISTORY_PACKAGE_FILE">{{ trans.pluginExportPackage }}</a>
          </p>
          <p v-if="activePlugin.id === SERVICE_LINKS_PACKAGE.id">
            <a :href="SERVICE_LINKS_PACKAGE_URL" download>{{ trans.pluginExportPackage }}</a>
          </p>
          <p v-if="activePlugin.source === 'imported'" class="plugin-message">{{ activePlugin.config.message }}</p>
          <KomariCompatDetails v-if="activePlugin.id === KOMARI_COMPAT_PACKAGE.id" :copy="komariCopy" />
        </div>
        <div v-else id="plugin-delete-description">
          <p><strong>{{ nameOf(activePlugin) }}</strong></p>
          <p>{{ activePlugin.id === HISTORY_PACKAGE.id ? trans.pluginHistoryRemoveConfirm : trans.pluginRemoveConfirm }}</p>
        </div>
        <ServiceLinkSubscriptions v-if="editingLinks" :selected-api-index="selectedApiIndex" :enabled="activePlugin.enabled" :nodes="linkNodes" :nodes-loading="linkNodesLoading" @notify="emit('notify', $event)" />
        <ServiceLinkTrafficPools v-if="editingLinks" :selected-api-index="selectedApiIndex" :nodes="linkNodes" :cards="activePlugin.cards" />
        <p v-if="detailError && !editingKomari && !editingSync"
          class="plugin-error" role="alert">{{ pluginErrorText(detailError) }}</p>
        <div class="plugin-dialog-actions plugin-dialog-footer">
          <button type="button" class="btn" :autofocus="confirmRemove" :disabled="busy"
            @click="detailDialog.close()">{{ confirmRemove ? trans.cancel : trans.close }}</button>
          <button v-if="!confirmed" type="button" class="btn" :disabled="busy" @click="load">{{ trans.refresh }}</button>
          <button v-else-if="managingVersion" type="button" class="btn" :disabled="catalogBusy || busy"
            @click="loadCatalog">{{ trans.refresh }}</button>
          <button v-if="editingLinks" type="button" class="btn btn-primary"
            :disabled="busy || !confirmed || linkNodesLoading || linkNodesError || !validLinkDraft"
            @click="saveLinkSettings">{{ trans.save }}</button>
          <button v-if="confirmRemove" type="button" class="btn btn-red" :disabled="busy || !confirmed"
            @click="deletePlugin(activePlugin)">{{ trans.pluginRemove }}</button>
        </div>
      </template>
    </dialog>
  </section>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import ServiceLinkTrafficPools from './ServiceLinkTrafficPools.vue'
import ServiceLinkSubscriptions from './ServiceLinkSubscriptions.vue'
import { adminApi } from '../../../utils/api'
import { getLanguage } from '../../../utils/i18n.js'
import { CATALOG_REPO } from '../../../../plugins/store/catalog.js'
import { parsePluginCatalog, previewImagePath } from '../../../../plugins/store/catalog-schema.js'
import PluginPreviewGallery from './PluginPreviewGallery.vue'
import KomariCompatDetails from './KomariCompatDetails.vue'
import { komariCompatCopy } from './komariCompatCopy.js'
import ServiceLinkChecks from './ServiceLinkChecks.vue'
import { pluginVersionCopy } from './pluginVersionCopy.js'
import { HISTORY_PACKAGE, HISTORY_PACKAGE_FILE, HISTORY_PACKAGE_URL } from '../../../../plugins/advancedHistory/package.js'
import { SERVICE_LINKS_PACKAGE, SERVICE_LINKS_PACKAGE_URL } from '../../../../plugins/serviceLinks/package.js'
import { THEME_SYNC_PACKAGE } from "../../../../plugins/themeSync/package.js"
import { KOMARI_COMPAT_PACKAGE } from '../../../../plugins/komariCompat/package.js'
import { ANNOUNCEMENT_TYPE, MAX_MANIFEST_BYTES, parsePluginManifest } from '../../../../plugins/store/manifest.js'
import { canRemovePlugin, comparePluginVersions, filterAndSortPlugins, groupPluginReleases } from './pluginList.js'

const props = defineProps({
  trans: { type: Object, required: true },
  selectedApiIndex: { type: Number, required: true }
})
const emit = defineEmits(['notify'])

const panel = ref(null)
const searchInput = ref(null)
const plugins = ref([])
const query = ref('')
const filter = ref('all')
const sort = ref('default')
const installDialog = ref(null)
const catalogDialog = ref(null)
const catalogPackages = ref([])
const catalogGroups = computed(() => groupPluginReleases(catalogPackages.value))
const catalogEntries = computed(() => [...catalogGroups.value.values()].map(releases => releases[0]))
const catalogVersioned = ref(false)
const catalogPreviews = ref([])
const catalogSource = ref('')
const catalogBusy = ref(false)
const catalogError = ref(false)
const installedIds = computed(() => new Set(plugins.value.map(plugin => plugin.id)))
const manifestInput = ref(null)
const dragDepth = ref(0)
const detailDialog = ref(null)
const activePlugin = ref(null)
const confirmRemove = ref(false)
const preview = ref(null)
const onlineInstall = computed(() => preview.value?.source === 'catalog')
const previewOnly = computed(() => onlineInstall.value && installedIds.value.has(preview.value.manifest.id))
const installDialogTitle = computed(() => props.trans[
  previewOnly.value ? 'pluginPreviewTitle' : onlineInstall.value ? 'pluginOnlineInstall' : 'pluginImport'
])
const error = ref('')
const installError = ref('')
const detailError = ref('')
const komariDraft = ref('')
const komariAllowAnyIp = ref(false)
const editingKomari = ref(false)
const editingSync = ref(false)
const themeHookKey = ref('')
const themeHookFeedback = ref('')
const themeHookConfirmation = ref('')
const themeSyncErrors = {
  themeSyncUnavailable: '版本校验或下载失败，当前主题未切换。',
  themeSyncChanged: '主题状态已变化，请刷新后重试。',
  themeSyncDisabled: '请先启用主题同步。'
}
const editingLinks = ref(false)
const linkDraft = ref([])
const validLinkDraft = computed(() => linkDraft.value.every(card => linkNodes.value.some(node => node.id === card.nodeId)))
let linkDraftKey = 0
const makeLinkDraft = (card = { nodeId: '', name: '' }) => ({ ...card, draftKey: ++linkDraftKey })
function moveLinkCard(index, step) {
  const target = index + step
  if (busy.value || linkNodesLoading.value || target < 0 || target >= linkDraft.value.length) return
  const cards = linkDraft.value.slice()
  const [card] = cards.splice(index, 1)
  cards.splice(target, 0, card)
  linkDraft.value = cards
}
const linkNodes = ref([])
const linkTasks = ref([])
const linkShowChecks = ref(false)
const linkNodesLoading = ref(false)
const linkNodesError = ref(false)
let linkNodesRequest = 0
async function loadLinkNodes() {
  const request = ++linkNodesRequest
  linkNodesLoading.value = true
  linkNodesError.value = false
  try {
    const result = await adminApi({ action: 'get_service_link_nodes' }, props.selectedApiIndex)
    if (result.error || !Array.isArray(result.data?.nodes)) throw new Error('Node list unavailable')
    if (request === linkNodesRequest) { linkNodes.value = result.data.nodes; linkTasks.value = result.data.tasks ?? [] }
  } catch {
    if (request === linkNodesRequest) linkNodesError.value = true
  } finally {
    if (request === linkNodesRequest) linkNodesLoading.value = false
  }
}
const managingVersion = ref(false)
const versionChoice = ref('')
const komariCopy = computed(() => komariCompatCopy(getLanguage()))
const versionCopy = computed(() => pluginVersionCopy(getLanguage()))
const previewVersions = computed(() => catalogGroups.value.get(preview.value?.manifest.id) ?? [])
const canSwitchPlugin = plugin => plugin?.source === 'built_in' || plugin?.store_managed === true
const managedReleases = computed(() => {
  if (!catalogVersioned.value || !activePlugin.value || !canSwitchPlugin(activePlugin.value)) return []
  return (catalogGroups.value.get(activePlugin.value.id) ?? [])
    .filter(release => release.developer === activePlugin.value.developer && release.type === activePlugin.value.type)
})
const latestManaged = computed(() => managedReleases.value[0])
const selectedManaged = computed(() => managedReleases.value.find(release => release.version === versionChoice.value))
const hasUpdate = computed(() => latestManaged.value && comparePluginVersions(latestManaged.value.version, activePlugin.value.version) > 0)
const busy = ref(false)
const confirmed = ref(false)
const hasLoaded = ref(false)
let rowMenuFocus = null

const knownErrors = ['pluginInvalidManifest', 'pluginAlreadyInstalled', 'pluginStoreFull', 'pluginNotInstalled', 'pluginInvalidState', 'komariInvalidAllowlist',
  'pluginVersionUnavailable', 'pluginVersionChanged', 'pluginNotStoreManaged', 'pluginCatalogUnavailable', ...Object.keys(themeSyncErrors)]
const pluginErrorText = error => versionCopy.value[error] || props.trans[error]
const nameOf = plugin => plugin.id === KOMARI_COMPAT_PACKAGE.id ? komariCopy.value.name
  : plugin.id === HISTORY_PACKAGE.id ? props.trans.advancedHistoryName : plugin.name
const descriptionOf = plugin => plugin.id === KOMARI_COMPAT_PACKAGE.id ? komariCopy.value.description
  : plugin.id === HISTORY_PACKAGE.id ? props.trans.advancedHistoryHelp : plugin.description
const visiblePlugins = computed(() => filterAndSortPlugins(plugins.value, {
  query: query.value, status: filter.value, sort: sort.value, nameOf, descriptionOf
}))

async function openInstall() {
  // Render only the controls for this entry point before the modal chooses its focus target.
  await nextTick()
  installDialog.value?.showModal()
}

function openLocalInstall() {
  clearInstall()
  void openInstall()
}

function openCatalog() {
  if (busy.value || !confirmed.value) return
  catalogDialog.value.showModal()
  void loadCatalog()
}

async function loadCatalog() {
  if (catalogBusy.value) return
  catalogBusy.value = true
  catalogError.value = false
  try {
    const [result] = await Promise.all([
      adminApi({ action: 'get_plugin_catalog', catalog_version: 4, include_bundled_theme_sync: true }, props.selectedApiIndex),
      reload()
    ])
    const { source, packages, previews = [], catalog_version } = result.data ?? {}
    if (result.error || !['github', 'bundled'].includes(source) || !Array.isArray(packages)) throw new Error()
    const versioned = catalog_version === 4
    const catalog = parsePluginCatalog(JSON.stringify({ catalog_version: versioned ? 4 : 3, packages, previews }))
    if (!catalog) throw new Error()
    catalogPackages.value = catalog.packages
    catalogVersioned.value = versioned
    catalogPreviews.value = catalog.previews
    catalogSource.value = source
  } catch {
    catalogPackages.value = []
    catalogVersioned.value = false
    catalogPreviews.value = []
    catalogSource.value = ''
    catalogError.value = true
  } finally {
    catalogBusy.value = false
  }
}

function selectPreviewVersion(version) {
  const manifest = previewVersions.value.find(item => item.version === version)
  if (!manifest || !preview.value) return
  preview.value = { ...preview.value, raw: JSON.stringify(manifest), manifest }
  installError.value = ''
}

function previewCatalogManifest(entry) {
  if (catalogBusy.value || busy.value || !confirmed.value) return
  const raw = JSON.stringify(entry)
  const manifest = parsePluginManifest(raw)
  if (!manifest) {
    catalogError.value = true
    return
  }
  const media = catalogPreviews.value.find(entry => entry.id === manifest.id)?.images ?? []
  const images = media.map(image => ({
    src: previewImagePath(manifest.id, image.file), alt: image.alt
  })).filter(image => image.src)
  preview.value = { raw, manifest, source: 'catalog', images }
  installError.value = ''
  void openInstall()
}

function preventCloseWhileBusy(event) {
  if (busy.value) event.preventDefault()
}

function closeMenuFromEvent(event) {
  const menu = event.currentTarget
  if (!menu.open) return
  menu.open = false
  menu.querySelector('summary')?.focus()
}

function closeMenuOnOutsidePointer(event) {
  for (const menu of panel.value?.querySelectorAll('details[open]') ?? []) {
    if (!menu.contains(event.target)) menu.open = false
  }
}

function closeMenuOnBlur(event) {
  const menu = event.currentTarget
  if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false
}

async function openPluginDialog(plugin, event, action = 'details') {
  const removing = action === 'delete'
  if (removing && (!canRemovePlugin(plugin) || busy.value || !confirmed.value)) return
  const menu = event.currentTarget.closest('details')
  rowMenuFocus = menu.querySelector('summary')
  menu.open = false
  activePlugin.value = plugin
  komariDraft.value = Array.isArray(plugin.allowlist) ? plugin.allowlist.join('\n') : ''
  komariAllowAnyIp.value = plugin.allowAnyIp === true
  editingKomari.value = action === 'settings' && plugin.id === KOMARI_COMPAT_PACKAGE.id
  editingLinks.value = action === 'settings' && plugin.id === SERVICE_LINKS_PACKAGE.id
  editingSync.value = action === 'settings' && plugin.id === THEME_SYNC_PACKAGE.id
  if (editingLinks.value) {
    linkShowChecks.value = plugin.showChecks === true
    linkDraft.value = (plugin.cards ?? []).map(makeLinkDraft)
    void loadLinkNodes()
  }
  managingVersion.value = action === 'versions'
  versionChoice.value = ''
  confirmRemove.value = removing
  await nextTick()
  detailDialog.value?.showModal()
  if (managingVersion.value) void loadCatalog()
}

function clearInstall() {
  dragDepth.value = 0
  preview.value = null
  installError.value = ''
}

function clearDetails() {
  activePlugin.value = null
  confirmRemove.value = false
  detailError.value = ''
  komariDraft.value = ''
  komariAllowAnyIp.value = false
  editingKomari.value = false
  editingLinks.value = false
  editingSync.value = false
  themeHookKey.value = themeHookFeedback.value = themeHookConfirmation.value = ''
  linkDraft.value = []
  linkNodes.value = []
  linkTasks.value = []
  linkShowChecks.value = false
  ++linkNodesRequest
  managingVersion.value = false
  versionChoice.value = ''
  if (rowMenuFocus?.isConnected) rowMenuFocus.focus()
  else searchInput.value?.focus()
  rowMenuFocus = null
}

async function reload() {
  const result = await adminApi({ action: 'get_plugins' }, props.selectedApiIndex)
  if (result.error || !Array.isArray(result.data?.plugins)) throw new Error('Unconfirmed plugin state')
  plugins.value = result.data.plugins
  if ((managingVersion.value || editingSync.value) && activePlugin.value) {
    const updated = plugins.value.find(p => p.id === activePlugin.value.id)
    if (updated) activePlugin.value = updated
    else detailDialog.value?.close()
  }
  confirmed.value = true
  hasLoaded.value = true
}

async function load() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await reload()
    if (installError.value === 'pluginRequestFailed') installError.value = ''
    if (detailError.value === 'pluginRequestFailed') detailError.value = ''
  } catch {
    if (installDialog.value?.open) installError.value = 'pluginRequestFailed'
    else if (detailDialog.value?.open) detailError.value = 'pluginRequestFailed'
    else error.value = 'pluginRequestFailed'
  } finally {
    busy.value = false
  }
}

function isFileDrag(event) {
  return event.dataTransfer?.types.includes('Files')
}

function enterDropzone(event) {
  if (isFileDrag(event) && !busy.value && confirmed.value) dragDepth.value++
}

function leaveDropzone() {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function overDropzone(event) {
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = isFileDrag(event) && !busy.value && confirmed.value ? 'copy' : 'none'
  }
}

function dropManifest(event) {
  dragDepth.value = 0
  if (isFileDrag(event)) void previewManifest(event.dataTransfer.files)
}

function selectManifest(event) {
  const input = event.target
  if (input.files?.length) void previewManifest(input.files)
  input.value = ''
}

async function previewManifest(files) {
  if (busy.value || !confirmed.value) return
  installError.value = ''
  preview.value = null
  const file = files?.length === 1 ? files[0] : null
  if (!file || !/\.json$/i.test(file.name) || file.size > MAX_MANIFEST_BYTES) {
    installError.value = 'pluginInvalidManifest'
    return
  }
  busy.value = true
  try {
    const raw = await file.text()
    const manifest = parsePluginManifest(raw)
    if (!manifest) throw new Error()
    preview.value = { raw, manifest }
  } catch {
    installError.value = 'pluginInvalidManifest'
  } finally {
    busy.value = false
  }
}

async function mutate(body, { errorTarget = error, success, successMessage, onSuccess, onResponse } = {}) {
  if (busy.value || !confirmed.value) return
  busy.value = true
  errorTarget.value = ''
  try {
    const result = await adminApi(body, props.selectedApiIndex)
    if (result.error || !result.data) {
      if (knownErrors.includes(result.error)) {
        if (result.status === 409 || result.status === 404) await reload()
        errorTarget.value = result.error
        return
      }
      throw new Error('Unconfirmed write')
    }
    onResponse?.(result.data)
    await reload()
    onSuccess?.()
    if (success || successMessage) emit('notify', { type: 'success', message: successMessage || props.trans[success] })
  } catch {
    // The write may have succeeded even if the response was lost. Reload before retrying.
    confirmed.value = false
    errorTarget.value = 'pluginRequestFailed'
  } finally {
    busy.value = false
  }
}

const install = () => preview.value && !previewOnly.value && mutate(onlineInstall.value && catalogVersioned.value ? {
  action: 'install_store_plugin', id: preview.value.manifest.id, version: preview.value.manifest.version, manifest: preview.value.raw
} : { action: 'install_plugin', manifest: preview.value.raw }, {
  success: 'pluginInstalled',
  errorTarget: installError,
  onSuccess: () => {
    // Show the newly installed (disabled) row even if a previous filter only showed enabled rows.
    query.value = ''
    filter.value = 'all'
    installDialog.value?.close()
    if (!catalogDialog.value?.open) searchInput.value?.focus()
  }
})
function switchVersion(release) {
  if (!release || !activePlugin.value || release.version === activePlugin.value.version || catalogBusy.value) return
  return mutate({
    action: 'set_plugin_version', id: activePlugin.value.id, version: release.version,
    expected_version: activePlugin.value.version, manifest: JSON.stringify(release)
  }, {
    errorTarget: detailError,
    successMessage: versionCopy.value.updated,
    onSuccess: () => { versionChoice.value = '' }
  })
}
const toggle = plugin => mutate(plugin.source === 'built_in'
  ? { action: plugin.id === KOMARI_COMPAT_PACKAGE.id ? 'set_komari_compat' : plugin.id === SERVICE_LINKS_PACKAGE.id ? 'set_service_links' : plugin.id === THEME_SYNC_PACKAGE.id ? 'set_theme_sync' : 'set_advanced_history', enabled: !plugin.enabled }
  : { action: 'set_imported_plugin', id: plugin.id, enabled: !plugin.enabled }, {
  onSuccess: () => {
    if (!visiblePlugins.value.some(row => row.id === plugin.id)) searchInput.value?.focus()
  }
})
const syncTheme = mode => mutate({ action: 'set_theme_sync', mode,
  ...(mode === 'rollback' && { expected_active: activePlugin.value?.active?.commit,
    expected_previous: activePlugin.value?.previous?.commit }) }, {
  errorTarget: detailError,
  successMessage: mode === 'rollback' ? '已回退并暂停自动同步' : '主题同步检查完成',
})
function changeThemeHook(mode) {
  themeHookKey.value = themeHookFeedback.value = themeHookConfirmation.value = ''
  return mutate({action:'set_theme_sync',mode}, {
    errorTarget: detailError,
    onResponse: data => {
      if (data.plugin && editingSync.value) activePlugin.value = data.plugin
      if (typeof data.webhookKey === 'string' && editingSync.value) themeHookKey.value = data.webhookKey
    },
    successMessage: mode === 'revoke_webhook' ? '已吊销发布推送密钥' : '已生成发布推送密钥'
  })
}
async function copyThemeHookKey() {
  try {
    await navigator.clipboard.writeText(themeHookKey.value)
    themeHookFeedback.value = '已复制'
  } catch {
    themeHookFeedback.value = '无法自动复制，请选中密钥手动复制。'
  }
}
const saveLinkSettings = () => mutate(
  { action: 'set_service_links', cards: linkDraft.value.map(({ draftKey, ...card }) => card), showChecks: linkShowChecks.value },
  { errorTarget: detailError, success: 'saveSuccess' }
)
const saveKomariSettings = () => mutate({
  action: 'set_komari_compat',
  allowAnyIp: komariAllowAnyIp.value,
  ...(!komariAllowAnyIp.value && { allowlist: komariDraft.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) })
}, {
  errorTarget: detailError,
  success: 'saveSuccess',
  onSuccess: () => {
    const current = plugins.value.find(plugin => plugin.id === KOMARI_COMPAT_PACKAGE.id)
    if (current) {
      activePlugin.value = current
      komariDraft.value = current.allowlist.join('\n')
      komariAllowAnyIp.value = current.allowAnyIp === true
    }
  }
})
function deletePlugin(plugin) {
  if (!confirmRemove.value || !canRemovePlugin(plugin)) return
  return mutate({ action: 'remove_plugin', id: plugin.id }, {
    success: 'pluginRemoved',
    errorTarget: detailError,
    onSuccess: () => detailDialog.value?.close()
  })
}

onMounted(() => {
  document.addEventListener('pointerdown', closeMenuOnOutsidePointer)
  void load()
})
onUnmounted(() => document.removeEventListener('pointerdown', closeMenuOnOutsidePointer))
</script>

<style scoped src="./plugins-panel.css"></style>
