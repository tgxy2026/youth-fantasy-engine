/**
 * Phase E · 插图提示词 / 配置 / 规格 / 网络工具 / 封面裁切纯函数测试（4.0）
 */
import assert from 'node:assert/strict'
import {
  cardPromptFields, compilePrompt, defaultCheckedKeys, isSafePromptField, DEFAULT_NEGATIVE,
} from '../src/lib/illustration/promptCompiler'
import {
  EMPTY_ILLUSTRATION_CONFIG, activeBackendOf, backendModelOf, backendReason, backendReady,
  illustrationReady, loadIllustrationConfig, normalizeIllustrationConfig, parseComfyWorkflow,
  saveIllustrationConfig, sendTargetNotice,
} from '../src/lib/illustration/config'
import {
  ILLUSTRATION_SLOTS, COVER_SPEC, slotSpec,
} from '../src/lib/illustration/specs'
import {
  acceptImageBytes, decodeBase64Image, encodeBase64, dataUrlToFile, httpErrorText, imageBytesOf,
  isHttpUrl, isLoopbackUrl, mimeFromMagic, networkErrorText, normalizeBaseUrl, urlAllowedForMode,
  MAX_GENERATED_BYTES,
} from '../src/lib/illustration/net'
import { coverCropRect, pickCoverQuality } from '../src/lib/illustration/coverImage'
import { loadIllustrationHistory, pushIllustrationHistory, trimIllustrationHistory } from '../src/lib/illustration/history'
import type { IllustrationHistoryItem } from '../src/lib/illustration/history'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
function section(title: string) { console.log(`\n== ${title} ==`) }

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])

