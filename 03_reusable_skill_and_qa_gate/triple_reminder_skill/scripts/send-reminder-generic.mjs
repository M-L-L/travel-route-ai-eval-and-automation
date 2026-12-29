import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseArgs(argv) {
  const opts = {
    checkDue: false,
    id: null,
    force: false,
    test: false,
    dryRun: false,
    now: null,
    reminders: path.join(__dirname, 'reminders.json'),
    config: null,
    stateFile: null,
    logFile: null,
    catchupDays: 14,
    testTitle: '✅ 微信提醒通道测试成功',
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check-due') opts.checkDue = true;
    else if (a === '--id' && argv[i + 1]) opts.id = argv[++i];
    else if (a === '--force') opts.force = true;
    else if (a === '--test') opts.test = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--now' && argv[i + 1]) opts.now = argv[++i];
    else if (a === '--reminders' && argv[i + 1]) opts.reminders = path.resolve(argv[++i]);
    else if (a === '--config' && argv[i + 1]) opts.config = path.resolve(argv[++i]);
    else if (a === '--state-file' && argv[i + 1]) opts.stateFile = path.resolve(argv[++i]);
    else if (a === '--log-file' && argv[i + 1]) opts.logFile = path.resolve(argv[++i]);
    else if (a === '--catchup-days' && argv[i + 1]) opts.catchupDays = Number(argv[++i]);
    else if (a === '--test-title' && argv[i + 1]) opts.testTitle = argv[++i];
  }

  const baseDir = path.dirname(opts.reminders);
  if (!opts.stateFile) opts.stateFile = path.join(baseDir, 'sent-state.json');
  if (!opts.logFile) opts.logFile = path.join(baseDir, 'logs.txt');
  return opts;
}

function appendLog(logPath, msg) {
  const line = `[${new Date().toISOString()}] ${msg}\r\n`;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // 忽略日志写入异常，避免阻断推送主流程
  }
}

function loadJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
}

function buildServerChanEndpoint(rawKey) {
  const key = String(rawKey).trim();
  return /^https?:\/\//i.test(key)
    ? key
    : `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`;
}

// 脱敏公开版密钥解析优先级：环境变量 SERVERCHAN_KEY -> --config -> reminders 同目录 config.json -> 脚本同目录 config.json
function getServerChanEndpoint(explicitConfigPath, remindersPath) {
  const envKey = process.env.SERVERCHAN_KEY;
  if (envKey && String(envKey).trim()) {
    return buildServerChanEndpoint(envKey);
  }

  const candidates = [];
  if (explicitConfigPath) candidates.push(explicitConfigPath);
  const remindersDir = path.dirname(remindersPath);
  candidates.push(path.join(remindersDir, 'config.json'));
  candidates.push(path.join(__dirname, 'config.json'));

  const tried = [];
  for (const cfgPath of candidates) {
    if (!cfgPath || tried.includes(cfgPath)) continue;
    tried.push(cfgPath);
    if (!fs.existsSync(cfgPath)) continue;
    const cfg = loadJson(cfgPath, null);
    const rawKey = cfg?.notifications?.serverChanKey ?? cfg?.serverChanKey;
    if (rawKey && String(rawKey).trim()) {
      return buildServerChanEndpoint(rawKey);
    }
  }

  throw new Error(
    '未读取到推送密钥：请设置环境变量 SERVERCHAN_KEY，或通过 --config 提供包含 notifications.serverChanKey / serverChanKey 的本地 config.json。'
  );
}

async function sendServerChan(endpoint, title, desp) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ title, desp }),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed.code === 'number' && parsed.code !== 0) {
        return { ok: false, error: `推送接口返回错误码 ${parsed.code}` };
      }
    } catch {
      // 非 JSON 响应且 HTTP 2xx 视为成功
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.name === 'AbortError' ? '请求超时' : (err?.message || String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

function toBase64Utf8(str) {
  return Buffer.from(String(str ?? ''), 'utf8').toString('base64');
}

function sendDesktopToast(title, message) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: '非 Windows 环境跳过桌面弹窗' });
  }
  const titleB64 = toBase64Utf8(title);
  const msgB64 = toBase64Utf8(message);
  const script = `
$ErrorActionPreference = 'Stop'
$title = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${titleB64}'))
$msg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${msgB64}'))
$sent = $false
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $safeTitle = [System.Security.SecurityElement]::Escape($title)
  $safeMsg = [System.Security.SecurityElement]::Escape($msg)
  $xmlStr = "<toast><visual><binding template='ToastText02'><text id='1'>$safeTitle</text><text id='2'>$safeMsg</text></binding></visual></toast>"
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($xmlStr)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
  $sent = $true
} catch {
  $sent = $false
}
if (-not $sent) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $ni = New-Object System.Windows.Forms.NotifyIcon
  $ni.Icon = [System.Drawing.SystemIcons]::Information
  $ni.Visible = $true
  $ni.ShowBalloonTip(10000, $title, $msg, [System.Windows.Forms.ToolTipIcon]::Info)
  Start-Sleep -Milliseconds 3000
  $ni.Dispose()
}
`;
  return new Promise((resolve) => {
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { stdio: 'ignore', windowsHide: true }
    );
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ ok: false, error: '桌面弹窗超时' });
    }, 15000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, error: '桌面弹窗启动失败' });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 });
    });
  });
}

