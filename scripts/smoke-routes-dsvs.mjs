/**
 * scripts/smoke-routes-dsvs.mjs — 路由分发端到端冒烟（真 HTTP 服务器，不启浏览器、不触网）。
 *
 * 用一个假宿主把 apply() 跑起来，拿到真实注册的路由 handler，挂到一个**真** http 服务器上，
 * 然后像浏览器那样发请求，逐条断言：
 *   1) GET /dsvs/            → 200 HTML 对话列表（三列表头）
 *   2) GET /dsvs             → 同上（不带斜杠也要能进）
 *   3) GET /dsvs/canvas/     → 200 画布页（注入 token）
 *   4) GET /dsvs/canvas/app.js → 200 静态资源（相对路径解析正确、内容完整）
 *   5) GET /dsvs/api/...     无 token → 403
 *   6) GET /dsvs/nope        → 404
 *   7) GET /dsh-short-video-studio/ → 302 到 /dsvs/canvas/（保旧书签，且带 query）
 *   8) 首页里的访问地址是相对地址，按首页位置解析后能打开画布页（闭环）
 *
 * 用真服务器而不是假 res：静态文件走 createReadStream().pipe(res)，假 res 很难忠实
 * 模拟流的 finish/close 语义，容易把「实现对不对」测成「假对象像不像」。
 *
 * 用法：node scripts/smoke-routes-dsvs.mjs
 */

process.env.DSH_SVS_CONFIG = process.env.DSH_SVS_CONFIG || '/nonexistent/svs-smoke-routes.json'

import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, _internals } from '../lib/index.js'

const { ROUTE_ROOT, CANVAS_ROUTE, LEGACY_ROUTE_ROOT } = _internals

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}
const eq = (name, got, want) => ok(name, String(got) === String(want), `期望 ${want}，实际 ${got}`)

// --- 造工作区（带一个真画布目录）--------------------------------------------
const ws = mkdtempSync(join(tmpdir(), 'svs-routes-ws-'))
const SID = 'session-routes-1'
mkdirSync(join(ws, 'canvas', SID), { recursive: true })
writeFileSync(join(ws, 'canvas', SID, 'project.json'), JSON.stringify({ schemaVersion: 1, sessionId: SID, settings: {}, nodes: [] }))

// --- 假宿主：收集注册的路由 ------------------------------------------------
const routes = new Map()
const mockCtx = {
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
  on: () => () => {},
  webServer: {
    register: (route) => {
      if (route.handler) routes.set(route.path, route.handler)
      return () => {}
    },
  },
  tools: { register: () => () => {}, get: () => undefined, execute: async () => ({}) },
  systemPrompt: { section: () => () => {} },
  workspaceRegistry: {
    get: (id) => (String(id) === 'ws-1' ? { id: 'ws-1', path: ws, title: '测试项目', sessionIds: [SID] } : undefined),
    list: () => [{ id: 'ws-1', path: ws, title: '测试项目', sessionIds: [SID] }],
    resolveByPath: async () => undefined,
    archivedSessionIds: [],
  },
  sessionQuery: {
    readTitleSnapshots: async (ids) => ids.map((id) => ({
      sessionId: id, status: 'fulfilled', value: { title: { title: '路由测试对话' } },
    })),
  },
  sessions: { get: () => undefined, list: () => [] },
}

apply(mockCtx)
ok('注册了主路由', routes.has(ROUTE_ROOT), [...routes.keys()].join(','))
ok('注册了旧入口路由', routes.has(LEGACY_ROUTE_ROOT), [...routes.keys()].join(','))

// --- 真服务器：按 prefix 最长匹配分发 ---------------------------------------
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname
  const prefixes = [...routes.keys()].sort((a, b) => b.length - a.length)
  const hit = prefixes.find((p) => pathname === p || pathname.startsWith(p + '/'))
  if (!hit) { res.writeHead(404); res.end('no route'); return }
  try {
    await routes.get(hit)(req, res)
  } catch (error) {
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, message: String(error?.message || error) }))
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE = 'http://127.0.0.1:' + server.address().port

const get = async (path) => {
  const res = await fetch(BASE + path, { redirect: 'manual' })
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() }
}

