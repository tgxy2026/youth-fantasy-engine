// ============ 地图导出（4.0 Phase B）：独立 SVG 渲染 / 两种模式 / 选项 / 黑白风格 ============
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { TableRow } from '../src/lib/types'
import {
  MAP_CARTO_STYLE_IDS,
} from '../src/lib/settings/palette'
import {
  computeVisualCenter, shapeOfCells, type Marker, type SpaceShape,
} from '../src/components/world/geoMapGeometry'
import { MAP_MONO_STYLES, MONO_HATCH_GLYPH, MONO_HATCH_TILE } from '../src/components/world/geoMapMono'
import {
  DEFAULT_MAP_EXPORT_OPTIONS, FALLBACK_THEME_EXPORT_THEME, MAX_EXPORT_SIDE,
  buildExportFileName, buildMapExportSvg, computeExportPixels, computeExportWorldRect,
  sanitizeExportStem, type MapExportInput,
} from '../src/components/world/geoMapExport'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')

function cellsList(cells: string[]): Set<string> { return new Set(cells) }

function fixture(): MapExportInput {
  const m1: Marker = { id: 'm1', name: '沧澜<大陆>', category: '大陆', parent: '' }
  const m2: Marker = { id: 'm2', name: '云州', category: '区域', parent: '沧澜<大陆>' }
  const m3: Marker = { id: 'm3', name: '山脉', category: '山脉', parent: '云州' }
  const shapes = new Map<string, SpaceShape>()
  shapes.set('m1', shapeOfCells(cellsList(['0,0', '1,0', '2,0', '0,1', '1,1'])))
  shapes.set('m2', shapeOfCells(cellsList(['1,0', '2,0', '1,1'])))
  shapes.set('m3', shapeOfCells(cellsList(['1,0'])))
  const vc = new Map<string, { x: number; y: number }>()
  for (const [id, s] of shapes) vc.set(id, computeVisualCenter(s.cells))
  return {
    mapName: '苍澜全图 & <测试>',
    mapMode: '格子',
    kmPerCell: 1,
    mapStyle: 'parchment',
    mapSeed: 7,
    markers: [m1, m2, m3],
    spaceShapes: shapes,
    spaceColors: new Map([['m1', '#c28b5b'], ['m2', '#6d908b'], ['m3', '#b86b64']]),
    depthMap: new Map([['m1', 0], ['m2', 1], ['m3', 2]]),
    drawnIds: new Set(['m1', 'm2', 'm3']),
    visualCenters: vc,
    childMapByMarkerId: new Map<string, TableRow>(),
    pins: [
      { id: 'p1', name: '青云&观', x: 20, y: 10, geoId: 'missing' },
      { id: 'p2', name: '自由钉', x: -10, y: 40 },
    ],
    vp: { w: 1000, h: 700 },
    view: { x: -100, y: -50, k: 2 },
    mapImage: '',
    mapImageSize: null,
    mono: false,
  }
}

