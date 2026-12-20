#!/usr/bin/env node
/**
 * 企业回访数据补抓小工具（本机可视化版）
 *
 * 用法：双击项目根目录的「回访数据补抓工具.bat」，会自动打开浏览器操作界面。
 * 原理：本机开一个只监听 127.0.0.1 的小服务，界面点「开始」后调用
 *       scripts/fill-address-since.mjs（快查查询 → 写回 companies 表）。
 *
 * 命令行参数（一般用不到）：
 *   --port 4318    指定端口（默认从 4318 开始自动找空闲端口）
 *   --no-open      不自动打开浏览器（测试用）
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = path.join(ROOT, ".env.local");
const FILL_SCRIPT = path.join(ROOT, "scripts", "fill-address-since.mjs");

const argv = process.argv.slice(2);
const argValue = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const NO_OPEN = argv.includes("--no-open");
const PREFERRED_PORT = Number(argValue("--port") || 4318) || 4318;

/* ---------------- 读取 .env.local ---------------- */
function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const fileEnv = readEnvFile(ENV_PATH);
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL || fileEnv.NEXT_PUBLIC_SUPABASE_URL;
const SR = process.env.SUPABASE_SERVICE_ROLE_KEY || fileEnv.SUPABASE_SERVICE_ROLE_KEY;
const KC = process.env.KUAICHA_MCP_KEY || fileEnv.KUAICHA_MCP_KEY;
if (!SB || !SR || !KC) {
  console.error("缺少配置：请确认项目根目录的 .env.local 里有 NEXT_PUBLIC_SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY、KUAICHA_MCP_KEY。");
  process.exit(1);
}

