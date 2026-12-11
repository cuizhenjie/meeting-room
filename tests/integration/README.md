# 本地正式模式联调

这套回归通过 `next start` 运行生产构建，使用一次性 PostgreSQL 数据库、HTTPS 回环反向代理及 Chromium。测试网关执行真实 RPC，模拟 Supabase Storage 对象字节读写、企微授权响应与应用消息回执。应用接收真正的 OAuth 回调并自行签发会话。

运行环境为 Linux 或 macOS；安装 Node.js、PostgreSQL 命令行工具及服务端（`initdb`、`pg_ctl`、`psql` 都应在 PATH），还需 OpenSSL。用普通系统用户运行。先在项目根目录安装并构建应用，再为测试工具单独安装 Playwright 和 Chromium。

```bash
pnpm install --frozen-lockfile
pnpm run build
qa_tools="$(mktemp -d)"
pnpm add --dir "$qa_tools" playwright
"$qa_tools/node_modules/.bin/playwright" install chromium
PLAYWRIGHT_MODULE="$qa_tools/node_modules/playwright/index.mjs" \
  bash tests/integration/run.sh
```

如本机有兼容的 Chromium，用 `BROWSER_BINARY=/absolute/path/to/chromium` 指向它。脚本自行创建并清理临时数据库、证书和端口。测试账号、会话密钥和上游凭证均为临时样例。此脚本只应在本地测试环境运行。

用例覆盖手机端带附件提交、上传回执丢失后重试、重复记录检查、私有下载字节、非负责人越权、表单补传、预约冲突、改期确认、取消与月周日历视图。另有并发用例，在对象已上传且后台暂缓回执时先审批预约，确认附件保持不可见，并运行实际维护命令回收超时对象。真实租户的域名、可见范围、云端存储与消息送达仍需试点验收。

选时改版新增多房间日矩阵、单房间七日矩阵、OAuth 房间深链、30 分钟格的选择与冲突检测、换房换日、填写预约时回填时段、未授权详情及移动/桌面宽度断言。可以用环境变量 `DESIGN_QA_DIR` 指定截图输出目录，例如在运行回归前执行 `export DESIGN_QA_DIR=./design/qa`。这些截图使用测试库内的虚构人员和预约，可复查手机排期、单间排期、预约表单、负责人待办、调时及全站日历。

管理后台回归在已有房间和成员的数据库上执行 003 增量迁移，临时授权两名测试管理员。设置 `ADMIN_QA_DIR=./design/admin-qa` 可输出管理后台的桌面和手机截图以及虚构业务快照。例如：

```bash
ADMIN_QA_DIR=./design/admin-qa \
PLAYWRIGHT_MODULE="$qa_tools/node_modules/playwright/index.mjs" \
  bash tests/integration/run.sh
```

用例从 /admin 模拟企微授权回跳，操作办公地点、会议室、多人负责人和企业成员表单，同时检验旧版预约、员工导航、并发版本冲突恢复、停用和建单竞争、管理资格撤回及审计。全站预约页面从管理员运营视角核验字段边界，并检查申请人与新旧负责人相应的访问变化。

同一条命令也启动第二个独立的 Next.js 进程，仅提供三个 `NEXT_PUBLIC_SUPABASE_*` 变量。浏览器经过同一 HTTPS 反向代理，从会议日历和管理端深链进入邮箱登录页。GoTrue 密码响应由本地测试网关模拟，成员校验、预约、审批与管理员权限均执行真实 SQL。回归覆盖未登记账号、可编辑用户资料中的伪造角色、跨站登录与退出、回跳地址、会话 cookie，以及企微未启用时的通知队列。

随后测试以同一临时库重启企微模式。企微 OAuth 成员应看到原邮箱 UUID 的私有预约，首次领取队列应跳过这些预约的所有邮箱历史通知。负责人审批旧申请后，网关只应收到一张发给已绑定企微 UserID 的新结果卡片。

访客回归用两个独立浏览器并发提交相同房间和时段，验证只有一个成功。真实表单回归从登录页进入访客排期，提交预约，切换负责人审批，再用原浏览器查看状态并退出。设置 `GUEST_QA_DIR` 可输出登录页、320 / 768 / 1440 像素排期、390 像素表单与已通过详情截图。测试使用合成身份及联系信息。
