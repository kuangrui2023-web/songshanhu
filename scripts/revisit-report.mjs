/**
 * 企业回访提醒工作流脚本
 *   1. 从 Supabase 读取「未来 N 天内待回访」的企业（默认 N=30，按 lease_review_on = 现址登记日 + 10 个月）
 *   2. 生成中文 PDF 清单
 *   3. 通过 QQ 邮箱 SMTP 发送到多个收件人（PDF 作为附件）
 *
 * 用法（项目根目录）：
 *   node --env-file=.env.local scripts/revisit-report.mjs                 # 生成并发送
 *   node --env-file=.env.local scripts/revisit-report.mjs --dry-run       # 只看名单，不发不发
 *   node --env-file=.env.local scripts/revisit-report.mjs --no-email      # 只生成 PDF
 * 可选项：
 *   --days 30        未来多少天内待回访（默认 30）
 *   --from / --to    直接指定回访日期范围（YYYY-MM-DD），会覆盖 --days
 *   --out <path>     PDF 输出路径（默认 reports/revisit-report-YYYY-MM-DD.pdf）
 *   --to a@x.com,b@y.com   临时指定收件人（默认读环境变量 REPORT_RECIPIENTS）
 *   --font <path>    中文字体文件路径（默认读 REPORT_FONT_PATH 或 .tmp/fonts/NotoSansCJKsc-Regular.otf）
 *   --no-email       只生成 PDF，不发邮件
 *   --dry-run        只打印筛选结果，不生成 PDF、不发邮件
 *
 * 环境变量：
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY（读取含电话/法人的企业表）
 *   SMTP_USER, SMTP_PASS（QQ 邮箱地址 + SMTP 授权码）, SMTP_HOST（默认 smtp.qq.com）, SMTP_PORT（默认 465）
 *   REPORT_RECIPIENTS（多个邮箱用逗号/分号分隔）, REPORT_FROM_NAME（可选）
 */
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import nodemailer from 'nodemailer';

const SB = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SR = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const args = process.argv.slice(2);
const argValue = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const has = (name) => args.includes(name);
if (!SB || !SR) {
  console.error('缺少 NEXT_PUBLIC_SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY（本地请用 node --env-file=.env.local 运行）');
  process.exit(1);
}

/* ---------------- 日期工具（按北京时间） ---------------- */
const iso = (d) => d.toISOString().slice(0, 10);
const beijingToday = () => { const d = new Date(); return iso(new Date(d.getTime() + 8 * 3600 * 1000)); };
const addDays = (dateStr, days) => iso(new Date(new Date(dateStr + 'T00:00:00Z').getTime() + days * 86400000));
const beijingNowText = () => {
  const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const get = (t) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
};

const today = beijingToday();
const days = Number(argValue('--days') || 30);
const fromDate = argValue('--from') || today;
const toDate = argValue('--to') || addDays(fromDate, days);
if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || fromDate > toDate) {
  console.error('日期范围不合法：--from / --to 需要 YYYY-MM-DD，且 from 不能晚于 to');
  process.exit(1);
}

