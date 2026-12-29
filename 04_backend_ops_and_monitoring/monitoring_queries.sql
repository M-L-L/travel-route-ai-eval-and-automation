-- ============================================================================
-- Route-Ops Studio 地图与线路 AI 生产质检后台：核心表 DDL 与 5 段高频运营监控 SQL
-- 兼容方言说明：标准 ANSI / MySQL 8+（Hive / SparkSQL 可按需替换日期函数）
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 一、 核心模拟表结构 DDL
-- ----------------------------------------------------------------------------

-- 1. POI 约束主表（维表）
CREATE TABLE dim_poi_constraints (
    poi_id              VARCHAR(64)  PRIMARY KEY,
    poi_name            VARCHAR(128) NOT NULL,
    city_name           VARCHAR(64)  NOT NULL,
    category            VARCHAR(32)  NOT NULL,   -- scenic_spot / marine_activity / hot_spring / market / dining
    inspection_tier     CHAR(1)      NOT NULL,   -- S(7-14天) / A(30天) / B(90天)
    current_status      VARCHAR(32)  NOT NULL,   -- active / seasonal_inactive / restricted / suspended / closed
    last_verified_at    TIMESTAMP    NULL,
    verify_source       VARCHAR(32)  NULL        -- official_phone / official_notice / platform_order / multi_source_web
);

-- 2. 线路 AI 生成任务日志表（事实表）
CREATE TABLE dwd_route_ai_generation_log (
    task_id             VARCHAR(64)  PRIMARY KEY,
    route_id            VARCHAR(64)  NOT NULL,
    city_name           VARCHAR(64)  NOT NULL,
    route_type          VARCHAR(32)  NOT NULL,   -- family_self_drive / island_marine / city_walk / holiday_special
    prompt_version      VARCHAR(16)  NOT NULL,   -- v1 / v2 / v3
    gen_duration_sec    INT          NOT NULL,
    is_reworked         TINYINT      NOT NULL DEFAULT 0,  -- 1 表示人工返工/驳回重写
    created_at          TIMESTAMP    NOT NULL
);

-- 3. 自动化质检门禁与 HITL 复核表（事实表）
CREATE TABLE dwd_route_qa_audit (
    audit_id            VARCHAR(64)  PRIMARY KEY,
    task_id             VARCHAR(64)  NOT NULL,
    route_status        VARCHAR(24)  NOT NULL,   -- auto_pass / hitl_review / blocked_p0 / published
    p0_count            INT          NOT NULL DEFAULT 0,
    p1_count            INT          NOT NULL DEFAULT 0,
    primary_badcase_cat VARCHAR(48)  NULL,       -- seasonal_mismatch / marine_feasibility / stale_claim / privacy_leak / dish_conflict
    audited_at          TIMESTAMP    NOT NULL
);

-- 4. C 端用户反馈与 Bad Case 修复闭环表（事实表）
CREATE TABLE dwd_user_route_feedback (
    feedback_id         VARCHAR(64)  PRIMARY KEY,
    route_id            VARCHAR(64)  NOT NULL,
    poi_id              VARCHAR(64)  NULL,
    prompt_version      VARCHAR(16)  NOT NULL,
    issue_severity      VARCHAR(8)   NOT NULL,   -- S / A / B
    is_valid_issue      TINYINT      NOT NULL DEFAULT 1,  -- 1=核实有效，0=误报
    reported_at         TIMESTAMP    NOT NULL,
    confirmed_at        TIMESTAMP    NULL,
    regression_passed_at TIMESTAMP   NULL
);

-- ----------------------------------------------------------------------------
-- 二、 5 段高频运营监控与分析 SQL
-- ----------------------------------------------------------------------------

-- SQL 1：近 7 日按城市与线路类型统计 AI 生产量、自动通过率、人工复核率与 P0 拦截率
SELECT
    g.city_name,
    g.route_type,
    COUNT(DISTINCT g.task_id)                                                  AS total_tasks,
    ROUND(
        100.0 * SUM(CASE WHEN q.route_status = 'auto_pass' THEN 1 ELSE 0 END)
        / NULLIF(COUNT(DISTINCT g.task_id), 0), 2
    )                                                                          AS auto_pass_rate_pct,
    ROUND(
        100.0 * SUM(CASE WHEN q.route_status = 'hitl_review' THEN 1 ELSE 0 END)
        / NULLIF(COUNT(DISTINCT g.task_id), 0), 2
    )                                                                          AS hitl_review_rate_pct,
    ROUND(
        100.0 * SUM(CASE WHEN q.route_status = 'blocked_p0' THEN 1 ELSE 0 END)
        / NULLIF(COUNT(DISTINCT g.task_id), 0), 2
    )                                                                          AS p0_block_rate_pct,
    SUM(COALESCE(q.p0_count, 0))                                               AS total_p0_hits
FROM dwd_route_ai_generation_log AS g
LEFT JOIN dwd_route_qa_audit AS q
    ON g.task_id = q.task_id
WHERE g.created_at >= CURRENT_TIMESTAMP - INTERVAL '7' DAY
GROUP BY g.city_name, g.route_type
ORDER BY total_tasks DESC, p0_block_rate_pct DESC;


