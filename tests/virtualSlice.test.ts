// ============ virtualSlice 虚拟列表切片单测 ============
import { computeVirtualSlice } from '../src/components/common/useVirtualSlice'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

{
  const empty = computeVirtualSlice({ count: 0, heightAt: () => 40, viewportTop: 0, viewportHeight: 400 })
  ok('空列表返回零区间', empty.start === 0 && empty.end === 0 && empty.topPad === 0 && empty.bottomPad === 0)
}

{
  const small = computeVirtualSlice({ count: 8, heightAt: () => 50, viewportTop: 0, viewportHeight: 500, overscan: 2 })
  ok('小列表全量渲染', small.start === 0 && small.end === 8 && small.topPad === 0 && small.bottomPad === 0 && small.totalHeight === 400)
}

{
  const h = (i: number) => (i % 5 === 0 ? 26 : 58)
  const mid = computeVirtualSlice({ count: 500, heightAt: h, viewportTop: 5000, viewportHeight: 400, overscan: 4 })
  let visibleH = 0
  for (let i = mid.start; i < mid.end; i++) visibleH += h(i)
  ok('千条变高列表只挂窗口内条目', mid.end - mid.start < 24 && mid.start > 50, `range=${mid.start}..${mid.end}`)
  ok('topPad + 可见高度 + bottomPad === totalHeight', mid.topPad + visibleH + mid.bottomPad === mid.totalHeight,
    `${mid.topPad}+${visibleH}+${mid.bottomPad} vs ${mid.totalHeight}`)
}

{
  const tail = computeVirtualSlice({ count: 200, heightAt: () => 50, viewportTop: 9800, viewportHeight: 400, overscan: 3 })
  ok('末屏正确收尾到 count', tail.end === 200 && tail.bottomPad === 0 && tail.start >= 180, JSON.stringify(tail))
}

console.log(`\nvirtualSlice: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
