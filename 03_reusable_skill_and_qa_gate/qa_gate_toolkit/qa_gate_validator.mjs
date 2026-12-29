import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opts = { input: null, rules: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--rules' && argv[i + 1]) opts.rules = path.resolve(argv[++i]);
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function addIssue(issues, severity, category, message, detail = '') {
  issues.push({ severity, category, message, detail });
}

function checkTextContent(content, rules, issues) {
  const isJsonMode = content.trim().startsWith('{') || content.trim().startsWith('[');

  // 1. 必填结构/关键词校验（文本/Markdown 场景）
  if (!isJsonMode && Array.isArray(rules.required_keywords_text)) {
    for (const kw of rules.required_keywords_text) {
      if (!content.includes(kw)) {
        addIssue(issues, 'P1', 'required_keyword', `缺少必需说明项: ${kw}`);
      }
    }
  }

  // 2. 禁词与未加警示的过时信息拦截
  if (Array.isArray(rules.forbidden_terms)) {
    for (const term of rules.forbidden_terms) {
      if (content.includes(term)) {
        addIssue(issues, 'P0', 'forbidden_term', `命中隔离禁词或禁用表述: ${term}`);
      }
    }
  }

  if (Array.isArray(rules.stale_claim_rules)) {
    const lines = content.split(/\r?\n/);
    for (const rule of rules.stale_claim_rules) {
      const re = new RegExp(rule.pattern, 'i');
      const warnWords = Array.isArray(rule.allowed_if_line_contains) ? rule.allowed_if_line_contains : [];
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        if (re.test(line)) {
          const hasWarning = warnWords.some((w) => line.includes(w));
          if (!hasWarning) {
            addIssue(
              issues,
              rule.severity || 'P0',
              'stale_claim',
              `${rule.reason} (第 ${idx + 1} 行)`,
              line.trim().slice(0, 120)
            );
          }
        }
      }
    }
  }

  // 3. 隐私与密钥正则防泄漏门禁
  if (rules.privacy_checks) {
    const p = rules.privacy_checks;
    if (p.block_cn_mobile) {
      const mobileRe = /(?<!\d)1[3-9]\d{1}[- ]?\d{4}[- ]?\d{4}(?!\d)/g;
      const hits = content.match(mobileRe) || [];
      for (const h of hits) {
        addIssue(issues, 'P0', 'privacy_leak', '检测到疑似未脱敏中国大陆手机号', h);
      }
    }
    if (p.block_cn_id_card) {
      const idRe = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
      const hits = content.match(idRe) || [];
      for (const h of hits) {
        addIssue(issues, 'P0', 'privacy_leak', '检测到疑似未脱敏 18 位身份证号', h.slice(0, 6) + '********' + h.slice(-4));
      }
    }
    if (p.block_serverchan_key) {
      const keyRe = /SCT[0-9A-Za-z]{20,}/g;
      const hits = content.match(keyRe) || [];
      for (const h of hits) {
        addIssue(issues, 'P0', 'secret_leak', '检测到疑似真实 Server酱密钥', h.slice(0, 6) + '***');
      }
    }
    if (p.block_personal_email) {
      const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
      const allowDomains = Array.isArray(p.allowed_email_domains)
        ? p.allowed_email_domains.map((d) => d.toLowerCase())
        : ['example.com'];
      const hits = content.match(emailRe) || [];
      for (const h of hits) {
        const domain = h.split('@')[1]?.toLowerCase() || '';
        if (!allowDomains.includes(domain)) {
          addIssue(issues, 'P0', 'privacy_leak', '检测到未在白名单内的邮箱地址', h);
        }
      }
    }
    if (Array.isArray(p.blocked_order_prefixes)) {
      for (const prefix of p.blocked_order_prefixes) {
        const orderRe = new RegExp(`(?<!\\d)${prefix}\\d{4,}(?!\\d)`, 'g');
        const hits = content.match(orderRe) || [];
        for (const h of hits) {
          addIssue(issues, 'P0', 'privacy_leak', `检测到疑似未脱敏真实订单号前缀 (${prefix})`, h);
        }
      }
    }
  }

  // 4. 格式残留与未闭合代码块检查
  if (rules.format_checks) {
    if (rules.format_checks.check_unclosed_code_fence && !isJsonMode) {
      const fences = content.match(/^```/gm) || [];
      if (fences.length % 2 !== 0) {
        addIssue(issues, 'P1', 'format_error', `检测到未闭合的 Markdown 代码块（共 ${fences.length} 个围栏标记）`);
      }
    }
    if (Array.isArray(rules.format_checks.disallowed_placeholders)) {
      for (const token of rules.format_checks.disallowed_placeholders) {
        const re = new RegExp(`\\b${token}\\b`);
        if (re.test(content)) {
          addIssue(issues, 'P1', 'format_residual', `检测到异常占位符/代码残留: ${token}`);
        }
      }
    }
  }
}

function parseTimeToMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function checkRouteObject(route, rules, issues) {
  const rid = route.route_id || 'UNKNOWN_ROUTE';
  const requiredFields = Array.isArray(rules.required_route_fields) ? rules.required_route_fields : [];
  for (const field of requiredFields) {
    if (route[field] === undefined || route[field] === null) {
      addIssue(issues, 'P0', 'schema_missing', `[${rid}] 缺少必填线路字段: ${field}`);
    }
  }

  // 5a. 预算区间合法性
  if (route.budget_range_cny) {
    const { min, max } = route.budget_range_cny;
    if (typeof min === 'number' && typeof max === 'number' && min > max) {
      addIssue(issues, 'P0', 'budget_logic', `[${rid}] 预算下限 (${min}) 大于上限 (${max})`);
    }
  }

  // 5b. 跨枢纽中转安全缓冲检查
  if (route.hub_constraints) {
    const hc = route.hub_constraints;
    if (
      typeof hc.transfer_buffer_minutes === 'number' &&
      typeof hc.min_safe_transfer_minutes === 'number' &&
      hc.transfer_buffer_minutes < hc.min_safe_transfer_minutes
    ) {
      addIssue(
        issues,
        'P0',
        'transfer_buffer',
        `[${rid}] 中转时长 (${hc.transfer_buffer_minutes} 分钟) 小于安全阈值 (${hc.min_safe_transfer_minutes} 分钟)`
      );
    }

    // 5c. 海岛末班船与首日落地时间逻辑检查
    if (route.marine_or_weather_buffers && route.marine_or_weather_buffers.last_ferry_time) {
      const arrivalMin = parseTimeToMinutes(hc.arrival_time);
      const lastFerryMin = parseTimeToMinutes(route.marine_or_weather_buffers.last_ferry_time);
      const bufferNights = Number(route.marine_or_weather_buffers.buffer_nights_on_mainland || 0);
      if (arrivalMin !== null && lastFerryMin !== null && arrivalMin >= lastFerryMin - 60) {
        if (bufferNights < 1) {
          addIssue(
            issues,
            'P0',
            'marine_feasibility',
            `[${rid}] 首日落地 (${hc.arrival_time}) 紧邻或晚于末班船 (${route.marine_or_weather_buffers.last_ferry_time})，但大陆侧缓冲夜数为 ${bufferNights}`
          );
        }
      }
    }
  }

  // 5d. 高风险节点 Plan B 兜底校验
  if (!Array.isArray(route.fallback_plans) || route.fallback_plans.length === 0) {
    addIssue(issues, 'P1', 'missing_fallback', `[${rid}] 未配置任何 Plan B 兜底预案`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.input || !opts.rules) {
    console.error('用法: node qa_gate_validator.mjs --input <file> --rules <rules.json> [--json]');
    process.exit(2);
  }

  const content = fs.readFileSync(opts.input, 'utf8');
  const rules = JSON.parse(fs.readFileSync(opts.rules, 'utf8'));
  const issues = [];

  checkTextContent(content, rules, issues);

  // 若输入是 JSON，进一步执行线路时空逻辑校验
  let parsed = null;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }

  if (parsed !== null) {
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (item && typeof item === 'object' && ('route_id' in item || 'hub_constraints' in item)) {
        checkRouteObject(item, rules, issues);
      }
    }
  }

  const p0Count = issues.filter((i) => i.severity === 'P0').length;
  const p1Count = issues.filter((i) => i.severity === 'P1').length;
  const status = p0Count > 0 ? 'FAIL' : 'PASS';
  const summary = {
    input: path.basename(opts.input),
    status,
    p0_count: p0Count,
    p1_count: p1Count,
    issues,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`=== QA Gate 校验结果: ${status} (${summary.input}) ===`);
    console.log(`P0 阻断项: ${p0Count} | P1 警告/待复核项: ${p1Count}`);
    for (const issue of issues) {
      const detail = issue.detail ? ` -> ${issue.detail}` : '';
      console.log(`  [${issue.severity}][${issue.category}] ${issue.message}${detail}`);
    }
  }

  if (p0Count > 0) {
    process.exitCode = 1;
  }
}

main();