function formatReminderBody(r) {
  const timeText = r.triggerAt.replace('T', ' ').replace('+08:00', '（北京时间）');
  return `**计划时间**：${timeText}\n\n${r.body}`;
}

function printUsage() {
  console.log(
    '用法: node send-reminder-generic.mjs [--check-due | --id <id> | --test] ' +
      '[--force] [--dry-run] [--now <ISO>] [--reminders <path>] [--config <path>] ' +
      '[--state-file <path>] [--log-file <path>] [--catchup-days <n>] [--test-title <text>]'
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(opts.catchupDays) || opts.catchupDays < 0) {
    throw new Error(`无效的 --catchup-days 参数: ${opts.catchupDays}`);
  }
  const catchupWindowMs = opts.catchupDays * 24 * 60 * 60 * 1000;

  const nowDate = opts.now ? new Date(opts.now) : new Date();
  if (Number.isNaN(nowDate.getTime())) {
    throw new Error(`无效的 --now 参数: ${opts.now}`);
  }
  const nowMs = nowDate.getTime();

  if (opts.test) {
    const title = opts.testTitle;
    const body =
      '系统计划任务多通道提醒已就绪。\n\n' +
      '无需常开客户端，只要设备开机联网，到点或错过时间后登录 45 秒内即可自动补发提醒。';
    if (opts.dryRun) {
      console.log('[DRY-RUN] 将发送测试消息:', title);
      return;
    }
    const endpoint = getServerChanEndpoint(opts.config, opts.reminders);
    const wx = await sendServerChan(endpoint, title, body);
    await sendDesktopToast(title, '推送通道测试完成，请查收。');
    if (!wx.ok) {
      appendLog(opts.logFile, `TEST 推送失败: ${wx.error}`);
      console.error(`推送测试失败: ${wx.error}`);
      process.exitCode = 1;
      return;
    }
    appendLog(opts.logFile, 'TEST 推送成功');
    console.log('✅ 测试消息已发送，请查收！');
    return;
  }

  if (!opts.id && !opts.checkDue) {
    printUsage();
    return;
  }

  const reminders = loadJson(opts.reminders, []);
  if (!Array.isArray(reminders)) {
    throw new Error(`提醒文件格式错误（应为 JSON 数组）: ${opts.reminders}`);
  }
  const state = loadJson(opts.stateFile, { sent: {} });
  if (!state.sent || typeof state.sent !== 'object') state.sent = {};

  let targets = [];
  if (opts.id) {
    const found = reminders.find((r) => r.id === opts.id);
    if (!found) {
      console.log(`未找到指定提醒 ID: ${opts.id}`);
      if (!opts.dryRun) appendLog(opts.logFile, `SKIP 未找到 ID: ${opts.id}`);
      return;
    }
    const tMs = new Date(found.triggerAt).getTime();
    if (state.sent[found.id] && !opts.force) {
      console.log(`已发送过，跳过: ${found.id}`);
      return;
    }
    if (!opts.force && nowMs < tMs) {
      console.log(`未到触发时间，跳过: ${found.id}`);
      return;
    }
    targets = [found];
  } else if (opts.checkDue) {
    targets = reminders.filter((r) => {
      if (state.sent[r.id]) return false;
      const tMs = new Date(r.triggerAt).getTime();
      if (Number.isNaN(tMs)) return false;
      return nowMs >= tMs && nowMs <= tMs + catchupWindowMs;
    });
  }

  if (targets.length === 0) {
    console.log(`[${nowDate.toISOString()}] 当前无待发送提醒。`);
    return;
  }

  if (opts.dryRun) {
    console.log(`[DRY-RUN][${nowDate.toISOString()}] 将触发 ${targets.length} 条提醒（补发窗口 ${opts.catchupDays} 天）:`);
    for (const r of targets) {
      console.log(`  - ${r.id} (${r.triggerAt}) | ${r.title}`);
      state.sent[r.id] = { sentAt: nowDate.toISOString(), dryRun: true };
    }
    saveState(opts.stateFile, state);
    return;
  }

  const endpoint = getServerChanEndpoint(opts.config, opts.reminders);
  let hadFailure = false;

  for (const r of targets) {
    const body = formatReminderBody(r);
    const wx = await sendServerChan(endpoint, r.title, body);
    await sendDesktopToast(r.title, r.summary || r.body.slice(0, 80));
    if (wx.ok) {
      state.sent[r.id] = { sentAt: new Date().toISOString(), channel: 'serverChan' };
      saveState(opts.stateFile, state);
      appendLog(opts.logFile, `SENT ${r.id} | ${r.title}`);
      console.log(`已发送: ${r.id} | ${r.title}`);
    } else {
      hadFailure = true;
      appendLog(opts.logFile, `FAIL ${r.id} | ${wx.error}`);
      console.error(`发送失败: ${r.id} | ${wx.error}`);
    }
  }

  if (hadFailure) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  const opts = parseArgs(process.argv.slice(2));
  appendLog(opts.logFile, `ERROR ${err?.message || err}`);
  console.error('执行出错:', err?.message || err);
  process.exitCode = 1;
});
