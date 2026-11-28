import { FileText, FileUp, Globe2, ChevronDown } from 'lucide-react'
import HelpPopover from '@/components/common/HelpPopover'
import { Button } from '@/components/common/Button'
import type { WcpSceneId } from '@/lib/wcp/wcpTypes'

interface Props {
  openWcpExport: (scene: WcpSceneId) => void
  openWcpImport: (scene: WcpSceneId) => void
}

/** 编辑器顶栏「WCP 接力」菜单 */
export function NovelEditorWcpMenu({ openWcpExport, openWcpImport }: Props) {
  return (
    <HelpPopover title="WCP 网页资料包接力" width="18rem"
      triggerVariant="secondary" triggerSize="sm"
      triggerClassName="shrink-0 !bg-transparent !border-transparent hover:!bg-ink-800/70 aria-expanded:!bg-ink-800/80 aria-expanded:!border-ink-700 !shadow-none"
      trigger={<><Globe2 size={14} /> WCP 接力 <ChevronDown size={12} /></>}
      triggerTitle="WCP 网页资料包：导出给网页模型 / 粘回回复">
      {(close: () => void) => (
        <div className="space-y-2">
          <p className="text-11 text-ink-400 leading-relaxed">
            不需要 API Key。导出资料包交给 Gemini / Claude 网页版，再把回复粘回来；正文与变动候选都要你确认后才生效。
          </p>
          <Button variant="secondary" size="sm" className="w-full !justify-start"
            onClick={() => { close(); openWcpExport('chapter-continue') }}>
            <FileUp size={12} /> 导出续写包
          </Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start"
            onClick={() => { close(); openWcpExport('chapter-polish') }}>
            <FileUp size={12} /> 导出润色包（优先用选中文字）
          </Button>
          <Button variant="secondary" size="sm" className="w-full !justify-start"
            onClick={() => { close(); openWcpImport('chapter-continue') }}>
            <FileText size={12} /> 粘贴网页回复
          </Button>
        </div>
      )}
    </HelpPopover>
  )
}
