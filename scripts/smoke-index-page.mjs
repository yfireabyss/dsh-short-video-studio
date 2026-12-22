/**
 * scripts/smoke-index-page.mjs — 对话列表首页冒烟测试（不启浏览器、不触网）。
 *
 * 覆盖本 fork 新增的入口改造：
 *  1) 路由常量：ROUTE_ROOT=/dsvs、CANVAS_ROUTE=/dsvs/canvas、旧入口保留；
 *  2) 会话枚举：只认「工作区里留下 project.json」的会话，无画布的会话不列；
 *  3) 三列数据：项目名称（工作区标题）/ 对话名称（会话标题，缺失降级短码）/ 访问地址；
 *  4) 访问地址是**相对地址**（./canvas/?…），不含 host/端口/绝对路径——
 *     这是 3080 直连与 3081 反向代理都能用的前提；
 *  5) 渲染：三列表头齐全、HTML 转义、空态可读。
 *
 * 用法：node scripts/smoke-index-page.mjs
 */

// 测试隔离：不读本机 ~/.dsh 里的真实配置
process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-smoke-index.json'

import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _internals } from '../lib/index.js'

const {
  ROUTE_ROOT, CANVAS_ROUTE, LEGACY_ROUTE_ROOT,
  listCanvasSessions, renderIndexHtml, canvasHref, workspaceLabel, shortSessionId,
} = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, got === want, `期望 ${want}，实际 ${got}`)

// --- 1. 路由常量 -------------------------------------------------------------
console.log('\n[1] 路由常量')
eq('ROUTE_ROOT 为 /dsvs', ROUTE_ROOT, '/dsvs')
eq('CANVAS_ROUTE 为 /dsvs/canvas', CANVAS_ROUTE, '/dsvs/canvas')
eq('旧入口保留', LEGACY_ROUTE_ROOT, '/dsh-short-video-studio')
ok('画布页挂在根之下', CANVAS_ROUTE.startsWith(ROUTE_ROOT + '/'))

// --- 2. 造一个假工作区 -------------------------------------------------------
console.log('\n[2] 会话枚举')
const tmp = await mkdtemp(join(tmpdir(), 'svs-index-'))
const wsA = join(tmp, 'ws-a')
const wsB = join(tmp, 'ws-b')

// 工作区 A：两个会话有画布
mkdirSync(join(wsA, 'canvas', 'sess-alpha'), { recursive: true })
writeFileSync(join(wsA, 'canvas', 'sess-alpha', 'project.json'), '{"schemaVersion":1}')
mkdirSync(join(wsA, 'canvas', 'session-beta'), { recursive: true })
writeFileSync(join(wsA, 'canvas', 'session-beta', 'project.json'), '{"schemaVersion":1}')
// 工作区 A：一个目录只有媒体没有 project.json —— 不算用过画布
mkdirSync(join(wsA, 'canvas', 'sess-no-project'), { recursive: true })
writeFileSync(join(wsA, 'canvas', 'sess-no-project', 'x.png'), 'png')
// 工作区 B：一个会话有画布
mkdirSync(join(wsB, 'canvas', 'sess-gamma'), { recursive: true })
writeFileSync(join(wsB, 'canvas', 'sess-gamma', 'project.json'), '{"schemaVersion":1}')

const workspaces = [
  { id: 'ws-a', path: wsA, title: '项目甲', sessionIds: ['sess-alpha', 'session-beta'] },
  { id: 'ws-b', path: wsB, title: '', sessionIds: ['sess-gamma'] },
]
const fakeCtx = {
  workspaceRegistry: { list: () => workspaces },
  // 只给 alpha 一个标题；beta/gamma 走降级
  sessionQuery: {
    readTitleSnapshots: async (ids) => ids.map((id) => (
      id === 'sess-alpha'
        ? { sessionId: id, status: 'fulfilled', value: { title: { title: '给猫做广告片' } } }
        : { sessionId: id, status: 'rejected', reason: new Error('no title') }
    )),
  },
}

