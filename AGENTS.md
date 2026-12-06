# AGENTS.md

## 项目概述

企业微信群会议室预约系统（Next.js App Router 版）。承载企微群内页面、OAuth 回跳、预约审批、全站日历和附件上传下载。企业微信识别员工身份，火山引擎 Supabase Workspace 存储预约数据与附件。客户端只调用同源 Next.js 接口。

## 技术栈

- 框架：Next.js 15.5.x（App Router，SSR + Route Handlers），React 19
- 语言：JavaScript（ESM，`.jsx` / `.mjs`），非 TypeScript
- 样式：原生 CSS（`app/globals.css`），组件级样式随组件
- 日历：FullCalendar 6.1.22（core / daygrid / timegrid）
- 图标：lucide-react
- 数据：火山引擎 Supabase（REST / RPC / Storage 私有桶），仅服务端直连，走 HTTPS
- 包管理器：**pnpm**（`packageManager: pnpm@9.15.9`，锁文件 `pnpm-lock.yaml`）。不要用 npm / yarn
- 运行时：Node.js 24（`.coze` requires `nodejs-24`；package.json engines `>=22.12`）

## 目录结构

- `app/` App Router 页面：`page.jsx`（时段总览）、`rooms/[id]`、`calendar`、`admin`、`auth/{start,callback}`、`api/*`
- `app/api/` 服务端路由：`admin`、`bookings`、`bookings/[id]/actions`、`bookings/[id]/attachments`、`bootstrap`
- `components/` React 组件（Workspace、日历、表单等）
- `lib/` 服务端逻辑：`config.mjs`（配置读取）、`context.mjs`（服务单例）、`session.mjs`（会话/鉴权）、`wecom.mjs`（企微 OAuth 与消息）、`data.mjs`（Supabase RPC）、`attachments.mjs`（附件）、`mutation.mjs`、`admin.mjs`、`tickets.mjs`、`http.mjs`
- `db/` SQL 迁移（001 bookings、002 attachments、003 admin），按序执行
- `scripts/` 运维脚本 + 预览脚本；`tests/` 单元与集成测试
- `design/` 离线原型与验收记录；`DESIGN.md` 全站设计规范

## 关键入口 / 核心模块

- 页面鉴权：`lib/session.mjs` 的 `requirePageSession`，无会话重定向 `/auth/start`
- API 鉴权：`actorFor(request)` 从 cookie 验签，`sameOrigin` 校验同源
- 配置读取：`lib/config.mjs` 的 `readConfig`，缺项即抛错（必须配齐环境变量）
- 服务单例：`lib/context.mjs` 的 `getServices()`，首次调用初始化 RPC 与企微客户端
- 健康检查：`/health` 返回 `{ ok: true }`

## 运行与预览

- 项目类型 `web`，`preview_enable = "enabled"`，预览走 `[dev]` 脚本
- 预览：`scripts/coze-preview-build.sh`（`pnpm install`）+ `scripts/coze-preview-run.sh`（从 `.preview` 读 `expose_port`=5000，绑定 `0.0.0.0`，`next dev`）
- 部署：`.cozeproj/scripts/deploy_build.sh`（install + build）+ `deploy_run.sh`（`next start --port 5000`）
- 本地预览依赖 `.env.local`（已被 gitignore，含占位配置）。真实联调需填真实企微/Supabase 值，见 README 与 `.env.example`
- 配置缺项时页面直接 500（`readConfig` 抛错），不是代码 bug
- 验证：`pnpm test`（单元）；`pnpm run build`；`/health` 探活

## 用户偏好与长期约束

- Node 项目只用 pnpm，已在 `2025` 迁移（删除原 `package-lock.json`，可回 git 历史恢复）
- 预览/部署端口固定 5000，脚本从 `.preview` 读取，不硬编码
- 前端调用本项目接口用相对路径 `/api/...`，不硬编码域名/IP

## 常见问题和预防

- 沙箱根目录存在 `/pnpm-lock.yaml` 会让 Next.js 误判 workspace root，已在 `next.config.mjs` 固定 `outputFileTracingRoot` 消除
- 无 `.env.local` 时首页 500（缺 SESSION_SECRET 等），属预期，配齐后重定向登录
- API 无会话返回 401、跨源 POST 返回 403，属正常鉴权行为，非接口故障
- 端口残留导致 `EADDRINUSE`：run 脚本已自带 `fuser -k` 清理；绝不碰 9000 端口
