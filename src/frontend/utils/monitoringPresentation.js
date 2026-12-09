import { calculatePacketLoss, normalizeMeasuredPacketLoss } from '../../shared/monitorPacketLoss.js'

const labels = {
  en: {
    destinationLoss: 'Destination loss', traceProtocol: 'Probe protocol', traceHelp: 'Fable Dog Agent 1.1.5l installs NextTrace when needed. Shows destination latency and the latest endpoint loss.', trace_unavailable: 'NextTrace unavailable', trace_no_destination: 'No reply from destination',
    reorder: 'Reorder {name}', reorderHint: 'Press and hold, then drag. Or use the Up and Down arrow keys.', dropHere: 'Insert here', orderConflict: 'The monitoring list changed. It has been refreshed; try again.',
    latencyIntro: 'Measure latency from the assigned nodes with ICMP Ping or TCPing.', noLatencySamples: 'No successful latency measurements in this range.',
    loading: 'Loading checks…', latency: 'Latency', sampleTime: 'Time', packetLoss: 'Packet loss', hourlyHistory: 'Hourly history', inspectSample: 'Inspect time and measurements with the left and right arrow keys.', publicTitle: 'Services', publicEmpty: 'No public service checks at this site.', unavailable: 'Unable to load service checks.',
    scope: 'Node coverage', selected: 'Only selected nodes', all: 'All nodes', exclude: 'All except selected nodes', excluded: 'Excluded nodes',
    hidden: 'Hide from visitors', isPublic: 'Public', isPrivate: 'Private', order: 'Display order', orderHelp: 'Lower values appear first.',
    allHelp: 'Includes currently registered and future nodes.', excludeHelp: 'Includes all other nodes, including future nodes.', history: 'History', closeHistory: 'Close history', aggregated: 'All assigned nodes',
    availability: '30-day availability', noSamples: 'No samples', failureRate: 'Failed checks', samples: 'Samples', chartLabel: 'Monitor history',
    range: 'History range', day: '1 day', week: '7 days', month: '30 days', notice: 'Notifications', reuseNotifications: 'Uses the existing notification channels from Settings.', notifyDown: 'Notify on failure', notifyRecovery: 'Notify on recovery', certDays: 'Certificate expiry: days in advance (0 = off)',
    forbidden: 'History is not accessible with this session.', historyError: 'Unable to load history.', site: 'Site', observed: 'Observed checks', noAssigned: 'No matching nodes.',
    publicHint: 'The public dashboard shows service names and aggregate results, not targets or node details.', oldPingHint: 'Service history is separate from the legacy Ping probes.', title: 'Monitoring', tasks: 'Service checks', create: 'New check', edit: 'Edit check',
    name: 'Name', kind: 'Check type', target: 'Target', interval: 'Interval (seconds)', flexIntervalHelp: 'This interval requires an Agent that supports flexible checks.', timeout: 'Timeout (seconds)',
    nodes: 'Assigned nodes', enabled: 'Enabled', startEnabled: 'Enable this check', disabled: 'Paused', empty: 'Empty',
    selectNode: 'Choose at least one node.', noNodes: 'Add a node on the Servers page first.',
    about: 'Assigned Agents check a service from their own network.',
    node: 'Node', result: 'Status', checked: 'Last checked', pending: 'Not yet reported', stale: 'No recent report', success: 'Reachable', failure: 'Failed',
    absentNode: 'Unavailable node', removePrompt: 'Remove this check? Its previous results are retained.',
    invalidTask: 'Enter a name, valid target, display order, interval, and timeout.'
  },
  zh: {
    destinationLoss: '终点丢包率', traceProtocol: '探测协议', traceHelp: '需使用 Fable Dog Agent 1.1.5l 或更新版本；按需安装 NextTrace，显示终点延迟和最近一次终点丢包率。', trace_unavailable: 'NextTrace 不可用', trace_no_destination: '终点未回应',
    reorder: '调整 {name} 的顺序', reorderHint: '长按后拖动，或用上下方向键调整顺序。', dropHere: '插到这里', orderConflict: '监控列表已更改并刷新，请重新排序。',
    latencyIntro: '由指定的 Agent 通过 ICMP Ping 或 TCPing 测量目标的延迟。', noLatencySamples: '这个时段没有测得有效延迟。',
    loading: '正在加载监控…', latency: '延迟', sampleTime: '时间', packetLoss: '丢包率', hourlyHistory: '小时汇总', inspectSample: '使用左右方向键查看各时间点的测量值。', publicTitle: '服务监控', publicEmpty: '这个站点没有公开的监控服务。', unavailable: '未能加载服务监控。',
    scope: '覆盖范围', selected: '仅选中的节点', all: '所有节点', exclude: '排除选中的节点', excluded: '排除节点',
    hidden: '对访客隐藏', isPublic: '公开', isPrivate: '隐藏', order: '排序', orderHelp: '数值越小越靠前。',
    allHelp: '包含现有节点和随后添加的节点。', excludeHelp: '除已勾选的节点外，也包括随后新增的节点。', history: '历史', closeHistory: '收起历史', aggregated: '全部执行节点',
    availability: '30 天可用率', noSamples: '暂无样本', failureRate: '探测失败率', samples: '样本', chartLabel: '服务监控历史',
    range: '历史范围', day: '1 天', week: '7 天', month: '30 天', notice: '通知', reuseNotifications: '复用「设置」里已经配置的通知渠道。', notifyDown: '失败时通知', notifyRecovery: '恢复时通知', certDays: '证书到期前提醒天数（0 为关闭）',
    forbidden: '当前会话无权查看这段历史。', historyError: '未能加载历史。', site: '站点', observed: '观测样本', noAssigned: '没有匹配的节点。',
    publicHint: '前台仅展示服务名称和汇总结果，不展示目标地址或节点详情。', oldPingHint: '这里的服务历史与原有 Ping 探测分开。', title: '监控', tasks: '服务监控', create: '新建监控', edit: '编辑监控',
    name: '名称', kind: '检查类型', target: '监控目标', interval: '检查间隔（秒）', flexIntervalHelp: '此间隔需要支持灵活间隔的新版 Agent。', timeout: '超时（秒）',
    nodes: '应用节点', enabled: '已启用', startEnabled: '启用该监控', disabled: '已暂停', empty: '空',
    selectNode: '请至少选择一个节点。', noNodes: '请先在「服务器」添加节点。',
    about: '由指定的 Agent 从各自网络位置检查服务。',
    node: '节点', result: '状态', checked: '最后检查', pending: '尚未上报', stale: '久未上报', success: '可用', failure: '失败',
    absentNode: '节点不可用', removePrompt: '删除这项监控？已保存的结果不会因此删除。',
    invalidTask: '请检查名称、目标、排序、间隔与超时。'
  },
  'zh-TW': {
    destinationLoss: '終點封包遺失率', traceProtocol: '探測協定', traceHelp: '須使用 Fable Dog Agent 1.1.5l 或更新版本；按需安裝 NextTrace，顯示終點延遲與最近一次終點封包遺失率。', trace_unavailable: 'NextTrace 無法使用', trace_no_destination: '終點未回應',
    reorder: '調整 {name} 的順序', reorderHint: '長按後拖曳，或使用上下方向鍵調整順序。', dropHere: '插到這裡', orderConflict: '監控清單已變更並重新載入，請再次排序。',
    latencyIntro: '由指定的 Agent 透過 ICMP Ping 或 TCPing 測量目標的延遲。', noLatencySamples: '此時段未測得有效延遲。',
    loading: '正在載入監控…', latency: '延遲', sampleTime: '時間', packetLoss: '封包遺失率', hourlyHistory: '小時彙總', inspectSample: '使用左右方向鍵查看各時間點的測量值。', publicTitle: '服務監控', publicEmpty: '這個站點沒有公開的監控服務。', unavailable: '無法載入服務監控。',
    scope: '覆蓋範圍', selected: '僅選取的節點', all: '所有節點', exclude: '排除選取的節點', excluded: '排除節點',
    hidden: '對訪客隱藏', isPublic: '公開', isPrivate: '隱藏', order: '排序', orderHelp: '數值越小越靠前。',
    allHelp: '包含現有節點和之後新增的節點。', excludeHelp: '除了已選取的節點，也包含之後新增的節點。', history: '歷史', closeHistory: '收合歷史', aggregated: '全部執行節點',
    availability: '30 天可用率', noSamples: '暫無樣本', failureRate: '探測失敗率', samples: '樣本', chartLabel: '服務監控歷史',
    range: '歷史範圍', day: '1 天', week: '7 天', month: '30 天', notice: '通知', reuseNotifications: '沿用「設定」裡已設定的通知管道。', notifyDown: '失敗時通知', notifyRecovery: '恢復時通知', certDays: '憑證到期前提醒天數（0 為關閉）',
    forbidden: '目前的工作階段無法查看這段歷史。', historyError: '無法載入歷史。', site: '站點', observed: '觀測樣本', noAssigned: '沒有相符的節點。',
    publicHint: '前台僅顯示服務名稱和彙總結果，不顯示目標位址或節點詳情。', oldPingHint: '此處的服務歷史與舊版 Ping 探測分開。', title: '監控', tasks: '服務監控', create: '新增監控', edit: '編輯監控',
    name: '名稱', kind: '檢查類型', target: '監控目標', interval: '檢查間隔（秒）', flexIntervalHelp: '此間隔需要支援彈性間隔的新版 Agent。', timeout: '逾時（秒）',
    nodes: '套用節點', enabled: '已啟用', startEnabled: '啟用此監控', disabled: '已暫停', empty: '空',
    selectNode: '請至少選擇一個節點。', noNodes: '請先在「伺服器」新增節點。',
    about: '由指定的 Agent 從各自網路位置檢查服務。',
    node: '節點', result: '狀態', checked: '上次檢查', pending: '尚未回報', stale: '久未回報', success: '可用', failure: '失敗',
    absentNode: '節點無法使用', removePrompt: '刪除這項監控？已儲存的結果不會因此刪除。',
    invalidTask: '請檢查名稱、目標、排序、間隔與逾時。'
  }
}

