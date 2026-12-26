// ============ 项目内全局 Esc 返回（纯逻辑 + 接线校验） ============
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isEditableTarget,
  resolveWorkspaceEscapeAction,
  type WorkspaceEscapeContext,
} from '../src/lib/app/escapeBack'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

let passed = 0
let failed = 0
function ok(label: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`PASS ${label}`)
  } else {
    failed++
    console.error(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`)
  }
}

const base: WorkspaceEscapeContext = {
  inProject: true,
  bossCovered: false,
  defaultPrevented: false,
  isComposing: false,
  repeat: false,
  hasModifier: false,
  hasBlockingOverlay: false,
  isEditableFocused: false,
  hasReturnHistory: false,
}

// 1. 纯决策分支
ok('非项目内（首页）忽略 Esc', resolveWorkspaceEscapeAction({ ...base, inProject: false }) === 'ignore')
ok('老板键遮挡时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, bossCovered: true }) === 'ignore')
ok('已被其它处理器 preventDefault 时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, defaultPrevented: true }) === 'ignore')
ok('中文输入法组合态时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, isComposing: true }) === 'ignore')
ok('长按 repeat 时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, repeat: true }) === 'ignore')
ok('带修饰键时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, hasModifier: true }) === 'ignore')
ok('存在弹窗/浮层/抽屉/全屏时忽略 Esc', resolveWorkspaceEscapeAction({ ...base, hasBlockingOverlay: true }) === 'ignore')
ok('焦点在可编辑控件时先 blur（优先于返回栈和退出）', resolveWorkspaceEscapeAction({ ...base, isEditableFocused: true, hasReturnHistory: true }) === 'blur')
ok('有关联跳转返回栈时优先回跳来源', resolveWorkspaceEscapeAction({ ...base, hasReturnHistory: true }) === 'back')
ok('无浮层/非编辑态/无返回栈时退出到项目首页', resolveWorkspaceEscapeAction(base) === 'exit')

// 2. isEditableTarget 判定
ok('null / 非对象不是可编辑目标', !isEditableTarget(null) && !isEditableTarget({} as EventTarget))
ok('普通 button 不是可编辑目标', !isEditableTarget({ tagName: 'BUTTON' } as unknown as EventTarget))
ok('input[type=checkbox] 不是可编辑目标', !isEditableTarget({ tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget))
ok('input[type=text] 是可编辑目标', isEditableTarget({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget))
ok('textarea 是可编辑目标', isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget))
ok('select 是可编辑目标', isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget))
ok('contentEditable 是可编辑目标', isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget))
ok('CodeMirror 内部节点是可编辑目标', isEditableTarget({ tagName: 'DIV', closest: (s: string) => s.includes('.cm-editor') ? {} : null } as unknown as EventTarget))

// 3. 接线与红线校验
const eventsSrc = fs.readFileSync(path.join(root, 'src', 'components', 'app', 'useAppWindowEvents.ts'), 'utf8')
ok('useAppWindowEvents 接线 resolveWorkspaceEscapeAction 与 isComposing',
  eventsSrc.includes('resolveWorkspaceEscapeAction')
  && eventsSrc.includes('hasBlockingWorkspaceOverlay')
  && eventsSrc.includes('isEditableTarget')
  && eventsSrc.includes('e.isComposing || e.keyCode === 229'))

const appSrc = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
ok('App 传入 hasReturnHistory / onGoBack / onExitProject',
  appSrc.includes('hasReturnHistory: Boolean(navHistory.top)')
  && appSrc.includes('onGoBack: goBackToSource')
  && appSrc.includes('onExitProject: exitProject'))

const sidePaneSrc = fs.readFileSync(path.join(root, 'src', 'components', 'editor', 'EditorSidePane.tsx'), 'utf8')
ok('EditorSidePane 标记 data-editor-side-pane 以便 Esc 让位', sidePaneSrc.includes('data-editor-side-pane'))

const escapeSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'app', 'escapeBack.ts'), 'utf8')
ok('hasBlockingWorkspaceOverlay 包含 data-atlas-detail 以便二级 Esc 先关详情', escapeSrc.includes('[data-atlas-detail]'))

const atlasDetailSrc = fs.readFileSync(path.join(root, 'src', 'components', 'atlas', 'AtlasDetail.tsx'), 'utf8')
ok('AtlasDetail 标记 data-atlas-detail 并监听 IME 安全 Esc 关闭',
  atlasDetailSrc.includes('data-atlas-detail=""')
  && atlasDetailSrc.includes('e.isComposing || e.keyCode === 229')
  && atlasDetailSrc.includes('isEditableTarget'))

console.log(`\nescapeBack: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
