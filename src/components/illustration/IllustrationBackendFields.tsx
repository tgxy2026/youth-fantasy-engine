/**
 * 插图生成 · 单后端配置字段（4.0 · Phase E，F-02 按选中页签只渲染对应后端）
 *
 * 挂在「模型设置 → 插图生成」区段：ComfyUI / SD WebUI / OpenAI 兼容 Images API。
 * 只做受控表单；切换页签不清空其他后端数据；密钥仍走 type="password" + secretRef。
 */
import type { ReactNode } from 'react'
import type { IllustrationBackendKind, IllustrationConfig } from '@/lib/illustration/types'
import { Button } from '@/components/common/Button'

interface Props {
  cfg: IllustrationConfig
  activeKind: IllustrationBackendKind
  onChange: (next: IllustrationConfig) => void
}

const INPUT = 'w-full rounded-lg border border-ink-700 bg-ink-900 px-2 py-1.5 text-11 text-ink-100 outline-none focus:border-amber/40 placeholder:text-ink-600'
const LBL = 'flex flex-col gap-1 text-11 text-ink-300'
const HINT = 'text-10 text-ink-600'

function Section({ title, hint, ready, children }: { title: string; hint: string; ready: boolean; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-ink-700/75 bg-ink-850/40 p-3">
      <div className="flex items-center gap-2 mb-1.5">
        <h3 className="text-12 font-medium text-ink-100">{title}</h3>
        <span className={`text-10 px-1.5 py-0.5 rounded border ${ready ? 'border-success/30 text-success bg-success/10' : 'border-ink-600 text-ink-400 bg-ink-800'}`}>
          {ready ? '已就绪' : '未就绪'}
        </span>
      </div>
      <p className={`${HINT} mb-2.5 leading-relaxed`}>{hint}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  )
}