export const monitorLabels = (language) => labels[language] || labels.en
export const kinds = { http: 'HTTP GET', tcp: 'TCP', icmp: 'ICMP' }

export function monitorCheckedMillis(value) {
  if (value == null || value === '') return null
  const numeric = Number(value)
  const millis = Number.isFinite(numeric) ? numeric * (numeric < 1e12 ? 1000 : 1) : Date.parse(value)
  return Number.isFinite(millis) && millis > 0 ? millis : null
}

export function currentTaskResult(task, result) {
  if (result?.revision != null && Number(result.revision) !== Number(task.revision)) return null
  return monitorCheckedMillis(result?.checked_at) === null ? null : result
}

export function monitorResultState(task, result, now) {
  if (!task.enabled) return 'disabled'
  const current = currentTaskResult(task, result)
  if (!current) return 'pending'
  const freshFor = Math.max(2 * (Number(task.interval_seconds) || 60), 180) * 1000
  if (now - monitorCheckedMillis(current.checked_at) >= freshFor) return 'stale'
  return current.ok === true || current.ok === 1 ? 'success' : 'failure'
}

export function monitorAvailability(availability, language) {
  const percent = availability?.percent
  if (!Number.isFinite(percent) || percent < 0 || percent > 100 || !(availability.total_count > 0)) return null
  return new Intl.NumberFormat(language || undefined, { style: 'percent', maximumFractionDigits: 2 }).format(percent / 100)
}

