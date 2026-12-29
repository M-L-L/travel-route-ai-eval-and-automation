# 旅游地图与线路 AI 生产约束建模、评测基准与可复用 Skill 工具集

> **Travel Route & Map AI Production Toolkit**: Turning hallucination-prone LLM travel drafts into executable, auditable, and constraint-checked itineraries via structured schemas, a 30-case evaluation benchmark, reusable automation skills, automated QA gates, and SQL monitoring queries.

---

## 一、 核心业务背景与痛点

在地图与旅游线路内容生产场景中，直接依赖通用大模型生成行程攻略往往面临三大工程化痛点：

1. **高幻觉与时效失效**：模型仅凭历史语料与静态评分推荐点位，容易遗漏强季节失效（如冬季落叶古村）、长期停运项目（如热气球停飞）、森林防火期封山及春节/除夕特殊营业异动。
2. **忽视真实世界硬约束**：跨机场中转时间不足、海岛冬季末班船截点冲突、寒潮大风停航无冗余窗口、团购券临期或菜品撞菜、中老年体能与民俗避讳等约束常被模型忽略，也缺乏高风险节点的可执行 **Plan B** 兜底预案。
3. **跨线路重复劳动与缺乏质检门禁**：每次规划或交付依赖人工反复核对，缺少可复用的自动化履约 Skill、发布前规则门禁（QA Gate）以及可追踪的线上监控指标闭环。

本项目沉淀自两条真实跨省复杂长线（滇西春节 8–9 天环线与北部湾海岛冬季观鲸 6 天线）的脱敏工程实践，展示如何将“非结构化旅行避坑经验”抽象为 **标准化后台字段 Schema + 分层评测体系 + 可复用 Skill 与自动质检工具 + 后台状态机与 SQL 监控闭环**。

---

## 二、 端到端系统架构流程图

```mermaid
flowchart LR
    A["原始地图 POI 与攻略输入"] --> B["6 维生产约束 Schema 规范"]
    B --> C["Prompt v1-v3 与 Agent 核验工作流"]
    C --> D["自动化质检门禁 (QA Gate)"]
    D --> E{"置信度与风险分级"}
    E -- "高置信度且无违规" --> F["可发布线路与履约交付"]
    E -- "P1 需人工复核" --> G["HITL 人工复核工作台"]
    E -- "P0 致命缺陷拦截" --> H["退回重写与根因归因 (RCA)"]
    G --> F
    F --> I["可复用多通道提醒 Skill"]
    F --> J["SQL 监控巡检与报错回流"]
    H --> C
    J --> K["评测集与规则库持续迭代"]
    K --> C
```

---

## 三、 四大模块与核心产出导航

| 模块 | 目录 / 文件 | 核心交付亮点 |
| :--- | :--- | :--- |
| **模块 1：地图与线路约束 Schema** | [01_poi_route_schema/poi_route_constraint_schema.md](./01_poi_route_schema/poi_route_constraint_schema.md)<br>[sample_poi_records.json](./01_poi_route_schema/schema_examples/sample_poi_records.json)<br>[sample_route_constraints.json](./01_poi_route_schema/schema_examples/sample_route_constraints.json) | 抽象 6 维硬约束体系、POI 与 Route 实体字段规范、S/A/B 分层巡检频次与 P0/P1/P2 质量分级，附 6 条脱敏 POI 与 2 条完整线路 JSON 样本。 |
| **模块 2：AI 评测基准与 Prompt 演进** | [02_ai_eval_benchmark/eval_methodology_and_rubric.md](./02_ai_eval_benchmark/eval_methodology_and_rubric.md)<br>[travel_route_eval_dataset.jsonl](./02_ai_eval_benchmark/travel_route_eval_dataset.jsonl)<br>[prompts/](./02_ai_eval_benchmark/prompts/) | 30 条 4 层抽样评测集（含 3 条英文国际化场景 Query）、5 维 Rubric 评分卡 + P0 一票否决项、Prompt v1→v3 演进日志、4 个典型 Bad Case RCA 与 3 条 OTA 后台优化建议。 |
| **模块 3：可复用 Skill 与自动化质检门禁** | [triple_reminder_skill/SKILL.md](./03_reusable_skill_and_qa_gate/triple_reminder_skill/SKILL.md)<br>[send-reminder-generic.mjs](./03_reusable_skill_and_qa_gate/triple_reminder_skill/scripts/send-reminder-generic.mjs)<br>[generate-ics-generic.mjs](./03_reusable_skill_and_qa_gate/triple_reminder_skill/scripts/generate-ics-generic.mjs)<br>[qa_gate_validator.mjs](./03_reusable_skill_and_qa_gate/qa_gate_toolkit/qa_gate_validator.mjs) | 展示“单一事实源 JSON + 零改源码跨线路复用 + 沙盒 Dry-Run + 幂等去重与 14 天开机补发”；提供零第三方依赖的自动化质检门禁 CLI（必填校验、过时拦截、隐私正则防泄漏、时空逻辑预检）。 |
| **模块 4：后台极简 PRD 与 SQL 监控闭环** | [04_backend_ops_and_monitoring/route_qa_backend_prd.md](./04_backend_ops_and_monitoring/route_qa_backend_prd.md)<br>[monitoring_queries.sql](./04_backend_ops_and_monitoring/monitoring_queries.sql) | 1 页轻量级后台设计文档（Route-Ops Studio 状态机 + 5 大北极星指标）与 4 表 DDL + 5 段高频运营监控 SQL（`CTE`、`LAG()`、`ROW_NUMBER()`、`CASE WHEN` 聚合）。 |

