# 企业微信群会议室预约 · Next.js 版

一个 Next.js App Router 应用承载企微群内页面、OAuth 回跳、预约审批、全站日历及文件上传下载。企业微信识别员工，方舟 Agent Plan 关联的火山引擎 Supabase Workspace 存储预约数据和附件。客户端仅访问同源 Next.js 接口。

## 员工与负责人如何使用

| 入口 | 用途 |
| --- | --- |
| 手机内部群 → ＋ → 应用 → 会议室预约 | 打开自建应用主页，查看各办公点时段 |
| 时段总览 / | 选日期，跨房间比对 30 分钟一格的占用；点选连续时段，在底部核对时间并填写预约 |
| 单间概览 /rooms/[id] | 点房间列头查看位置、容量、设备、负责人，以及一周七天的排期 |
| 预约表单 | 选房间、日期和起止时间，填写事由、人数、使用需求、主要联系人及联系方式。可一次选择多个附件 |
| 负责人审批 | 处理本人负责房间的申请，可通过、填写原因驳回，或提出新时段并通知申请人 |
| 我的预约 | 确认或拒绝改期、取消未开始的预约、下载附件。待审批的申请可补传材料 |
| 全站日历 | 查看各办公点与会议室的占用，支持切换日、周、月并筛选房间。公共视图隐藏私密表单内容和附件 |

默认北京时间 08:00–20:00，按半小时预约。待审即占位；相邻时段可以分别预订。同一房间有效预约的每个半小时时段有数据库唯一约束。负责人提出调时后占住新时段、释放原时段，申请人确认后转为已通过。驳回、撤销、拒绝调时都会释放占用。房间可以有多位负责人，任一有权负责人可先处理。申请人如也是该房间负责人，须由另一位负责人审批。

## 管理后台与版本升级

管理后台入口为 `/admin`。已授权的行政人员在员工端也能看到「管理后台」。管理端沿用现有企微登录，提供管理总览、办公地点、会议室、企业成员、全站预约、操作记录。日常增改房间和交接负责人可以直接在页面完成。

**从 0.3 升级**：先在原工作区分支执行一次 `db/003-admin.sql`，再更新 Next.js 应用。迁移从已有房间提取地点，沿用原房间编号、成员和预约。原有房间默认为开放。随后按下节授权首位管理员。管理端离线演示位于 design/admin-demo.html。完整的产品需求、页面布局和详细设计位于 design/，全局规范位于 DESIGN.md。可直接打开 design/prototype.html 体验虚构数据的交互原型，或阅读 design/meeting-room-design-atlas.pdf 中的员工端与管理端页面。正式应用截图索引位于 design/qa/index.html。

## 方舟工作区配置

1. 在火山方舟已开通的 Agent Plan 中确认 Harness 的「AI Native 应用开发底座」抵扣配置。按个人版官方说明，使用北京地域的 Supabase 资源可抵扣 AFP。已有工作区时直接选定目标 Workspace 及分支。不同分支的数据库、桶和密钥要配套。
2. 在分支详情获取 **Supabase URL** 与 **service_role 密钥**。把 URL 完整复制到 SUPABASE_URL，保留地址中的路径前缀，把同分支服务端密钥填入 SUPABASE_SERVICE_ROLE_KEY。项目保留旧版 SUPABASE_SERVICE_KEY 别名，也接受火山文档中的 SUPABASE_BASE_URL、SERVICE_ROLE_KEY。若控制台还给出 anon key，此版的浏览器端登录和数据访问统一经过企微及 Next.js，无需填写 anon key。
3. **新工作区**在 SQL Editor 依次执行 `db/001-bookings.sql`、`db/002-attachments.sql` 与 `db/003-admin.sql`。**已有工作区**按已实施版本补齐后续迁移。已执行原 `db/init.sql` 的分支视为已完成 001；已运行 001 和 002 的分支只需补 003。请核对分支名和迁移记录，沿用原有数据。
4. 002 迁移创建专用私有桶 meeting-attachments、附件元数据、访问策略与 RPC。已有同名桶时会核对私有属性、文件体积与允许类型。如遇冲突，先由管理员核对已有用途。数据库只存元信息、归属与校验值，文件二进制保存在 Storage。

5. 在 `db/admin-bootstrap.example.sql` 中填写首位管理员的真实企微 UserID 与显示名，在同一分支执行。将此人加入企微自建应用的可见范围。从企微访问 `/admin`，依次登记办公地点、成员和会议室，勾选每间房的负责人。新增成员填写的是企业通讯录中的 UserID。日后交接平台管理员资格，由工作区管理员核对人员后更新 `mr_private.admins`。

