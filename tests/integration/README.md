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

`selection-scenarios.mjs` 使用真实浏览器鼠标输入和 Chromium CDP 触控输入验证桌面拖选、手机长按 400 毫秒后滑选、正反向选择、原点击/键盘操作与表单精确回填。它还检查跨占用/跨房间/跨日期拦截、Escape 和 touchCancel 恢复原选择、普通滑动仍能滚屏、边缘持续自动滚动到 18:00，以及日期或房间列表变化后取消未完成手势。换日时保留真实 CDP 触摸释放检查，并用受控旧指针事件验证尾随兼容点击只拦一次，键盘和下一次真实触摸仍可选时。设置 `DESIGN_QA_DIR` 时输出 `selection-gestures.json`，失败时保存 `selection-failure.png`；未设置时仍执行所有断言。浏览器触控模拟不替代企业微信真机验收。

`mobile-scroll-scenarios.mjs` 补充未筛选会议室、未选时段的初始日视图回归，覆盖 390×844、375×667、320×568 和 667×375 横屏，以及访客说明和访客单会议室入口。使用真实 CDP 快速滑动检查页面自然展开、时段表内部滚动、上下边界的滚动衔接、横向会议室浏览和固定时间列；筛选单间后恢复全部会议室不能压缩表格。还在表格底部被固定操作栏遮住时长按第一格，验证边缘自动滚动可从表格继续到页面并选择到 18:00。设置 `DESIGN_QA_DIR` 时输出 `mobile-scroll.json` 和各视口截图，不设置也执行所有断言。此专项只读取展示数据及操作前端选择，不提交预约；浏览器模拟仍不替代企业微信真机。

## 日历重叠色块专项回归

`schedule-scenarios.mjs` 无条件调用 `calendar-scenarios.mjs`，沿用同一 Playwright、OAuth 会话和一次性数据库。`DESIGN_QA_DIR` 只控制截图及几何证据输出；不设置它也会执行全部新增断言。夹具放在独立未来日期，通过日历按钮导航到对应周／日，结束后按本轮生成的 UUID 清理，避免影响管理端的今日预约计数。

| 场景 | 断言 |
| --- | --- |
| 完整及部分重叠 | 两条 10:00–11:30 与一条 10:30–12:00 的不同会议室预约保留真实顶边、底边及纵向交集，同时横向分离；12:00 开始的相邻预约没有时间交叠 |
| 营业时间边界 | 09:30 开始、18:00 结束；08:00–10:00、17:30–19:00 只显示营业窗内部分，文字及详情保留原时段；恰好 09:30 结束、18:00 开始的窗外预约不显示 |
| 窄列文字 | 用 `.cal-event` 实际内容宽度判断 128px 容器查询；窄列起止时间上下排列、左对齐，状态隐藏；宽列保持同行和状态可见；通过文字 Range 与裁剪祖先检查起止时间及房间未被隐藏或裁切 |
| 移动触控 | 390×844、`hasTouch:true`；CDP touchStart/move/end 从目标预约内发起，滚动确实发生且不误开详情；随后用 `tap()` 打开指定重叠预约 |
| 详情跳转 | 检查 URL 的 booking ID、详情标题、会议室、原始日期及起止时间，桌面点击与移动点击均覆盖 |

几何期望来自固定夹具时刻和页面真实半小时时间格，不读取事件自身的 inline top/height 作为期望，不调用生产裁剪函数。位置容差为 2 CSS px，覆盖表格边框及 FullCalendar 的 1px 底部留白。新增检查覆盖 1440×900 桌面周／日视图和 390×844 移动日视图；不宣称真机企微或移动七日窄列已验收。

设置 `DESIGN_QA_DIR` 后，新增证据为 `calendar-geometry.json`、`desktop-calendar-overlap-week.png`、`desktop-calendar-overlap-day.png`、`mobile-calendar-overlap-day.png`、`mobile-calendar-overlap-detail.png`。前三张为完整页面截图。失败时尽量保存 `calendar-failure.png`，JSON 中的 `passed` 仅代表本专项结果，完整回归仍需以脚本退出码及日志为准。这是几何／文字断言加截图留证，没有建立逐像素图片基线比较。CI 已接入本节专项及完整隔离回归；截图开关只控制留证，不控制断言执行。

### Windows PowerShell：语法、单元测试和构建

需要 Node.js 24、Corepack 和 Git。在已经应用补丁的仓库根目录运行：

```powershell
git rev-parse HEAD
corepack pnpm@9.15.9 install --frozen-lockfile
node --check tests/integration/calendar-scenarios.mjs
node --check tests/integration/schedule-scenarios.mjs
git diff --check
corepack pnpm@9.15.9 test
corepack pnpm@9.15.9 run build
```

