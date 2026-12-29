# 发布与目标环境验收清单

适用项目：集智 AI · 会议室预约。本文将代码验证、数据库迁移、真实身份及日常维护分别记录，执行结果必须绑定同一个代码 SHA、工作区分支和部署版本。

本轮开发基线为 `d1a812edb2afbe0cc9f3b8e478831d556ba21af8`。最终发布 SHA 在提交完成后通过 `git rev-parse HEAD` 获取，不使用版本号 `0.5.0` 代替提交证据。当前工作区未提供 `.env.local`、真实部署 URL 或测试身份；下列目标环境项保持“待执行”，不能用本地模拟通过替代。

## 1. 发布记录

| 项目 | 执行时填写 |
| --- | --- |
| 北京时间、执行人 | 待填写 |
| 最终代码 SHA / GitHub 提交链接 | 待填写 |
| 目标部署 URL / 平台发布版本 | 待填写 |
| Supabase 工作区及分支标识 | 待填写，记录标识即可，不粘贴密钥 |
| 当前已执行的迁移编号 | 待核对 |
| 本次需要补执行的迁移编号 | 待核对 |
| 对应 SHA 的 GitHub Actions 链接及结论 | 待填写 |
| 回退代码 SHA / 迁移前备份位置 | 待填写 |
| 最终结论 | 待验收 / 通过 / 阻塞 |

发布前核对 `git status --short`。存在未提交代码时，记录其原因，不将该工作目录的测试结果写成纯 SHA 的结果。PR 的 Actions 默认检查合并候选提交；发布时还需核对 `main` 的实际提交和对应运行。

## 2. 代码与隔离回归

CI 在 Ubuntu 24.04 上使用 Node.js 24、pnpm 9.15.9、PostgreSQL 16 和固定版本 Playwright 1.66.0 自带 Chromium，执行以下门禁：

1. `pnpm install --frozen-lockfile`。
2. `pnpm test`。
3. `pnpm run build`。
4. `bash tests/integration/run.sh`，运行临时 PostgreSQL 中的实际 SQL、模拟上游网关和生产模式 Next.js 浏览器回归。

每次运行通过 `test-results/` 留存安装、单测、构建、集成日志，以及日历/管理/访客布局截图和失败证据。Actions artifact 名为 `meeting-room-verification-运行编号-重试编号`，保留 14 天；重要发布证据应在过期前归档。证据中只包含合成测试身份与本地测试记录。

工作流只有 `contents: read` 权限，不注入 Supabase 或企微的真实密钥，不执行云端迁移、发布或真实消息发送。同一分支/PR 新运行会取消较旧运行；被取消、超时或跳过的检查不能算通过。整个作业上限 30 分钟，集成命令上限 10 分钟，给收尾和证据上传留出时间。

### Windows PowerShell：安装、单测与构建

先安装并启用 Node.js 24、pnpm 9.15.9 和 Git。在已有仓库目录中逐行执行；每一步失败时停止，保留输出。

```powershell
Set-Location C:\work\meeting-room
git status --short
git rev-parse HEAD
node --version
pnpm --version
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
pnpm test
if ($LASTEXITCODE -ne 0) { throw '单元测试失败' }
pnpm run build
if ($LASTEXITCODE -ne 0) { throw '生产构建失败' }
```

完整集成脚本依赖 Bash 和 PostgreSQL 服务端工具；在 Windows 上使用 WSL2 Ubuntu 24.04，以普通 Linux 用户运行。不要在 Windows 和 WSL 之间共用 `node_modules`，也不要使用 `sudo` 启动集成脚本。

### WSL2 Ubuntu 24.04：完整隔离验收

在 WSL 内安装 Node.js 24 和 pnpm 9.15.9，然后在 WSL 自己的仓库副本执行。下面只启动一次性本地测试数据库；没有生产数据库连接串。

```bash
set -euo pipefail
cd ~/src/meeting-room
test "$(id -u)" -ne 0
git rev-parse HEAD
node --version
pnpm --version
sudo apt-get update
sudo apt-get install --yes --no-install-recommends postgresql-16 postgresql-client-16 openssl
export PATH="/usr/lib/postgresql/16/bin:$PATH"
pnpm install --frozen-lockfile
pnpm test
pnpm run build
qa_tools="$(mktemp -d)"
trap 'rm -rf "$qa_tools"' EXIT
pnpm add --dir "$qa_tools" --save-exact playwright@1.66.0
"$qa_tools/node_modules/.bin/playwright" install --with-deps chromium
export PLAYWRIGHT_MODULE="$qa_tools/node_modules/playwright/index.mjs"
export TEST_ARTIFACT_DIR="$PWD/test-results/integration"
export DESIGN_QA_DIR="$PWD/test-results/design"
export ADMIN_QA_DIR="$PWD/test-results/admin"
export GUEST_QA_DIR="$PWD/test-results/guest"
mkdir -p test-results
timeout --signal=TERM --kill-after=20s 10m bash tests/integration/run.sh 2>&1 | tee test-results/integration.log
```