export function monitorSort(tasks) {
  return [...tasks].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) ||
    String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)))
}

// History carries real counts. Null latency and missing buckets break the line;
// never plot a non-report as zero, successful, or failed.
export function prepareMonitorHistory(response, kindHint) {
  const bucket = Number(response?.bucket_seconds) * 1000
  const kind = response?.kind ?? kindHint
  if (!Number.isFinite(bucket) || bucket <= 0 || !Array.isArray(response?.points)) return { bucket: 0, points: [], total: 0, ok: 0, kind }
  const points = response.points.map(row => ({
    time: monitorCheckedMillis(row.bucket_start),
    total: row.total_count == null ? null : Number(row.total_count),
    ok: row.ok_count == null ? null : Number(row.ok_count),
    latency: Number.isFinite(row.avg_latency_ms) && row.avg_latency_ms >= 0 ? row.avg_latency_ms : null,
    loss: kind === 'icmp' ? normalizeMeasuredPacketLoss(row.packet_loss_pct) : null
  })).filter(row => row.time !== null && ((row.total === null && row.ok === null) ||
    (Number.isInteger(row.total) && row.total > 0 && Number.isInteger(row.ok) && row.ok >= 0 && row.ok <= row.total)))
    .sort((a, b) => a.time - b.time)
  if (kind === 'tcp') {
    const estimated = calculatePacketLoss(points.map(p => p.latency))
    points.forEach((p, i) => { p.loss = estimated[i] })
  }
  return { bucket, points, total: points.reduce((sum, row) => sum + (row.total ?? 0), 0),
    ok: points.reduce((sum, row) => sum + (row.ok ?? 0), 0), kind }
}

export function nearestMonitorPoint(points, timestamp) {
  let first = 0
  let last = points.length
  while (first < last) {
    const middle = (first + last) >> 1
    if (points[middle].time < timestamp) first = middle + 1
    else last = middle
  }
  if (first === points.length) return first - 1
  if (first > 0 && timestamp - points[first - 1].time < points[first].time - timestamp) return first - 1
  return first
}

export function monitorHistoryPaths(points, bucket, key, right, width, height) {
  const paths = []
  let previous = null
  let path = null
  points.forEach(row => {
    const y = key(row)
    if (!Number.isFinite(y) || row.time < right - width || row.time > right) {
      previous = null
      return
    }
    const point = [((row.time - (right - width)) / width) * 720, height - Math.max(0, Math.min(height, y))]
    if (previous === null || row.time - previous > bucket * 1.05 || row.time <= previous) {
      path = []
      paths.push(path)
    }
    path.push(point)
    previous = row.time
  })
  return paths
}