完整集成入口依赖 Bash、OpenSSL 和 PostgreSQL 服务端工具，使用 WSL 执行。在 PowerShell 中先运行 `wsl --list --verbose`，再用实际发行版名进入，例如 `wsl --distribution Ubuntu`。下列命令全部在 WSL 普通用户终端执行；WSL 内也需安装 Node.js 24、Corepack。使用 Linux 文件系统内的独立 checkout，勿复用 Windows 的 `node_modules` 或 `.next`。

### WSL：生产模式浏览器与数据库回归

```bash
sudo apt-get update
sudo apt-get install -y postgresql postgresql-contrib openssl

# 进入已经应用补丁的 Linux checkout，例如 ~/work/meeting-room。
cd ~/work/meeting-room
pg_server_bin="$(find /usr/lib/postgresql -type f -name initdb -printf '%h\n' | sort -V | tail -n 1)"
test -n "$pg_server_bin"
export PATH="$pg_server_bin:$PATH"
command -v initdb pg_ctl psql openssl
node --version
corepack pnpm@9.15.9 --version

corepack pnpm@9.15.9 install --frozen-lockfile
corepack pnpm@9.15.9 test
corepack pnpm@9.15.9 run build
qa_tools="$(mktemp -d)"
corepack pnpm@9.15.9 add --dir "$qa_tools" playwright@1.66.0
"$qa_tools/node_modules/.bin/playwright" install --with-deps chromium

mkdir -p test-results/calendar
export PLAYWRIGHT_MODULE="$qa_tools/node_modules/playwright/index.mjs"
export DESIGN_QA_DIR="$PWD/test-results/calendar"
unset BROWSER_BINARY
set -o pipefail
bash tests/integration/run.sh 2>&1 | tee test-results/calendar/integration.log
```

不要用 `sudo` 运行最后一条回归命令，`initdb` 要求普通用户。脚本自行创建、停止和清理临时数据库，应用只连接本地模拟网关。要检查不输出截图的路径，可在新一轮运行前 `unset DESIGN_QA_DIR`；两条 `PASS calendar ...` 日志仍应出现。WSL 命令是复跑说明，某次执行记录不等同于已在用户 Windows／WSL 电脑运行。

## 管理后台回归

在已有房间和成员的临时数据库上执行 003 增量迁移并按序升级至 010，使用首位管理员模板建立超级管理员和普通场地管理员，再依次执行 011、012、013、014。每个版本升级后分别运行 `db/fixtures/admin-menu-regression.sql`、`db/fixtures/member-lifecycle-regression.sql`、`db/fixtures/member-delete-review-regression.sql` 和 `db/fixtures/member-account-regression.sql`。`db/fixtures/super-admin-regression.sql` 在独立事务中校验权限、代审和操作记录，结束后回滚。设置 `ADMIN_QA_DIR=./design/admin-qa` 可输出管理后台的桌面和手机截图以及虚构业务快照。

```bash
ADMIN_QA_DIR=./design/admin-qa \
PLAYWRIGHT_MODULE="$qa_tools/node_modules/playwright/index.mjs" \
  bash tests/integration/run.sh
```

用例从 /admin 模拟企微授权回跳，操作办公地点、会议室、多人负责人和企业成员表单，同时检验旧版预约、员工导航、并发版本冲突恢复、停用和建单竞争、管理资格撤回及审计。全站预约页面从管理员运营视角核验字段边界，并检查申请人与新旧负责人相应的访问变化。

### 管理端实际操作专项

`admin-ux-scenarios.mjs` 紧接原有管理回归执行，使用仍具有管理员资格的 `test_admin_b`，位于该账号退出登录之前。它通过正式构建中的实际表单和同源 API 操作一次性数据库；所有断言默认执行，`ADMIN_QA_DIR` 只控制截图和 JSON 留证。新增夹具使用独立编号并在成功后清理，不添加预约，不改动原有管理员或今日预约计数。

