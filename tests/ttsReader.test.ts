// 3.9.0 · Stage 3B / C3：原生听书校对引擎
//
// 盯五件事：
//   ① 分段保留字符偏移，跳过空白与分割线；
//   ② 从指定偏移起读命中的是「还没读完的那一段」；
//   ③ 播放推进、自动续读、暂停 / 继续 / 停止、语速与音色回填；
//   ④ 切章 / 停止 / 卸载后旧语音回调不得再续读；
//   ⑤ 无 speechSynthesis 时安全降级，给出中文原因且不抛错。
import {
  createTtsReader, preferredVoices, segmentIndexAt, splitTtsSegments,
  type TtsSynth, type TtsUtterance,
} from '@/lib/editor/ttsReader'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

interface Harness {
  reader: ReturnType<typeof createTtsReader>
  spoken: TtsUtterance[]
  counters: { cancels: number; pauses: number; resumes: number }
}

function harness(): Harness {
  const spoken: TtsUtterance[] = []
  const counters = { cancels: 0, pauses: 0, resumes: 0 }
  const synth: TtsSynth = {
    speak: utterance => { spoken.push(utterance) },
    cancel: () => { counters.cancels++ },
    pause: () => { counters.pauses++ },
    resume: () => { counters.resumes++ },
    getVoices: () => [
      { name: 'English', lang: 'en-US', voiceURI: 'en' },
      { name: '普通话', lang: 'zh-CN', voiceURI: 'zh' },
    ],
  }
  const reader = createTtsReader({
    synth,
    makeUtterance: text => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }),
  })
  return { reader, spoken, counters }
}

function main() {
  const text = '第一句。第二句！\n\n---\n第三段没有句号'
  const segments = splitTtsSegments(text)

  // ---------- ① 分段与偏移 ----------
  {
    ok('① 句末标点切段、分割线被跳过', segments.length === 3, JSON.stringify(segments))
    ok('① 每段 text 与原文偏移完全一致', segments.every(seg => text.slice(seg.start, seg.end) === seg.text))
    ok('① 跳过纯空白与分割线', segments.every(seg => !/^[\s\-—*_=·#]+$/u.test(seg.text)))
    const withClosers = splitTtsSegments('他说：“好。”然后走了。')
    ok('① 右引号跟随前一句（“好。” 不拆开）', withClosers[0]?.text === '他说：“好。”' && withClosers[1]?.text === '然后走了。', JSON.stringify(withClosers))
    ok('① 只有空白 / 分割线时无段落', splitTtsSegments('\n \n---\n***\n').length === 0)
  }

  // ---------- ② 从偏移起读 ----------
  {
    ok('② 偏移落在段内 ⇒ 该段', segmentIndexAt(segments, segments[0].start + 1) === 0)
    ok('② 偏移正好在上段末尾 ⇒ 下一段', segmentIndexAt(segments, segments[0].end) === 1)
    ok('② 偏移越界 ⇒ -1', segmentIndexAt(segments, text.length + 10) === -1)
    ok('② 负偏移按开头处理', segmentIndexAt(segments, -5) === 0)
  }

  {
    const sorted = preferredVoices([
      { name: 'English', lang: 'en-US', voiceURI: 'en' },
      { name: '普通话', lang: 'zh-CN', voiceURI: 'zh' },
    ])
    ok('② 中文音色优先', sorted[0].lang === 'zh-CN', JSON.stringify(sorted))
  }

  // ---------- ③ 播放状态机 ----------
  {
    const { reader, spoken } = harness()
    reader.setSegments(segments)
    reader.setRate(1.5)
    const started = reader.play(0)
    ok('③ play 成功并发出第一段', started && spoken.length === 1 && spoken[0].text === segments[0].text)
    ok('③ 语速回填到语音请求', spoken[0].rate === 1.5)
    const seen: string[] = []
    const off = reader.subscribe(snapshot => seen.push(snapshot.state))
    spoken[0].onstart?.()
    ok('③ onstart 后状态为 speaking', reader.snapshot().state === 'speaking')
    spoken[0].onend?.()
    ok('③ 一段结束自动续读下一段', spoken.length === 2 && reader.snapshot().index === 1)
    ok('③ 订阅者收到状态推进', seen.includes('speaking'))
    off()

    reader.pause()
    ok('③ pause 调用系统暂停并置 paused', reader.snapshot().state === 'paused')
    reader.resume()
    ok('③ resume 恢复 speaking', reader.snapshot().state === 'speaking')

    reader.stop()
    const countAfterStop = spoken.length
    spoken[1].onend?.()
    ok('🔴 ③ stop 后旧回调不再续读', spoken.length === countAfterStop && reader.snapshot().state === 'idle')

    reader.play(segments[2].start)
    ok('③ 从指定偏移起读命中第三段', spoken[spoken.length - 1].text === segments[2].text, spoken[spoken.length - 1].text)
  }

  // ---------- ④ 读完整章 ----------
  {
    const { reader, spoken } = harness()
    reader.setSegments(segments)
    reader.play(0)
    spoken[0].onend?.()
    spoken[1].onend?.()
    spoken[2].onend?.()
    const snap = reader.snapshot()
    ok('④ 读完最后一段进入 done', snap.state === 'done' && snap.message.includes('已读完本章'), JSON.stringify(snap))
  }

  // ---------- ⑤ 音色 / 无 API 降级 / 清理 ----------
  {
    const { reader, spoken } = harness()
    reader.setSegments(segments)
    reader.setVoice({ name: '普通话', lang: 'zh-CN', voiceURI: 'zh', raw: 'zh-voice' })
    reader.play(0)
    ok('⑤ 音色回填到语音请求', spoken[0].voice === 'zh-voice')
    reader.dispose()
    const count = spoken.length
    spoken[0].onend?.()
    ok('🔴 ⑤ dispose 后不再续读', spoken.length === count)
  }

  {
    const { reader, spoken } = harness()
    reader.setSegments([{ text: '好。', start: 0, end: 2 }])
    reader.play(0)
    spoken[0].onerror?.({ error: 'interrupted' })
    ok('⑤ interrupted 属主动打断，不报错不续读', reader.snapshot().state === 'speaking' && spoken.length === 1)
    spoken[0].onerror?.({ error: 'network' })
    ok('⑤ 真实错误进入 error 并给出原因', reader.snapshot().state === 'error' && reader.snapshot().message.includes('network'))
  }

  {
    const reader = createTtsReader({
      synth: null,
      makeUtterance: text => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }),
    })
    reader.setSegments(segments)
    ok('🔴 ⑤ 无 speechSynthesis：available=false', reader.available() === false)
    ok('🔴 ⑤ 无 speechSynthesis：play 安全返回 false', reader.play(0) === false)
    const snap = reader.snapshot()
    ok('🔴 ⑤ 无 speechSynthesis：中文降级说明', snap.state === 'unavailable' && snap.message.includes('speechSynthesis'), JSON.stringify(snap))
    ok('⑤ 降级状态下 stop/pause/resume 不抛错', (() => { reader.stop(); reader.pause(); reader.resume(); return true })())
  }

  console.log(`\n———— ttsReader：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}

main()
