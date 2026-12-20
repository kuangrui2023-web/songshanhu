#!/usr/bin/env node
/**
 * 企业回访补抓小助手（本机后台任务执行器）
 *
 * 双击「回访数据补抓工具.bat」启动：每 1.5 秒查看 Supabase 的 revisit_jobs 表，
 * 有后台网页创建的补抓任务就调用 scripts/fill-address-since.mjs 执行，
 * 并把进度和日志实时写回数据库，供后台「回访补抓」页面展示。
 *
 * 快查限制服务器 IP（云端直连会报「IP非法」），所以查询必须在这台本机执行。
 * 参数：--no-open  不自动打开后台页面（测试用）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = path.join(ROOT, ".env.local");
const FILL_SCRIPT = path.join(ROOT, "scripts", "fill-address-since.mjs");
const ADMIN_URL = "https://www.dgpark.cn/admin/";
const NO_OPEN = process.argv.includes("--no-open");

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
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SR = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SB || !SR) {
  console.error("缺少配置：请确认项目根目录的 .env.local 里有 NEXT_PUBLIC_SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY。");
  process.exit(1);
}
if (!process.env.KUAICHA_MCP_KEY) {
  console.error("缺少配置：.env.local 里没有 KUAICHA_MCP_KEY（快查密钥）。");
  process.exit(1);
}
if (!fs.existsSync(FILL_SCRIPT)) {
  console.error("缺少脚本：scripts/fill-address-since.mjs");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rest(pathQuery, { method = "GET", body, prefer = "return=minimal", timeout = 15000 } = {}) {
  const res = await fetch(`${SB}/rest/v1/${pathQuery}`, {
    method,
    headers: {
      apikey: SR,
      Authorization: `Bearer ${SR}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    error.status = res.status;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

let adminOpened = false;
let connected = false;
async function heartbeat() {
  try {
    await rest("revisit_worker?on_conflict=id", {
      method: "POST",
      body: { id: "local", last_seen: new Date().toISOString(), host: os.hostname(), version: "1.0.0" },
      prefer: "resolution=merge-duplicates,return=minimal",
    });
    if (!connected) {
      connected = true;
      console.log("✓ 已连接云端，等待后台任务…");
      if (!adminOpened && !NO_OPEN) {
        adminOpened = true;
        try { spawn("cmd", ["/c", "start", "", ADMIN_URL], { stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/42P01|PGRST205/.test(message)) {
      console.error("数据库还没有创建回访任务表，请先在 Supabase 执行 supabase/revisit_jobs.sql 后再启动。");
      process.exit(1);
    }
    if (connected) console.error("云端心跳失败，稍后重试：" + message.slice(0, 160));
    connected = false;
  }
}

async function claimJob() {
  const rows = await rest("revisit_jobs?status=eq.queued&order=created_at.asc&limit=1&select=*");
  if (!Array.isArray(rows) || !rows.length) return null;
  const candidate = rows[0];
  const claimed = await rest(`revisit_jobs?id=eq.${candidate.id}&status=eq.queued`, {
    method: "PATCH",
    body: {
      status: "running",
      started_at: new Date().toISOString(),
      progress_done: 0,
      progress_total: 0,
      logs: [],
      stop_requested: false,
    },
    prefer: "return=representation",
  });
  return Array.isArray(claimed) && claimed.length ? claimed[0] : null;
}

let activeChild = null;
let activeJobId = null;
let shuttingDown = false;

async function runJob(job) {
  activeJobId = job.id;
  console.log(`\n[任务 ${job.id.slice(0, 8)}] 楼栋「${job.building}」` +
    `${job.limit_count > 0 ? ` · 最多 ${job.limit_count} 家` : ""}` +
    `${job.dry_run ? " · 演练模式" : ""}${job.force ? " · 覆盖已填" : ""}`);
  const args = [FILL_SCRIPT, "--building", job.building, "--delay", String(job.delay_ms ?? 300)];
  if (job.limit_count > 0) args.push("--limit", String(job.limit_count));
  if (job.dry_run) args.push("--dry-run");
  if (job.force) args.push("--force");
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env }, windowsHide: true });
  activeChild = child;

  const logs = [];
  let done = 0;
  let total = 0;
  let stopped = false;
  let dirty = false;
  let flushing = false;
  let spawnError = "";

  async function flush() {
    if (flushing || !dirty) return;
    flushing = true;
    dirty = false;
    try {
      await rest(`revisit_jobs?id=eq.${job.id}`, {
        method: "PATCH",
        body: { progress_done: done, progress_total: total, logs: logs.slice() },
      });
    } catch (error) {
      console.error("进度写回失败，稍后重试：" + (error instanceof Error ? error.message.slice(0, 120) : error));
      dirty = true;
    } finally {
      flushing = false;
    }
  }
  function pushLine(text, isErr = false) {
    const line = String(text).replace(/\r$/, "");
    if (!line) return;
    logs.push(line);
    if (logs.length > 5000) logs.splice(0, logs.length - 5000);
    if (isErr) console.error(line); else console.log(line);
    const m = line.match(/^\[(\d+)\/(\d+)\]/);
    if (m) {
      done = Number(m[1]);
      total = Number(m[2]);
    } else if (total === 0) {
      const r = line.match(/待处理\s*(\d+)\s*家/);
      if (r) {
        const pending = Number(r[1]);
        total = job.limit_count > 0 ? Math.min(pending, job.limit_count) : pending;
        if (job.dry_run) done = total;
      }
    }
    dirty = true;
  }
  function attach(stream, isErr) {
    let buf = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buf += chunk;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() || "";
      for (const line of parts) pushLine(line, isErr);
    });
    stream.on("end", () => { if (buf) { pushLine(buf, isErr); buf = ""; } });
  }
  attach(child.stdout, false);
  attach(child.stderr, true);
  child.on("error", (error) => {
    spawnError = error.message;
    pushLine(`启动失败：${error.message}`, true);
  });

  const flushTimer = setInterval(() => { void flush(); }, 900);
  let stopBusy = false;
  const stopTimer = setInterval(async () => {
    if (stopBusy || stopped) return;
    stopBusy = true;
    try {
      const rows = await rest(`revisit_jobs?id=eq.${job.id}&select=stop_requested,status`);
      if (rows?.[0]?.stop_requested || rows?.[0]?.status === "stopped") {
        stopped = true;
        console.log("收到后台停止指令，正在结束查询…");
        try { child.kill(); } catch { /* ignore */ }
        setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 1500);
      }
    } catch { /* 忽略单次查询失败 */ } finally { stopBusy = false; }
  }, 1500);

  const exitCode = await new Promise((resolve) => {
    let finished = false;
    const finish = (code) => { if (finished) return; finished = true; resolve(code); };
    child.on("close", (code) => finish(code));
    setTimeout(() => { if (!finished && spawnError) finish(-1); }, 2000);
  });
  clearInterval(flushTimer);
  clearInterval(stopTimer);
  activeChild = null;

  // 等极短时间让 stdio 尾部数据落进来
  await sleep(120);
  const status = stopped ? "stopped" : exitCode === 0 ? "done" : "error";
  // 强制最终写回（不受 dirty 限制）
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await rest(`revisit_jobs?id=eq.${job.id}`, {
        method: "PATCH",
        body: {
          status,
          progress_done: done,
          progress_total: total,
          logs: logs.slice(),
          ended_at: new Date().toISOString(),
          exit_code: typeof exitCode === "number" ? exitCode : null,
        },
      });
      break;
    } catch (error) {
      if (attempt === 2) console.error("任务结果写回失败：" + (error instanceof Error ? error.message : error));
      await sleep(800);
    }
  }
  console.log(`[任务 ${job.id.slice(0, 8)}] 已结束：${status === "done" ? "完成" : status === "stopped" ? "已停止" : "出错"}`);
  if (activeJobId === job.id) activeJobId = null;
}