| 场景 | 断言 |
| --- | --- |
| 字段与校验 | 成员姓名先于成员编号；会议室依名称、地点、位置、容量、设备、负责人、状态排列；初焦点与首个无效字段焦点正确；空白、无效容量、缺负责人不写入且保留其他输入 |
| 设备和负责人 | 设备逐项 Enter／添加，含中英文逗号的一个设备不被拆分，保存接纳最后一项未提交输入；同名负责人以编号区分，切换搜索后保留选择 |
| 保存与关闭 | 暂缓一次真实 POST，检查字段冻结、重复点击／Enter 不增加写入、保存中 Escape 不关窗；取消、关闭、Escape 都支持继续编辑或明确放弃；Tab 留在弹窗，关闭后焦点回到入口 |
| 并发冲突 | 编辑器打开后另行创建同名地点，验证真实业务 409 保留输入且无版本重载；真实过期版本先保留本地修改，仅确认“覆盖当前修改”后读取最新资料 |
| 回执与刷新失败 | 让真实 POST 落库后只替换该响应为 502；核对返回 `200 null` 时保留草稿与管理员访问，关闭未知结果后锁住新增/编辑，刷新只读确认且审计仍只有一条；另一次成功写入后的 GET 返回 503，验证保存成功提示与刷新失败分开，刷新恢复且不重复提交 |
| 保存后读取失权 | 独立管理员会话真实编辑地点，POST 200 后仅跟随 GET 返回一次 403；失权页仍明确变更已保存且移除编辑入口，另一正常会话核实写入和原管理员权限均保留 |
| 台账检索 | 从界面暂停／恢复会议室；设备、地点、状态组合筛选；无匹配结果及一键清空；22 条专属成员分页无缺失／重复，第二页搜索回到首屏 |
| 移动表单 | 390×844 触控完整编辑保存；320×568 短视口校验、修正、保存；核对弹窗与控件横向边界以及保存按钮可达性 |
| 前置空态 | 仅替换下一次读取的展示快照，验证无地点时禁止新增并引导地点管理、无活跃负责人时默认暂停并引导成员管理；随后读取真实快照恢复 |

两个故障响应均按浏览器的具体 `Request`、页面和状态登记，最多匹配一次对应控制台错误。未登记的管理 API 5xx、其他控制台错误、未捕获异常、外部请求和密钥泄露仍会使整轮失败。故障注入只影响本地单次请求，不改变应用接口或网关的正常行为；前置空态的展示快照替换不作为后端空库验收证据。

设置 `ADMIN_QA_DIR` 后会生成 `admin-ux.json`、`desktop-admin-ux-room-editor.png`、`desktop-admin-ux-unknown-save.png`、`desktop-admin-ux-no-results.png`、`mobile-admin-ux-390-editor.png`、`mobile-admin-ux-320-validation.png` 和 `mobile-admin-ux-320-saved.png`；失败时尽量保留 `admin-ux-failure.png`。JSON 保存已完成场景及实际视口几何数据。此专项采用真实操作、内容及几何断言，并未建立逐像素截图基线；浏览器触控与短视口模拟不替代手机输入法和企业微信真机验收。

只检查本轮测试文件语法可执行：

```bash
node --check tests/integration/admin-ux-scenarios.mjs
node --check tests/integration/admin-scenarios.mjs
node --check tests/integration/run.mjs
```

同一条命令也启动第二个独立的 Next.js 进程，仅提供三个 `NEXT_PUBLIC_SUPABASE_*` 变量。浏览器经过同一 HTTPS 反向代理，从会议日历和管理端深链进入邮箱登录页。GoTrue 密码响应由本地测试网关模拟，成员校验、预约、审批与管理员权限均执行真实 SQL。回归覆盖未登记账号、可编辑用户资料中的伪造角色、跨站登录与退出、回跳地址、会话 cookie，以及企微未启用时的通知队列。

超管用例涉及创建两类邮箱账号、授权已有成员、重置他人密码、本人改密和代审。网关模拟 Auth 的用户创建、密码更新与会话撤销。临时库用 `auth.sessions.not_after` 模拟会话过期，用 `auth.users.banned_until`、`auth.users.deleted_at` 和 `auth.mfa_factors(user_id, status)` 模拟封禁、删除和多因素验证状态。SQL 回归检查过期会话被拒绝，并确认封禁中、已删除或已绑定验证通过的 MFA 因子的账号无法在邮箱模式下登录、获得管理员权限或被重置密码。

010 后运行 `db/fixtures/delete-admin-regression.sql`，保留旧数据库接口的兼容性回归。新版「企业成员」中管理员行无删除入口，账号接口应拒绝旧的 `previewDelete` 和 `delete` 动作。

011 升级后，核对已有普通管理员保留六项菜单，新增和授权的管理员默认只有管理总览、全站预约。超管在 `/admin#permissions` 保存菜单后，用普通管理员的原会话检查导航、越权深链回退和接口数据范围。清空菜单后，旧页面的写请求应立即返回 403，刷新应显示「暂无可用菜单」。

012 升级后，使用独立的可销毁邮箱账号验证「企业成员」行内停用和编辑弹窗停用。确认停用时撤销普通管理员身份、原会话无法再访问、本人预约和附件仍在，重新启用只恢复企业成员身份。按成员编号找到停用行，核对「删除成员」预览、取消和最终确认，检查已过期的删除确认不能重用，其他人的预约和操作历史不受影响。设置 `ADMIN_QA_DIR` 后可查看 `member-disabled.png` 和 `member-delete.png`。邮箱、存储均使用本地测试网关。

