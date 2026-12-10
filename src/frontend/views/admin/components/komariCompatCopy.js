const en = {
  name: 'Komari nodes compatibility',
  description: 'Read-only node metadata in the Komari 1.6.2 format on a separate endpoint.',
  endpoint: 'Endpoint',
  baseUrl: 'Base URL (if the client appends /api/nodes)',
  mapped: 'Mapped from Fable Dog Monitor',
  conditional: 'Returned only when shown in the corresponding site settings',
  missing: 'Not available (null)',
  units: 'Memory, swap, disk and traffic limit are in bytes; billing cycle is an approximate number of days for display only. Dates use UTC. Missing values are null; valid zero values are kept.',
  scope: 'Only visible nodes. This endpoint does not export node IPs, private notes, credentials or Agent version. It does not implement Komari real-time or history APIs.',
  accessMode: 'Source IP policy',
  anyIp: 'Do not restrict source IPs',
  sitePolicy: 'Site authentication, Turnstile, and node visibility still apply in either mode.',
  allowlist: 'IP allowlist',
  hint: 'Enter up to 64 IPv4/IPv6 addresses or CIDR ranges, one per line. An empty list denies all access.',
  invalid: 'Enter valid IPv4/IPv6 addresses or CIDR ranges (up to 64). A /0 range is not allowed.',
  official: 'Komari 1.6.2 field reference'
}

const zh = {
  name: 'Komari 节点兼容接口',
  description: '通过独立地址提供 Komari 1.6.2 格式的只读节点资料。',
  endpoint: '接口地址',
  baseUrl: 'Base URL（客户端自动拼接 /api/nodes 时填写）',
  mapped: '已适配的字段',
  conditional: '按站点显示设置提供的字段',
  missing: '暂无对应数据（null）',
  units: '内存、交换区、磁盘和流量上限以字节为单位。账单周期换算为天数，仅供展示；日期使用 UTC。缺失值为 null，真实的 0 照常返回。',
  scope: '仅返回可见节点，不导出节点 IP 字段、私有备注、密钥或 Agent 版本。不提供 Komari 的实时指标和历史接口。',
  accessMode: '来源 IP 限制',
  anyIp: '不限制来源 IP',
  sitePolicy: '两种模式均遵循站点鉴权、Turnstile 和节点可见性。',
  allowlist: 'IP 白名单',
  hint: '每行填一个 IPv4、IPv6 地址或 CIDR 网段，最多 64 条。留空拒绝所有访问。',
  invalid: '请输入有效的 IPv4、IPv6 或 CIDR（最多 64 条，不支持 /0）。',
  official: 'Komari 1.6.2 字段参考'
}

const zhTW = {
  name: 'Komari 節點相容介面',
  description: '透過獨立網址提供 Komari 1.6.2 格式的唯讀節點資料。',
  endpoint: '介面網址',
  baseUrl: 'Base URL（用戶端自動加上 /api/nodes 時填寫）',
  mapped: '已對應的欄位',
  conditional: '依站點顯示設定提供的欄位',
  missing: '暫無對應資料（null）',
  units: '記憶體、交換空間、磁碟和流量上限以位元組為單位。帳單週期換算為天數，僅供顯示；日期使用 UTC。缺失值為 null，實際的 0 照常傳回。',
  scope: '只傳回可見節點，不匯出節點 IP 欄位、私有備註、金鑰或 Agent 版本。不提供 Komari 即時指標及歷史介面。',
  accessMode: '來源 IP 限制',
  anyIp: '不限制來源 IP',
  sitePolicy: '兩種模式都遵守站點驗證、Turnstile 和節點可見性。',
  allowlist: 'IP 白名單',
  hint: '每行填寫一個 IPv4、IPv6 位址或 CIDR 網段，最多 64 筆。留空拒絕所有存取。',
  invalid: '請輸入有效的 IPv4、IPv6 或 CIDR（最多 64 筆，不支援 /0）。',
  official: 'Komari 1.6.2 欄位參考'
}

export const komariCompatCopy = language => language === 'zh-TW' ? zhTW : language === 'zh' ? zh : en
