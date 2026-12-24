import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

test('IME 组合态防误保存契约：EditorSurface / CM6 / useNovelEditorModel / NovelEditor 完整接线', () => {
  const surfaceSrc = fs.readFileSync(path.resolve('src/lib/editor/editorSurface.ts'), 'utf8')
  const cm6Src = fs.readFileSync(path.resolve('src/components/editor/CodeMirrorProseEditor.tsx'), 'utf8')
  const modelSrc = fs.readFileSync(path.resolve('src/components/editor/useNovelEditorModel.ts'), 'utf8')
  const editorSrc = fs.readFileSync(path.resolve('src/components/editor/NovelEditor.tsx'), 'utf8')

  assert.match(surfaceSrc, /isComposing\?\(\): boolean/, 'EditorSurface 必须声明可选 isComposing()')
  assert.match(
    cm6Src,
    /isComposing\(\)\s*\{\s*return isComposingRef\.current \|\| Boolean\(viewRef\.current\?\.composing\)/,
    'CodeMirrorProseEditor 必须实现 isComposing()',
  )
  assert.match(
    modelSrc,
    /if \(taRef\.current\?\.isComposing\?\.\(\)\)\s*\{\s*syncTypewriter\(v\)\s*return\s*\}/,
    'onContentChange 在组合态期间不得启动自动保存定时器',
  )
  assert.match(
    modelSrc,
    /autosaveTimer\.current = setTimeout\(\(\) => \{\s*if \(taRef\.current\?\.isComposing\?\.\(\)\) return/,
    'autosaveTimer 回调触发时也必须二次校验 isComposing()',
  )
  assert.match(
    modelSrc,
    /const onComposeStateChange = \(composing: boolean\) =>/,
    'useNovelEditorModel 必须导出 onComposeStateChange',
  )
  assert.match(
    editorSrc,
    /onAfterInputOrCompose=\{composing => \{\s*onComposeStateChange\(composing\)/,
    'NovelEditor 必须把 onAfterInputOrCompose 接到 onComposeStateChange',
  )
})

test('IME 组合态行为模拟：组合中停顿 >2.5s 不落盘，compositionend 后 2s 正常落盘', async () => {
  let composing = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let commits = 0
  let draft = '旧正文'
  const activeContent = '旧正文'

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const commitContent = () => {
    commits++
  }
  // 使用缩放时间（25ms 代替 2000ms，模拟停顿 > 2.5s）
  const DELAY = 25
  const onContentChange = (v: string) => {
    draft = v
    clearTimer()
    if (composing) return
    timer = setTimeout(() => {
      if (composing) return
      commitContent()
    }, DELAY)
  }
  const onComposeStateChange = (nextComposing: boolean) => {
    if (nextComposing) {
      clearTimer()
      return
    }
    if (draft !== activeContent) {
      clearTimer()
      timer = setTimeout(() => {
        if (composing) return
        commitContent()
      }, DELAY)
    }
  }

  // 开始输入法组合并输入拼音
  composing = true
  onContentChange('旧正文nihao')
  await new Promise(r => setTimeout(r, 60))
  assert.equal(commits, 0, 'IME 组合态期间停顿超过阈值也不得提交自动保存')

  // 结束组合上屏汉字
  composing = false
  onContentChange('旧正文你好')
  onComposeStateChange(false)
  await new Promise(r => setTimeout(r, 10))
  assert.equal(commits, 0, '刚结束组合尚未到 2s 防抖时不应立即提交')
  await new Promise(r => setTimeout(r, 40))
  assert.equal(commits, 1, '组合结束满 2s 防抖后应正常提交一次')
})
