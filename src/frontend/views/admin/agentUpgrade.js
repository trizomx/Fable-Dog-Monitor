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