export default function IllustrationBackendFields({ cfg, activeKind, onChange }: Props) {
  const setComfy = (patch: Partial<IllustrationConfig['comfy']>) => onChange({ ...cfg, comfy: { ...cfg.comfy, ...patch } })
  const setSd = (patch: Partial<IllustrationConfig['sdwebui']>) => onChange({ ...cfg, sdwebui: { ...cfg.sdwebui, ...patch } })
  const setOa = (patch: Partial<IllustrationConfig['openai']>) => onChange({ ...cfg, openai: { ...cfg.openai, ...patch } })

  if (activeKind === 'comfyui') {
    return (
      <Section title="ComfyUI（本地）" ready={!!cfg.comfy.baseUrl && !!cfg.comfy.workflowJson}
        hint="填服务地址 + 从 ComfyUI 用 Save (API Format) 导出的工作流 JSON；节点 id 留空表示不注入该参数。参考图会先上传（/upload/image）再写入 imageNode 的 image 输入。">
        <label className={LBL}>服务地址
          <input value={cfg.comfy.baseUrl} onChange={e => setComfy({ baseUrl: e.target.value })} spellCheck={false}
            placeholder="http://127.0.0.1:8188" className={INPUT} />
        </label>
        <label className={LBL}>正向提示词节点 id
          <input value={cfg.comfy.positiveNode} onChange={e => setComfy({ positiveNode: e.target.value })} spellCheck={false}
            placeholder="如 6" className={INPUT} />
        </label>
        <label className={LBL}>负向提示词节点 id
          <input value={cfg.comfy.negativeNode} onChange={e => setComfy({ negativeNode: e.target.value })} spellCheck={false}
            placeholder="如 7（可选）" className={INPUT} />
        </label>
        <label className={LBL}>种子节点 id
          <input value={cfg.comfy.seedNode} onChange={e => setComfy({ seedNode: e.target.value })} spellCheck={false}
            placeholder="如 3（可选）" className={INPUT} />
        </label>
        <label className={LBL}>宽度节点 id
          <input value={cfg.comfy.widthNode} onChange={e => setComfy({ widthNode: e.target.value })} spellCheck={false}
            placeholder="如 5（可选）" className={INPUT} />
        </label>
        <label className={LBL}>高度节点 id
          <input value={cfg.comfy.heightNode} onChange={e => setComfy({ heightNode: e.target.value })} spellCheck={false}
            placeholder="如 5（可选）" className={INPUT} />
        </label>
        <label className={LBL}>参考图（LoadImage）节点 id
          <input value={cfg.comfy.imageNode} onChange={e => setComfy({ imageNode: e.target.value })} spellCheck={false}
            placeholder="如 10（可选）" className={INPUT} />
        </label>
        <label className={`${LBL} sm:col-span-2 lg:col-span-3`}>工作流 JSON（API 格式）
          <textarea rows={4} value={cfg.comfy.workflowJson} onChange={e => setComfy({ workflowJson: e.target.value })}
            spellCheck={false} placeholder='{"3":{"class_type":"KSampler","inputs":{...}},...}' className={`${INPUT} font-mono`} />
        </label>
      </Section>
    )
  }

  if (activeKind === 'sdwebui') {
    return (
      <Section title="SD WebUI / Forge（本地）" ready={!!cfg.sdwebui.baseUrl}
        hint="调用 /sdapi/v1/txt2img；alwayson_scripts 原样透传你已配置的 ControlNet / ADetailer 等扩展参数（JSON 对象）。宽高填 0 表示用槽位默认生成尺寸。">
        <label className={LBL}>服务地址
          <input value={cfg.sdwebui.baseUrl} onChange={e => setSd({ baseUrl: e.target.value })} spellCheck={false}
            placeholder="http://127.0.0.1:7860" className={INPUT} />
        </label>
        <label className={LBL}>采样步数（steps）
          <input type="number" min={1} max={150} value={cfg.sdwebui.steps}
            onChange={e => setSd({ steps: Number(e.target.value) || 20 })} className={INPUT} />
        </label>
        <label className={LBL}>提示词引导（cfg_scale）
          <input type="number" min={1} max={30} step={0.5} value={cfg.sdwebui.cfgScale}
            onChange={e => setSd({ cfgScale: Number(e.target.value) || 7 })} className={INPUT} />
        </label>
        <label className={LBL}>采样器（sampler_name，可留空）
          <input value={cfg.sdwebui.sampler} onChange={e => setSd({ sampler: e.target.value })} spellCheck={false}
            placeholder="如 DPM++ 2M Karras" className={INPUT} />
        </label>
        <label className={LBL}>宽（0 = 槽位默认）
          <input type="number" min={0} value={cfg.sdwebui.width}
            onChange={e => setSd({ width: Math.max(0, Number(e.target.value) || 0) })} className={INPUT} />
        </label>
        <label className={LBL}>高（0 = 槽位默认）
          <input type="number" min={0} value={cfg.sdwebui.height}
            onChange={e => setSd({ height: Math.max(0, Number(e.target.value) || 0) })} className={INPUT} />
        </label>
        <label className={`${LBL} sm:col-span-2 lg:col-span-3`}>固定负面提示词（与每次请求的负面词合并）
          <input value={cfg.sdwebui.negativePrompt} onChange={e => setSd({ negativePrompt: e.target.value })}
            placeholder="如 lowres, bad anatomy, watermark, text" className={INPUT} />
        </label>
        <label className={`${LBL} sm:col-span-2 lg:col-span-3`}>alwayson_scripts（JSON 对象，可留空）
          <textarea rows={2} value={cfg.sdwebui.alwaysonScriptsJson} onChange={e => setSd({ alwaysonScriptsJson: e.target.value })}
            spellCheck={false} placeholder='{"ControlNet":{"args":[{"image":"...","enabled":true}]}}' className={`${INPUT} font-mono`} />
        </label>
      </Section>
    )
  }

  return (
    <Section title="OpenAI 兼容 Images API（云端 / 本地网关）" ready={!!cfg.openai.baseUrl && !!cfg.openai.model}
      hint="文生图 POST {base}/images/generations；带参考图改走 {base}/images/edits（multipart）。云端模式的 API Key 保存后加密进本机凭证仓，只留 secretRef；本地网关可不填 Key。">
      <label className={LBL}>服务地址（base URL）
        <input value={cfg.openai.baseUrl} onChange={e => setOa({ baseUrl: e.target.value })} spellCheck={false}
          placeholder="https://api.openai.com/v1 或 http://127.0.0.1:8080/v1" className={INPUT} />
      </label>
      <label className={LBL}>模型名
        <input value={cfg.openai.model} onChange={e => setOa({ model: e.target.value })} spellCheck={false}
          placeholder="如 gpt-image-1 / dall-e-3" className={INPUT} />
      </label>
      <label className={LBL}>API Key
        <input type="password" value={cfg.openai.apiKey} onChange={e => setOa({ apiKey: e.target.value })}
          autoComplete="off" spellCheck={false}
          placeholder={cfg.openai.secretRef ? '已安全保存，留空保持不变（填新值可覆盖）' : '本地网关可留空'}
          className={INPUT} />
      </label>
      <label className={LBL}>尺寸（留空 = 按比例自动）
        <input value={cfg.openai.size} onChange={e => setOa({ size: e.target.value.trim() })} spellCheck={false}
          placeholder="如 1024x1536（横向 1536x1024）" className={INPUT} />
      </label>
      <label className={LBL}>质量（quality，可留空）
        <input value={cfg.openai.quality} onChange={e => setOa({ quality: e.target.value.trim() })} spellCheck={false}
          placeholder="如 medium / high / hd" className={INPUT} />
      </label>
      <div className="flex items-end pb-1">
        {cfg.openai.secretRef && (
          <Button variant="danger" size="xs" onClick={() => setOa({ apiKey: '', secretRef: undefined, keyMask: undefined })}>
            清除已存密钥
          </Button>
        )}
      </div>
      {cfg.openai.secretRef && !cfg.openai.apiKey && (
        <p className={`${HINT} sm:col-span-2 lg:col-span-3`}>已加密存入本机凭证仓{cfg.openai.keyMask ? `（${cfg.openai.keyMask}）` : ''}，留空保持不变；保存后生效。</p>
      )}
    </Section>
  )
}
