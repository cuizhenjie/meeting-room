# 管理后台 UX 实测证据 · 2026-12-12

本目录保存本轮实际运行产生的原始截图与日志。图片来自 Next.js 生产构建及隔离业务数据，未进行后期修图。`before-` 文件来自基线 `71fbd82324a2d11cf85b5ce0a08c011f13f673fd`，其他截图来自北京时间 14:59 完成的最终完整回归。

应用实现为 [fae5368](https://github.com/cuizhenjie/meeting-room/commit/fae5368b4495389ae2bfef2ca0d9257de553ea15)，新增测试为 [e3996bc](https://github.com/cuizhenjie/meeting-room/commit/e3996bc5e02d00f87073567467abf7536d5e00b4)。验证代码与测试树为 `b13bb274d5cdbe25ca9651717615edbc0048cc63`；本目录属于随后的证据归档提交。当前本地环境、每阶段时间、结果和文件 SHA-256 见 [verification.json](verification.json)。

## 实际结果

| 验证 | 结果与原始记录 |
| --- | --- |
| 单元测试 | 52／52 通过：[unit.log](unit.log) |
| 生产构建 | 成功，管理首载 123 kB：[build.log](build.log) |
| 完整集成 | wecom／password／cutover 均通过，退出码 0：[integration.log](integration.log) |
| 管理 UX 专项 | 13／13 通过，含三种视口几何：[admin-ux.json](admin-ux.json) |
| 选时交互 | 13 项通过：[selection-gestures.json](selection-gestures.json)；其中日期是合成预约日期，非测试执行日期 |

## 六个管理页面

| 页面 | 桌面或手机截图 |
| --- | --- |
| 管理总览 | [桌面](desktop-overview.png)、[手机](mobile-overview.png) |
| 办公地点 | [手机列表](mobile-sites.png)、[新增地点](desktop-admin-ux-site-editor.png) |
| 会议室 | [桌面](desktop-rooms.png)、[手机](mobile-rooms.png) |
| 企业成员 | [桌面](desktop-members.png)、[手机](mobile-members.png) |
| 全站预约 | [桌面](desktop-bookings.png) |
| 操作记录 | [桌面](desktop-audit.png) |

## 新增、编辑与恢复

| 流程 | 截图 |
| --- | --- |
| 会议室基础信息 | [桌面编辑器](desktop-room-editor.png)、[手机编辑器](mobile-room-editor.png) |
| 设备标签与同名负责人 | [桌面表单下半部](desktop-admin-ux-room-editor.png) |
| 成员姓名、稳定编号与账号说明 | [新增成员](desktop-admin-ux-member-editor.png) |
| 写入成功但回执丢失 | [保留输入并核对保存结果](desktop-admin-ux-unknown-save.png) |
| 筛选无匹配结果 | [清空筛选入口](desktop-admin-ux-no-results.png) |
| 手机完整编辑 | [390×844](mobile-admin-ux-390-editor.png) |
| 短屏错误修复与保存 | [320×568 字段校验](mobile-admin-ux-320-validation.png)、[保存后的列表](mobile-admin-ux-320-saved.png) |
| 基线对照 | [旧桌面表单](before-desktop-room-editor.png)、[旧手机表单](before-mobile-room-editor.png) |

### 桌面会议室编辑

![桌面会议室编辑](desktop-room-editor.png)

### 短屏字段校验

![320 像素短屏字段校验](mobile-admin-ux-320-validation.png)

## 证据边界

数据库和业务 RPC 实际执行；外部 Auth、PostgREST、Storage、企业微信由本地夹具提供，账号和通知接收人均为虚构。前置空态只替换一次页面展示快照，未把它当作真实空库业务验收。截图复核与几何断言没有进行逐像素差分，也不代表真实手机输入法、软键盘或生产账号已经验收。

问题台账与详细步骤见 [管理 UX 审计](../../docs/ADMIN-UX-AUDIT.md)，复跑见 [集成测试说明](../../tests/integration/README.md)。GitHub Actions 会为推送提交另存一份独立运行制品，应按目标提交核对其结论。
