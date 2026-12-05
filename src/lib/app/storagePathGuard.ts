/**
 * 数据目录「是否位于网盘同步范围」的纯判定（3.8.2 深查）。
 *
 * 🔴 为什么需要：桌面/便携允许把数据文件放到 OneDrive / 百度网盘 / WPS 云等目录，
 *    但**网盘是文件级同步**——冲突时整库互相覆盖，不是丢几条记录。用户很难意识到
 *    “数据文件在同步盘里”等于“两台设备同时写就会互相盖掉”。
 *    这里只做路径识别，用于在选目录/状态区给出明确警示；不阻断（很多人确实这么用）。
 */

const CLOUD_DIRS: Array<{ label: string; re: RegExp }> = [
  { label: 'OneDrive', re: /onedrive/i },
  { label: 'Dropbox', re: /dropbox/i },
  { label: '百度网盘', re: /baidunetdisk|baidu\s*netdisk|百度网盘/i },
  { label: 'WPS 云', re: /wps\s*cloud|wps云|kingsoft/i },
  { label: '坚果云', re: /nutstore|坚果云/i },
  { label: 'iCloud Drive', re: /icloud/i },
  { label: 'Google Drive', re: /google\s*drive|googledrive/i },
  { label: '阿里云盘', re: /aliyundrive|阿里云盘/i },
  { label: '腾讯微云', re: /weiyun|微云/i },
]

/**
 * 识别路径是否落在常见网盘同步目录内。
 * @returns 命中的网盘名称；不是网盘目录返回 null
 */
export function detectCloudSyncDir(p: string | null | undefined): string | null {
  const s = String(p ?? '')
  if (!s) return null
  for (const item of CLOUD_DIRS) {
    if (item.re.test(s)) return item.label
  }
  return null
}

/** 给作者的整句警示（多处入口共用同一口径） */
export function cloudSyncWarning(label: string): string {
  return `该目录在 ${label} 的同步范围内：网盘是「整文件」同步，两台设备同时编辑会互相整库覆盖（不是丢几条）。`
    + '请确保同一时间只有一台设备在写，换设备前先关闭软件并等网盘同步完成。'
}