脚本负责清理其临时 PostgreSQL、证书、测试服务和端口。`test-results/` 中的验证证据保留用于复查；不要将真实配置、会话或生产数据放入该目录。

## 3. SQL 迁移与工作区预检

先在目标工作区分支的 SQL Editor 核对执行记录并完成备份，再顺序应用尚未执行的文件。应用运行时保持 HTTPS REST / RPC / Storage，不配置数据库直连。

| 编号 | 文件 | 验收关注点 |
| --- | --- | --- |
| 001 | `db/001-bookings.sql` | 成员、会议室、预约、审批与时段冲突约束 |
| 002 | `db/002-attachments.sql` | 私有附件归属、上传/读取、暂存回收 |
| 003 | `db/003-admin.sql` | 管理员、地点、房间及成员管理权限 |
| 004 | `db/004-wecom-identity.sql` | 邮箱成员与企业微信身份绑定，历史通知切换边界 |
| 005 | `db/005-guest-bookings.sql` | 访客预约凭据、隔离和并发占用 |
| 006 | `db/006-business-hours.sql` | 数据库校验统一到每日 09:30–18:00 |
| 007 | `db/007-workspace-check.sql` | 仅服务端角色可调用的只读 `mr_workspace_check()`，检查必需 RPC 和实际营业时段边界 |
| 008 | `db/008-super-admin.sql` | 超级管理员、账号管理和登录会话校验 |
| 009 | `db/009-super-review.sql` | 超管代审及操作记录 |
| 010 | `db/010-delete-admin.sql` | 管理员删除、房间交接及外部清理队列 |
| 011 | `db/011-admin-menu-permissions.sql` | 逐人配置菜单，按权限控制后台数据与写入 |
| 012 | `db/012-member-lifecycle.sql` | 超管撤权并停用成员、交接房间，预览并确认删除已停用成员 |
| 013 | `db/013-member-delete-review.sql` | 超管删除启用或停用的普通成员，超管预约摘要区分本人申请 |
| 014 | `db/014-member-account.sql` | 核验普通成员的邮箱与 Auth UUID 绑定，登记启用成员并审计，不授予后台权限 |

部署新版应用前，新工作区按 001 至 014 顺序执行。已有工作区从下一项未完成的迁移开始，按序补至 014。完成 010 的依次补 011、012、013、014，完成 013 的只补 014。除 006 可重复执行外，各文件仅执行一次。不要整套重跑已执行的一次性迁移。`db/fixtures/` 的示例及回归 SQL 用于演练和隔离测试，不作为生产迁移批量执行。