function markActiveJobStopped() {
  if (!activeJobId) return;
  const id = activeJobId;
  activeJobId = null;
  void rest(`revisit_jobs?id=eq.${id}`, {
    method: "PATCH",
    body: { status: "stopped", stop_requested: true, ended_at: new Date().toISOString() },
  }).catch(() => {});
}
process.on("SIGINT", () => {
  shuttingDown = true;
  markActiveJobStopped();
  try { activeChild?.kill(); } catch { /* ignore */ }
  console.log("\n正在退出小助手…");
  setTimeout(() => process.exit(0), 800);
});
process.on("SIGTERM", () => {
  shuttingDown = true;
  markActiveJobStopped();
  try { activeChild?.kill(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 800);
});

// 启动自检：避免重复双击；清理上次异常退出遗留的 running 任务
try {
  const workers = await rest("revisit_worker?id=eq.local&select=last_seen");
  const lastSeen = workers?.[0]?.last_seen ? new Date(workers[0].last_seen).getTime() : 0;
  if (lastSeen && Date.now() - lastSeen < 12000) {
    console.error("本机助手已经在运行，请勿重复双击。请在已打开的黑色窗口操作，或关闭旧窗口后再启动。");
    process.exit(0);
  }
  const stale = await rest("revisit_jobs?status=eq.running&select=id");
  if (Array.isArray(stale) && stale.length) {
    await rest("revisit_jobs?status=eq.running", {
      method: "PATCH",
      body: { status: "stopped", stop_requested: true, ended_at: new Date().toISOString(), exit_code: -2 },
    });
    console.log(`已清理上次异常退出遗留的 ${stale.length} 个运行中任务。`);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/42P01|PGRST205/.test(message)) {
    console.error("数据库还没有创建回访任务表，请先在 Supabase 执行 supabase/revisit_jobs.sql 后再启动。");
    process.exit(1);
  }
}

console.log("================================================");
console.log(" 企业回访补抓助手已启动");
console.log(` 后台地址：${ADMIN_URL} →「回访补抓」`);
console.log(" 保持这个黑色窗口开启，关闭即停止接收后台任务。");
console.log("================================================");

const heartbeatTimer = setInterval(() => { void heartbeat(); }, 5000);
await heartbeat();
while (!shuttingDown) {
  let job = null;
  try {
    job = await claimJob();
  } catch (error) {
    console.error("读取任务失败：" + (error instanceof Error ? error.message.slice(0, 160) : error));
  }
  if (job) {
    await runJob(job);
    continue;
  }
  await sleep(1500);
}
clearInterval(heartbeatTimer);
