# dsvs 开发版改造说明（2026-12-22）

## 来源与基线

- 从 `git@github.com:yfireabyss/dsh-short-video-studio.git` 克隆原版 `1.19.0`（main）。
- 同步本机运行版 `1.19.0-35aimovies-fork.1` 的全部 fork 改动（3 个文件）：
  - `lib/index.js`：job-mcp 传输层（提交/轮询/下载/上传/节点探测）、`guide_refs` 锚点默认复用 `refs[0]`、GUIDANCE 更新、`installBundledSkills()` 停用、`_internals` 暴露传输层；
  - `package.json`：fork 版本号与说明；
  - `cordis.patch.yml`：preset 作用域挂载（本次已改为全局挂载，见下）。
- 另同步了运行版当时**尚未提交**的 5 行（`guide_refs`），保证与本机行为一致。

## 本次改造

### 1. 入口 `/dsh-short-video-studio/` → `/dsvs/`

| 路径 | 作用 |
|---|---|
| `/dsvs/` | 对话列表首页（三列：项目名称 / 对话名称 / 访问地址） |
| `/dsvs/canvas/` | 画布页（原 studio 静态站，资源仍用相对路径） |
| `/dsvs/api/…` | 画布 API |
| `/dsvs/media?…` | 画布媒体 |
| `/dsh-short-video-studio/…` | 旧入口，302 到 `/dsvs/canvas/`（保留 query） |

### 2. 首页对话列表

- 「用过画布」的判据：工作区里存在 `<workspace>/canvas/<sessionId>/project.json`；与会话是否还活着无关。
- 项目名称 = `workspaceRegistry` 的工作区 title（缺省目录名）。
- 对话名称 = `ctx.sessionQuery.readTitleSnapshots()` 折叠的会话标题；取不到退回会话 id 短码；服务缺席时整页不失败。
- 访问地址 = `./canvas/?sessionId=…&workspaceId=…`（**相对地址**，不含 host/端口/前缀），3080 直连与 3081 反代通用。
- 按画布工程 mtime 倒序；HTML 全部转义。

### 3. 配套修改视频制作 agent

`../dsh-bundle-video-agent/`（`@local/dsh-video-agent`）：

- 插件 host 行在 `cordis.patch.yml` 中**全局启用**（原来 `disabled: true`，只在 preset 作用域加载）；
- preset `video-studio` 的 `plugins` 里**移除** `short-video-studio`，避免双实例；
- 原因：`/dsvs/` 首页要像原来的入口一样随时可达，不能依赖某个 `video-studio` 会话是否存在。

## 验证

### 离线冒烟（工作区，node）

| 脚本 | 结果 |
|---|---|
| `scripts/smoke-index-page.mjs` | 31 / 31 |
| `scripts/smoke-routes-dsvs.mjs`（真 HTTP 服务器） | 37 / 37 |
| `scripts/smoke-tools.mjs` | 202 / 202 |
| `scripts/smoke-canvas-home.mjs` | 90 / 90 |
| `scripts/smoke-assets.mjs` | 145 / 145 |

基线既有失败（与本次改动无关）：`smoke-pdf.mjs`（本机 cupsfilter 坏）、`smoke-tier-resolution.mjs`（2 项）、`smoke-prompt-bank.mjs`（fork 改走 job-mcp 后假 ComfyUI 测试失配）。

### 真 DSH 容器端到端

- 测试容器：`dsh-docker:1.2` 镜像，DSH `0.3.0-rc.3`（与本机完全一致），独立 `/dsh-home`（`/var/dsh-lab/dsh-home-dsvs-test`）。
- 用官方 `dsh plugin --profile web add file:<dir>` 安装两个包（pnpm 12.23.0，store 对齐）。
- 放一份真实工作区 + 画布工程后：

```
/dsvs/                 200  三列列出「测试项目甲 / dsvs-001 / ./canvas/?sessionId=…」
/dsvs/canvas/          200  画布页，token 正常注入
/dsvs/canvas/app.js    200  63957 字节
/dsvs/canvas/app.css   200  21420 字节
/dsh-short-video-studio/  302 → /dsvs/canvas/
```

## 部署方式（重要）

**不要**直接把文件 `cp` 到正在运行的 profile 包目录。正确方式是：

1. 在工作区完成包；
2. `plugin_manager` 的 `install_bundle`（Agent 内），或 `dsh plugin --profile web add file:<包目录>`（CLI）；
3. 由 DSH/pnpm 写 profile 的 `package.json` 与 `cordis.patch.yml`；
4. 以 `application: applied` / 日志无加载错误为准，不以「文件写进去了」为准。

本次开发版**尚未安装到本机运行中的 profile**——本机运行版已回滚到改动前原状。