/* ---------------- 读取楼栋与企业统计 ---------------- */
const sbHeaders = { apikey: SR, Authorization: `Bearer ${SR}` };
async function sbGetAll(pathQuery) {
  const out = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const res = await fetch(`${SB}/rest/v1/${pathQuery}`, { headers: { ...sbHeaders, Range: `${from}-${from + pageSize - 1}` } });
    if (!res.ok) throw new Error(`读取数据库失败 HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}
let optionsCache = null;
async function loadOptions(force = false) {
  if (optionsCache && !force) return optionsCache;
  const [buildings, companies] = await Promise.all([
    sbGetAll("buildings?select=name,region&order=name.asc"),
    sbGetAll("companies?select=building,address_since"),
  ]);
  const map = new Map();
  for (const b of buildings) map.set(String(b.name || "").trim(), { name: String(b.name || "").trim(), region: b.region || "", total: 0, done: 0 });
  let unassigned = 0;
  for (const c of companies) {
    const key = String(c.building || "").trim();
    if (!key) { unassigned++; continue; }
    if (!map.has(key)) map.set(key, { name: key, region: "", total: 0, done: 0 });
    const item = map.get(key);
    item.total++;
    if (c.address_since) item.done++;
  }
  const groups = [...map.values()]
    .filter(g => g.total > 0)
    .map(g => ({ name: g.name, region: g.region, total: g.total, done: g.done, pending: g.total - g.done }))
    .sort((a, b) => b.pending - a.pending || b.total - a.total || a.name.localeCompare(b.name, "zh"));
  optionsCache = { groups, unassigned, totalCompanies: companies.length, refreshedAt: new Date().toISOString() };
  return optionsCache;
}

/* ---------------- 任务管理 ---------------- */
let job = null;
let jobSeq = 0;
function pushLine(text, isErr = false) {
  if (!job) return;
  const line = String(text).replace(/\r$/, "");
  if (!line) return;
  job.lines.push({ n: job.lines.length, text: line, err: isErr });
  if (job.lines.length > 20000) job.lines.splice(0, job.lines.length - 20000);
  const m = line.match(/^\[(\d+)\/(\d+)\]/);
  if (m) {
    job.progress.done = Number(m[1]);
    job.progress.total = Number(m[2]);
  } else if (job.progress.total === 0) {
    const r = line.match(/待处理\s*(\d+)\s*家/);
    if (r) {
      const pending = Number(r[1]);
      job.progress.total = Number.isFinite(job.opts.limit) && job.opts.limit > 0 ? Math.min(pending, job.opts.limit) : pending;
      if (job.opts.dryRun) job.progress.done = job.progress.total;
    }
  }
}
function attachStream(stream, isErr) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop() || "";
    for (const line of parts) pushLine(line, isErr);
  });
  stream.on("end", () => { if (buf) pushLine(buf, isErr); buf = ""; });
}
function startJob(opts) {
  jobSeq++;
  const args = [`--env-file=${ENV_PATH}`, FILL_SCRIPT, "--building", opts.building, "--delay", String(opts.delay)];
  if (Number.isFinite(opts.limit) && opts.limit > 0) args.push("--limit", String(opts.limit));
  if (opts.dryRun) args.push("--dry-run");
  if (opts.force) args.push("--force");
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env }, windowsHide: true });
  job = {
    id: jobSeq, status: "running", building: opts.building, opts,
    lines: [], progress: { done: 0, total: 0 },
    startedAt: Date.now(), endedAt: null, exitCode: null, stopped: false, child,
  };
  attachStream(child.stdout, false);
  attachStream(child.stderr, true);
  child.on("error", (err) => {
    pushLine(`启动失败：${err.message}`, true);
    if (job) { job.status = "error"; job.endedAt = Date.now(); }
  });
  child.on("close", (code) => {
    if (!job) return;
    job.exitCode = code;
    if (job.status === "running") job.status = job.stopped ? "stopped" : code === 0 ? "done" : "error";
    job.endedAt = Date.now();
  });
  return job;
}
function stopJob() {
  if (!job || job.status !== "running") return false;
  job.stopped = true;
  try { job.child.kill(); } catch { /* ignore */ }
  // 兜底：Windows 下稍后强制结束
  setTimeout(() => { try { if (job && job.status === "running") job.child.kill("SIGKILL"); } catch { /* ignore */ } }, 1500);
  return true;
}
function jobSnapshot(since = 0) {
  if (!job) return { job: null };
  const lines = job.lines.filter(l => l.n >= since);
  return {
    job: {
      id: job.id, status: job.status, building: job.building, opts: job.opts,
      progress: job.progress, startedAt: job.startedAt, endedAt: job.endedAt, exitCode: job.exitCode,
      lines, nextSince: job.lines.length,
    },
  };
}

/* ---------------- HTTP 服务 ---------------- */
function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 100000) req.destroy(); });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(PAGE_HTML);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/options") {
      const data = await loadOptions(url.searchParams.get("refresh") === "1");
      json(res, 200, data);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const since = Math.max(0, Number(url.searchParams.get("since") || 0) || 0);
      json(res, 200, jobSnapshot(since));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/run") {
      if (job && job.status === "running") { json(res, 409, { error: "上一批还在运行，请等它结束或先点「停止」。" }); return; }
      const body = await readBody(req);
      const optsData = await loadOptions();
      const building = String(body.building || "").trim();
      if (!optsData.groups.some(g => g.name === building)) { json(res, 400, { error: "请选择一个有效的楼栋。" }); return; }
      const limit = body.limit === "" || body.limit === null || body.limit === undefined ? 0 : Number(body.limit);
      if (!Number.isInteger(limit) || limit < 0 || limit > 5000) { json(res, 400, { error: "「最多查询」请填 0～5000 的整数（留空表示全部）。" }); return; }
      const delay = body.delay === "" || body.delay === null || body.delay === undefined ? 300 : Number(body.delay);
      if (!Number.isFinite(delay) || delay < 0 || delay > 10000) { json(res, 400, { error: "查询间隔请填 0～10000 毫秒。" }); return; }
      const started = startJob({ building, limit, delay: Math.round(delay), dryRun: !!body.dryRun, force: !!body.force });
      json(res, 200, { ok: true, id: started.id });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/stop") {
      json(res, 200, { ok: stopJob() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/quit") {
      json(res, 200, { ok: true });
      setTimeout(() => { stopJob(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1200); }, 150);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  } catch (error) {
    json(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

/* ---------------- 页面 ---------------- */
const PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>企业回访数据补抓工具 · 松山湖产业招商</title>
<style>
:root{--green:#0B5C43;--green2:#0E7A58;--mint:#E8F4EF;--ink:#14231D;--muted:#5E7168;--line:#DCE8E2;--bg:#F3F7F5;--danger:#B42318;--warn:#8A5A00;--amber:#FFF6E5}
*{box-sizing:border-box}
body{margin:0;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif;background:linear-gradient(160deg,#EAF4EF 0%,#F7FAF8 42%,#FFFFFF 100%);color:var(--ink);min-height:100vh}
.wrap{max-width:1120px;margin:0 auto;padding:28px 20px 48px}
header{display:flex;align-items:center;gap:14px;margin-bottom:8px}
.logo{width:44px;height:44px;border-radius:13px;background:var(--green);color:#fff;display:grid;place-items:center;font-weight:700;font-size:20px;box-shadow:0 8px 18px rgba(11,92,67,.22)}
h1{font-size:23px;margin:0;letter-spacing:.5px}
.sub{color:var(--muted);font-size:13.5px;margin-top:4px}
.banner{margin:18px 0;background:var(--amber);border:1px solid #F0D9A8;color:var(--warn);border-radius:12px;padding:11px 15px;font-size:13.5px;line-height:1.65}
.grid{display:grid;grid-template-columns:minmax(320px,420px) 1fr;gap:18px;align-items:start}
@media(max-width:860px){.grid{grid-template-columns:1fr}}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:20px;box-shadow:0 8px 26px rgba(20,50,40,.06)}
.card h2{font-size:16px;margin:0 0 14px;display:flex;align-items:center;gap:8px}
.step{width:24px;height:24px;border-radius:50%;background:var(--mint);color:var(--green);display:grid;place-items:center;font-size:13px;font-weight:700}
label.field{display:block;font-size:13px;color:var(--muted);margin:14px 0 6px;font-weight:600}
select,input[type=number]{width:100%;height:42px;border:1px solid #C9DAD2;border-radius:10px;padding:0 12px;font-size:14.5px;background:#fff;color:var(--ink);outline:none}
select:focus,input:focus{border-color:var(--green);box-shadow:0 0 0 3px rgba(14,122,88,.12)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.check{display:flex;gap:9px;align-items:flex-start;margin-top:13px;font-size:13.5px;color:#34473F;line-height:1.5;cursor:pointer}
.check input{margin-top:2px;width:16px;height:16px;accent-color:var(--green)}
.estimate{margin-top:16px;background:var(--mint);border-radius:12px;padding:12px 14px;font-size:13.5px;line-height:1.7;color:#174C3B}
.estimate b{color:var(--green);font-size:15px}
.actions{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap}
button{height:42px;border-radius:10px;border:1px solid transparent;padding:0 18px;font-size:14.5px;font-weight:600;cursor:pointer;font-family:inherit;transition:.15s}
.btn-primary{background:var(--green);color:#fff;flex:1;min-width:140px;box-shadow:0 6px 14px rgba(11,92,67,.2)}
.btn-primary:hover:not(:disabled){background:var(--green2)}
.btn-danger{background:#fff;color:var(--danger);border-color:#F1C4BF}
.btn-danger:hover:not(:disabled){background:#FEF3F2}
.btn-ghost{background:#fff;color:var(--muted);border-color:var(--line)}
button:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}
.hint{font-size:12.5px;color:var(--muted);margin-top:12px;line-height:1.7}
.statusbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.pill{display:inline-flex;align-items:center;gap:7px;border-radius:999px;padding:5px 12px;font-size:13px;font-weight:700;background:#EEF2F0;color:var(--muted)}
.pill::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.pill.running{background:#E6F4EE;color:var(--green)}
.pill.running::before{animation:pulse 1s infinite}
.pill.done{background:#E6F4EE;color:var(--green)}
.pill.error{background:#FEF3F2;color:var(--danger)}
.pill.stopped{background:var(--amber);color:var(--warn)}
@keyframes pulse{50%{opacity:.25}}
.meta{font-size:13px;color:var(--muted)}
.progress{height:10px;background:#EAF1EE;border-radius:999px;overflow:hidden;margin:4px 0 8px}
.bar{height:100%;width:0;background:linear-gradient(90deg,#0B5C43,#28A57B);border-radius:999px;transition:width .25s}
.progress-text{font-size:13px;color:var(--muted);display:flex;justify-content:space-between;margin-bottom:12px}
.log{background:#10241D;color:#D7E8E0;border-radius:12px;padding:12px 14px;height:420px;overflow:auto;font-family:Consolas,"Cascadia Mono","Microsoft YaHei",monospace;font-size:12.8px;line-height:1.75;white-space:pre-wrap;word-break:break-all}
.log .empty{color:#6F8B80}
.log .err{color:#FF9B91}
.log .ok{color:#7EE2B8}
.log .info{color:#A9C7BB}
.summary{display:none;margin-top:14px;border-radius:12px;padding:13px 15px;font-size:13.5px;line-height:1.75;background:#F0F8F5;border:1px solid #CDE6DB;color:#174C3B}
.summary.show{display:block}
.summary.err{background:#FEF3F2;border-color:#F5CBC6;color:var(--danger)}
.overlay{display:none;position:fixed;inset:0;background:rgba(15,35,28,.55);place-items:center;z-index:20}
.overlay.show{display:grid}
.overlay .box{background:#fff;border-radius:16px;padding:28px 32px;text-align:center;max-width:360px;box-shadow:0 20px 60px rgba(0,0,0,.25)}
.overlay h3{margin:0 0 8px;font-size:17px}
.overlay p{margin:0;color:var(--muted);font-size:13.5px;line-height:1.7}
footer{margin-top:22px;text-align:center;font-size:12.5px;color:#81958C}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="logo">回</div>
    <div>
      <h1>企业回访数据补抓工具</h1>
      <div class="sub">松山湖产业招商 · 本机运行 · 选择楼栋后自动查询快查并写回数据库</div>
    </div>
  </header>
  <div class="banner">⚠️ 每查询一家企业约 <b>0.05 元</b>（快查按次计费），已有登记日期的企业默认跳过、不会重复扣费。运行期间请保持电脑唤醒，不要关闭启动时弹出的黑色窗口。</div>
  <div class="grid">
    <section class="card">
      <h2><span class="step">1</span>选择要补的楼栋</h2>
      <label class="field" for="building">楼栋</label>
      <select id="building"></select>
      <div class="row">
        <div>
          <label class="field" for="limit">本次最多查询（家）</label>
          <input id="limit" type="number" min="0" max="5000" step="1" placeholder="留空 = 整个楼栋">
        </div>
        <div>
          <label class="field" for="delay">每家间隔（毫秒）</label>
          <input id="delay" type="number" min="0" max="10000" step="100" value="300">
        </div>
      </div>
      <label class="check"><input id="dryRun" type="checkbox"><span><b>只演练，不花钱</b>：只统计待补多少家，不查询快查、不写数据库</span></label>
      <label class="check"><input id="force" type="checkbox"><span>重新查询已填过的企业并覆盖（会产生额外费用，一般不用勾）</span></label>
      <div class="estimate" id="estimate">正在读取楼栋数据…</div>
      <div class="actions">
        <button class="btn-primary" id="startBtn" disabled>开始查询</button>
        <button class="btn-danger" id="stopBtn" disabled>停止</button>
        <button class="btn-ghost" id="quitBtn">退出工具</button>
      </div>
      <div class="hint">补好的日期会直接写回数据库，后台企业页马上就能看到；每月 1 日的回访报告也会自动包含这些企业。</div>
    </section>
    <section class="card">
      <h2><span class="step">2</span>运行进度</h2>
      <div class="statusbar">
        <span class="pill" id="pill">未开始</span>
        <span class="meta" id="meta"></span>
      </div>
      <div class="progress"><div class="bar" id="bar"></div></div>
      <div class="progress-text"><span id="progressText">等待开始</span><span id="elapsed"></span></div>
      <div class="log" id="log"><div class="empty">点击左侧「开始查询」后，这里会逐条显示每家企业的查询结果。</div></div>
      <div class="summary" id="summary"></div>
    </section>
  </div>
  <footer>工具只在本机运行（127.0.0.1），密钥不会发送到浏览器；关闭此页面不会停止任务，请先点「退出工具」或关闭黑色窗口。</footer>
</div>
<div class="overlay" id="overlay"><div class="box"><h3>工具已退出</h3><p>黑色窗口已关闭，现在可以直接关闭这个浏览器标签页。</p></div></div>
<script>
(function(){
  var $ = function(id){ return document.getElementById(id); };
  var options = null;
  var lastJobId = 0, since = 0, pollTimer = null, elapsedTimer = null, running = false;

  function fmtMoney(n){ return '¥' + (Math.round(n * 100) / 100).toFixed(2); }
  function fmtDuration(ms){
    var s = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(s / 60); s = s % 60;
    return (m ? m + ' 分 ' : '') + s + ' 秒';
  }
  function currentGroup(){
    if(!options) return null;
    var name = options.groups.find(function(g){ return g.name === $('building').value; });
    return name || null;
  }
  function updateEstimate(){
    if(!options){ $('estimate').textContent = '正在读取楼栋数据…'; return; }
    var g = currentGroup();
    if(!g){ $('estimate').textContent = '请选择楼栋'; return; }
    var force = $('force').checked;
    var avail = force ? g.total : g.pending;
    var lim = Number($('limit').value || 0);
    var count = lim > 0 ? Math.min(avail, lim) : avail;
    var dry = $('dryRun').checked;
    var html = '当前楼栋共 <b>' + g.total + '</b> 家，已有登记日期 <b>' + g.done + '</b> 家，待补 <b>' + g.pending + '</b> 家。<br>';
    if(dry){
      html += '演练模式：预计将检查 <b>' + count + '</b> 家，<b>不花钱</b>、不写数据库。';
    } else if(force){
      html += '本次将重新查询 <b>' + count + '</b> 家，预计约 <b>' + fmtMoney(count * 0.05) + '</b>' + (lim > 0 && lim < avail ? '（已按上限截取）' : '') + '。';
    } else if(avail === 0){
      html += '这个楼栋已经全部填好了，无需再补。';
    } else {
      html += '本次将查询 <b>' + count + '</b> 家，预计约 <b>' + fmtMoney(count * 0.05) + '</b>' + (lim > 0 && lim < avail ? '（已按上限截取）' : '') + '。';
    }
    $('estimate').innerHTML = html;
  }
  function fillBuildings(){
    var sel = $('building');
    sel.innerHTML = '';
    options.groups.forEach(function(g){
      var opt = document.createElement('option');
      opt.value = g.name;
      var label = g.name + '（待补 ' + g.pending + ' / 共 ' + g.total + ' 家）';
      opt.textContent = label;
      sel.appendChild(opt);
    });
    updateEstimate();
  }
  function loadOptions(){
    $('startBtn').disabled = true;
    fetch('/api/options').then(function(r){ return r.json(); }).then(function(data){
      if(data.error) throw new Error(data.error);
      options = data;
      fillBuildings();
      if(data.unassigned > 0){
        var hint = document.querySelector('.hint');
        hint.innerHTML += '<br>注：另有 ' + data.unassigned + ' 家企业未填写楼栋名称，不在此列表中，需要先在后台企业页归到具体楼栋。';
      }
      $('startBtn').disabled = false;
      restoreStatus();
    }).catch(function(err){
      $('estimate').textContent = '读取楼栋数据失败：' + err.message;
    });
  }
  function setStatus(status){
    var pill = $('pill');
    pill.className = 'pill ' + (status || '');
    var map = { '': '未开始', running: '正在查询', done: '已完成', error: '出错了', stopped: '已停止' };
    pill.textContent = map[status || ''] || status;
  }
  function clearLog(){
    $('log').innerHTML = '';
    $('summary').className = 'summary';
    $('summary').textContent = '';
    $('bar').style.width = '0%';
    $('progressText').textContent = '等待开始';
    $('elapsed').textContent = '';
  }
  function appendLine(line){
    var log = $('log');
    var empty = log.querySelector('.empty');
    if(empty) empty.remove();
    var div = document.createElement('div');
    div.textContent = line.text;
    if(line.err || line.text.indexOf('失败') >= 0) div.className = 'err';
    else if(/^完成：|^范围：|^\\[dry-run\\]|^约消耗/.test(line.text)) div.className = 'info';
    else if(/^\\[\\d+\\/\\d+\\]/.test(line.text)) div.className = 'ok';
    log.appendChild(div);
    var nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if(nearBottom) log.scrollTop = log.scrollHeight;
  }
  function updateElapsed(startedAt, endedAt){
    if(!startedAt) { $('elapsed').textContent = ''; return; }
    var ms = (endedAt || Date.now()) - startedAt;
    $('elapsed').textContent = (endedAt ? '用时 ' : '已用时 ') + fmtDuration(ms);
  }
  function startElapsedTimer(startedAt){
    if(elapsedTimer) clearInterval(elapsedTimer);
    updateElapsed(startedAt, null);
    elapsedTimer = setInterval(function(){ updateElapsed(startedAt, null); }, 1000);
  }
  function stopElapsedTimer(){ if(elapsedTimer){ clearInterval(elapsedTimer); elapsedTimer = null; } }

  function applyStatus(data){
    var j = data.job;
    if(!j) return;
    if(j.id !== lastJobId){
      lastJobId = j.id; since = 0;
      clearLog();
    }
    (j.lines || []).forEach(appendLine);
    if(typeof j.nextSince === 'number') since = j.nextSince;
    running = j.status === 'running';
    setStatus(j.status);
    $('startBtn').disabled = running;
    $('stopBtn').disabled = !running;
    $('pill').className = 'pill ' + j.status;
    var p = j.progress || { done: 0, total: 0 };
    var pct = p.total > 0 ? Math.min(100, Math.round(p.done / p.total * 100)) : (j.status === 'done' ? 100 : 0);
    $('bar').style.width = pct + '%';
    var mode = j.opts.dryRun ? '演练 · ' : '';
    $('progressText').textContent = (p.total > 0 ? mode + p.done + ' / ' + p.total + ' 家（' + pct + '%）' : mode + '准备中…');
    $('meta').textContent = '楼栋：' + j.building + (j.opts.limit ? ' · 上限 ' + j.opts.limit + ' 家' : '');
    if(running){
      startElapsedTimer(j.startedAt);
    } else {
      stopElapsedTimer();
      updateElapsed(j.startedAt, j.endedAt);
      var sum = $('summary');
      if(j.status === 'done'){
        sum.className = 'summary show';
        sum.textContent = p.total > 0 ? '本批处理完成：' + p.done + ' 家，用时 ' + fmtDuration((j.endedAt || Date.now()) - j.startedAt) + '。请查看上方日志最后的汇总。' : '运行完成，请查看上方日志。';
      } else if(j.status === 'stopped'){
        sum.className = 'summary show';
        sum.textContent = '已手动停止。已查到的企业已保存；重新点「开始查询」会从还没填的开始，不会重复花钱。';
      } else if(j.status === 'error'){
        sum.className = 'summary show err';
        sum.textContent = '运行出错（退出码 ' + j.exitCode + '）。请把右侧日志最后的红色文字发给协助排查。';
      }
    }
  }
  function poll(){
    if(pollTimer) clearTimeout(pollTimer);
    fetch('/api/status?since=' + since).then(function(r){ return r.json(); }).then(function(data){
      if(data.job) applyStatus(data);
      if(data.job && data.job.status === 'running') pollTimer = setTimeout(poll, 450);
    }).catch(function(){ pollTimer = setTimeout(poll, 1500); });
  }
  function restoreStatus(){
    fetch('/api/status?since=0').then(function(r){ return r.json(); }).then(function(data){
      if(!data.job) return;
      lastJobId = 0; since = 0;
      applyStatus(data);
      if(data.job.status === 'running') { running = true; $('startBtn').disabled = true; $('stopBtn').disabled = false; poll(); }
    });
  }

  $('building').addEventListener('change', updateEstimate);
  $('limit').addEventListener('input', updateEstimate);
  $('dryRun').addEventListener('change', updateEstimate);
  $('force').addEventListener('change', updateEstimate);

  $('startBtn').addEventListener('click', function(){
    var g = currentGroup();
    if(!g){ return; }
    var dry = $('dryRun').checked, force = $('force').checked;
    var lim = Number($('limit').value || 0);
    var avail = force ? g.total : g.pending;
    var count = lim > 0 ? Math.min(avail, lim) : avail;
    if(!dry && count > 0){
      var fine = lim > 0 && lim < avail;
      var msg = '即将查询「' + g.name + '」的 ' + count + ' 家企业，预计花费约 ' + fmtMoney(count * 0.05) + ' 元。\\n\\n确定开始吗？';
      if(!confirm(msg)) return;
    }
    if(!dry && count === 0 && !force){
      alert('这个楼栋已经全部填好了，无需再补。');
      return;
    }
    $('startBtn').disabled = true;
    fetch('/api/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ building: g.name, limit: lim, delay: Number($('delay').value || 300), dryRun: dry, force: force })
    }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, data: d }; }); }).then(function(res){
      if(!res.ok || res.data.error){
        alert(res.data.error || '启动失败');
        $('startBtn').disabled = false;
        return;
      }
      lastJobId = res.data.id; since = 0;
      clearLog();
      $('stopBtn').disabled = false;
      setStatus('running');
      poll();
    }).catch(function(err){
      alert('启动失败：' + err.message);
      $('startBtn').disabled = false;
    });
  });

  $('stopBtn').addEventListener('click', function(){
    if(!confirm('确定要停止本次查询吗？已经查到的企业会保留。')) return;
    $('stopBtn').disabled = true;
    fetch('/api/stop', { method: 'POST' });
  });

  $('quitBtn').addEventListener('click', function(){
    if(running && !confirm('任务还在运行，退出会停止查询。确定退出吗？')) return;
    fetch('/api/quit', { method: 'POST' }).then(function(){
      $('overlay').classList.add('show');
    });
  });

  loadOptions();
})();
</script>
</body>
</html>`;

/* ---------------- 启动 ---------------- */
let port = PREFERRED_PORT;
let tries = 0;
function onListening() {
  const url = `http://127.0.0.1:${port}/`;
  console.log("================================================");
  console.log(" 企业回访数据补抓工具已启动");
  console.log(" 浏览器地址：" + url);
  console.log(" 使用期间请不要关闭这个黑色窗口；");
  console.log(" 用完后在网页里点「退出工具」，或直接关闭本窗口。");
  console.log("================================================");
  if (!NO_OPEN) {
    try { spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
  }
}
server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE" && tries < 20) {
    tries++;
    port++;
    server.listen(port, "127.0.0.1", onListening);
  } else {
    console.error("启动失败：" + (err && err.message ? err.message : err));
    process.exit(1);
  }
});
server.listen(port, "127.0.0.1", onListening);