-- SQL 2：Bad Case 根因分类周度趋势与环比波动监控（CTE + LAG 窗口函数）
WITH weekly_badcase AS (
    SELECT
        DATE_TRUNC('week', audited_at) AS week_start,
        primary_badcase_cat,
        COUNT(*)                       AS hit_cnt
    FROM dwd_route_qa_audit
    WHERE primary_badcase_cat IS NOT NULL
      AND audited_at >= CURRENT_TIMESTAMP - INTERVAL '56' DAY
    GROUP BY DATE_TRUNC('week', audited_at), primary_badcase_cat
),
with_wow AS (
    SELECT
        week_start,
        primary_badcase_cat,
        hit_cnt,
        LAG(hit_cnt) OVER (
            PARTITION BY primary_badcase_cat
            ORDER BY week_start
        ) AS prev_week_cnt
    FROM weekly_badcase
)
SELECT
    week_start,
    primary_badcase_cat,
    hit_cnt,
    prev_week_cnt,
    ROUND(
        100.0 * (hit_cnt - prev_week_cnt) / NULLIF(prev_week_cnt, 0), 2
    ) AS wow_growth_pct
FROM with_wow
ORDER BY week_start DESC, hit_cnt DESC;


-- SQL 3：拉取 S/A 级高热 POI 最新核验记录，筛出超 30 天未巡检的过期风险点位（ROW_NUMBER 去重）
WITH poi_latest_state AS (
    SELECT
        p.poi_id,
        p.poi_name,
        p.city_name,
        p.inspection_tier,
        p.current_status,
        p.last_verified_at,
        p.verify_source,
        ROW_NUMBER() OVER (
            PARTITION BY p.poi_id
            ORDER BY p.last_verified_at DESC
        ) AS rn
    FROM dim_poi_constraints AS p
    WHERE p.inspection_tier IN ('S', 'A')
      AND p.current_status <> 'closed'
)
SELECT
    poi_id,
    poi_name,
    city_name,
    inspection_tier,
    current_status,
    last_verified_at,
    verify_source,
    DATEDIFF(CURRENT_DATE, CAST(last_verified_at AS DATE)) AS days_since_verified
FROM poi_latest_state
WHERE rn = 1
  AND (
      last_verified_at IS NULL
      OR (inspection_tier = 'S' AND last_verified_at < CURRENT_TIMESTAMP - INTERVAL '14' DAY)
      OR (inspection_tier = 'A' AND last_verified_at < CURRENT_TIMESTAMP - INTERVAL '30' DAY)
  )
ORDER BY inspection_tier ASC, days_since_verified DESC;


-- SQL 4：Prompt 版本迭代效果对比（v2 vs v3：人工返工率、平均耗时与 7 日有效报错率）
WITH gen_stats AS (
    SELECT
        prompt_version,
        COUNT(DISTINCT task_id)                               AS total_gen_tasks,
        COUNT(DISTINCT route_id)                              AS unique_routes,
        ROUND(AVG(gen_duration_sec), 1)                       AS avg_gen_sec,
        ROUND(100.0 * AVG(is_reworked), 2)                    AS rework_rate_pct
    FROM dwd_route_ai_generation_log
    WHERE prompt_version IN ('v2', 'v3')
      AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30' DAY
    GROUP BY prompt_version
),
fb_stats AS (
    SELECT
        prompt_version,
        SUM(CASE WHEN is_valid_issue = 1 THEN 1 ELSE 0 END)   AS valid_feedback_cnt
    FROM dwd_user_route_feedback
    WHERE reported_at >= CURRENT_TIMESTAMP - INTERVAL '30' DAY
    GROUP BY prompt_version
)
SELECT
    g.prompt_version,
    g.total_gen_tasks,
    g.unique_routes,
    g.avg_gen_sec,
    g.rework_rate_pct,
    COALESCE(f.valid_feedback_cnt, 0)                         AS valid_feedback_cnt,
    ROUND(
        100.0 * COALESCE(f.valid_feedback_cnt, 0) / NULLIF(g.unique_routes, 0), 2
    )                                                         AS valid_error_per_100_routes
FROM gen_stats AS g
LEFT JOIN fb_stats AS f
    ON g.prompt_version = f.prompt_version
ORDER BY g.prompt_version ASC;


-- SQL 5：端到端「线上报错 → 规则修复 → 回归验证」闭环 SLA 达标率统计
-- SLA 基准：S 级 <= 4 小时，A 级 <= 24 小时，B 级 <= 72 小时
SELECT
    issue_severity,
    COUNT(*)                                                                  AS closed_issue_cnt,
    ROUND(AVG(TIMESTAMPDIFF(MINUTE, confirmed_at, regression_passed_at)) / 60.0, 2) AS avg_ttr_hours,
    ROUND(
        100.0 * SUM(
            CASE
                WHEN issue_severity = 'S' AND TIMESTAMPDIFF(MINUTE, confirmed_at, regression_passed_at) <= 240  THEN 1
                WHEN issue_severity = 'A' AND TIMESTAMPDIFF(MINUTE, confirmed_at, regression_passed_at) <= 1440 THEN 1
                WHEN issue_severity = 'B' AND TIMESTAMPDIFF(MINUTE, confirmed_at, regression_passed_at) <= 4320 THEN 1
                ELSE 0
            END
        ) / NULLIF(COUNT(*), 0), 2
    )                                                                         AS sla_met_rate_pct
FROM dwd_user_route_feedback
WHERE is_valid_issue = 1
  AND confirmed_at IS NOT NULL
  AND regression_passed_at IS NOT NULL
  AND reported_at >= CURRENT_TIMESTAMP - INTERVAL '30' DAY
GROUP BY issue_severity
ORDER BY issue_severity ASC;
