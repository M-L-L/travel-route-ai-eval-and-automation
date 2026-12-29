import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseArgs(argv) {
  const opts = {
    reminders: path.join(__dirname, 'reminders.json'),
    out: null,
    calName: '多通道关键提醒',
    domain: 'triple-reminder.local',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--reminders' && argv[i + 1]) opts.reminders = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--cal-name' && argv[i + 1]) opts.calName = argv[++i];
    else if (a === '--domain' && argv[i + 1]) opts.domain = argv[++i];
  }
  if (!opts.out) {
    opts.out = path.join(path.dirname(opts.reminders), 'reminders.ics');
  }
  return opts;
}

function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

// 按 UTF-8 字节数 ≤ 75 折行，且不截断多字节中文字符
function foldLine(line) {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) {
    return line;
  }
  const chars = Array.from(line);
  const chunks = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of chars) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    const limit = chunks.length === 0 ? maxBytes : maxBytes - 1; // 续行含 1 字节前导空格
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.map((chunk, idx) => (idx === 0 ? chunk : ` ${chunk}`)).join('\r\n');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatUtcStamp(date) {
  return (
    date.getUTCFullYear() +
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) +
    'T' +
    pad2(date.getUTCHours()) +
    pad2(date.getUTCMinutes()) +
    pad2(date.getUTCSeconds()) +
    'Z'
  );
}

// 将带时区偏移的时间转为 Asia/Shanghai 本地墙钟格式 YYYYMMDDTHHMMSS
function formatShanghaiLocal(isoStr, addMinutes = 0) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`无效的 triggerAt: ${isoStr}`);
  }
  const shifted = new Date(d.getTime() + (8 * 60 + addMinutes) * 60 * 1000);
  return (
    shifted.getUTCFullYear() +
    pad2(shifted.getUTCMonth() + 1) +
    pad2(shifted.getUTCDate()) +
    'T' +
    pad2(shifted.getUTCHours()) +
    pad2(shifted.getUTCMinutes()) +
    pad2(shifted.getUTCSeconds())
  );
}

function buildIcs(reminders, { calName, domain }) {
  const dtStamp = formatUtcStamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//TripleReminder//${domain}//ZH-CN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  for (const r of reminders) {
    const startLocal = formatShanghaiLocal(r.triggerAt, 0);
    const endLocal = formatShanghaiLocal(r.triggerAt, Number(r.durationMinutes) || 30);
    const beforeMin = Number(r.alarmBeforeMinutes) || 30;
    const summaryText = r.title || r.summary;
    const descText = r.body;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${r.id}@${domain}`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART;TZID=Asia/Shanghai:${startLocal}`);
    lines.push(`DTEND;TZID=Asia/Shanghai:${endLocal}`);
    lines.push(`SUMMARY:${escapeIcsText(summaryText)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descText)}`);
    lines.push('STATUS:CONFIRMED');
    lines.push('SEQUENCE:0');
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(summaryText)}`);
    lines.push(`TRIGGER:-PT${beforeMin}M`);
    lines.push('END:VALARM');
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(summaryText)}`);
    lines.push('TRIGGER:PT0M');
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const reminders = JSON.parse(fs.readFileSync(opts.reminders, 'utf8'));
  if (!Array.isArray(reminders)) {
    throw new Error(`提醒文件格式错误（应为 JSON 数组）: ${opts.reminders}`);
  }
  const icsContent = buildIcs(reminders, opts);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, icsContent, { encoding: 'utf8' });
  console.log(`已生成离线日历文件: ${opts.out}`);
  console.log(`共写入事件数: ${reminders.length}，字节数: ${Buffer.byteLength(icsContent, 'utf8')}`);
}

main();