013 升级后，超管可对启用的普通成员直接点击「删除成员」。取消预览后核对成员仍可登录，预约和附件未变。关联数据或管理员身份变化后，旧确认应被拒绝。确认删除后核对本人预约及其审批记录、附件、通知、绑定清理和旧会话失效，检查房间交接、时段释放及原编号不可复用。外部清理失败时用 `pnpm run admin:cleanup` 重试。隔离测试不能证明云端账号或文件已删除。

014 升级后，核对 `mr_create_member_account` 拒绝非超管操作，邮箱与 Auth UUID 不匹配时回滚成员和操作记录。工作区预检用空身份调用该 RPC，应返回 `PT403`。在「企业成员 → 新增成员」检查「成员类型」默认选中「普通成员」，切换到「场地管理员」保留共同字段。两类账号应能用邮箱和初始密码登录，普通成员可预约但访问管理接口应返回 403。核对密码不一致时未提交、已有成员授权不改密码。企微模式下只能登记成员和授权已有绑定成员，不调用 Auth 创建账号。

以超管身份核对首页待审核数量与后台可审记录数一致。点击「查看列表」应进入未筛选的 `/admin#review`。分别点击日视图、周视图和管理总览「近期排期」中的可审预约，核对列表按对应日期和会议室筛选、覆盖旧条件，点击「清空筛选」恢复全部。本人预约、已通过的预约和普通管理员点击的预约仍打开详情。设置 `ADMIN_QA_DIR` 后可查看 `super-home-review-mobile.png` 和 `super-home-review-filtered-mobile.png`。

从首页「预约审核」进入 `/admin#review` 核对「审批」或「代审」入口。切换到「全站预约」（`/admin#bookings`），在他人尚未开始的「待审批」记录旁点击「审核」，直接通过并核对列表状态与操作记录。本人预约和已开始的时段应显示限制原因，普通管理员不应看到超管审核入口。已处理预约的旧审核链接应提示该预约当前不可审核，并显示全部待审预约。

预发布时，需在真实工作区核对 008 所需的 Auth 表读取权限、Auth Admin API、登录令牌的 `session_id` 和改密后旧浏览器的访问结果。使用测试管理员验证发起重置后 2 分钟内无法提升为超管。这个时间限制只提供短时保护，若改密请求超时，须核实重置结果和账号归属后再提升。具体步骤见根目录 README 的升级说明和试点验收表。

随后测试以同一临时库重启企微模式。企微 OAuth 成员应看到原邮箱 UUID 的私有预约，首次领取队列应跳过这些预约的所有邮箱历史通知。负责人审批旧申请后，网关只应收到一张发给已绑定企微 UserID 的新结果卡片。

访客回归用两个独立浏览器并发提交相同房间和时段，验证只有一个成功。真实表单回归从登录页进入访客排期，提交预约，切换负责人审批，再用原浏览器查看状态并退出。设置 `GUEST_QA_DIR` 可输出登录页、320 / 768 / 1440 像素排期、390 像素表单与已通过详情截图。测试使用合成身份及联系信息。

## CI 与失败证据

GitHub Actions 在冻结锁文件安装、单元测试和生产构建后运行本入口。CI 使用 Node.js 24、pnpm 9.15.9、PostgreSQL 16 和固定版本 Playwright 自带 Chromium；业务 SQL 在一次性本地数据库执行，Auth、Storage 与企微上游由现有本地网关模拟。CI 不使用真实租户配置。

`TEST_ARTIFACT_DIR` 可指定机器可读结果和日志目录。完整退出状态保存在 `runner-result.json`，数据库日志为 `postgres.log`；三轮分别保存到 `wecom/`、`password/`、`cutover/`，包含 `result.json`、`next.log`，失败时尽量保留仍打开页面的截图。`DESIGN_QA_DIR`、`ADMIN_QA_DIR`、`GUEST_QA_DIR` 分别控制各类布局证据。CI 无论成功或失败均上传 `test-results/`，保留 14 天。截图和 JSON 中的 passed 只表示对应专项，完整结果仍以所有阶段及脚本退出码为准。

007 预检 SQL 回归还会在隔离事务中注入旧营业规则、拒绝所有时段的解析器、缺失 RPC 和撤销执行权限，确认只读预检能够识别问题；故障注入全部回滚。匿名及普通 authenticated 角色不可调用工作区预检，service_role 也没有私有表或私有 schema 的直接访问权限。

真实部署版本、目标分支迁移、真实企微客户端与消息送达按 [发布与维护验收清单](../../docs/RELEASE-CHECKLIST.md) 单独核实，CI 成功不替代真实环境验收。
