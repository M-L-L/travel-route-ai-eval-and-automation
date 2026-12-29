---
name: triple-reminder-system
description: >-
  将单一事实源（reminders.json）编排至多通道提醒体系（智能体定时自动化 / Windows 微信推送 + 桌面弹窗 / 云端日历 / 离线 RFC 5545 .ics）的通用可复用 Skill（脱敏开源版）。
---

# 三重高可靠提醒系统（可复用 Skill 脱敏公开版）

将**同一份单一事实源（`reminders.json`）**同步编排至三个互补通道（外加离线 `.ics` 文件兜底），兼顾“电脑关机也能收到手机强提醒”“错过时间登录后 45 秒自动补发不漏单”和“客户端在线时自动触发智能体核查”。

---

## 一、 架构总览与通道互补

| 通道 | 实现载体 | 是否依赖客户端常开 | 可靠性保障机制 |
| :--- | :--- | :---: | :--- |
| **通道 1：智能体定时自动化** | 定时 Cron 调度（`CRON_TZ=Asia/Shanghai`） | 依赖 | 客户端在线时按任务 Prompt 自动启动对话执行比价与核查 |
| **通道 2：Windows 微信推送 + Toast 弹窗** | 系统计划任务 + `wscript.exe` 静默调 `run-hidden.vbs` + Node.js Server酱 API + WinRT Toast | **不依赖客户端**（仅需系统开机联网） | 单次定时触发 + 登录 45 秒 `AtLogOn` 补发 + 默认 **14 天防漏窗** + `sent-state.json` 幂等去重 + `logs.txt` 日志留痕 |
| **通道 3：云端日历强提醒** | 云端日历接口同步至手机系统原生闹钟 | **不依赖电脑开机** | 电脑全程关机时手机依然准点弹原生强提醒 |
| **兜底：离线 `.ics` 日历文件** | RFC 5545 标准 `.ics`（`generate-ics-generic.mjs` 生成） | 完全离线 | 一键导入手机/桌面日历，含 `Asia/Shanghai` 时区与双 `VALARM`（提前 30 分钟 + 准点） |

---

## 二、 零改源码跨线路复用复盘（路线 A → 路线 B）

本 Skill 最核心的工程设计在于 **「源码与数据彻底解耦」**：

- **路线 A（滇西春节长线示例）**：[`examples/reminders.route_a_yunnan_demo.json`](./examples/reminders.route_a_yunnan_demo.json)
  - 使用独立状态文件 `state_route_a.json`、独立计划任务路径 `\RouteADemo\`、独立 `.ics` `--domain demo-route-a.local`。
- **路线 B（海岛观鲸线路示例）**：[`examples/reminders.route_b_island_demo.json`](./examples/reminders.route_b_island_demo.json)
  - **零修改任何一行 `.mjs` / `.vbs` 源码**，仅传入 `--reminders` 与 `--domain` 参数即可完成全套部署；
  - **跨项目防撞车设计**：当两条线路在同一工作日存在关键待办时，主动将路线 B 触发时刻由 `10:00` 错峰至 **`10:30`**，避免多任务并发抢占注意力。

---

## 三、 `reminders.json` 数据结构规范

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :---: | :--- |
| `id` | string | 是 | 全局唯一标识（如 `route-a-step-01`），同时用于幂等去重键名与 `.ics` 的 `UID` |
| `triggerAt` | string | 是 | 带显式时区偏移的 ISO-8601 时间（如 `2027-01-04T10:00:00+08:00`） |
| `durationMinutes` | number | 否 | 日历事件持续时长（分钟），默认 `30` |
| `alarmBeforeMinutes` | number | 否 | `.ics` 提前提醒分钟数，默认 `30`（另自动附加准点 `PT0M` 闹钟） |
| `title` | string | 是 | 推送与日历主标题 |
| `summary` | string | 否 | 桌面 Toast 短摘要（缺省取 `body` 前 80 字） |
| `body` | string | 是 | 完整核验清单与行动指引（支持 `\n` 换行） |

---

## 四、 CLI 调用格式速查

```bash
# 1. 沙盒 Dry-Run 演练（修改 reminders.json 后必跑，不真发消息、不污染正式状态文件）
node scripts/send-reminder-generic.mjs \
  --check-due --dry-run \
  --now "2027-01-04T10:05:00+08:00" \
  --reminders examples/reminders.route_a_yunnan_demo.json \
  --state-file tmp/dryrun_a.json

# 2. 通道连通测试（需配置 SERVERCHAN_KEY 环境变量或本地 config.json）
node scripts/send-reminder-generic.mjs --test

# 3. 正式到期与 14 天补发窗口检查（供计划任务调用）
node scripts/send-reminder-generic.mjs --check-due --reminders <project-dir>/reminders.json

# 4. 生成符合 RFC 5545 的离线 .ics 文件（UTF-8 按 75 字节安全折行，不截断中文）
node scripts/generate-ics-generic.mjs \
  --reminders examples/reminders.route_a_yunnan_demo.json \
  --out tmp/route_a.ics \
  --cal-name "路线A行前关键提醒" \
  --domain "demo-route-a.local"
```

---

## 五、 工程容错与安全脱敏红线

1. **密钥零硬编码**：脚本仅从环境变量 `SERVERCHAN_KEY` 或本地未入库的 `config.json`（参见 `examples/config.example.json`）读取推送密钥；解析优先级为 `SERVERCHAN_KEY` → `--config` → `<remindersDir>/config.json` → `<scriptDir>/config.json`。
2. **弹窗乱码防护**：Windows 桌面弹窗通过 Base64 UTF-8 向隐藏 PowerShell 进程传递标题与正文，并内置 WinRT Toast 失败自动降级至 `NotifyIcon` 气球弹窗机制；桌面弹窗失败不阻断主推送通道成功判定。
3. **跨项目隔离**：不同业务或线路项目必须使用独立的 `reminders.json`、`sent-state.json`、`logs.txt` 与 `--domain`。
4. **个人隐私红线**：严禁在 `reminders.json`、日志或推送文案中写入身份证号、完整手机号、银行卡号、详细家庭门牌或真实密钥。
