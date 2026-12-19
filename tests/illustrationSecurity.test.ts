/**
 * Phase E · 插图工坊安全与存储边界测试（4.0）
 *
 * 盯六件事：
 *   ① `illustrationConfig` 进敏感 meta 清单：数据导出剥离（且不动内存原对象）、不随云同步；
 *   ② 密钥只留 `secretRef`（vault:illustration）：保存走 stashSecret、清空明文，界面不显示明文；
 *   ③ 本地模式在发请求前硬拒非回环地址；远程结果 URL 本地模式拒绝；
 *   ④ 生成结果必须过魔数 / 25MB 上限校验，非图片不落「坏图占位」；
 *   ⑤ 封面：应用前强制 800×1200 · ≤300KB（纯函数裁切 / 质量阶梯 + 无画布环境如实失败不假装成功）；
 *   ⑥ 源码闸：三后端走统一传输层（不各自裸 fetch），工坊不直接改槽位数据，帮助手册写明入口与限制。
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  SENSITIVE_META_KEYS, isSensitiveMetaKey, isSensitiveSettingKey, stripSensitiveMeta,
} from '../src/lib/storage/sensitiveMeta'
import { REF_ILLUSTRATION, isSecretRef } from '../src/lib/vault/refs'
import { acceptImageBytes, MAX_GENERATED_BYTES } from '../src/lib/illustration/net'
import { compressCoverDataUrl, coverCropRect, pickCoverQuality } from '../src/lib/illustration/coverImage'
import { COVER_SPEC } from '../src/lib/illustration/specs'
import {
  ILLUSTRATION_CONFIG_KEY, normalizeIllustrationConfig, saveIllustrationConfig, illustrationReady,
} from '../src/lib/illustration/config'
import { generateIllustration } from '../src/lib/illustration/generate'
import {
  clearIllustrationHistory, loadIllustrationHistory, pushIllustrationHistory,
} from '../src/lib/illustration/history'
import {
  getIllustrationSession, openIllustrationStudio, startStudioGeneration,
} from '../src/lib/illustration/session'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const root = process.cwd()
function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8')
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

async function main() {
  // ---------- 1) 敏感 meta 清单与导出剥离 ----------
  {
    ok('illustrationConfig 在 SENSITIVE_META_KEYS 里', SENSITIVE_META_KEYS.includes('illustrationConfig')
      && isSensitiveMetaKey(ILLUSTRATION_CONFIG_KEY))
    const raw = {
      meta: {
        illustrationConfig: { key: 'illustrationConfig', value: { openai: { secretRef: REF_ILLUSTRATION, baseUrl: 'https://x' } } },
        other: { key: 'other', value: { keep: true } },
      },
      projects: [{ id: 'p1' }],
    }
    const out = stripSensitiveMeta(raw)
    ok('stripSensitiveMeta 剥离 illustrationConfig 且保留其他键', !('illustrationConfig' in (out.stores.meta ?? {}))
      && 'other' in (out.stores.meta ?? {}) && out.removed.includes('illustrationConfig'))
    ok('stripSensitiveMeta 换新对象、不改内存原值', 'illustrationConfig' in raw.meta && out.stores !== raw && out.stores.meta !== raw.meta)
    ok('stripSensitiveMeta 无敏感键时原样返回', (() => {
      const clean = { meta: { other: { key: 'other', value: 1 } } }
      const r = stripSensitiveMeta(clean)
      return r.stores === clean && r.removed.length === 0
    })())
    ok('项目级设置若含 apiKey 字段仍被二级探测拦下', isSensitiveSettingKey('foo', { nested: { apiKey: 'sk-123' } }))
  }

  // ---------- 2) 密钥引用与保存收口 ----------
  {
    ok('REF_ILLUSTRATION 命名符合凭证仓引用规则', REF_ILLUSTRATION === 'vault:illustration' && isSecretRef(REF_ILLUSTRATION))
    ok('明文 Key 不是合法 secretRef', !isSecretRef('sk-proj-raw-key') && !isSecretRef('vault:'))
    const cfgSrc = read('src/lib/illustration/config.ts')
    ok('config 保存走 stashSecret + REF_ILLUSTRATION，写回后清空明文 apiKey', cfgSrc.includes('stashSecret(REF_ILLUSTRATION')
      && cfgSrc.includes('next.openai.apiKey = \'\'') && cfgSrc.includes('db.setMeta(ILLUSTRATION_CONFIG_KEY'))
    ok('清除密钥后删除凭证仓条目', cfgSrc.includes('vault.delete(REF_ILLUSTRATION)'))
    const section = read('src/components/illustration/IllustrationBackendFields.tsx')
    ok('配置界面 API Key 用 password 输入框，不显示明文', section.includes('type="password"') && section.includes('secretRef'))
    const norm = normalizeIllustrationConfig({ openai: { baseUrl: 'https://api.openai.com/v1', model: 'm', secretRef: REF_ILLUSTRATION, keyMask: 'sk-…1234', apiKey: '' } })
    ok('归一后保留 secretRef / keyMask 且无明文', norm.openai.secretRef === REF_ILLUSTRATION && norm.openai.keyMask === 'sk-…1234' && norm.openai.apiKey === '')
  }

  // ---------- 3) 回环策略在发请求前生效 ----------
  {
    const localExternal = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'openai', openai: { baseUrl: 'https://api.openai.com/v1', model: 'm', apiKey: 'sk-x' } })
    ok('本地模式外网地址 ⇒ 不就绪', !illustrationReady(localExternal).ok)
    let called = 0
    const res = await generateIllustration({
      config: localExternal, request: { prompt: 'p', negativePrompt: '', width: 64, height: 64 },
      deps: { fetchImpl: async () => { called++; throw new Error('must not fetch') } },
    })
    ok('本地模式外网地址 ⇒ 生成前失败且 fetchImpl 零调用', !res.ok && called === 0)
    const cloudNoKey = normalizeIllustrationConfig({ mode: 'cloud', activeBackend: 'openai', openai: { baseUrl: 'https://api.openai.com/v1', model: 'm' } })
    ok('云端模式缺 Key ⇒ 不就绪（避免盲发无鉴权请求）', !illustrationReady(cloudNoKey).ok && illustrationReady(cloudNoKey).reason.includes('API Key'))
    let saveErr = ''
    try { await saveIllustrationConfig(normalizeIllustrationConfig({ mode: 'local', activeBackend: 'comfyui', comfy: { baseUrl: 'http://192.168.1.9:8188' } })) }
    catch (e) { saveErr = e instanceof Error ? e.message : String(e) }
    ok('保存时校验当前后端地址合规（本地模式非回环被拒）', saveErr.includes('不合规') && saveErr.includes('回环'))
    const switched = await saveIllustrationConfig(normalizeIllustrationConfig({
      mode: 'local', activeBackend: 'comfyui',
      comfy: { baseUrl: 'http://127.0.0.1:8188', workflowJson: '{"6":{"class_type":"CLIPTextEncode","inputs":{"text":""}}}', positiveNode: '6' },
      openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1', secretRef: REF_ILLUSTRATION },
    }))
    ok('云端切回本地：未选中的云端后端不阻塞保存（仅当前后端受回环约束）', switched.activeBackend === 'comfyui' && illustrationReady(switched).ok)
  }

  // ---------- 4) 结果图校验 ----------
  {
    ok('25MB 上限常量明确（与主进程请求体口径一致）', MAX_GENERATED_BYTES === 25 * 1024 * 1024)
    ok('非图片字节被拒（不写坏图占位）', !acceptImageBytes(new TextEncoder().encode('not an image')).ok)
    ok('合法 PNG 被收下并带正确 mime', acceptImageBytes(PNG).ok)
    const over = new Uint8Array(MAX_GENERATED_BYTES + 1)
    over.set(PNG)
    const r = acceptImageBytes(over)
    ok('超过 25MB 被拒并说明上限', !r.ok && r.error.includes('25MB'))
  }

  // ---------- 5) 封面强制压缩件 ----------
  {
    ok('封面规格 800×1200 · ≤300KB · 5 档质量', COVER_SPEC.w === 800 && COVER_SPEC.h === 1200
      && COVER_SPEC.maxBytes === 300 * 1024 && COVER_SPEC.qualitySteps.length === 5)
    const crop = coverCropRect(4000, 1000)
    ok('封面裁切保持 2:3 且居中', Math.abs(crop.sw / crop.sh - 2 / 3) < 0.01 && crop.sx >= 0 && crop.sy === 0)
    ok('质量阶梯：选第一个 ≤300KB 的档', pickCoverQuality([340000, 310000, 298000, 250000]) === 2)
    ok('质量阶梯：全部超限返回 -1（拒绝写入）', pickCoverQuality([340000, 310000]) === -1)
    const noDom = await compressCoverDataUrl('data:image/png;base64,AAAA')
    ok('无画布环境（Node）如实返回失败原因，不假装成功', noDom.ok === false && typeof noDom.reason === 'string' && noDom.reason.includes('画布'))
    const badInput = await compressCoverDataUrl('not-a-data-url')
    ok('非图片 dataURL 直接拒绝', badInput.ok === false && !!badInput.reason)
    const coverBtn = read('src/components/illustration/CoverAiButton.tsx')
    ok('封面入口先经 compressCoverDataUrl 再写表单，失败不写', coverBtn.includes('compressCoverDataUrl')
      && coverBtn.includes("if (!r.ok || !r.dataUrl)") && coverBtn.includes('return false'))
  }

  // ---------- 6) 源码闸 ----------
  {
    const comfy = read('src/lib/illustration/backends/comfy.ts')
    const sd = read('src/lib/illustration/backends/sdwebui.ts')
    const oa = read('src/lib/illustration/backends/openaiImages.ts')
    const transport = read('src/lib/illustration/backends/transport.ts')
    ok('ComfyUI / SD 后端走 localRequest，不直接调 aiFetch', comfy.includes("from '@/lib/illustration/backends/transport'")
      && sd.includes("from '@/lib/illustration/backends/transport'") && !comfy.includes('aiFetch') && !sd.includes('aiFetch'))
    ok('OpenAI 兼容后端走 cloudRequest（带 secretRef 时经 aiFetch + vaultRequest）', oa.includes('cloudRequest(') && transport.includes('aiFetch(')
      && transport.includes('vaultRequest(') && transport.includes('desktopStreamFetch('))
    ok('本地无桌面桥时退回普通 fetch（网页 CORS 边界）并如实提示', transport.includes('hasDesktopStream()')
      && read('src/lib/illustration/net.ts').includes('CORS'))
    ok('工坊界面不直接改槽位数据：只经目标注册表 + applyCandidateToTarget 应用', read('src/components/illustration/IllustrationStudio.tsx').includes('applyCandidateToTarget(')
      && read('src/lib/illustration/targets.ts').includes("return { ok: false, message: '目标图片槽位不在当前页面")
      && read('src/components/illustration/IllustrationEntryButton.tsx').includes('registerIllustrationTarget'))
    ok('云端模式发起前明示发送目标（界面用 sendTargetNotice）', read('src/components/illustration/IllustrationStudio.tsx').includes('sendTargetNotice('))
    const studioSrc = read('src/components/illustration/IllustrationStudio.tsx')
    ok('云端模式生图前弹 confirmDialog 二次确认', studioSrc.includes("config.mode === 'cloud'") && studioSrc.includes('confirmDialog('))
    ok('工坊提供「用当前图作参考」与历史「清空」入口', studioSrc.includes('用当前图作参考') && studioSrc.includes('clearIllustrationHistory()'))
    ok('错误提示不回显响应体（httpErrorText 仅按状态码分类）', read('src/lib/illustration/net.ts').includes('export function httpErrorText(status: number)')
      && !comfy.includes('response.text()') && !sd.includes('response.text()'))
    const help = read('src/lib/help/articles/image-spec.ts')
    ok('帮助手册写明插图工坊入口、三后端与隐私/封面口径', help.includes('插图工坊') && help.includes('ComfyUI')
      && help.includes('SD WebUI') && help.includes('800×1200') && help.includes('本地模式'))
    const registry = read('src/lib/help/registry.ts')
    const cvMatch = registry.match(/export const CONTENT_VERSION = (\d+)/)
    ok('手册内容版本已推进（CONTENT_VERSION >= 59）', !!cvMatch && Number(cvMatch[1]) >= 59)
    const meta = read('src/lib/storage/sensitiveMeta.ts')
    ok('敏感清单里有 illustrationConfig 注释说明（不随云同步/导出）', meta.includes("'illustrationConfig'") && meta.includes('不随云同步'))
  }

  // ---------- 7) 会话切目标防串候选与历史清空 ----------
  {
    const store = new Map<string, string>()
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
        clear: () => { store.clear() },
        key: (i: number) => [...store.keys()][i] ?? null,
        get length() { return store.size },
      } as Storage,
    })
    const server = http.createServer((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ data: [{ b64_json: Buffer.from(PNG).toString('base64') }] }))
        }
      }, 60)
    })
    try {
      pushIllustrationHistory({ backend: 'openai', prompt: '历史条目', negativePrompt: '', width: 512, height: 512, slot: 'avatar' })
      ok('clearIllustrationHistory 前可读取到历史，清空后归零', loadIllustrationHistory().length === 1)
      clearIllustrationHistory()
      ok('clearIllustrationHistory 清空后列表为空', loadIllustrationHistory().length === 0)

      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
      const port = (server.address() as AddressInfo).port
      const cfg = normalizeIllustrationConfig({
        mode: 'local', activeBackend: 'openai',
        openai: { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm' },
      })
      openIllustrationStudio({ slot: 'avatar', targetKey: 'avatar', targetLabel: '头像' })
      const p = startStudioGeneration({ config: cfg, prompt: '旧槽位提示词', negativePrompt: '' })
      openIllustrationStudio({ slot: 'cover', targetKey: 'cover-create', targetLabel: '项目封面' })
      const okGen = await p
      await new Promise(resolve => setTimeout(resolve, 90))
      const sess = getIllustrationSession()
      ok('切换目标槽位时旧在途任务被取消且结果不串入新槽位',
        !okGen && sess.seed?.targetKey === 'cover-create' && sess.candidates.length === 0 && !sess.busy)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (prevStorage === undefined) delete (globalThis as { localStorage?: Storage }).localStorage
      else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage })
    }
  }

  console.log(`\n—— illustrationSecurity 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}

void main()