---

## 四、 30 秒本地一键复现验证（零第三方依赖）

环境要求：**Node.js >= 18**（所有脚本均仅使用 Node.js 内置标准模块，无需 `npm install`）。

### 1. 演练多通道提醒 Skill 跨线路零改源码复用（Dry-Run 沙盒模式）

```bash
# 路线 A（滇西春节脱敏示例）：命中 10:00 温泉套票比价提醒
node 03_reusable_skill_and_qa_gate/triple_reminder_skill/scripts/send-reminder-generic.mjs \
  --check-due --dry-run \
  --now "2027-01-04T10:05:00+08:00" \
  --reminders 03_reusable_skill_and_qa_gate/triple_reminder_skill/examples/reminders.route_a_yunnan_demo.json \
  --state-file tmp/dryrun_route_a.json

# 路线 B（海岛观鲸脱敏示例）：同一套源码零修改，错峰命中 10:30 观鲸与团购提醒
node 03_reusable_skill_and_qa_gate/triple_reminder_skill/scripts/send-reminder-generic.mjs \
  --check-due --dry-run \
  --now "2027-01-04T10:35:00+08:00" \
  --reminders 03_reusable_skill_and_qa_gate/triple_reminder_skill/examples/reminders.route_b_island_demo.json \
  --state-file tmp/dryrun_route_b.json
```

### 2. 生成符合 RFC 5545 标准的离线 `.ics` 日历（含双闹钟提醒）

```bash
node 03_reusable_skill_and_qa_gate/triple_reminder_skill/scripts/generate-ics-generic.mjs \
  --reminders 03_reusable_skill_and_qa_gate/triple_reminder_skill/examples/reminders.route_a_yunnan_demo.json \
  --out tmp/demo_route_a.ics \
  --cal-name "滇西示例行前提醒" \
  --domain "demo-route-a.local"
```

### 3. 运行自动化内容质检门禁（QA Gate Validator）

```bash
# 校验脱敏线路 JSON 的时空约束、预算逻辑与零隐私泄漏
node 03_reusable_skill_and_qa_gate/qa_gate_toolkit/qa_gate_validator.mjs \
  --input 01_poi_route_schema/schema_examples/sample_route_constraints.json \
  --rules 03_reusable_skill_and_qa_gate/qa_gate_toolkit/sample_qa_rules.json
```

---

## 五、 隐私与脱敏声明

本仓库为求职作品集与技术方法论公开展示版，**所有个人信息均已彻底脱敏**：

- 不包含任何真实姓名敏感证件、个人手机号、个人邮箱、家庭住址、真实订单号、真实酒店房间信息、个人行程截图或第三方推送密钥。
- 文中涉及的订单号、联系电话与 API 密钥均已替换为 `DEMO_ORDER_*`、`0875-XXXXXXX`、`YOUR_SERVERCHAN_SENDKEY_HERE` 等占位符。
- 评测方法论与对照说明严格区分“公开规则与个人离线验证”，不虚构任何平台内部线上数据。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