[火山方舟个人版 Supabase 文档](https://docs.volcengine.com/docs/ark/agent-plan-personal-supabase?lang=zh) · [企业版 Supabase 文档](https://docs.volcengine.com/docs/ark/agent-plan-enterprise-supabase?lang=zh) · [火山引擎 Supabase 接入变量](https://docs.volcengine.com/docs/aidap/supabase-getting-variables?lang=zh)

## 启动与企业微信群接入

推荐 Node.js 22.12 或更高版本。在源码根目录执行以下命令。Linux/macOS 使用 cp 替代 Copy-Item。

```powershell
npm ci
Copy-Item .env.example .env.local
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

| 配置 | 来源与用途 |
| --- | --- |
| PUBLIC_ORIGIN | 公网 HTTPS 应用域名的根地址，对应企微网页授权可信域名 |
| WECOM_CORP_ID、WECOM_AGENT_ID、WECOM_APP_SECRET | 自建应用所属企业及应用凭据，供服务端授权和定向通知使用 |
| SESSION_SECRET | 上一步生成的随机值；同一部署集群的实例使用相同值。原版原域名升级可沿用原值以承接已有会话 |
| SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY | 同一目标分支的访问地址和服务端密钥。密钥只放在服务端部署环境 |

填好 .env.local 后在本地执行：

```powershell
npm run check:ark
npm test
npm run build
npm start
```

npm run check:ark 只读核对配置分支上的预约、管理、附件三个受限 RPC 及私有桶，不会写入预约或文件。此检查也可在只填写两项 Workspace 参数时单独运行。

本地调试可运行 npm run dev。生产默认监听 3000，可用 `npm start -- -p 8000` 沿用旧端口。将域名经 HTTPS 反向代理转发至单个 Next.js 服务。部署平台需支持 Node.js Route Handlers，入口网关须允许约 4.1 MiB 的 multipart 请求体。静态导出只能提供文件，本项目的 OAuth、审批与附件读写需要服务端运行。

企业管理员在「应用管理 → 自建」设置主页为 PUBLIC_ORIGIN，将试点员工和负责人加入应用可见范围，配置可信域名、所需出口 IP 及回调域名。应用授权回调为 /auth/callback；如果后台要求域名验证，在部署前把对应 WW_verify_*.txt 放入 public/，或由反向代理在站点根目录提供。在应用详情「配置到聊天附件栏」添加主页，手机内部群从「＋ → 应用」进入；也可把同一地址放进群公告及工作台。

## 附件如何保存

- 每单最多 5 份，每份最多 4 MiB，支持 PDF、PNG、JPEG。后端核对大小、扩展名、声明的类型及文件头。文件名保留用于下载，实际对象键由预约编号和服务端生成的附件编号组成。
- 表单先创建预约，再逐份上传材料。每份上传有自己的 requestId，服务端将它与文件内容校验值绑定。网络重试可接续同一对象。某一份失败时，预约继续有效，已成功的文件保留，申请人可在详情重试失败项。
- 申请人在预约开始前、状态仍为待审批时可以补传。若审批或取消先于上传确认完成，该文件不会出现在预约详情中。若审批依赖材料，负责人应在详情确认所需附件已经列出后再批准。
- 查看附件列表和每次下载都会重新核对企微会话、试点成员状态及当前房间归属。申请人与本会议室负责人通过应用下载，普通员工的全站排期只显示占用状态。
- 上传失败后产生的暂存对象可用 `npm run attachments:cleanup` 回收。该命令仅处理过期且未成功关联的暂存文件，按批执行。网页请求不扫描整个桶。

## 运行维护及试点验收

服务使用 /health 进行轻量存活检查。正常业务事件发生时，Next.js 在响应后尝试发送企微通知。失败任务持久保存在数据库，后续业务事件或 `npm run notify` 可补发。若要求无人操作期间仍自动重试，在部署平台为该命令设置所需频率，例如工作日每 15 分钟运行一次。默认的网页服务没有后台数据库轮询。附件回收命令也可由部署平台单独调度。

建议选两个办公点各一间房，分别使用普通员工、A 房负责人、B 房负责人和系统管理员账号验收。

| 检查 | 通过条件 |
| --- | --- |
| 群内登录与消息回跳 | 员工能从内部群打开应用；房间负责人收到卡片，点开进入正确预约 |
| 预约争用 | 两人同时预约同一间房、同一时段只有一单成功；相邻时段均可预订 |
| 分房间审批 | A 房负责人能通过或提出调时，B 房负责人不能审批 A 房 |
| 附件上传及授权 | 申请人提交 PDF 或图片后可下载原文件，A 房负责人可下载；普通员工和 B 房负责人不可看附件 |
| 部分失败恢复 | 上传过程中断后重试，预约编号和成功附件数量正确；拒绝不支持的类型和超限文件 |
| 日历显示 | 核对两个地点的月、周、日视图；改期只占新时段，取消后释放 |
| 管理台账与审批交接 | 管理员新建地点、成员与房间，员工刷新后看到可预约房间。更换负责人后，新负责人可处理原待审单。普通员工无法读写管理接口 |
| 真实云端 | 在目标分支独立核对业务表、私有桶对象及企微消息实际送达，并记录预约编号 |

## 目录与验证

- app/ 和 components/ 为 App Router 页面及 React 组件。日历组件在日历入口加载。
- app/api/ 和 app/auth/ 为预约、审批、附件及企微 OAuth 的服务端路由。
- lib/ 为企微、Supabase REST/RPC、Storage、会话及数据处理模块。
- db/ 为旧版兼容的基础迁移、增量附件迁移、示例房间与回归 SQL。数据库直连仅出现在隔离测试工具中，应用运行只使用 HTTPS。
- design/admin-demo.html 为可离线操作的管理端演示，design/admin-qa/ 收录真实构建的管理端验收记录。
- tests/ 为单元和本地集成检查。VERIFICATION.md 区分已实测与真实租户待验收内容。

[企微聊天附件栏说明](https://www.qusiyi.com/wecom-user-guide/23.html) · [Supabase 私有桶说明](https://supabase.com/docs/guides/storage/buckets/fundamentals)
