const en = {
  remote:'Uninstall Agent and delete node', manual:'Manual uninstall / panel-only deletion',
  scope:'The panel removes this node only after the Agent confirms successful uninstall. The choice below applies to local Agent data, not data on the panel.',
  pair:'Pair this installation', pairHow:'Run once as root on this Linux node with the latest Fable Agent and manager, then paste the code here:',
  repair:'Re-pair this installation', lastVerified:'Last verified check-in:', claimRequired:'Deletion still waits for the Agent to accept.',
  pairCode:'Installation pairing code', waiting:'Waiting for the paired Agent to check in. If it is offline or outdated, no removal is performed.',
  localData:'Local Agent data', keep:'Keep settings, SQLite history and manager',
  purge:'Permanently delete Agent settings, local history and manager',
  typeName:'To confirm, type the exact node name:', queue:'Start remote uninstall',
  jobId:'Task ID', cancel:'Cancel queued uninstall', cancelled:'Uninstall was cancelled before execution.', queued:'Waiting for Agent to accept', running:'Accepted by Agent; waiting for its final receipt',
  succeeded:'Agent uninstall confirmed. The panel node was removed.',
  failed:'The Agent could not verify a complete uninstall. The node was not removed. ',
  interrupted:'The Agent helper was interrupted. Check the installation locally.',
  expired:'The Agent never accepted the request before it expired. The node was not removed.',
  agentUninstallUnavailable:'Could not check the uninstall status; no result is assumed.',
  agentUninstallNotReady:'The paired Agent is not responding.', agentUninstallBusy:'A node operation is already in progress.',
  agentUninstallInvalidPairCode:'Invalid pairing code.', agentUninstallPairCodeInUse:'This code was used for another or already removed installation.'
}
const zh = {
  remote:'卸载 Agent 并删除节点', manual:'手动卸载 / 仅删除面板节点',
  scope:'收到 Agent 卸载成功的回执后，后台才删除这个节点。下方选项只影响本机 Agent 数据，不代表保留后台节点数据。',
  pair:'配对本机安装', pairHow:'在这台 Linux 节点升级 Fable Agent 和管理脚本后，以 root 运行一次并粘贴配对码：',
  repair:'重新配对本机安装', lastVerified:'最近验证上线：', claimRequired:'下发后仍需等待 Agent 主动接收。',
  pairCode:'本机配对码', waiting:'等待配对的 Agent 响应。离线或旧版 Agent 不会执行删除。',
  localData:'本机 Agent 数据', keep:'保留配置、SQLite 历史和管理脚本',
  purge:'永久删除 Agent 配置、本地历史和管理脚本',
  typeName:'请输入完整节点名称确认：', queue:'开始远程卸载',
  jobId:'任务编号', cancel:'取消排队', cancelled:'还没开始卸载，任务已取消。', queued:'等待 Agent 接收', running:'Agent 已接收，等待最终回执',
  succeeded:'已确认 Agent 卸载成功，后台节点已删除。',
  failed:'未能确认 Agent 完整卸载，后台节点未删除。', interrupted:'执行过程被中断，请在节点本机检查。',
  expired:'Agent 未在有效期内接收，后台节点未删除。',
  agentUninstallUnavailable:'暂时无法查询卸载状态，不会视为成功。',
  agentUninstallNotReady:'配对的 Agent 尚未响应。', agentUninstallBusy:'该节点已有正在进行的操作。',
  agentUninstallInvalidPairCode:'配对码无效。', agentUninstallPairCodeInUse:'该配对码已用于其他安装或已卸载的安装。'
}
const tw = {
  remote:'解除安裝 Agent 並刪除節點', manual:'手動解除安裝 / 僅刪除面板節點',
  scope:'收到 Agent 解除安裝成功的回執後，後台才刪除此節點。下方選項只影響本機 Agent 資料，不代表保留後台節點資料。',
  pair:'配對本機安裝', pairHow:'在這台 Linux 節點更新 Fable Agent 和管理指令碼後，以 root 執行一次並貼上配對碼：',
  repair:'重新配對本機安裝', lastVerified:'最近驗證上線：', claimRequired:'下發後仍需等待 Agent 主動接收。',
  pairCode:'本機配對碼', waiting:'等待配對的 Agent 回應。離線或舊版 Agent 不會執行刪除。',
  localData:'本機 Agent 資料', keep:'保留設定、SQLite 歷史和管理指令碼',
  purge:'永久刪除 Agent 設定、本機歷史和管理指令碼',
  typeName:'請輸入完整節點名稱確認：', queue:'開始遠端解除安裝',
  jobId:'工作編號', cancel:'取消排隊', cancelled:'尚未開始解除安裝，工作已取消。', queued:'等待 Agent 接收', running:'Agent 已接收，等待最終回執',
  succeeded:'已確認 Agent 解除安裝成功，後台節點已刪除。',
  failed:'未能確認 Agent 完整解除安裝，後台節點未刪除。', interrupted:'執行程序中斷，請在節點本機檢查。',
  expired:'Agent 未在期限內接收，後台節點未刪除。',
  agentUninstallUnavailable:'暫時無法查詢解除安裝狀態，不會視為成功。',
  agentUninstallNotReady:'配對的 Agent 尚未回應。', agentUninstallBusy:'該節點已有執行中的操作。',
  agentUninstallInvalidPairCode:'配對碼無效。', agentUninstallPairCodeInUse:'該配對碼已用於其他安裝或已解除安裝的安裝。'
}
export const uninstallLabels = (lang) => lang === 'zh-TW' ? tw : lang?.startsWith('zh') ? zh : en
