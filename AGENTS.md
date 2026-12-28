# AGENTS.md

## 项目概述

会议室预约系统（Next.js App Router 版，v0.5.0 + 访客预约）。承载预约审批、全站日历和附件上传下载。火山引擎 Supabase Workspace 存储预约数据与附件。身份识别支持三种入口：企业微信 OAuth（三个 WECOM 参数全填）、Supabase Auth 邮箱密码（WECOM 参数全留空），以及免登录的访客预约（`/guest`，凭浏览器保管的访客凭据）。客户端只调用同源 Next.js 接口。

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

- `app/` App Router 页面：`page.jsx`（时段总览）、`rooms/[id]`、`calendar`、`admin`、`guest`（访客预约）、`auth/{start,callback,login,logout,password}`、`api/*`
- `app/api/` 服务端路由包括 `admin`、`admin/accounts`、`admin/bookings/[id]`、`bookings`、`bookings/[id]/actions`、`bookings/[id]/attachments`、`bootstrap`、`guest/{bootstrap,bookings,bookings/[id]/actions}`
- `components/` React 组件（Workspace、日历、表单等）；`components/admin/` 管理端（`AdminWorkspace`/`AdminLists`/`AdminEditor`/`AccountDialog`/`DeleteAdminDialog` + 纯函数模型 `admin-model.mjs`）
- `lib/` 服务端逻辑：`config.mjs`（配置读取/模式判定）、`context.mjs`（服务单例）、`session.mjs`（会话/鉴权，支持企微与邮箱两种模式）、`wecom.mjs`（企微 OAuth 与消息）、`password.mjs`（邮箱密码认证）、`guest.mjs`/`guest-ticket.mjs`（访客预约与凭据）、`data.mjs`（Supabase RPC）、`attachments.mjs`（附件）、`mutation.mjs`、`admin.mjs`、`admin-accounts.mjs`、`tickets.mjs`、`http.mjs`
- `db/` 根部只放迁移脚本（001 bookings、002 attachments、003 admin、004 wecom-identity、005 guest-bookings、006 business-hours、007 workspace-check、008 super-admin、009 super-review、010 delete-admin），按序执行；`db/fixtures/` 存放示例数据（`rooms.example.sql`、`wecom-binding.example.sql`）、首位管理员模板（`admin-bootstrap.example.sql`，支持填 `admin_email` 自动定位成员编号）与回归 SQL（`*regression.sql`），由 `tests/integration/run.sh` 和 README 引用，不参与常规迁移
- `scripts/` 运维脚本 + 预览脚本；`tests/` 单元与集成测试
- `design/` 离线原型与验收记录；`docs/` 管理端 UX 审计（`ADMIN-UX-AUDIT.md`）与发布检查清单；`DESIGN.md` 全站设计规范

## 关键入口 / 核心模块

- `lib/session.mjs` 的 `requirePageSession` 在无有效会话时重定向到 `/auth/login`。企微用户从登录页发起 `/auth/start` 授权
- `actorFor(request)` 与页面共用会话校验。验签后企微核对当前企业绑定，邮箱通过 `mr_password_session` 核对 Auth 会话、唯一账号映射和启用状态。写请求用 `sameOrigin` 校验同源
- 超管权限由 `mr_private.admins.is_super_admin` 决定。`lib/admin-accounts.mjs` 处理授权与邮箱密码操作。超管按需读取待审详情，提交复用 `bookings/[id]/actions`，保留真实操作者、禁止自审，不扩大附件权限
- `mr_delete_admin` 仅允许超管确认删除其他普通管理员。保留原编号防止复用，保留房间、他人预约和审批历史。Auth 与 Storage 清理在事务提交后执行，剩余任务由 `pnpm run admin:cleanup` 分批重试，每批最多 50 项
- 配置读取：`lib/config.mjs` 的 `readConfig`，缺项即抛错。企微三参数（CORP_ID/AGENT_ID/APP_SECRET）全填为企微模式，全空为邮箱密码模式，部分填写报错
- 必需变量：`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_SERVICE_ROLE`（服务端密钥）、`NEXT_PUBLIC_SUPABASE_ANON_KEY`（邮箱模式必需）；`SESSION_SECRET` 可选（留空由服务端密钥与工作区 URL 派生，需 service key ≥32 字节）
- 服务单例：`lib/context.mjs` 的 `getServices()`，首次调用初始化 RPC 与企微客户端
- 健康检查：`/health` 返回 `{ ok: true }`，只做存活检查。`pnpm run check:ark` 通过仅服务端授权的 `mr_workspace_check()` 验证 RPC 能力及真实营业边界，依赖 007。脚本还会检查 008 至 010 的管理接口。维护任务独立调度
- 可预约时段：每日 **09:30–18:00**（每 30 分钟一格，共 17 格）。前端真源是 `components/model.js` 的 `OPEN_TIME` / `CLOSE_TIME`（时段矩阵、时段下拉、FullCalendar 的 `slotMinTime`/`slotMaxTime` 都由它派生），服务端真源是 `mr_private.parse_slot`（`db/001` 定义，`db/006` 用 `create or replace` 收窄窗口）。改动营业时间要同时改这两处，否则前端能选、后端会拒

