import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateChapterFinish } from '@/lib/editor/chapterFinishCheck'

test('evaluateChapterFinish 全部就绪时返回 5/5 ok', () => {
  const r = evaluateChapterFinish({
    isSaved: true,
    saving: false,
    diskError: null,
    wordCount: 3200,
    chapterGoal: 3000,
    openNotesCount: 0,
    proofChecked: true,
    postProcessDone: true,
    chapterStatus: '完稿',
  })
  assert.equal(r.readyCount, 5)
  assert.equal(r.totalCount, 5)
  assert.equal(r.allOk, true)
  assert.equal(r.alreadyDone, true)
})

test('evaluateChapterFinish 准确标记未保存、未达标、未处理批注、未校对、未章后整理', () => {
  const r = evaluateChapterFinish({
    isSaved: false,
    saving: false,
    diskError: null,
    wordCount: 1500,
    chapterGoal: 3000,
    openNotesCount: 3,
    proofChecked: false,
    postProcessDone: false,
    chapterStatus: 'draft',
  })
  assert.equal(r.readyCount, 0)
  assert.equal(r.allOk, false)
  assert.equal(r.alreadyDone, false)
  const byId = Object.fromEntries(r.items.map(i => [i.id, i]))
  assert.equal(byId.saved.status, 'warn')
  assert.equal(byId.goal.status, 'warn')
  assert.match(byId.goal.detail, /1,500/)
  assert.equal(byId.notes.status, 'warn')
  assert.match(byId.notes.detail, /3 条/)
  assert.equal(byId.proof.status, 'pending')
  assert.equal(byId['post-process'].status, 'pending')
})

test('evaluateChapterFinish 磁盘错误与无目标字数处理', () => {
  const r = evaluateChapterFinish({
    isSaved: true,
    saving: false,
    diskError: '磁盘已满',
    wordCount: 100,
    chapterGoal: 0,
    openNotesCount: 0,
    proofChecked: true,
    postProcessDone: true,
  })
  const byId = Object.fromEntries(r.items.map(i => [i.id, i]))
  assert.equal(byId.saved.status, 'warn')
  assert.match(byId.saved.detail, /磁盘已满/)
  assert.equal(byId.goal.status, 'ok')
})
