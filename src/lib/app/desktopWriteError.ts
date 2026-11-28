/**
 * 写盘失败提示的翻译（从 `desktop.ts` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 🔴 目的只有一个：把 `EPERM: operation not permitted, rename …` 这种底层错误
 *    翻成作者能照着做的动作；原始错误仍附在括号里供排查。
 */
/**
 * 把底层文件错误翻成**作者能照着做**的说法（3.2.2 · 审计 D4）。
 *
 * 审计现场：只读文件时界面弹的是 `EPERM: operation not permitted, rename …` ——
 * 作者看不懂该干什么。这里先给动作，原始错误仍附在后面（排查要用）。
 * @returns 可操作说明；认不出的错误返回 ''（调用方回落到原始信息）
 */
export function explainWriteError(raw: string): string {
  const s = String(raw ?? '')
  if (/EROFS/i.test(s)) return '目标磁盘是只读的（只读 U 盘 / 网络盘）—— 请换到可写目录'
  if (/ENOSPC/i.test(s)) return '磁盘空间不足 —— 请清理磁盘后重试'
  if (/EPERM|EACCES/i.test(s)) return '文件只读或没有写入权限（被设为只读、或被杀软/同步盘占用）—— 请恢复写权限后重试'
  if (/EBUSY/i.test(s)) return '文件正被其它程序占用（同步盘 / 杀毒软件）—— 请稍后重试'
  return ''
}

/**
 * 写盘失败的完整提示文案：`写入本地数据文件失败：<能照做的说明>（原始错误：…）`。
 * 抽成一行函数是为了让两条写盘路径（异步 / 关窗前同步）口径完全一致。
 */
export function writeFailureText(raw: string | null | undefined): string {
  const why = explainWriteError(raw ?? '')
  return '写入本地数据文件失败：'
    + (why || raw || '未知错误')
    + (why && raw ? `（原始错误：${raw}）` : '')
}
