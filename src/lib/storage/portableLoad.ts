// ============ 便携版 · 启动读取数据文件 ============
//
// 3.8.4 · 第 15 批 F1/F5：自 `storage/fileBackend.ts` 抽出（纯 HTTP 读取与响应判读）。
import { PORTABLE, apiBase, cloudOwnerId, conflictWhere, normalizeEtag, validRevision } from '@/lib/storage/portableEnv'
import { WEB_CLOUD } from '@/lib/app/platform'

/** 读一次数据文件（GET /api/data）；返回形状与桌面版 `DataFileLoadResult` 对齐 */
export async function loadFromServer(): Promise<{ text?: string | null; error?: string | null; missing?: boolean; path?: string; needReauth?: boolean; revision?: string; incompatible?: boolean; v3?: boolean }> {
  try {
    const res = await fetch(apiBase() + '/api/data', { cache: 'no-store' })
    // 404 也要走正常解析：服务端在 404 里同样给了 revision（首次使用的空库也要能带前置条件写入）
    if (!res.ok && !(PORTABLE && res.status === 404)) {
      // 404 = 数据文件尚不存在（首次使用），由服务显式返回，不是错误
      if (res.status === 404) return { text: null, missing: true, error: null }
      // 🔴 401 = 会话过期 / 未登录（WEB-08）。**绝不能**当成「读取失败」走 lock 分支：
      //    那会弹出「数据文件读取失败」的红条，把「请重新登录」这件简单的事伪装成数据事故。
      //    此时内存是空库，正确做法是回登录页 —— 重新登录后数据自然从服务端取回。
      if (res.status === 401) return { text: null, error: null, needReauth: true }
      return { text: null, error: `HTTP ${res.status}` }
    }
    const j = (await res.json()) as { text?: string | null; path?: string; missing?: boolean; revision?: string; ownerId?: string; v3?: boolean }
    // 🔴 条件写对**便携与云端都成立**（PORTABLE 恒为真），但账号归属只有云端才有：
    //    便携版没有 __YFE_USER__，若把 owner 校验也套上去，只会把正常页面判成"不兼容"。
    // Caddy 的 encode 会把 ETag 改写成 "…-gzip"；不能与正文 revision 逐字比较。
    // 正文 revision 才是写回时的 If-Match 凭据；ETag 存在时按归一化值再核一次。
    const etag = normalizeEtag(res.headers.get('ETag'))
    if (PORTABLE && (!validRevision(j.revision ?? null) || (etag !== null && etag !== j.revision))) {
      return { error: `${conflictWhere()}的版本信息缺失或与正文不符，请先保留草稿并重新打开页面；未授权覆盖`, incompatible: true }
    }
    if (WEB_CLOUD && (!cloudOwnerId() || j.ownerId !== cloudOwnerId())) {
      return { error: '云端账号与当前页面不一致，请先保留草稿并重新打开页面；未授权覆盖云端数据', incompatible: true }
    }
    return { text: j.text ?? null, path: j.path, missing: j.missing === true, error: null, revision: j.revision, v3: j.v3 === true }
  } catch (e) {
    return { text: null, error: e instanceof Error ? e.message : String(e) }
  }
}