function main() {
  // ---------- ① 文件名清洗 ----------
  {
    ok('非法文件名字符替换为下划线',
      sanitizeExportStem('a/b\\c:d*e?f"g<h>i|j') === 'a_b_c_d_e_f_g_h_i_j', sanitizeExportStem('a/b\\c:d*e?f"g<h>i|j'))
    ok('空名回退「地图」；导出文件名带扩展名',
      sanitizeExportStem('   ') === '地图' && buildExportFileName('', 'png') === '地图.png')
    ok('png / svg 扩展名正确', buildExportFileName('苍澜 全图', 'png') === '苍澜 全图.png' && buildExportFileName('苍澜 全图', 'svg') === '苍澜 全图.svg')
    ok('截断超长名称（≤80 字）', sanitizeExportStem('长'.repeat(200)).length <= 80)
    ok('去掉首尾点与空白，保证可用作文件名', sanitizeExportStem(' .. 名称.. ') === '名称')
  }

  // ---------- ② 导出范围与像素 ----------
  {
    const base = fixture()
    const viewRect = computeExportWorldRect(base, { ...DEFAULT_MAP_EXPORT_OPTIONS, scope: 'view' })
    ok('当前视口 = view 反算世界坐标（1000×700 / k=2）',
      viewRect.x === 50 && viewRect.y === 25 && viewRect.w === 500 && viewRect.h === 350,
      JSON.stringify(viewRect))
    const fullRect = computeExportWorldRect(base, { ...DEFAULT_MAP_EXPORT_OPTIONS, scope: 'full' })
    const img = { ...base, mapMode: '图片' as const, mapImageSize: { w: 1600, h: 900 } }
    const imgRect = computeExportWorldRect(img, { ...DEFAULT_MAP_EXPORT_OPTIONS, scope: 'full' })
    ok('纯图片全图 = 底图尺寸原点矩形', imgRect.x === 0 && imgRect.y === 0 && imgRect.w === 1600 && imgRect.h === 900)
    const empty = { ...base, markers: [], drawnIds: new Set<string>(), pins: [] }
    ok('空白地图全图回退当前视口范围', JSON.stringify(computeExportWorldRect(empty, DEFAULT_MAP_EXPORT_OPTIONS)) === JSON.stringify(viewRect))
    ok('全图覆盖所有已绘制范围与图钉（含留白）', fullRect.x < 0 && fullRect.y < 0 && fullRect.x + fullRect.w > 60 && fullRect.y + fullRect.h > 40,
      JSON.stringify(fullRect))

    const px1 = computeExportPixels({ x: 0, y: 0, w: 500, h: 300 }, 1)
    const px2 = computeExportPixels({ x: 0, y: 0, w: 500, h: 300 }, 2)
    ok('2x 输出像素正好是 1x 的两倍', px1.width === 500 && px1.height === 300 && px2.width === 1000 && px2.height === 600)
    const capped = computeExportPixels({ x: 0, y: 0, w: 5000, h: 2500 }, 2)
    ok('超长边受 MAX_EXPORT_SIDE 限制且保持宽高比', capped.width === MAX_EXPORT_SIDE && capped.height === Math.round(MAX_EXPORT_SIDE / 2),
      JSON.stringify(capped))
  }

  // ---------- ③ 独立 SVG：内联样式 / 无 class / 无变量 / 各层齐全 ----------
  {
    const input = fixture()
    const res = buildMapExportSvg(input, DEFAULT_MAP_EXPORT_OPTIONS, FALLBACK_THEME_EXPORT_THEME)
    const svg = res.svg
    ok('输出尺寸与像素计算一致', res.width === computeExportPixels(res.rect, 2).width && res.height === computeExportPixels(res.rect, 2).height,
      `${res.width}x${res.height}`)
    ok('SVG 带 xmlns / viewBox / 内联中文字体族',
      svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svg.includes('viewBox="')
      && svg.includes('Noto Serif SC') && svg.includes('Microsoft YaHei'))
    ok('不使用 class / CSS 变量 / foreignObject（脱离页面不丢色）',
      !/class=/.test(svg) && !svg.includes('var(--') && !svg.includes('foreignObject') && !svg.includes('<style'))
    ok('包含区域层 / 标注层 / 图钉层 / 比例尺 / 指北针 / 标题',
      svg.includes('data-layer="map-regions"') && svg.includes('data-layer="map-labels"')
      && svg.includes('data-layer="map-pins"') && svg.includes('data-layer="map-scalebar"')
      && svg.includes('data-layer="map-compass"') && svg.includes('data-layer="map-title"'))
    ok('地名与标题做了 XML 转义（不会因 < & 破坏 SVG）',
      svg.includes('沧澜&lt;大陆&gt;') && svg.includes('苍澜全图 &amp; &lt;测试&gt;') && svg.includes('青云&amp;观'))
    ok('背景使用传入主题色（当前主题）', svg.includes('fill="#101116"'))
    ok('比例尺按每格公里写出「1 格 = 1 公里」', svg.includes('1 格 = 1 公里'))
    ok('纹理走独立 defs（无页面 class 依赖）', svg.includes('<defs>') && svg.includes('gm-pat-mountain'))

    const print = buildMapExportSvg(input, { ...DEFAULT_MAP_EXPORT_OPTIONS, background: 'print' }, FALLBACK_THEME_EXPORT_THEME)
    ok('白底打印：背景切换为 #ffffff（不跟当前主题）',
      print.svg.includes('fill="#ffffff"') && !print.svg.includes('fill="#101116"'))
    const bare = buildMapExportSvg(input, {
      ...DEFAULT_MAP_EXPORT_OPTIONS, includeScaleBar: false, includeCompass: false, includeTitle: false,
    }, FALLBACK_THEME_EXPORT_THEME)
    ok('附带项可关闭（比例尺/指北针/标题均不输出）',
      !bare.svg.includes('data-layer="map-scalebar"') && !bare.svg.includes('data-layer="map-compass"')
      && !bare.svg.includes('data-layer="map-title"'))
    const viewSvg = buildMapExportSvg(input, { ...DEFAULT_MAP_EXPORT_OPTIONS, scope: 'view', scale: 1 }, FALLBACK_THEME_EXPORT_THEME)
    ok('当前视口导出：viewBox 为可见世界范围，输出像素更小',
      viewSvg.svg.includes('viewBox="50 25 500 350"') && viewSvg.width === 500 && viewSvg.height === 350,
      `${viewSvg.width}x${viewSvg.height}`)
  }

  // ---------- ④ 纯图片模式 ----------
  {
    const input = {
      ...fixture(),
      mapMode: '图片' as const,
      mapImage: 'data:image/png;base64,AAAA',
      mapImageSize: { w: 1600, h: 900 },
    }
    const res = buildMapExportSvg(input, DEFAULT_MAP_EXPORT_OPTIONS, FALLBACK_THEME_EXPORT_THEME)
    ok('纯图片模式只输出底图与标题，不混入格网/图钉/比例尺/指北针',
      res.svg.includes('<image href="data:image/png;base64,AAAA"') && res.svg.includes('data-layer="map-title"')
      && !res.svg.includes('data-layer="map-regions"') && !res.svg.includes('data-layer="map-pins"')
      && !res.svg.includes('data-layer="map-scalebar"') && !res.svg.includes('data-layer="map-compass"'))
    ok('纯图片导出范围 = 底图原始尺寸（2x 输出 = 3200×1800）', res.width === 3200 && res.height === 1800, `${res.width}x${res.height}`)
    const noTitle = buildMapExportSvg(input, { ...DEFAULT_MAP_EXPORT_OPTIONS, includeTitle: false }, FALLBACK_THEME_EXPORT_THEME)
    ok('纯图片模式可关闭标题', !noTitle.svg.includes('data-layer="map-title"'))
  }

  // ---------- ⑤ 黑白主题导出（严格二值，无半透明）----------
  {
    const input = { ...fixture(), mono: true }
    const monoTheme = { ...FALLBACK_THEME_EXPORT_THEME, bg: '#ffffff', ink: '#000000', halo: '#ffffff', panel: '#ffffff', monoFill: '#ffffff', border: '#000000', barA: '#000000', barB: '#ffffff', pinFill: '#000000', pinInk: '#ffffff' }
    const res = buildMapExportSvg(input, DEFAULT_MAP_EXPORT_OPTIONS, monoTheme)
    ok('黑白导出无任何非二值透明度（无 0.xx 的 opacity / fill-opacity）',
      !/opacity="0\.\d/.test(res.svg) && !/fill-opacity="0\.\d/.test(res.svg))
    ok('黑白导出使用纯黑/纯白填充与描边', res.svg.includes('fill="#ffffff"') && res.svg.includes('stroke="#000000"'))
  }

  // ---------- ⑥ 黑白六风格映射 + 顶栏/编辑器/帮助同步 ----------
  {
    ok('6 套风格都有黑白映射且纹理类型互不相同',
      MAP_CARTO_STYLE_IDS.length === 6
      && MAP_CARTO_STYLE_IDS.every(id => !!MAP_MONO_STYLES[id])
      && new Set(MAP_CARTO_STYLE_IDS.map(id => MAP_MONO_STYLES[id].hatch)).size === 6)
    ok('六套风格线宽系数 / 层级线型各不相同',
      new Set(MAP_CARTO_STYLE_IDS.map(id => MAP_MONO_STYLES[id].strokeScale)).size === 6
      && new Set(MAP_CARTO_STYLE_IDS.map(id => (MAP_MONO_STYLES[id].depthDash[1] ?? ''))).size === 6)
    ok('每种纹理都有平铺尺寸与选单预览路径',
      MAP_CARTO_STYLE_IDS.every(id => {
        const h = MAP_MONO_STYLES[id].hatch
        return !!MONO_HATCH_TILE[h] && MONO_HATCH_TILE[h].w > 0 && MONO_HATCH_TILE[h].h > 0 && !!MONO_HATCH_GLYPH[h]
      }))
    const editor = read('src/components/world/GeoMapEditor.tsx')
    const topbar = read('src/components/world/GeoMapTopbar.tsx')
    const statusBar = read('src/components/world/GeoMapStatusBar.tsx')
    const help = read('src/lib/help/articles/world-extra.ts')
    const registry = read('src/lib/help/registry.ts')
    ok('编辑器在 mono 下应用风格线型/线宽并叠加纯黑纹理层',
      editor.includes('monoStyle.depthDash') && editor.includes('monoStyle.strokeScale')
      && editor.includes('<GeoMapMonoDefs') && editor.includes('fill="url(#gm-mono-hatch)"'))
    ok('顶栏风格下拉在 mono 下仍可用，并用黑白纹理预览替代彩色色点',
      !topbar.includes('!isImageMode && !mono') && topbar.includes('MonoStyleSwatch') && topbar.includes('MAP_MONO_STYLES'))
    ok('状态条黑白文案体现当前风格', statusBar.includes('黑白图案化'))
    ok('黑白纹理全部为纯黑实色（无 opacity 属性、无 stroke 依赖取样）', (() => {
      const defs = read('src/components/world/GeoMapMonoDefs.tsx')
      return defs.includes('fill={ink}') && !defs.includes('opacity') && !defs.includes('stroke=')
    })())
    ok('帮助文章说明 6 套风格 / 图钉 / 标尺 / 导出，且内容版本已递增',
      help.includes('6 套制图风格') && help.includes('「图钉」工具') && help.includes('「标尺」测距') && help.includes('导出图片')
      && Number(registry.match(/CONTENT_VERSION = (\d+)/)?.[1] ?? 0) >= 56)
  }

  // ---------- ⑦ 下载与失败回退链路（源码闸）----------
  {
    const dom = read('src/components/world/geoMapExportDom.ts')
    const dialog = read('src/components/world/GeoMapExportDialog.tsx')
    const editor = read('src/components/world/GeoMapEditor.tsx')
    ok('PNG 光栅化用 canvas.toBlob；失败时回退下载 SVG 并报告原因',
      dom.includes("canvas.toBlob") && dom.includes("buildExportFileName(mapName, 'svg')")
      && dom.includes('fellBack: true, reason') && dom.includes('SecurityError'))
    ok('编辑器导出成功后如实提示尺寸，回退时明确说明',
      editor.includes('已导出地图 PNG') && editor.includes('已改为下载 SVG'))
    ok('导出弹窗提供范围/倍率/背景/比例尺/指北针/标题选项',
      dialog.includes("value: 'view'") && dialog.includes("value: 'full'") && dialog.includes('1x')
      && dialog.includes('2x') && dialog.includes('白底打印') && dialog.includes('比例尺')
      && dialog.includes('指北针') && dialog.includes('标题'))
    ok('纯图片模式无图片时禁用导出并明确提示',
      dialog.includes('尚未上传图片，无法导出') && editor.indexOf("if (isImageMode && !mapImage)") > 0)
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} geoMapExport ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}

main()