先核对 [升级步骤](../README.md#升级已有工作区) 中的 Auth 读取权限及首位超管安排。已执行本地版 `007-super-admin.sql`、`008-super-review.sql` 的工作区分别跳过当前 008、009，单独补齐缺失的 `007-workspace-check.sql`。启用删除功能前，分别核实数据库、Auth 账号及 Storage 文件的备份与恢复条件。

迁移后，使用目标分支的 URL 和密钥执行 `pnpm run check:ark`。该命令检查身份、预约、管理、附件、访客所需 RPC、营业时段和私有附件桶，并以空身份检查 `mr_create_member_account`、`mr_delete_admin`、`mr_set_admin_menus`、`mr_disable_member`、`mr_delete_disabled_member`、`mr_delete_member` 拒绝无权限调用。预检不会创建账号或预约、停用成员、修改菜单、删除账号或发送消息。预检成功后仍需完成真实身份和 Storage 行为验收。

```powershell
# 在已配置目标分支 .env.local 的项目目录执行。
pnpm run check:ark
if ($LASTEXITCODE -ne 0) { throw '目标工作区预检未通过，停止发布' }
```

记录 SQL Editor 每个文件的完成时间和结果。遇到缺表、RPC 不存在、权限错误、时段不一致或工作区分支不匹配时先停止，核实遗漏迁移；不要通过删表、重建业务数据或给匿名角色增加权限来绕过。

## 4. 运行配置与入口

| 配置 | 要求 |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 同一目标分支的 HTTPS 地址，保留路径前缀 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 同一分支的 anon key；邮箱模式必需 |
| `NEXT_PUBLIC_SUPABASE_SERVICE_ROLE` | 同一分支的服务端密钥，只保存在服务端环境 |
| `WECOM_CORP_ID` / `WECOM_AGENT_ID` / `WECOM_APP_SECRET` | 三项全空为邮箱模式；三项全填启用企业微信；不允许只填部分 |
| `PUBLIC_ORIGIN` | 企微模式必填公网 HTTPS 根地址；与授权回调和消息卡片域名一致 |
| `SESSION_SECRET` | 可选，显式填写时至少 32 字节；留空由服务端密钥和工作区地址派生 |

邮箱模式先在同一分支创建 Auth 邮箱账号，再按 `db/fixtures/admin-bootstrap.example.sql` 初始化首位管理员并核对 `/admin`。企业微信模式还需根据 `db/fixtures/wecom-binding.example.sql` 将 CorpID、通讯录 UserID 绑定到既有内部成员编号；管理员和会议室负责人也要核对绑定。切换身份模式前记录旧内部成员编号及预约归属。

部署后从客户端检查 `/health`：

```powershell
$meetingOrigin = Read-Host '输入本次验收的 HTTPS 站点根地址'
$health = Invoke-RestMethod -Uri ($meetingOrigin.TrimEnd('/') + '/health')
if ($health.ok -ne $true) { throw '服务存活检查失败' }
```

`/health` 只表明服务进程可响应，不验证数据库迁移、Storage 权限、OAuth 配置或通知送达。工作区依赖使用发布前/故障诊断时的 `check:ark` 核对，不把完整依赖预检放入高频存活探针。

## 5. 真实身份、预约和附件回跳验收

在专用测试房间和预先确认的试点成员之间执行。真实发送须处于用户明确授权的接收人与用途范围内；以下是待执行清单，代码提交和模拟测试不表示已完成这些操作。

| 场景 | 操作与通过条件 | 结果 / 证据 |
| --- | --- | --- |
| 新增邮箱账号 | 超管进入「企业成员 → 新增成员」，分别使用默认的「普通成员」和下拉框中的「场地管理员」创建测试账号。用各自邮箱和初始密码登录，核对普通成员能预约、访问管理接口返回 403，场地管理员默认仅有管理总览和全站预约。即使开放企业成员菜单，场地管理员也不能开通邮箱账号或授权 | 待执行 |
| 邮箱隔离 | 两个不同邮箱账号分别预约；“我的预约”、详情和操作权限只向有权成员开放；退出后旧会话失效 | 待执行 |
| 管理边界 | 首位管理员进入 `/admin`；普通成员无法调用管理接口；房间负责人范围符合台账 | 待执行 |
| 超管授权与代审 | 验证「授权已有成员」保留原密码，企微模式只允许授权已绑定成员。核对重置密码、本人改密及旧会话失效。从「全站预约」的「待审批」旁点击「审核」，确认处理后状态更新并记录真实操作者。本人申请和已开始的时段应显示限制原因 | 待执行 |
| 超管停用成员 | 用预发布测试成员分别验证行内停用和编辑停用。确认普通管理员同时被撤权，旧会话不能访问，预约、占位、附件与身份绑定保留。核对房间交接与额外接替人选择，重新启用后只有普通成员权限 | 待执行 |
| 删除权限 | 仅超管可在启用和停用的普通成员行点击「删除成员」。管理员行无删除按钮。新版应用拒绝旧的 `previewDelete` 和 `delete` 动作，数据库保留旧 RPC 供版本兼容 | 待执行 |
| 删除成员 | 用预发布分支的可销毁成员核对取消无写入、关联变化后旧确认失效。确认后检查本人预约及其审批记录、附件、通知和绑定的清理范围，原编号不可复用。核实负责人交接、他人预约与审批历史保留 | 待执行 |
| 删除外部资源 | 邮箱模式核对预览指定的 Auth 账号已删除，身份有歧义的账号保留。企微只解除本地绑定。检查私有桶中该用户的预约附件已清理，失败任务可重试 | 待执行 |
| 企微深链登录 | 真机从会议室深链、预约详情和管理入口进入授权；授权后回到原目标，成员编号与绑定台账一致 | 待执行 |
| 邮箱切企微 | 原邮箱成员绑定后仍能看见自己的历史预约；其他成员不能借绑定取得该预约权限 | 待执行 |
| 历史通知 | 切换后启动通知处理时不补发邮箱阶段历史通知；新审批事件只向有权且已绑定的人员发送 | 待执行 |
| 企微卡片回跳 | 在已授权试点成员间创建/审批一条测试预约，核对实际接收人、卡片隐私字段与授权后的原预约回跳 | 待执行 |
| 时段及冲突 | 09:30、17:30–18:00 可按规则预约；09:00、18:00 后被拒绝；两个客户端同时提交同房间重叠时段，只有一个成功 | 待执行 |
| 选时与日历 | 手机滑动/触控选时、桌面选时和表单回填一致；重叠色块保持真实起止；跨窗口旧预约只显示可见部分；17:30 末格和 18:00 刻度无遮挡 | 待执行 |
| 附件上传与读取 | 上传小于等于 4 MiB 的 PDF/JPEG/PNG；申请人与有权负责人可读取，真实下载字节和原文件一致 | 待执行 |
| 附件深链 | 已登录的有权成员从预约详情下载；会话过期后先从预约详情完成授权，再回原预约取附件；无权账号不能通过复制下载 URL 取得文件 | 待执行 |
| 附件拒绝与竞争 | 伪造类型、超限文件、错归属附件被拒绝；提交或审批竞争下不出现未关联附件泄露 | 待执行 |
| 访客凭据 | 原浏览器可查看本人的访客预约及结果；另一浏览器无法仅凭预约编号查看；退出清除凭据后访问受限 | 待执行 |

证据记录测试时间、部署版本、脱敏身份、预约编号和预期/实际结果；截图不展示密钥、完整个人联系方式或生产预约内容。

## 6. 日常维护任务

代码只提供命令和频率建议，不会自动创建部署平台的定时任务。由运维在目标环境配置，记录任务 ID、执行目录、环境变量来源、上次运行时间、退出码及日志位置。

| 任务 | 启用条件 / 建议频率 | 命令 | 验收标准 |
| --- | --- | --- | --- |
| 失败通知重试 | 企业微信模式，每 5 分钟 | `pnpm run notify` | 正确加载目标部署配置；授权试点中失败投递可重试；失败计数和退出码可观察；历史通知不补发 |
| 暂存附件清理 | 两种身份模式，每天一次 | `pnpm run attachments:cleanup` | 只回收过期且未成功关联的暂存对象；正式关联附件仍可访问；单次最多 50 个，有积压时按日志安排后续批次 |
| 删除成员后的外部清理 | 两种身份模式，定期执行并检查积压 | `pnpm run admin:cleanup` | 每批最多 50 项。失败时检查退出码、权限及分支配置。剩余数包含延迟任务，即使退出码为零也应跟踪至清零 |

邮箱模式的通知命令会跳过队列，无需为它安排每 5 分钟任务。暂存附件回收和成员删除队列独立运行。后者会实际删除已登记的 Auth 账号及 Storage 对象，配置前先在测试环境确认选择范围。若剩余任务长期不减少，应核对 Auth 账号映射是否已变化，不要按邮箱手工批量删除。首次手动执行和真实通知验证应在授权范围内进行。

Linux 部署平台的任务执行目录应指向该发布版本，使用与网页服务一致的运行时和配置。Windows 任务计划程序可调用 PowerShell 包装脚本：将工作目录设为项目路径，调用上表命令并返回其退出码；选择“已有实例运行时不启动新实例”，记录标准输出/错误。不要仅根据“任务已创建”判定维护正常，应核验至少一次实际执行记录。

| 调度记录 | 通知重试 | 暂存附件清理 | 成员删除清理 |
| --- | --- | --- | --- |
| 平台任务 ID / 执行目录 | 待核验 | 待核验 | 待核验 |
| 调度规则 / 时区 | 待核验 | 待核验 | 待核验 |
| 配置来源 / 对应发布版本 | 待核验 | 待核验 | 待核验 |
| 最近执行时间 / 退出码 / 日志 | 待核验 | 待核验 | 待核验 |
| 实际结果与异常处理人 | 待核验 | 待核验 | 待核验 |

## 7. 放行和回退条件

代码 SHA 对应 CI 通过、目标分支迁移到 014、`check:ark` 通过、预定身份模式的试点场景通过，才将该环境标为已验收。若企业微信未启用，企微场景记为“不适用”；若准备启用但尚未配置或没有接收人授权，记为“待验收”，不要记为通过。

回退应用或数据库无法自动恢复已删除的 Auth 账号和 Storage 对象。恢复备份前先暂停清理任务，逐项比对队列与外部资源状态，避免再次删除已恢复的数据。

发现错身份、越权读取、重复占用、旧通知误发或私有附件外泄时停止试点，并记录受影响版本、时间和预约编号。回退优先使用记录中的已验证应用版本；数据库新增表和函数不自动删除。若计划回退数据库函数，先核对历史定义、依赖和已有预约，保留备份，在同一测试分支验证后再执行。

## 参考

- 项目配置与运行方式：[README](../README.md)、[AGENTS](../AGENTS.md)、[环境模板](../.env.example)。
- 隔离回归：[tests/integration/README.md](../tests/integration/README.md)、[CI 工作流](../.github/workflows/ci.yml)。
- [Playwright 官方 CI 安装与运行说明](https://playwright.dev/docs/ci)。
- [GitHub Actions 并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)、[证据归档与保留期](https://github.com/actions/upload-artifact)。
- [checkout](https://github.com/actions/checkout)、[setup-node](https://github.com/actions/setup-node)、[pnpm/action-setup](https://github.com/pnpm/action-setup) 的运行时与参数说明。