const rows = await listCanvasSessions(fakeCtx)
eq('枚举到 3 个用过画布的会话', rows.length, 3)
ok('无 project.json 的目录被排除', !rows.some((r) => r.sessionId === 'sess-no-project'))
ok('带 session- 前缀的目录也被收', rows.some((r) => r.sessionId === 'session-beta'))
eq('工作区标题取自 registry', rows.find((r) => r.sessionId === 'sess-alpha').workspaceTitle, '项目甲')
eq('工作区无标题时退回目录名', rows.find((r) => r.sessionId === 'sess-gamma').workspaceTitle, 'ws-b')
eq('会话标题命中', rows.find((r) => r.sessionId === 'sess-alpha').sessionTitle, '给猫做广告片')
eq('会话标题缺失时为空', rows.find((r) => r.sessionId === 'sess-gamma').sessionTitle, '')

// 服务缺席时不得整页失败（老宿主 / 测试宿主）
const noQuery = await listCanvasSessions({ workspaceRegistry: { list: () => workspaces } })
eq('无 sessionQuery 时仍能枚举', noQuery.length, 3)
const noRegistry = await listCanvasSessions({})
eq('无 workspaceRegistry 时返回空', noRegistry.length, 0)

// --- 3. 访问地址 -------------------------------------------------------------
console.log('\n[3] 访问地址')
const href = canvasHref(rows.find((r) => r.sessionId === 'sess-alpha'))
ok('是相对地址（./ 开头）', href.startsWith('./canvas/?'), href)
ok('不含协议/主机', !/^https?:\/\//.test(href) && !href.includes('//'))
ok('带 sessionId', href.includes('sessionId=sess-alpha'))
ok('带 workspaceId', href.includes('workspaceId=ws-a'))

// --- 4. 渲染 -----------------------------------------------------------------
console.log('\n[4] 首页渲染')
const html = renderIndexHtml(rows)
ok('三列表头齐全', html.includes('<th>项目名称</th>') && html.includes('<th>对话名称</th>') && html.includes('<th>访问地址</th>'))
ok('渲染出项目名', html.includes('项目甲'))
ok('渲染出对话名', html.includes('给猫做广告片'))
ok('缺失标题降级为短码', html.includes(shortSessionId('sess-gamma')))
ok('渲染出相对地址', html.includes('./canvas/?sessionId=sess-alpha'))
ok('计数正确', html.includes('共 <span class="count">3</span> 个'))

// 空态
const emptyHtml = renderIndexHtml([])
ok('空态有说明文案', emptyHtml.includes('本机还没有用过画布的对话'))
ok('空态计数为 0', emptyHtml.includes('共 <span class="count">0</span> 个'))

// XSS：标题里的尖括号必须被转义
const evilRows = [{ workspaceId: 'w', workspaceTitle: '<script>x</script>', sessionId: 's1', sessionTitle: '<img onerror=1>', updatedAt: 0 }]
const evilHtml = renderIndexHtml(evilRows)
ok('项目名被转义', !evilHtml.includes('<script>x</script>') && evilHtml.includes('&lt;script&gt;'))
ok('对话名被转义', !evilHtml.includes('<img onerror=1>') && evilHtml.includes('&lt;img onerror=1&gt;'))

// --- 5. 小工具 ---------------------------------------------------------------
console.log('\n[5] 小工具')
eq('workspaceLabel 用 title', workspaceLabel({ title: ' 项目乙 ', path: '/x/y' }), '项目乙')
eq('workspaceLabel 退回目录名', workspaceLabel({ path: '/x/y' }), 'y')
eq('短码去掉 session- 前缀', shortSessionId('session-12345678-aaaa'), '12345678…')
ok('短码不截断过短 id', shortSessionId('abc').length === 3)

// 清理
rmSync(tmp, { recursive: true, force: true })

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
