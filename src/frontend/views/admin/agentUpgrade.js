const en = {
  title: 'Update Agent', current: 'Running version', target: 'Available version',
  close: 'Close', retry: 'Try again', unavailable: 'Could not check the update status.', notReady: 'The node is no longer ready to update.',
  setup: 'This node has not enabled panel updates or has not checked in recently. Use Fable Dog Agent and its management script version 1.1.5h or later, then run as root:',
  restart: 'Updates the Agent and matching management script on this node, then briefly restarts the Agent. There are no scheduled updates.',
  newest: 'No newer published version is available.', queued: 'Waiting for the Agent to pick up the update.',
  running: 'The Agent is updating. Waiting for the new version to report metrics.',
  succeeded: 'Agent update succeeded.', failed: 'The update failed. Check the Agent logs before retrying.',
  unsupported: 'This installation does not support panel updates.', expired: 'The update timed out; no success report was received.',
}
const simplified = {
  title: '更新 Agent', current: '运行版本', target: '可用版本',
  close: '关闭', retry: '重试', unavailable: '暂时无法获取更新状态。', notReady: '节点暂未就绪。',
  setup: '节点尚未开启面板更新，或最近未连接面板。请先将 Agent 和管理脚本手动更新到 1.1.5h 或更新版本，再以 root 执行：',
  restart: '此节点的 Agent 和管理脚本将一起更新，期间会短暂重启 Agent。不会启用定时更新。',
  newest: '暂无更新版本。', queued: '等待 Agent 领取更新任务。',
  running: 'Agent 正在更新，等待新版本重新上报。',
  succeeded: 'Agent 更新成功。', failed: 'Agent 更新失败，请查看节点日志后重试。',
  unsupported: '此安装方式不支持面板更新。', expired: '已超时，未收到更新成功的回报。',
}
const traditional = {
  title: '更新 Agent', current: '執行版本', target: '可用版本',
  close: '關閉', retry: '重試', unavailable: '暫時無法取得更新狀態。', notReady: '節點尚未就緒。',
  setup: '節點尚未開啟面板更新，或最近未連線至面板。請先將 Agent 和管理指令碼手動更新至 1.1.5h 或更新版本，再以 root 執行：',
  restart: '此節點的 Agent 和管理指令碼會一起更新，期間會短暫重新啟動 Agent。不會啟用排程更新。',
  newest: '暫無更新版本。', queued: '等待 Agent 領取更新任務。',
  running: 'Agent 正在更新，等待新版本重新回報。',
  succeeded: 'Agent 更新成功。', failed: 'Agent 更新失敗，請查看節點日誌後重試。',
  unsupported: '此安裝方式不支援面板更新。', expired: '已逾時，未收到更新成功的回報。',
}
export const agentUpgradeLabels = (lang) => lang === 'zh-TW' ? traditional : lang?.startsWith('zh') ? simplified : en
export const isPendingAgentUpgrade = job => job?.state === 'queued' || job?.state === 'running'

export function displayedAgentUpgradeJob(status) {
  const job = status?.job
  if (!job || isPendingAgentUpgrade(job)) return job ?? null
  // The server retains the last receipt across releases and after a node
  // rolls back. A terminal receipt is not the state of a different target.
  if (job.target_version && status.target_version && job.target_version !== status.target_version) return null
  if (job.state === 'succeeded' && (!job.target_version || status.current_version !== job.target_version)) return null
  return job
}


const batchText = {
  zh: {
    title: '批量更新 Agent', count: '已选 {count} 个节点', available: '{count} 个可以更新', ready: '可以更新',
    checking: '正在检查更新资格', confirm: '下发更新（{count}）', already: '已有更新任务',
    skipped: '未授权或最近未连接', uncertain: '结果未确认，请刷新状态', refresh: '刷新状态',
    recent: '查看上次批量更新', cleared: '状态暂不可用', queued: '等待领取', running: '更新中',
    succeeded: '更新成功', failed: '更新失败', expired: '已超时', unsupported: '安装方式不支持',
    submitted: '已下发 {count} 个，升级结果以下方状态为准。'
  },
  tw: {
    title: '批次更新 Agent', count: '已選 {count} 個節點', available: '{count} 個可更新', ready: '可更新',
    checking: '正在檢查更新資格', confirm: '下發更新（{count}）', already: '已有更新工作',
    skipped: '未授權或最近未連線', uncertain: '結果尚未確認，請重新整理狀態', refresh: '重新整理狀態',
    recent: '查看上次批次更新', cleared: '暫時無法取得狀態', queued: '等待領取', running: '更新中',
    succeeded: '更新成功', failed: '更新失敗', expired: '已逾時', unsupported: '安裝方式不支援',
    submitted: '已下發 {count} 個，升級結果以下方狀態為準。'
  },
  en: {
    title: 'Batch update Agent', count: '{count} nodes selected', available: '{count} eligible', ready: 'Ready',
    checking: 'Checking eligibility', confirm: 'Queue updates ({count})', already: 'Update already pending',
    skipped: 'Not authorized or not recently connected', uncertain: 'Outcome unknown; refresh status', refresh: 'Refresh status',
    recent: 'View previous batch', cleared: 'Status unavailable', queued: 'Waiting for Agent', running: 'Updating',
    succeeded: 'Updated', failed: 'Update failed', expired: 'Timed out', unsupported: 'Installation not supported',
    submitted: '{count} update jobs queued. See individual results below.'
  }
}

export const agentBatchUpgradeLabels = lang => lang === 'zh-TW' ? batchText.tw : lang?.startsWith('zh') ? batchText.zh : batchText.en

export function selectedAgentUpgradeNodes(servers, selectedIds) {
  const ids = new Set(selectedIds)
  return servers.filter(node => ids.delete(node.id)).map(node => ({
    id: node.id, name: node.name || node.id, version: node.agent_version || ''
  }))
}

export const canQueueBatchAgent = row =>
  ['ready', 'failed', 'expired', 'unsupported'].includes(row.phase) && row.status?.can_queue === true && !isPendingAgentUpgrade(row.status.job)

export function batchAgentTarget(status) {
  return displayedAgentUpgradeJob(status)?.target_version || status?.target_version || ''
}

export function batchAgentStatus(status) {
  if (isPendingAgentUpgrade(status.job)) return 'already'
  const job = displayedAgentUpgradeJob(status)
  if (job?.state) return job.state
  if (status.can_queue) return 'ready'
  return status.ready ? 'newest' : 'skipped'
}

// Limit simultaneous requests against the existing per-node API. A failure
// on one node must not cancel the rest or trigger an automatic retry.
export async function runAgentUpgradeBatch(rows, worker, isCurrent = () => true) {
  let cursor = 0
  async function slot() {
    while (cursor < rows.length && isCurrent()) {
      const row = rows[cursor++]
      try { await worker(row) } catch { /* row handlers report their own errors */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, rows.length) }, slot))
}
