/**
 * Phase E · 三后端适配器测试（4.0）
 *
 * 用 127.0.0.1 本地 mock HTTP 服务覆盖：
 *   · ComfyUI：/upload/image（multipart 参考图）→ /prompt（节点改写）→ /history 轮询 → /view 取图；
 *   · SD WebUI：/sdapi/v1/txt2img（payload / alwayson_scripts / base64 回包 / 取消 /interrupt）；
 *   · OpenAI 兼容：/images/generations（b64_json / 远程 url / 鉴权头）、/images/edits（multipart）；
 *   · 错误分类：401/404/429/非法 JSON/超时/非图片/远程 URL 本地模式拒绝；
 *   · 生成调度：隐私模式回环校验、分派、取消中断。**禁止真实外网请求**。
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { generateIllustration } from '../src/lib/illustration/generate'
import { runComfy, buildComfyGraph, collectComfyImages } from '../src/lib/illustration/backends/comfy'
import { buildSdPayload, runSdWebui } from '../src/lib/illustration/backends/sdwebui'
import { defaultOpenaiImageSize, imagesEndpoint, runOpenAiImages } from '../src/lib/illustration/backends/openaiImages'
import { EMPTY_COMFY, EMPTY_OPENAI_IMAGES, EMPTY_SDWEBUI, normalizeIllustrationConfig } from '../src/lib/illustration/config'
import type { ComfyConfig, IllustrationConfig, SdWebuiConfig, OpenAiImagesConfig } from '../src/lib/illustration/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const PNG_B64 = PNG.toString('base64')
const REF_DATA_URL = `data:image/png;base64,${PNG_B64}`

interface Call { method: string; url: string; body: string; contentType: string; auth?: string }
interface HandlerInput { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }
type HandlerOut = { status?: number; headers?: Record<string, string>; body: Buffer | string }

async function startServer(handler: (inp: HandlerInput) => HandlerOut) {
  const calls: Call[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const url = req.url || '/'
      calls.push({
        method: req.method || 'GET', url, body: body.toString('utf8'),
        contentType: String(req.headers['content-type'] || ''), auth: req.headers.authorization,
      })
      try {
        const out = handler({ method: req.method || 'GET', url, headers: req.headers, body })
        res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json', ...(out.headers ?? {}) })
        res.end(out.body)
      } catch {
        res.writeHead(500)
        res.end('{"error":"mock failure"}')
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

const WF = JSON.stringify({
  '3': { class_type: 'KSampler', inputs: { seed: 1, width: 512, height: 512 } },
  '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  '7': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  '10': { class_type: 'LoadImage', inputs: { image: 'x.png' } },
})
function comfyCfg(base: string, patch: Partial<ComfyConfig> = {}): ComfyConfig {
  return {
    ...EMPTY_COMFY, baseUrl: base, workflowJson: WF,
    positiveNode: '6', negativeNode: '7', seedNode: '3', widthNode: '3', heightNode: '3', imageNode: '10',
    ...patch,
  }
}

async function main() {
  // ---------- 1) ComfyUI 节点改写纯函数 ----------
  {
    const wf = JSON.parse(WF)
    const b = buildComfyGraph(wf, comfyCfg('http://x'), { prompt: '雨夜长街', negativePrompt: 'watermark', width: 720, height: 1280, seed: 42, imageName: 'ref.png' })
    ok('ComfyUI：按节点 id 写入正向/负向/种子/宽高/参考图', b.ok
      && (b.graph['6'].inputs as Record<string, unknown>).text === '雨夜长街'
      && (b.graph['7'].inputs as Record<string, unknown>).text === 'watermark'
      && (b.graph['3'].inputs as Record<string, unknown>).seed === 42
      && (b.graph['3'].inputs as Record<string, unknown>).width === 720
      && (b.graph['3'].inputs as Record<string, unknown>).height === 1280
      && (b.graph['10'].inputs as Record<string, unknown>).image === 'ref.png')
    ok('ComfyUI：改写克隆不改原工作流对象', (wf['6'].inputs.text as string) === '')
    const bad = buildComfyGraph(wf, comfyCfg('http://x', { positiveNode: '99' }), { prompt: 'a', negativePrompt: 'b', width: 1, height: 1, seed: 1 })
    ok('ComfyUI：正向节点不存在 ⇒ 明确报错', !bad.ok && bad.error.includes('99'))
    const same = buildComfyGraph(wf, comfyCfg('http://x', { negativeNode: '6' }), { prompt: 'a', negativePrompt: 'b', width: 1, height: 1, seed: 1 })
    ok('ComfyUI：正负映射到同一节点 ⇒ 报错', !same.ok && same.error.includes('不能映射到同一个节点'))
    const seedForced = buildComfyGraph({ '3': { class_type: 'X', inputs: { noise_seed: 1 } } }, comfyCfg('http://x', { positiveNode: '', negativeNode: '', widthNode: '', heightNode: '', imageNode: '', seedNode: '3' }), { prompt: 'a', negativePrompt: '', width: 1, height: 1, seed: 7 })
    ok('ComfyUI：无 seed 键时写 noise_seed', seedForced.ok && (seedForced.graph['3'].inputs as Record<string, unknown>).noise_seed === 7)
    const imgs = collectComfyImages({ '9': { images: [{ filename: 'a.png', subfolder: 'sub', type: 'output' }, { bad: 1 }] }, 'x': {} })
    ok('collectComfyImages 只收 filename 合法的图片引用', imgs.length === 1 && imgs[0].filename === 'a.png' && imgs[0].subfolder === 'sub')
  }

  // ---------- 2) ComfyUI 全链路 ----------
  {
    let histCalls = 0
    const srv = await startServer(({ method, url }) => {
      if (url === '/upload/image' && method === 'POST') return { body: JSON.stringify({ name: 'uploaded-ref.png' }) }
      if (url === '/prompt' && method === 'POST') return { body: JSON.stringify({ prompt_id: 'pid-1' }) }
      if (url === '/history/pid-1') {
        histCalls++
        if (histCalls < 3) return { body: '{}' }
        return { body: JSON.stringify({ 'pid-1': { status: { status_str: 'success' }, outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }) }
      }
      if (url.startsWith('/view?')) return { headers: { 'Content-Type': 'image/png' }, body: PNG }
      return { status: 404, body: '{}' }
    })
    try {
      const cfg = comfyCfg(srv.base)
      const res = await runComfy(cfg, {
        prompt: '雨夜长街', negativePrompt: 'watermark', width: 720, height: 1280, seed: 42,
        referenceImage: { dataUrl: REF_DATA_URL, name: 'ref.png' },
      }, { pollIntervalMs: 5, pollTimeoutMs: 2000 })
      ok('ComfyUI：上传参考图 → 提交 → 轮询 → 取图成功', res.ok && res.images.length === 1 && res.images[0].mime === 'image/png'
        && res.images[0].dataUrl.startsWith('data:image/png;base64,'), res.ok ? '' : res.error)
      const up = srv.calls.find(c => c.url === '/upload/image')
      ok('ComfyUI：/upload/image 为 multipart 且带参考图文件名', !!up && up.contentType.includes('multipart/form-data')
        && up.body.includes('ref.png') && up.body.includes('overwrite'))
      const promptCall = srv.calls.find(c => c.url === '/prompt')
      const sent = promptCall ? JSON.parse(promptCall.body) as { prompt: Record<string, { inputs: Record<string, unknown> }> } : null
      ok('ComfyUI：/prompt 提交改写后的图（提示词/尺寸/种子/参考图）', !!sent
        && sent.prompt['6'].inputs.text === '雨夜长街' && sent.prompt['7'].inputs.text === 'watermark'
        && sent.prompt['3'].inputs.seed === 42 && sent.prompt['3'].inputs.width === 720 && sent.prompt['10'].inputs.image === 'uploaded-ref.png')
      ok('ComfyUI：/history 轮询到第 3 次才拿到结果', histCalls === 3)
      const view = srv.calls.find(c => c.url.startsWith('/view?'))
      ok('ComfyUI：/view 带 filename / type 参数', !!view && view.url.includes('filename=out.png') && view.url.includes('type=output'))
    } finally { await srv.close() }
  }

  // ---------- 3) ComfyUI 错误与超时 ----------
  {
    const errSrv = await startServer(({ url }) => {
      if (url === '/prompt') return { body: JSON.stringify({ prompt_id: 'pid-e' }) }
      if (url === '/history/pid-e') return { body: JSON.stringify({ 'pid-e': { status: { status_str: 'error' }, outputs: {} } }) }
      return { status: 404, body: '{}' }
    })
    try {
      const res = await runComfy(comfyCfg(errSrv.base), { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { pollIntervalMs: 5, pollTimeoutMs: 500 })
      ok('ComfyUI：status_str=error ⇒ 如实报执行失败', !res.ok && res.error.includes('执行工作流失败'))
    } finally { await errSrv.close() }

    const toSrv = await startServer(({ url }) => {
      if (url === '/prompt') return { body: JSON.stringify({ prompt_id: 'pid-t' }) }
      return { body: '{}' }
    })
    try {
      const res = await runComfy(comfyCfg(toSrv.base), { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { pollIntervalMs: 10, pollTimeoutMs: 60 })
      ok('ComfyUI：一直没结果 ⇒ 超时报错', !res.ok && res.error.includes('超时'))
    } finally { await toSrv.close() }

    const badSrv = await startServer(() => ({ status: 500, body: '{}' }))
    try {
      const res = await runComfy(comfyCfg(badSrv.base), { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { pollIntervalMs: 5, pollTimeoutMs: 200 })
      ok('ComfyUI：/prompt 500 ⇒ 错误分类（不回显响应体）', !res.ok && res.error.includes('HTTP 500'))
    } finally { await badSrv.close() }

    const noId = await startServer(() => ({ body: JSON.stringify({ node_errors: { '6': { errors: ['missing'] } } }) }))
    try {
      const res = await runComfy(comfyCfg(noId.base), { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, {})
      ok('ComfyUI：无 prompt_id ⇒ 明确提示检查工作流', !res.ok && res.error.includes('prompt_id'))
    } finally { await noId.close() }
  }

  // ---------- 4) ComfyUI 取消 + 生成调度回环校验 ----------
  {
    const srv = await startServer(({ url }) => {
      if (url === '/prompt') return { body: JSON.stringify({ prompt_id: 'pid-c' }) }
      if (url === '/interrupt') return { body: '{}' }
      return { body: '{}' }
    })
    try {
      const cfg = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'comfyui', comfy: comfyCfg(srv.base) })
      const ctrl = new AbortController()
      const task = generateIllustration({
        config: cfg, signal: ctrl.signal,
        request: { prompt: 'p', negativePrompt: '', width: 512, height: 512 },
        deps: { fetchImpl: (u, i) => fetch(u, i), pollIntervalMs: 10, pollTimeoutMs: 5000 },
      })
      setTimeout(() => ctrl.abort(), 35)
      const res = await task
      await new Promise(r => setTimeout(r, 40))
      ok('生成调度：ComfyUI 取消 ⇒ cancelled 且随后调用 /interrupt', !res.ok && res.cancelled === true && srv.calls.some(c => c.url === '/interrupt' && c.method === 'POST'))
    } finally { await srv.close() }

    let fetched = 0
    const cfgBad = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'comfyui', comfy: comfyCfg('http://192.168.1.20:8188') })
    const blocked = await generateIllustration({
      config: cfgBad, request: { prompt: 'p', negativePrompt: '', width: 1, height: 1 },
      deps: { fetchImpl: async () => { fetched++; throw new Error('fetch should not be called') } },
    })
    ok('生成调度：本地模式非回环地址在发请求前被拒', !blocked.ok && blocked.error.includes('回环') && fetched === 0)

    const noBackend = await generateIllustration({ config: normalizeIllustrationConfig({}), request: { prompt: 'p', negativePrompt: '', width: 1, height: 1 } })
    ok('生成调度：未选后端 ⇒ 给出可读原因且不请求', !noBackend.ok && noBackend.error.includes('后端'))
  }

  // ---------- 5) SD WebUI ----------
  {
    const sd = { ...EMPTY_SDWEBUI, negativePrompt: 'lowres', steps: 24, cfgScale: 6.5, sampler: 'Euler a' }
    const built = buildSdPayload(sd, { prompt: '古桥', negativePrompt: 'watermark', width: 720, height: 1280 })
    ok('SD payload：合并固定负面词 + 用槽位尺寸 + 种子 -1', built.ok
      && built.payload.negative_prompt === 'lowres, watermark' && built.payload.width === 720
      && built.payload.height === 1280 && built.payload.seed === -1 && built.payload.steps === 24
      && built.payload.cfg_scale === 6.5 && built.payload.sampler_name === 'Euler a')
    const withScripts = buildSdPayload({ ...sd, width: 800, height: 600, alwaysonScriptsJson: '{"ControlNet":{"args":[{"weight":1}]}}' },
      { prompt: 'p', negativePrompt: 'n', width: 720, height: 1280, seed: 9 })
    ok('SD payload：宽高覆盖 + alwayson_scripts 透传 + seed', withScripts.ok
      && withScripts.payload.width === 800 && withScripts.payload.height === 600 && withScripts.payload.seed === 9
      && JSON.stringify(withScripts.payload.alwayson_scripts) === '{"ControlNet":{"args":[{"weight":1}]}}')
    ok('SD payload：非法 alwayson_scripts JSON ⇒ 明确报错', !buildSdPayload({ ...sd, alwaysonScriptsJson: '{oops' }, { prompt: 'p', negativePrompt: '', width: 1, height: 1 }).ok)
    ok('SD payload：数组形态 alwayson_scripts 被拒', !buildSdPayload({ ...sd, alwaysonScriptsJson: '[1,2]' }, { prompt: 'p', negativePrompt: '', width: 1, height: 1 }).ok)

    let sdCalls: Call[] = []
    const srv = await startServer(({ url, method }) => {
      if (url === '/sdapi/v1/txt2img' && method === 'POST') return { body: JSON.stringify({ images: [`data:image/png;base64,${PNG_B64}`, 'not-base64@@'] }) }
      if (url === '/sdapi/v1/interrupt' && method === 'POST') return { body: '{}' }
      return { status: 404, body: '{}' }
    })
    try {
      const cfg: SdWebuiConfig = { ...sd, baseUrl: srv.base, width: 0, height: 0 }
      const res = await runSdWebui(cfg, { prompt: '古桥', negativePrompt: 'watermark', width: 512, height: 512 })
      ok('SD WebUI：txt2img 返回 base64（含 dataURL 前缀与坏项）⇒ 只收合法图', res.ok && res.images.length === 1 && res.images[0].mime === 'image/png', res.ok ? '' : res.error)
      const call = srv.calls.find(c => c.url === '/sdapi/v1/txt2img')
      const body = call ? JSON.parse(call.body) as Record<string, unknown> : null
      ok('SD WebUI：请求体含 prompt / negative_prompt / 尺寸 / 步数', !!body && body.prompt === '古桥' && body.negative_prompt === 'lowres, watermark' && body.width === 512 && body.steps === 24)

      const emptySrv = await startServer(() => ({ body: JSON.stringify({ images: [] }) }))
      const emptyRes = await runSdWebui({ ...sd, baseUrl: emptySrv.base }, { prompt: 'p', negativePrompt: '', width: 1, height: 1 })
      ok('SD WebUI：空 images ⇒ 报错不装成功', !emptyRes.ok && emptyRes.error.includes('没有返回可用图片'))
      await emptySrv.close()
      const rateSrv = await startServer(() => ({ status: 429, body: '{"detail":"busy"}' }))
      const rateRes = await runSdWebui({ ...sd, baseUrl: rateSrv.base }, { prompt: 'p', negativePrompt: '', width: 1, height: 1 })
      ok('SD WebUI：429 ⇒ 频率/额度提示', !rateRes.ok && rateRes.error.includes('HTTP 429'))
      await rateSrv.close()
      const badJsonSrv = await startServer(() => ({ body: 'not json at all' }))
      const badJsonRes = await runSdWebui({ ...sd, baseUrl: badJsonSrv.base }, { prompt: 'p', negativePrompt: '', width: 1, height: 1 })
      ok('SD WebUI：非法 JSON ⇒ 报无法解析/没有可用图片', !badJsonRes.ok && (badJsonRes.error.includes('无法解析') || badJsonRes.error.includes('没有返回可用图片')))
      await badJsonSrv.close()

      // 取消：生成调度触发 /sdapi/v1/interrupt
      const slowSrv = await startServer(({ url }) => {
        if (url === '/sdapi/v1/txt2img') return { body: JSON.stringify({ images: [] }) }
        return { body: '{}' }
      })
      const ctrl = new AbortController()
      const cfgGen: IllustrationConfig = normalizeIllustrationConfig({ mode: 'local', activeBackend: 'sdwebui', sdwebui: { ...sd, baseUrl: slowSrv.base } })
      const task = generateIllustration({
        config: cfgGen, signal: ctrl.signal, request: { prompt: 'p', negativePrompt: '', width: 1, height: 1 },
        deps: { fetchImpl: async (u, i) => { if (String(u).endsWith('/txt2img')) { await new Promise<void>((resolve, reject) => { i?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) ; setTimeout(resolve, 2000) }) } return fetch(u, i) } },
      })
      setTimeout(() => ctrl.abort(), 20)
      const aborted = await task
      await new Promise(r => setTimeout(r, 40))
      ok('SD WebUI：取消 ⇒ cancelled 且调用 /sdapi/v1/interrupt', !aborted.ok && aborted.cancelled === true && slowSrv.calls.some(c => c.url === '/sdapi/v1/interrupt'))
      await slowSrv.close()
      sdCalls = srv.calls
      ok('SD WebUI：有调用记录', sdCalls.length > 0)
    } finally { await srv.close() }
  }

  // ---------- 6) OpenAI 兼容 ----------
  {
    ok('OpenAI：留空尺寸按槽位比例映射到受支持档', defaultOpenaiImageSize(720, 1280) === '1024x1536'
      && defaultOpenaiImageSize(512, 512) === '1024x1024' && defaultOpenaiImageSize(1600, 1000) === '1536x1024'
      && defaultOpenaiImageSize(0, 0) === '1024x1024')
    ok('OpenAI：endpoint 归一（base 带/不带 /images/generations）',
      imagesEndpoint('https://api.openai.com/v1', false) === 'https://api.openai.com/v1/images/generations'
      && imagesEndpoint('https://api.openai.com/v1/', true) === 'https://api.openai.com/v1/images/edits'
      && imagesEndpoint('https://x.test/v1/images/generations', true) === 'https://x.test/v1/images/edits')

    let mode: 'b64' | 'url' | 'external' | 'badjson' | '401' | 'notimg' = 'b64'
    let baseRef = ''
    const srv = await startServer(({ url, method }) => {
      if (url === '/v1/images/generations' && method === 'POST') {
        if (mode === 'b64') return { body: JSON.stringify({ data: [{ b64_json: PNG_B64 }] }) }
        if (mode === 'url') return { body: JSON.stringify({ data: [{ url: `${baseRef}/files/1.png` }] }) }
        if (mode === 'external') return { body: JSON.stringify({ data: [{ url: 'http://example.com/x.png' }] }) }
        if (mode === 'badjson') return { body: '{"data": [' }
        if (mode === '401') return { status: 401, body: '{"error":"invalid key sk-leak-me-123456"}' }
        return { body: JSON.stringify({ data: [{ b64_json: Buffer.from('not an image at all!!').toString('base64') }] }) }
      }
      if (url === '/v1/images/edits' && method === 'POST') return { body: JSON.stringify({ data: [{ b64_json: PNG_B64 }] }) }
      if (url === '/files/1.png') return { headers: { 'Content-Type': 'image/png' }, body: PNG }
      return { status: 404, body: '{}' }
    })
    baseRef = srv.base
    try {
      const cfg: OpenAiImagesConfig = { ...EMPTY_OPENAI_IMAGES, baseUrl: `${srv.base}/v1`, model: 'gpt-image-1', apiKey: 'sk-test' }
      let res = await runOpenAiImages(cfg, { prompt: '月下古桥', negativePrompt: 'n', width: 1024, height: 1536 }, { mode: 'local' })
      ok('OpenAI：generations 返回 b64_json ⇒ 解码成合法图', res.ok && res.images.length === 1 && res.images[0].mime === 'image/png', res.ok ? '' : res.error)
      const genCall = srv.calls.find(c => c.url === '/v1/images/generations')
      const body = genCall ? JSON.parse(genCall.body) as Record<string, unknown> : null
      ok('OpenAI：请求体含 model / prompt / 尺寸，且不传 response_format（gpt-image-1 不接受）+ Bearer Key', !!body
        && body.model === 'gpt-image-1' && body.prompt === '月下古桥' && body.size === '1024x1536'
        && !('response_format' in body) && !('quality' in body) && genCall?.auth === 'Bearer sk-test')
      ok('OpenAI：未传 secretRef 时用明文 apiKey 的 Bearer 头（保存前会话）', genCall?.auth === 'Bearer sk-test')

      mode = 'url'
      res = await runOpenAiImages(cfg, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { mode: 'local' })
      ok('OpenAI：返回远程 URL ⇒ 经同一出口拉取并校验魔数', res.ok && res.images.length === 1 && srv.calls.some(c => c.url === '/files/1.png'), res.ok ? '' : res.error)

      mode = 'external'
      let externalFetched = false
      res = await runOpenAiImages(cfg, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, {
        mode: 'local',
        fetchImpl: async (u, i) => {
          if (String(u).includes('example.com')) { externalFetched = true; throw new Error('must not fetch external') }
          return fetch(u, i)
        },
      })
      ok('OpenAI：本地模式拒绝后端返回的外部图片 URL', !res.ok && res.error.includes('外部图片地址') && !externalFetched)

      mode = 'badjson'
      res = await runOpenAiImages(cfg, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { mode: 'local' })
      ok('OpenAI：非法 JSON ⇒ 如实报无法解析', !res.ok && res.error.includes('无法解析'))

      mode = '401'
      res = await runOpenAiImages(cfg, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { mode: 'local' })
      ok('OpenAI：401 ⇒ 鉴权失败且不回显响应体里的密钥碎片', !res.ok && res.error.includes('鉴权失败') && !res.error.includes('sk-leak'))

      mode = 'notimg'
      res = await runOpenAiImages(cfg, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, { mode: 'local' })
      ok('OpenAI：b64 解出非图片字节 ⇒ 拒绝（不生成坏图占位）', !res.ok && res.error.includes('不是支持的图片'))

      // edits（带参考图 → multipart）
      const editCfg: OpenAiImagesConfig = { ...cfg, quality: 'high', size: '1024x1024' }
      res = await runOpenAiImages(editCfg, {
        prompt: '月下古桥', negativePrompt: '', width: 512, height: 512,
        referenceImage: { dataUrl: REF_DATA_URL, name: 'ref.png' },
      }, { mode: 'local' })
      ok('OpenAI：带参考图改走 /images/edits 且成功', res.ok && res.images.length === 1, res.ok ? '' : res.error)
      const editCall = srv.calls.find(c => c.url === '/v1/images/edits')
      ok('OpenAI：/images/edits 为 multipart 且带 image / prompt / model / size / quality', !!editCall
        && editCall.contentType.includes('multipart/form-data') && editCall.body.includes('name="image"')
        && editCall.body.includes('ref.png') && editCall.body.includes('name="prompt"') && editCall.body.includes('月下古桥')
        && editCall.body.includes('name="model"') && editCall.body.includes('gpt-image-1')
        && editCall.body.includes('name="size"') && editCall.body.includes('1024x1024') && editCall.body.includes('name="quality"')
        && !editCall.body.includes('response_format'))
    } finally { await srv.close() }

    // 生成调度：云端模式 + 明文 key 放行；secretRef 走 aiFetch（无注入 fetchImpl 时由 aiFetch 分支处理）
    const srv2 = await startServer(({ url }) => {
      if (url === '/v1/images/generations') return { body: JSON.stringify({ data: [{ b64_json: PNG_B64 }] }) }
      return { status: 404, body: '{}' }
    })
    try {
      const cfgGen = normalizeIllustrationConfig({ mode: 'cloud', activeBackend: 'openai', openai: { baseUrl: `${srv2.base}/v1`, model: 'm', apiKey: 'sk-cloud' } })
      const res = await generateIllustration({
        config: cfgGen, request: { prompt: 'p', negativePrompt: '', width: 512, height: 512 },
        deps: { fetchImpl: (u, i) => fetch(u, i) },
      })
      ok('生成调度：云端模式放行外部 http 地址并分派到 OpenAI 后端', res.ok && res.images.length === 1, res.ok ? '' : res.error)
    } finally { await srv2.close() }

    // ComfyUI：completed=true 但无产出节点 ⇒ 立即报错不死等超时；轮询等待期取消 ⇒ 立即返回
    const srvEmpty = await startServer(({ method, url }) => {
      if (url === '/prompt' && method === 'POST') return { body: JSON.stringify({ prompt_id: 'pid-empty' }) }
      if (url === '/history/pid-empty') {
        return { body: JSON.stringify({ 'pid-empty': { status: { status_str: 'success', completed: true }, outputs: {} } }) }
      }
      if (url === '/prompt-slow' || url === '/interrupt') return { body: '{}' }
      return { body: '{}' }
    })
    try {
      const cfgEmpty = comfyCfg(srvEmpty.base, { imageNode: '' })
      const emptyRes = await runComfy(cfgEmpty, { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, {
        pollIntervalMs: 10, pollTimeoutMs: 5000,
      })
      ok('ComfyUI：completed=true 且无输出图片 ⇒ 立即报错不死等超时', !emptyRes.ok && emptyRes.error.includes('没有产出图片'))
    } finally { await srvEmpty.close() }

    const srvWait = await startServer(({ method, url }) => {
      if (url === '/prompt' && method === 'POST') return { body: JSON.stringify({ prompt_id: 'pid-wait' }) }
      if (url === '/history/pid-wait') return { body: '{}' }
      return { body: '{}' }
    })
    try {
      const ac = new AbortController()
      const t0 = Date.now()
      setTimeout(() => ac.abort(), 30)
      const waitRes = await runComfy(comfyCfg(srvWait.base, { imageNode: '' }), { prompt: 'p', negativePrompt: '', width: 512, height: 512 }, {
        signal: ac.signal, pollIntervalMs: 5000, pollTimeoutMs: 20000,
      })
      const elapsed = Date.now() - t0
      ok('ComfyUI：轮询等待期间取消 ⇒ 立即中止不等完整轮询间隔', !waitRes.ok && !!waitRes.cancelled && elapsed < 1000, `elapsed=${elapsed}`)
    } finally { await srvWait.close() }
  }

  console.log(`\n—— illustrationBackends 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}

void main()