/* ---------------- 读取企业 ---------------- */
async function loadCompanies() {
  const out = [];
  const pageSize = 1000;
  const select = 'id,name,park,building,floor,room,phone,legal_representative,industry,address_since,address_since_source,address_since_note,lease_review_on';
  for (let from = 0; ; from += pageSize) {
    const url = `${SB}/rest/v1/companies?select=${select}&and=(lease_review_on.gte.${fromDate},lease_review_on.lte.${toDate})&order=lease_review_on.asc,name.asc`;
    const res = await fetch(url, {
      headers: { apikey: SR, Authorization: `Bearer ${SR}`, Range: `${from}-${from + pageSize - 1}`, Prefer: 'count=exact' },
    });
    if (!res.ok) throw new Error(`读取企业数据失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

const phoneText = (value) => {
  if (!value) return '';
  const raw = String(value).trim();
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed.filter(Boolean).join(' / '); } catch { /* 普通字符串 */ }
  return raw;
};
const locationText = (row) => {
  const floor = row.floor == null ? '' : (/^\d+$/.test(String(row.floor).trim()) ? `${String(row.floor).trim()}F` : String(row.floor).trim());
  return [row.building, floor, row.room].filter(Boolean).join(' · ') || row.park || '—';
};

/* ---------------- 生成 PDF ---------------- */
function resolveFont() {
  const candidates = [
    argValue('--font'),
    process.env.REPORT_FONT_PATH,
    path.resolve(process.cwd(), '.tmp/fonts/NotoSansCJKsc-Regular.otf'),
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/simhei.ttf',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  ].filter(Boolean);
  for (const file of candidates) {
    if (fs.existsSync(file) && fs.statSync(file).size > 10000) return file;
  }
  throw new Error('找不到中文字体文件，请通过 --font 或 REPORT_FONT_PATH 指定（如 .tmp/fonts/NotoSansCJKsc-Regular.otf）');
}

async function buildPdf(rows, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fontPath = resolveFont();
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: '企业回访提醒清单', Author: '松山湖产业空间' } });
  doc.registerFont('cn', fontPath);
  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  const pageW = doc.page.width, pageH = doc.page.height;
  const marginX = 32, topY = 32, bottomReserve = 42;
  const usableW = pageW - marginX * 2;

  const cols = [
    { key: 'no', label: '序号', width: 26, align: 'center' },
    { key: 'name', label: '企业名称', width: 192 },
    { key: 'loc', label: '所在楼栋 / 位置', width: 140 },
    { key: 'since', label: '现址登记日期（来源）', width: 104 },
    { key: 'review', label: '回访提醒日', width: 76, align: 'center' },
    { key: 'contact', label: '电话 / 法人', width: 122 },
    { key: 'industry', label: '行业', width: usableW - (26 + 192 + 140 + 104 + 76 + 122) },
  ];

  const drawTitle = () => {
    doc.font('cn').fontSize(17).fillColor('#0B5C43').text('松山湖产业空间 · 企业回访提醒清单', marginX, topY, { width: usableW });
    doc.fontSize(9.5).fillColor('#45594F').text(`回访提醒日范围：${fromDate} 至 ${toDate}（共 ${rows.length} 家）`, marginX, topY + 26);
    doc.fillColor('#70857B').text(`生成时间：${beijingNowText()}（北京时间） · 回访日 = 现址登记日 + 10 个月`, marginX, topY + 40);
    return topY + 60;
  };

  const drawTableHead = (y) => {
    doc.rect(marginX, y, usableW, 22).fill('#E4F4EC');
    let x = marginX;
    doc.fillColor('#0B5C43').font('cn').fontSize(9.5);
    for (const col of cols) {
      doc.text(col.label, x + 4, y + 6, { width: col.width - 8, align: col.align || 'left', lineBreak: false });
      x += col.width;
    }
    doc.moveTo(marginX, y + 22).lineTo(marginX + usableW, y + 22).lineWidth(0.6).strokeColor('#B9D8C8').stroke();
    return y + 22;
  };

  let y = drawTitle();
  y = drawTableHead(y);

  if (!rows.length) {
    doc.font('cn').fontSize(11).fillColor('#70857B').text(`本期（${fromDate} 至 ${toDate}）没有需要回访的企业。`, marginX, y + 26, { width: usableW, align: 'center' });
  }

  rows.forEach((row, index) => {
    const cells = {
      no: String(index + 1),
      name: row.name || '',
      loc: locationText(row),
      since: row.address_since ? `${row.address_since}${row.address_since_source ? `（${row.address_since_source}）` : ''}` : '—',
      review: row.lease_review_on || '—',
      contact: [phoneText(row.phone), row.legal_representative].filter(Boolean).join(' / ') || '—',
      industry: row.industry || '—',
    };
    doc.font('cn').fontSize(9);
    let rowH = 20;
    for (const col of cols) {
      const h = doc.heightOfString(cells[col.key], { width: col.width - 8 }) + 10;
      if (h > rowH) rowH = h;
    }
    if (y + rowH > pageH - bottomReserve) {
      doc.addPage({ size: 'A4', layout: 'landscape', margin: 32 });
      y = drawTableHead(marginX);
    }
    if (index % 2 === 1) doc.rect(marginX, y, usableW, rowH).fill('#FAFCFA');
    let x = marginX;
    doc.font('cn').fontSize(9).fillColor('#12251C');
    for (const col of cols) {
      doc.text(cells[col.key], x + 4, y + 5, { width: col.width - 8, align: col.align || 'left' });
      x += col.width;
    }
    doc.moveTo(marginX, y + rowH).lineTo(marginX + usableW, y + rowH).lineWidth(0.4).strokeColor('#E1EAE3').stroke();
    y += rowH;
  });

  // 说明
  const noteY = Math.min(y + 14, pageH - bottomReserve - 26);
  doc.font('cn').fontSize(8).fillColor('#70857B').text('说明：现址登记日期来自快查工商变更记录（优先取变更后地址与现工商地址一致的最近一次「地址变更」）；无变更记录的按成立日期推测。工商登记日期不等于实际合同起租日，回访日期仅供招商跟进参考。', marginX, noteY, { width: usableW, lineGap: 2 });

  // 页脚
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('cn').fontSize(8).fillColor('#9AACA3').text(`松山湖产业空间 · 企业回访提醒清单 · 第 ${i - range.start + 1} / ${range.count} 页`, marginX, pageH - 24, { width: usableW, align: 'center', lineBreak: false });
  }
  doc.end();
  await new Promise((resolve, reject) => { stream.on('finish', resolve); stream.on('error', reject); });
  return { pages: range.count, fontPath };
}

/* ---------------- 发送邮件 ---------------- */
function parseRecipients() {
  const raw = argValue('--to') || process.env.REPORT_RECIPIENTS || '';
  return [...new Set(String(raw).split(/[,;，；\s]+/).map(s => s.trim()).filter(s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))];
}

async function sendEmail(rows, pdfPath) {
  const recipients = parseRecipients();
  if (!recipients.length) throw new Error('未配置收件人：请设置环境变量 REPORT_RECIPIENTS（多个邮箱用逗号分隔）或传 --to');
  const user = process.env.SMTP_USER || '';
  const pass = process.env.SMTP_PASS || '';
  if (!user || !pass) throw new Error('缺少发件邮箱配置：请设置 SMTP_USER（QQ 邮箱地址）和 SMTP_PASS（QQ 邮箱 SMTP 授权码）');
  const host = process.env.SMTP_HOST || 'smtp.qq.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
  const fromName = process.env.REPORT_FROM_NAME || '松山湖产业空间';
  const subject = `企业回访提醒清单（${fromDate} 至 ${toDate}，共 ${rows.length} 家）`;
  const htmlRows = rows.slice(0, 30).map((r, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(r.name || '')}</td><td>${escapeHtml(locationText(r))}</td><td>${r.address_since || '—'}${r.address_since_source ? `（${escapeHtml(r.address_since_source)}）` : ''}</td><td>${r.lease_review_on || '—'}</td><td>${escapeHtml([phoneText(r.phone), r.legal_representative].filter(Boolean).join(' / ') || '—')}</td></tr>`).join('');
  const html = `<p>您好：</p><p>附件是未来回访日期（${fromDate} 至 ${toDate}）内的企业清单，共 <b>${rows.length}</b> 家，请查收并安排招商跟进。</p>${rows.length ? `<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;font-size:12px"><thead><tr><th>序号</th><th>企业名称</th><th>位置</th><th>现址登记日期</th><th>回访提醒日</th><th>电话 / 法人</th></tr></thead><tbody>${htmlRows}</tbody></table>${rows.length > 30 ? `<p>（邮件正文仅显示前 30 家，完整清单见附件 PDF）</p>` : ''}` : '<p>本期没有待回访企业，无需跟进。</p>'}<p style="color:#70857B;font-size:12px">说明：回访日期按工商现址登记日期 + 10 个月推算，仅供参考，具体以实际合同为准。<br>松山湖产业空间</p>`;
  const info = await transporter.sendMail({
    from: `"${fromName}" <${user}>`,
    to: recipients.join(', '),
    subject,
    text: `企业回访提醒清单（${fromDate} 至 ${toDate}，共 ${rows.length} 家），完整清单见附件 PDF。`,
    html,
    attachments: [{ filename: path.basename(pdfPath), content: fs.readFileSync(pdfPath) }],
  });
  return { recipients, messageId: info.messageId };
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- 主流程 ---------------- */
const rows = await loadCompanies();
const outPath = argValue('--out') || path.resolve(process.cwd(), 'reports', `revisit-report-${today}.pdf`);
console.log(`回访日期范围：${fromDate} 至 ${toDate} · 待回访企业 ${rows.length} 家`);
for (const r of rows) console.log(`- ${r.lease_review_on} | ${r.name} | ${locationText(r)} | 现址登记 ${r.address_since || '—'}（${r.address_since_source || '—'}）`);

if (has('--dry-run')) {
  console.log('[dry-run] 未生成 PDF，未发送邮件。');
  process.exit(0);
}
const pdf = await buildPdf(rows, outPath);
console.log(`PDF 已生成：${outPath}（${pdf.pages} 页）`);
if (has('--no-email')) {
  console.log('[no-email] 按要求未发送邮件。');
  process.exit(0);
}
const sent = await sendEmail(rows, outPath);
console.log(`邮件已发送给 ${sent.recipients.length} 个收件人：${sent.recipients.join(', ')}`);