// --- 1. 首页 -----------------------------------------------------------------
console.log('\n[1] 首页 /dsvs/')
for (const p of [ROUTE_ROOT + '/', ROUTE_ROOT]) {
  const r = await get(p)
  eq(`GET ${p} → 200`, r.status, 200)
  ok(`GET ${p} 是 HTML`, String(r.headers['content-type']).includes('text/html'))
  ok(`GET ${p} 有三列表头`,
    r.text.includes('<th>项目名称</th>') && r.text.includes('<th>对话名称</th>') && r.text.includes('<th>访问地址</th>'))
  ok(`GET ${p} 列出画布会话`, r.text.includes(SID) && r.text.includes('测试项目') && r.text.includes('路由测试对话'))
  ok(`GET ${p} 地址是相对的`, r.text.includes('./canvas/?sessionId='))
  ok(`GET ${p} 不含绝对 host`, !r.text.includes(BASE + ROUTE_ROOT))
}

// --- 2. 画布页 ---------------------------------------------------------------
console.log('\n[2] 画布页 /dsvs/canvas/')
const canvasPage = await get(CANVAS_ROUTE + '/?sessionId=' + SID)
eq('GET 画布页 → 200', canvasPage.status, 200)
ok('画布页是 HTML', String(canvasPage.headers['content-type']).includes('text/html'))
ok('画布页注入了 token', /__DSH_SVS_TOKEN__\s*=\s*"[^"]+"/.test(canvasPage.text))
ok('画布页引用了相对 app.js', canvasPage.text.includes('./app.js'))

const appJs = await get(CANVAS_ROUTE + '/app.js')
eq('GET 画布页 app.js → 200', appJs.status, 200)
ok('app.js 内容完整（>50KB）', appJs.text.length > 50000, String(appJs.text.length))
ok('app.js 的 ROUTE_ROOT 已改为 /dsvs', appJs.text.includes("const ROUTE_ROOT = '/dsvs'"))

const appCss = await get(CANVAS_ROUTE + '/app.css')
eq('GET 画布页 app.css → 200', appCss.status, 200)
ok('app.css 内容非空', appCss.text.length > 1000)

// --- 3. 鉴权与 404 -----------------------------------------------------------
console.log('\n[3] 鉴权与 404')
const noToken = await get(ROUTE_ROOT + '/api/assets?sessionId=' + SID)
eq('API 无 token → 403', noToken.status, 403)

const missing = await get(ROUTE_ROOT + '/nope')
eq('未知路径 → 404', missing.status, 404)

// --- 4. 旧入口重定向 ---------------------------------------------------------
console.log('\n[4] 旧入口重定向')
const old1 = await get(LEGACY_ROUTE_ROOT + '/?sessionId=' + SID + '&workspaceId=ws-1')
eq('旧入口 → 302', old1.status, 302)
eq('重定向到新画布页', old1.headers.location, CANVAS_ROUTE + '/?sessionId=' + SID + '&workspaceId=ws-1')

const old2 = await get(LEGACY_ROUTE_ROOT)
eq('旧入口无斜杠 → 302', old2.status, 302)
ok('重定向到画布页根', String(old2.headers.location).startsWith(CANVAS_ROUTE))

// --- 5. 首页地址 → 画布页闭环 --------------------------------------------------
console.log('\n[5] 首页地址 → 画布页闭环')
const homeHtml = (await get(ROUTE_ROOT + '/')).text
const hrefs = [...homeHtml.matchAll(/href="(\.\/canvas\/\?[^"]+)"/g)].map((m) => m[1])
ok('首页至少给出一个访问地址', hrefs.length > 0, homeHtml.slice(0, 200))
if (hrefs.length) {
  // 相对地址按首页位置（/dsvs/）解析 → /dsvs/canvas/?…
  const resolved = new URL(hrefs[0], BASE + ROUTE_ROOT + '/')
  eq('相对地址解析到画布页', resolved.pathname, CANVAS_ROUTE + '/')
  const followed = await get(resolved.pathname + resolved.search)
  eq('按首页地址能打开画布页', followed.status, 200)
  ok('打开的是画布（含 token 注入）', /__DSH_SVS_TOKEN__/.test(followed.text))
}

// --- 6. 反向代理口径：相对地址不随端口/前缀变化 ---------------------------------
console.log('\n[6] 反向代理口径')
// 3081 反代到 3080 时，路径前缀不变、host/端口变。相对地址必须与两者都无关。
ok('首页不含 3080 端口字样', !homeHtml.includes(':3080'))
ok('首页不含 3081 端口字样', !homeHtml.includes(':3081'))
ok('首页不含 http(s) 绝对地址', !/https?:\/\//.test(homeHtml.replace(/https?:\/\/localhost/g, '')))
ok('画布页资源引用都是相对路径',
  canvasPage.text.includes('href="./app.css') && canvasPage.text.includes('src="./app.js'))

server.close()
rmSync(ws, { recursive: true, force: true })

console.log(`\n${fail === 0 ? '全部通过' : '有失败项'}：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