- 选时手势：`components/slot-selection.js` 管理鼠标拖选和手机长按滑选；普通点击与键盘继续走原选时逻辑。切换日期/房间时废弃旧手势，无效或取消手势恢复原选区；普通触控滚动不能被阻止。拖选结束后 mouseup/click 落在被废弃的选择上要忽略，不能把刚清空的选择又提交一次。手机长按滑选到网格自身滚动极限时，要接力滚动页面（`document.scrollingElement`）才能选到最早/最晚时段；接力时不能让页面滚过静止的指针位置

- 管理端模型：`components/admin/admin-model.mjs` 是 sites/rooms/members 三类表单的纯函数层（`createAdminDraft`/`buildAdminPayload`/`validateAdminDraft`/`adminDraftKey`/`adminRecordMatches`/`adminErrorInfo`），无 React 依赖，单测在 `tests/admin-model.test.mjs`。draft 持有自己的数组，编辑不污染服务端快照；保存失败时保留用户输入，只有成功才重置，版本冲突（"已被其他管理员更新"）要提示刷新而非清空表单

## 运行与预览

- 项目类型 `web`，`preview_enable = "enabled"`，预览走 `[dev]` 脚本
- 预览：`scripts/coze-preview-build.sh`（`pnpm install`）+ `scripts/coze-preview-run.sh`（从 `.preview` 读 `expose_port`=5000，绑定 `0.0.0.0`，`next dev`）
- 部署：`.cozeproj/scripts/deploy_build.sh`（install + build）+ `deploy_run.sh`（用 `node node_modules/next/dist/bin/next start` 直接启动，绑定 `0.0.0.0:5000`；`node_modules/next` 缺失时才回退 `pnpm run start`）
- 本地预览依赖 `.env.local`（已被 gitignore，含占位配置）。真实联调需填真实 Supabase 值；企微模式另需 WECOM 三参数 + PUBLIC_ORIGIN，邮箱模式可省略，见 README 与 `.env.example`
- 配置缺项时页面直接 500（`readConfig` 抛错），不是代码 bug
- 验证：`pnpm test`（单元）；`pnpm run build`；`/health` 探活

## 用户偏好与长期约束

- Node 项目只用 pnpm，已在 `2025` 迁移（删除原 `package-lock.json`，可回 git 历史恢复）
- 预览/部署端口固定 5000，脚本从 `.preview` 读取，不硬编码
- 前端调用本项目接口用相对路径 `/api/...`，不硬编码域名/IP

## 常见问题和预防

- 沙箱根目录存在 `/pnpm-lock.yaml` 会让 Next.js 误判 workspace root，已在 `next.config.mjs` 固定 `outputFileTracingRoot` 消除
- 无 `.env.local` 时首页 500（缺 Supabase 服务端密钥等），属预期；邮箱模式需 `NEXT_PUBLIC_SUPABASE_ANON_KEY` 且服务端密钥不能是 anon/public key
- 企微三参数部分填写会报「配置不完整」，要么全填要么全空
- API 无会话返回 401、跨源 POST 返回 403，属正常鉴权行为，非接口故障
- 端口残留导致 `EADDRINUSE`：run 脚本已自带 `fuser -k` 清理；绝不碰 9000 端口
- veFaaS 部署报 `function start timed out (30s) ... may not listen on address *:5000`：根因是启动脚本经 `pnpm run` 启动，冷容器上 pnpm 自身要 19s 左右（`next start` 只要 0.7s），首次常超 30s 被判失败。已改成 `node node_modules/next/dist/bin/next start` 直启并固定 `--hostname 0.0.0.0`；不要退回 `pnpm run start`
- 迁移脚本 `db/001`~`005` 均为「一次性」事务，含 `create table`（无 `if not exists`），重复执行会报 `42P07: relation ... already exists`，属正常；按序执行一次即可，不要重跑。`db/006` 只替换时段校验函数，幂等，可对已有工作区单独补跑。`db/007` 是一次性新增只读 RPC，执行前确认尚未应用；不重写既有 001–006。008 至 010 也只按序执行一次。若已执行旧编号 007-super-admin 或 008-super-review，请按内容核实已安装的 008 或 009，避免重跑，并单独核实 007-workspace-check
- 008 仅自动提升管理员表中唯一且启用的管理员。多人工作区需核实身份后用首位管理员模板的 `promote_existing_admin=true` 指定已有管理员。无管理员时模板首位为超管。升级替换所有旧实例后，邮箱用户需重新登录
- `meeting_room.wecom_corp` 是自定义 GUC（placeholder parameter）。**不要**在 `create function ... set meeting_room.wecom_corp=''` 里做定义级预设：该写法需超级用户权限，火山引擎 Supabase 的 `postgres` 角色非超管，会报 `42501: permission denied to set parameter`。正确做法是在函数体内用 `set_config(name,val,true)` 设值，并在返回前还原先前值（`db/004` 的 `mr_mutate_with_channel` / `mr_admin_mutate_with_channel` 已是此写法）
