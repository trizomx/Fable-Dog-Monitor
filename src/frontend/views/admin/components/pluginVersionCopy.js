const en = {
  manage: 'Manage versions',
  title: 'Plugin versions',
  current: 'Installed version',
  select: 'Select version',
  latest: 'Latest',
  update: 'Update to latest',
  apply: 'Switch to selected version',
  unchanged: 'This plugin is already on the latest available version.',
  only: 'Only one release is available.',
  manual: 'Updates are manual. Switching versions keeps the plugin enabled state and settings.',
  unavailable: 'No supported store releases are available for this installation.',
  updated: 'Plugin version switched.',
  pluginVersionUnavailable: 'That version is no longer available. Refresh the store.',
  pluginVersionChanged: 'The version or package changed since you opened it. Refresh and try again.',
  pluginNotStoreManaged: 'A locally imported plugin cannot be replaced by the store.'
};
const zh = {
  manage: '版本与更新',
  title: '插件版本',
  current: '当前安装版本',
  select: '选择版本',
  latest: '最新版',
  update: '更新到最新版',
  apply: '切换到所选版本',
  unchanged: '已安装当前可用的最新版本。',
  only: '目前只有一个可用版本。',
  manual: '插件不会自动更新。切换版本会保留启用状态和设置。',
  unavailable: '没有可用于此安装的商店版本。',
  updated: '插件版本已切换。',
  pluginVersionUnavailable: '此版本已不可用，请刷新商店。',
  pluginVersionChanged: '预览后的版本或安装包已变化，请刷新后重试。',
  pluginNotStoreManaged: '商店不能接管本地导入的插件。'
};
const zhTW = {
  manage: '版本與更新',
  title: '外掛版本',
  current: '目前安裝版本',
  select: '選擇版本',
  latest: '最新版',
  update: '更新到最新版',
  apply: '切換到所選版本',
  unchanged: '已安裝目前可用的最新版本。',
  only: '目前只有一個可用版本。',
  manual: '外掛不會自動更新。切換版本會保留啟用狀態與設定。',
  unavailable: '目前沒有適用於此安裝的商店版本。',
  updated: '外掛版本已切換。',
  pluginVersionUnavailable: '此版本已無法使用，請重新整理商店。',
  pluginVersionChanged: '預覽後的版本或安裝套件已變更，請重新整理後重試。',
  pluginNotStoreManaged: '商店不能接管本機匯入的外掛。'
};
export const pluginVersionCopy = language => language === 'zh' ? zh : language === 'zh-TW' ? zhTW : en;