export default async function main() {
  section('提示词编译')

  const fields = [
    { key: '一、基础信息::姓名', label: '姓名', value: '陈渊' },
    { key: '一、基础信息::外貌特征', label: '外貌特征', value: '瘦削，左腕有暗金胎记' },
    { key: '三、能力与成长::装备法宝', label: '装备法宝', value: '青铜小塔' },
    { key: '__freeDraft__', label: '__freeDraft__', value: '草稿不该出现' },
    { key: '二、性格与内心::说话风格', label: '说话风格', value: '话少' },
    { key: '五::保密等级', label: '保密等级', value: 'D' },
  ]
  const defaults = defaultCheckedKeys(fields)
  ok('默认勾选外观相关字段（姓名 / 外貌 / 装备），不勾说话风格', defaults.includes('一、基础信息::姓名')
    && defaults.includes('一、基础信息::外貌特征') && defaults.includes('三、能力与成长::装备法宝')
    && !defaults.includes('二、性格与内心::说话风格'))
  ok('默认不勾 `__` 草稿字段与保密等级', !defaults.includes('__freeDraft__') && !defaults.includes('五::保密等级'))

  const compiled = compilePrompt({
    backend: 'comfyui', identity: fields, checkedKeys: ['一、基础信息::姓名', '一、基础信息::外貌特征', '__freeDraft__', '五::保密等级'],
    scene: '雨夜的青石长街', style: '水墨淡彩，留白构图',
  })
  ok('SDL 系：三段以逗号连接', compiled.positive.startsWith('姓名：陈渊；外貌特征：瘦削，左腕有暗金胎记, 雨夜的青石长街, 水墨淡彩，留白构图'))
  ok('未勾选字段（装备法宝 / 说话风格）不混入', !compiled.positive.includes('青铜小塔') && !compiled.positive.includes('话少'))
  ok('`__` 字段与 D 级保密等级字段永不混入', !compiled.positive.includes('草稿不该出现') && !compiled.positive.includes('保密等级'))
  ok('三段 sections 完整', compiled.sections.map(s => s.label).join(',') === '身份,场景,风格')
  ok('负面留空走默认负面词', compiled.negative === DEFAULT_NEGATIVE)

  const oa = compilePrompt({ backend: 'openai', identity: fields, checkedKeys: ['一、基础信息::姓名'], scene: '月下古桥', style: '电影感构图 (detail:1.2)' })
  ok('OpenAI 类：结构化分节（换行 + 中文段名）', oa.positive.startsWith('身份：姓名：陈渊\n场景：月下古桥\n风格：'))
  ok('OpenAI 类：检测到 SD 权重语法给出提示', oa.warnings.some(w => w.includes('SD 权重语法')))
  const long = compilePrompt({ backend: 'comfyui', scene: '长'.repeat(1600) })
  ok('超长提示词给出截断风险提示', long.warnings.some(w => w.includes('较长')))

  ok('isSafePromptField 拒绝 __ / 空值 / 保密等级 D，放行正常字段', !isSafePromptField({ key: '__a', label: 'a', value: '1' })
    && !isSafePromptField({ key: 'a', label: 'a', value: '  ' })
    && !isSafePromptField({ key: 'k', label: '保密等级', value: 'd' })
    && isSafePromptField({ key: 'k', label: '姓名', value: '陈渊' }))

  const card = { '一、基础信息::姓名': '陈渊', '一、基础信息::外貌特征': '瘦削', '__freeDraft__': 'x', '五::保密等级': 'B', '空': '  ' }
  const cardFields = cardPromptFields(card)
  ok('cardPromptFields 跳过 __ / 空值并拆出短标签', cardFields.length === 3 && cardFields.some(f => f.label === '姓名')
    && !cardFields.some(f => f.key.startsWith('__') || f.label === '__freeDraft__'))
  ok('cardPromptFields 对 D 级角色卡整体不取', cardPromptFields({ ...card, '五::保密等级': 'D' }).length === 0)
  ok('cardPromptFields 对空输入返回空数组', cardPromptFields(undefined).length === 0 && cardPromptFields(null).length === 0)

  section('槽位规格')

  ok('立绘生成 9:16（720×1280），落库 512×910', ILLUSTRATION_SLOTS.portrait.genW === 720 && ILLUSTRATION_SLOTS.portrait.genH === 1280
    && ILLUSTRATION_SLOTS.portrait.specText.includes('512×910'))
  ok('头像 512×512 / 图鉴 1024×768 / 地图 1600×1000 / 封面 800×1200',
    slotSpec('avatar').genW === 512 && slotSpec('atlas').genW === 1024 && slotSpec('atlas').genH === 768
    && slotSpec('map').genW === 1600 && slotSpec('cover').genW === 800 && slotSpec('cover').genH === 1200)
  ok('封面规格 800×1200 · ≤300KB 且质量阶梯 5 档', COVER_SPEC.w === 800 && COVER_SPEC.h === 1200
    && COVER_SPEC.maxBytes === 300 * 1024 && COVER_SPEC.qualitySteps.length === 5)
  ok('未知槽位回落立绘规格（不抛）', slotSpec('nope' as never).slot === 'portrait')

  section('URL / 回环 / 字节工具')

  ok('回环只认 127.0.0.1 / localhost / ::1', isLoopbackUrl('http://127.0.0.1:8188') && isLoopbackUrl('http://localhost:7860/x')
    && isLoopbackUrl('http://[::1]:7860') && isLoopbackUrl('https://127.0.0.1'))
  ok('局域网 IP / 外网 / 非 http 协议不算回环', !isLoopbackUrl('http://192.168.1.8:8188') && !isLoopbackUrl('http://10.0.0.1')
    && !isLoopbackUrl('https://api.openai.com/v1') && !isLoopbackUrl('file:///c:/x') && !isLoopbackUrl('not a url'))
  ok('urlAllowedForMode：本地模式拒外网，云端模式放行', !urlAllowedForMode('https://api.example.com/v1', 'local')
    && urlAllowedForMode('https://api.example.com/v1', 'cloud') && urlAllowedForMode('http://127.0.0.1:8188', 'local'))
  ok('isHttpUrl 校验协议与主机', isHttpUrl('https://a.com') && !isHttpUrl('ftp://a.com') && !isHttpUrl('') && !isHttpUrl('abc'))
  ok('normalizeBaseUrl 去尾部斜杠与空白', normalizeBaseUrl('  http://127.0.0.1:8188/// ') === 'http://127.0.0.1:8188')

  ok('魔数识别 PNG / JPG / WebP / GIF', mimeFromMagic(PNG) === 'image/png' && mimeFromMagic(JPG) === 'image/jpeg'
    && mimeFromMagic(WEBP) === 'image/webp' && mimeFromMagic(GIF) === 'image/gif')
  ok('魔数识别拒绝文本 / 空 / 超短', mimeFromMagic(new TextEncoder().encode('hello world, not image')) === null
    && mimeFromMagic(new Uint8Array()) === null && mimeFromMagic(new Uint8Array([0x89, 0x50])) === null)
  ok('base64 编解码往返一致', decodeBase64Image(encodeBase64(PNG))?.length === PNG.length)
  ok('decodeBase64Image 兼容 dataURL 前缀且坏串返回 null', decodeBase64Image(`data:image/png;base64,${encodeBase64(PNG)}`)?.[0] === 0x89
    && decodeBase64Image('@@@') === null && decodeBase64Image('') === null)
  const accepted = acceptImageBytes(PNG)
  ok('acceptImageBytes 收下合法 PNG（dataUrl / mime / bytes）', accepted.ok && accepted.image.mime === 'image/png'
    && accepted.image.dataUrl.startsWith('data:image/png;base64,'))
  ok('acceptImageBytes 拒绝空 / 非图片', !acceptImageBytes(new Uint8Array()).ok && !acceptImageBytes(new TextEncoder().encode('text body')).ok)
  const tooBig = new Uint8Array(MAX_GENERATED_BYTES + 1)
  tooBig.set(PNG)
  ok('acceptImageBytes 拒绝超过 25MB 上限', !acceptImageBytes(tooBig).ok)

  const file = dataUrlToFile(`data:image/png;base64,${encodeBase64(PNG)}`, 'ref.png')
  ok('dataUrlToFile 产出带类型与文件名的 File', file.type === 'image/png' && file.name === 'ref.png' && file.size === PNG.length)
  assert.throws(() => dataUrlToFile('not-a-data-url', 'x.png'))
  ok('imageBytesOf 与 dataURL 字节数一致', imageBytesOf(`data:image/png;base64,${encodeBase64(PNG)}`) === PNG.length)
  ok('httpErrorText 分类 401/404/429/5xx 且不回显响应体', httpErrorText(401).includes('鉴权失败') && httpErrorText(404).includes('接口不存在')
    && httpErrorText(429).includes('额度') && httpErrorText(503).includes('暂时不可用') && httpErrorText(418).includes('HTTP 418'))
  ok('networkErrorText：本地无桌面桥补跨域说明', networkErrorText(new Error('Failed to fetch'), { local: true, hasDesktopBridge: false }).includes('CORS')
    && !networkErrorText(new Error('Failed to fetch'), { local: true, hasDesktopBridge: true }).includes('CORS'))
  ok('networkErrorText：Abort 归为已取消', networkErrorText(new Error('aborted')) === '已取消')

  section('配置归一 / 就绪判定')

  const def = normalizeIllustrationConfig(undefined)
  ok('默认配置：本地模式 + 未选后端 + 回环默认地址', def.mode === 'local' && def.activeBackend === ''
    && def.comfy.baseUrl === 'http://127.0.0.1:8188' && def.sdwebui.baseUrl === 'http://127.0.0.1:7860')
  ok('默认配置未就绪并给出原因', !illustrationReady(def).ok && illustrationReady(def).reason.includes('当前使用'))

  const wf = JSON.stringify({ '3': { class_type: 'KSampler', inputs: { seed: 1, steps: 20 } }, '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } } })
  const comfyCfg = normalizeIllustrationConfig({
    activeBackend: 'comfyui',
    comfy: { baseUrl: 'http://127.0.0.1:8188', workflowJson: wf, positiveNode: '6' },
  })
  ok('ComfyUI：地址 + 可解析工作流 + 正向节点存在 ⇒ 就绪', backendReady(comfyCfg, 'comfyui') && illustrationReady(comfyCfg).ok)
  const badNode = normalizeIllustrationConfig({ activeBackend: 'comfyui', comfy: { baseUrl: 'http://127.0.0.1:8188', workflowJson: wf, positiveNode: '99' } })
  ok('ComfyUI：映射节点不在工作流里 ⇒ 不就绪并说明', !backendReady(badNode, 'comfyui') && backendReason(badNode, 'comfyui').includes('99'))
  const badJson = normalizeIllustrationConfig({ activeBackend: 'comfyui', comfy: { baseUrl: 'http://127.0.0.1:8188', workflowJson: '{oops' } })
  ok('ComfyUI：工作流 JSON 非法 ⇒ 不就绪', !backendReady(badJson, 'comfyui') && backendReason(badJson, 'comfyui').includes('解析失败'))
  const emptyWf = parseComfyWorkflow('{"prompt": {"3": {"class_type": "KSampler", "inputs": {}}}}')
  ok('parseComfyWorkflow 兼容 { prompt: {...} } 包装', emptyWf.ok && '3' in emptyWf.workflow)
  ok('parseComfyWorkflow 拒绝数组 / 空对象 / 空串', !parseComfyWorkflow('[]').ok && !parseComfyWorkflow('{}').ok && !parseComfyWorkflow('').ok)

  const localCloud = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'openai', openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1', apiKey: 'sk-test' } })
  ok('本地模式下外网地址 ⇒ 不就绪', !backendReady(localCloud, 'openai') && backendReason(localCloud, 'openai').includes('回环'))
  const cloudCfg = normalizeIllustrationConfig({ mode: 'cloud', activeBackend: 'openai', openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1', secretRef: 'vault:illustration' } })
  ok('云端模式 + 密钥引用 + 模型 ⇒ OpenAI 就绪', backendReady(cloudCfg, 'openai') && illustrationReady(cloudCfg).ok && activeBackendOf(cloudCfg) === 'openai')
  const cloudNoKey = normalizeIllustrationConfig({ mode: 'cloud', activeBackend: 'openai', openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1' } })
  ok('云端模式缺 Key ⇒ 不就绪', !backendReady(cloudNoKey, 'openai') && backendReason(cloudNoKey, 'openai').includes('API Key'))
  const localGateway = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'openai', openai: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'local' } })
  ok('本地 OpenAI 兼容网关（回环 + 无 Key）⇒ 就绪', illustrationReady(localGateway).ok)
  ok('activeBackend 未选 ⇒ activeBackendOf 返回 null', activeBackendOf(normalizeIllustrationConfig({ activeBackend: '' })) === null)
  ok('未知后端名归一为空串', normalizeIllustrationConfig({ activeBackend: 'midjourney' }).activeBackend === '')
  ok('backendModelOf：openai 取模型名，sd 取采样器', backendModelOf(cloudCfg, 'openai') === 'gpt-image-1'
    && backendModelOf(normalizeIllustrationConfig({ sdwebui: { sampler: 'Euler' } }), 'sdwebui') === 'Euler')
  ok('sendTargetNotice：本地提示不出本机，云端明示发送目标', sendTargetNotice(comfyCfg, 'comfyui').includes('不会离开本机')
    && sendTargetNotice(cloudCfg, 'openai').includes('将发送到 https://api.openai.com/v1'))

  const sdCfg = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'sdwebui', sdwebui: { baseUrl: 'http://127.0.0.1:7860', steps: 999, cfgScale: 0 } })
  ok('SD 步数/引导钳到合理范围', sdCfg.sdwebui.steps === 150 && sdCfg.sdwebui.cfgScale === 1)
  const openaiNorm = normalizeIllustrationConfig({ openai: { baseUrl: ' https://x.test/v1/ ', secretRef: 'vault:illustration', keyMask: 'sk-…1234', apiKey: '' } })
  ok('归一保留 secretRef / keyMask 且去空白', openaiNorm.openai.secretRef === 'vault:illustration' && openaiNorm.openai.keyMask === 'sk-…1234'
    && openaiNorm.openai.baseUrl === 'https://x.test/v1')
  ok('EMPTY_ILLUSTRATION_CONFIG 归一后仍为未配置态', normalizeIllustrationConfig(EMPTY_ILLUSTRATION_CONFIG).activeBackend === '')

  await saveIllustrationConfig(localCloud).then(() => { throw new Error('should reject') }, e => {
    ok('保存：本地模式下外网地址被拒绝（不写入）', String(e.message).includes('不合规'))
  })
  const saved = await saveIllustrationConfig(localGateway)
  ok('保存：合规配置写回且再次加载一致', saved.activeBackend === 'openai' && (await loadIllustrationConfig()).openai.model === 'local')

  section('封面裁切与历史')

  const r1 = coverCropRect(1600, 800)   // 横图：裁两侧
  ok('横图裁成 2:3：保留全高、宽度按比例居中裁', r1.sh === 800 && Math.abs(r1.sw / r1.sh - 2 / 3) < 0.01 && r1.sy === 0 && r1.sx > 0)
  const r2 = coverCropRect(600, 1800)   // 竖长图：裁上下
  ok('竖长图裁成 2:3：保留全宽、高度按比例居中裁', r2.sw === 600 && Math.abs(r2.sw / r2.sh - 2 / 3) < 0.01 && r2.sx === 0 && r2.sy > 0)
  ok('零/异常尺寸兜底不除零', coverCropRect(0, 0).sw >= 1 && coverCropRect(0, 0).sh >= 1)
  ok('质量阶梯：选第一个达标档', pickCoverQuality([500000, 310000, 290000, 200000], 300 * 1024) === 2)
  ok('质量阶梯：全部超限返回 -1（拒绝写入）', pickCoverQuality([400000, 350000], 300 * 1024) === -1 && pickCoverQuality([0, 0], 1000) === -1)

  const item = { backend: 'comfyui' as const, prompt: 'p', negativePrompt: 'n', width: 720, height: 1280, slot: 'portrait' as const, at: 1000 }
  let list: IllustrationHistoryItem[] = []
  for (let i = 0; i < 25; i++) list = trimIllustrationHistory(list, { ...item, at: i + 1 })
  ok('历史最多保留 20 条且新的在前', list.length === 20 && list[0].at === 25 && list[19].at === 6)
  ok('历史可逆序插入同毫秒条目（纯函数不吞）', trimIllustrationHistory([{ ...item, at: 5 }], item).length === 2)
  const mem: Record<string, string> = {}
  ;(globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v }, removeItem: (k: string) => { delete mem[k] } }
  const pushed = pushIllustrationHistory({ backend: 'openai', model: 'm', prompt: 'x', negativePrompt: '', width: 512, height: 512, slot: 'avatar' })
  ok('pushIllustrationHistory 落本机 localStorage 并读回', pushed.length === 1 && loadIllustrationHistory()[0].model === 'm')
  mem['yfe:illustration-history'] = '{"not":"array"}'
  ok('坏历史 JSON 容错为空数组', loadIllustrationHistory().length === 0)
  mem['yfe:illustration-history'] = JSON.stringify([{ at: 1, backend: 'nope', prompt: 'x' }, { at: 2, backend: 'comfyui', prompt: 'ok', slot: 'map', width: 1, height: 1 }])
  ok('历史条目逐条过滤非法后端/槽位', loadIllustrationHistory().length === 1 && loadIllustrationHistory()[0].prompt === 'ok')

  console.log(`\n—— illustrationPrompt 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}

main()
