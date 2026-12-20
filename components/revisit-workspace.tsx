'use client';

import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { workspaceRequest } from '@/lib/admin-workspace';

type BuildingStat = { building: string; total: number; done: number; pending: number };
type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'stopped';
type RevisitJob = {
  id: string; building: string; limit_count: number; delay_ms: number;
  dry_run: boolean; force: boolean; status: JobStatus;
  progress_done: number; progress_total: number; logs: string[];
  stop_requested: boolean; created_at: string; started_at: string | null;
  ended_at: string | null; exit_code: number | null;
};
type WorkerRow = { id: string; last_seen: string; host?: string | null };

function normalizeJob(row: Partial<RevisitJob>): RevisitJob {
  return {
    id: String(row.id || ''),
    building: String(row.building || ''),
    limit_count: Number(row.limit_count || 0),
    delay_ms: Number(row.delay_ms ?? 300),
    dry_run: Boolean(row.dry_run),
    force: Boolean(row.force),
    status: (row.status as JobStatus) || 'queued',
    progress_done: Number(row.progress_done || 0),
    progress_total: Number(row.progress_total || 0),
    logs: Array.isArray(row.logs) ? row.logs.map(String) : [],
    stop_requested: Boolean(row.stop_requested),
    created_at: String(row.created_at || ''),
    started_at: row.started_at || null,
    ended_at: row.ended_at || null,
    exit_code: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
  };
}
const money = (n: number) => '¥' + (Math.round(n * 100) / 100).toFixed(2);
function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return (m ? `${m} 分 ` : '') + `${s % 60} 秒`;
}
const STATUS_LABEL: Record<JobStatus, string> = {
  queued: '排队中', running: '正在查询', done: '已完成', error: '出错了', stopped: '已停止',
};

export function RevisitWorkspace() {
  const [stats, setStats] = useState<BuildingStat[]>([]);
  const [unassigned, setUnassigned] = useState(0);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState('');
  const [building, setBuilding] = useState('');
  const [limit, setLimit] = useState('');
  const [delay, setDelay] = useState('300');
  const [dryRun, setDryRun] = useState(false);
  const [force, setForce] = useState(false);
  const [job, setJob] = useState<RevisitJob | null>(null);
  const jobRef = useRef<RevisitJob | null>(null);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [workerSeen, setWorkerSeen] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const lastLogCount = useRef(0);
  const lastLogJob = useRef('');

  async function loadStats() {
    try {
      const rows = await workspaceRequest<{ building: string | null; total: number | string; done: number | string }[]>('/rest/v1/rpc/revisit_building_stats', {});
      const list = (Array.isArray(rows) ? rows : [])
        .map(r => {
          const name = String(r.building || '').trim();
          const total = Number(r.total || 0);
          const done = Number(r.done || 0);
          return { building: name, total, done, pending: Math.max(0, total - done) };
        });
      const un = list.find(x => !x.building);
      const groups = list.filter(x => x.building && x.total > 0)
        .sort((a, b) => b.pending - a.pending || b.total - a.total || a.building.localeCompare(b.building, 'zh'));
      setUnassigned(un ? un.total : 0);
      setStats(groups);
      setStatsError('');
      setBuilding(prev => (prev && groups.some(g => g.building === prev) ? prev : groups[0]?.building || ''));
    } catch (e) {
      setStatsError(e instanceof Error ? e.message : '读取楼栋数据失败');
    } finally {
      setStatsLoading(false);
    }
  }

  async function refreshWorker() {
    try {
      const rows = await workspaceRequest<WorkerRow[]>('/rest/v1/revisit_worker?id=eq.local&select=*');
      const row = Array.isArray(rows) ? rows[0] : null;
      const seen = row?.last_seen ? new Date(row.last_seen) : null;
      const online = Boolean(seen && Date.now() - seen.getTime() < 20000);
      setWorkerOnline(online);
      setWorkerSeen(row?.last_seen || '');
    } catch {
      setWorkerOnline(false);
    }
  }

  async function refreshLatestJob(explicitId?: string) {
    try {
      const query = explicitId
        ? `/rest/v1/revisit_jobs?select=*&id=eq.${encodeURIComponent(explicitId)}&limit=1`
        : '/rest/v1/revisit_jobs?select=*&order=created_at.desc&limit=1';
      const rows = await workspaceRequest<Partial<RevisitJob>[]>(query);
      const next = Array.isArray(rows) && rows[0] ? normalizeJob(rows[0]) : null;
      const prev = jobRef.current;
      const justFinished = Boolean(prev && next && prev.id === next.id
        && (prev.status === 'queued' || prev.status === 'running')
        && (next.status === 'done' || next.status === 'error' || next.status === 'stopped'));
      jobRef.current = next;
      setJob(next);
      if (justFinished) { void loadStats(); void refreshWorker(); }
    } catch (e) {
      if (explicitId) setError(e instanceof Error ? e.message : '刷新任务进度失败');
    }
  }

  useEffect(() => {
    void loadStats();
    void refreshWorker();
    void refreshLatestJob();
    const workerTimer = setInterval(() => { void refreshWorker(); }, 5000);
    return () => clearInterval(workerTimer);
  }, []);

  const activeStatus = job && (job.status === 'queued' || job.status === 'running');
  useEffect(() => {
    if (!job || !activeStatus) return;
    const timer = setInterval(() => { void refreshLatestJob(job.id); }, 900);
    return () => clearInterval(timer);
  }, [job?.id, activeStatus]);

  const logs = job?.logs || [];
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    if (lastLogJob.current !== job?.id) {
      lastLogJob.current = job?.id || '';
      lastLogCount.current = logs.length;
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (logs.length !== lastLogCount.current) {
      lastLogCount.current = logs.length;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
      if (nearBottom) el.scrollTop = el.scrollHeight;
    }
  }, [logs.length, job?.id]);

  const group = stats.find(g => g.building === building) || null;
  const limitNum = Math.max(0, Math.floor(Number(limit || 0) || 0));
  const delayNum = Number(delay || 0);
  const avail = group ? (force ? group.total : group.pending) : 0;
  const willQuery = limitNum > 0 ? Math.min(avail, limitNum) : avail;

  async function start() {
    if (!group || busy) return;
    setError('');
    setNotice('');
    if (!dryRun && willQuery > 0) {
      const msg = `即将查询「${group.building}」的 ${willQuery} 家企业，预计花费约 ${money(willQuery * 0.05)} 元。\n\n确定开始吗？`;
      if (!window.confirm(msg)) return;
    }
    if (!dryRun && willQuery === 0 && !force) {
      setError('这个楼栋已经全部填好了，无需再补。');
      return;
    }
    if (delayNum < 0 || delayNum > 10000) {
      setError('查询间隔请填 0～10000 毫秒。');
      return;
    }
    setBusy(true);
    try {
      const created = await workspaceRequest<Partial<RevisitJob>>('/rest/v1/rpc/revisit_create_job', {
        p_building: group.building, p_limit: limitNum, p_delay: Math.round(delayNum || 300),
        p_dry_run: dryRun, p_force: force,
      });
      const next = normalizeJob(Array.isArray(created) ? created[0] : created);
      lastLogJob.current = '';
      jobRef.current = next;
      setJob(next);
      if (!workerOnline) setNotice('任务已提交。本机助手还没启动：请双击项目文件夹里的「回访数据补抓工具.bat」，启动后任务会自动开始。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建任务失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!job || busy) return;
    if (!window.confirm('确定要停止本次查询吗？已经查到的企业会保留。')) return;
    setBusy(true);
    setError('');
    try {
      await workspaceRequest('/rest/v1/rpc/revisit_stop_job', { p_id: job.id });
      await refreshLatestJob(job.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '停止任务失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  const p = job ? (job.progress_total > 0 ? Math.min(100, Math.round(job.progress_done / job.progress_total * 100)) : (job.status === 'done' ? 100 : 0)) : 0;
  const elapsed = job ? (job.started_at ? (job.ended_at ? new Date(job.ended_at).getTime() : Date.now()) - new Date(job.started_at).getTime() : 0) : 0;
  const statusLabel = job ? (job.status === 'running' && job.stop_requested ? '正在停止…' : STATUS_LABEL[job.status]) : '未开始';

  return <div className="workspace-stack revisit-workspace">
    <section className={`revisit-assistant ${workerOnline === null ? '' : workerOnline ? 'online' : 'offline'}`}>
      <div>
        <strong>{workerOnline === null ? '正在检测本机补抓助手…' : workerOnline ? '本机补抓助手在线' : '本机补抓助手未启动'}</strong>
        <span>{workerOnline
          ? `本机助手已连接${workerSeen ? ` · 最近心跳 ${new Date(workerSeen).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}。在下面选择楼栋、点「开始查询」即可，可离开本页面再回来查看进度。`
          : '请双击项目文件夹里的「回访数据补抓工具.bat」，保持黑色窗口开启；它会在本机用快查查询并把进度写回后台。也可以先创建任务，助手启动后会自动开始。'}</span>
      </div>
      <button type="button" className="workspace-op" disabled={busy} onClick={() => { void refreshWorker(); void loadStats(); }}><RefreshCw size={14}/>刷新检测</button>
    </section>

    {error && <p className="admin-field-error revisit-message" role="alert">{error}</p>}
    {notice && <p className="workspace-notice revisit-message">{notice}</p>}

    <div className="revisit-grid">
      <section className="workspace-card">
        <div className="workspace-card-heading"><h2>1 选择要补的楼栋</h2></div>
        {statsError && <p className="admin-field-error" role="alert">{statsError}</p>}
        {statsLoading ? <p className="workspace-help">正在读取楼栋数据…</p> : <>
          <label className="revisit-field">楼栋
            <select value={building} onChange={e => setBuilding(e.target.value)} disabled={Boolean(activeStatus) || busy}>
              {stats.length === 0 && <option value="">暂无可补数据的楼栋</option>}
              {stats.map(g => <option key={g.building} value={g.building}>{g.building}（待补 {g.pending} / 共 {g.total} 家）</option>)}
            </select>
          </label>
          <div className="revisit-row">
            <label className="revisit-field">本次最多查询（家）
              <input type="number" min="0" max="5000" step="1" placeholder="留空 = 整个楼栋" value={limit} onChange={e => setLimit(e.target.value)} disabled={Boolean(activeStatus) || busy}/>
            </label>
            <label className="revisit-field">每家间隔（毫秒）
              <input type="number" min="0" max="10000" step="100" value={delay} onChange={e => setDelay(e.target.value)} disabled={Boolean(activeStatus) || busy}/>
            </label>
          </div>
          <label className="workspace-check revisit-check"><input type="checkbox" checked={dryRun} onChange={e => setDryRun(e.target.checked)} disabled={Boolean(activeStatus) || busy}/><span><b>只演练，不花钱</b>：只统计待补多少家，不查询快查、不写数据库</span></label>
          <label className="workspace-check revisit-check"><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} disabled={Boolean(activeStatus) || busy}/><span>重新查询已填过的企业并覆盖（会产生额外费用，一般不用勾）</span></label>
          <div className="revisit-estimate">
            {group ? <>
              当前楼栋共 <b>{group.total}</b> 家，已有登记日期 <b>{group.done}</b> 家，待补 <b>{group.pending}</b> 家。<br/>
              {dryRun
                ? <>演练模式：预计将检查 <b>{willQuery}</b> 家，<b>不花钱</b>、不写数据库。</>
                : force
                  ? <>本次将重新查询 <b>{willQuery}</b> 家，预计约 <b>{money(willQuery * 0.05)}</b>{limitNum > 0 && limitNum < avail ? '（已按上限截取）' : '。'}</>
                  : avail === 0
                    ? '这个楼栋已经全部填好了，无需再补。'
                    : <>本次将查询 <b>{willQuery}</b> 家，预计约 <b>{money(willQuery * 0.05)}</b>{limitNum > 0 && limitNum < avail ? '（已按上限截取）' : '。'}</>}
            </> : '请选择楼栋'}
          </div>
          <div className="revisit-actions">
            <button type="button" className="admin-primary" disabled={!group || Boolean(activeStatus) || busy} onClick={() => void start()}>{busy && !activeStatus ? '提交中…' : '开始查询'}</button>
            <button type="button" className="admin-secondary" disabled={!activeStatus || busy} onClick={() => void stop()}>停止</button>
          </div>
          <p className="workspace-help">补好的日期会直接写回数据库，后台企业页马上可见；每月 1 日的回访报告会自动包含这些企业。{unassigned > 0 ? `另有 ${unassigned} 家企业未填写楼栋名称，不在此列表中，需要先在「企业」页归到具体楼栋。` : ''}</p>
        </>}
      </section>

      <section className="workspace-card">
        <div className="workspace-card-heading"><h2>2 运行进度</h2></div>
        <div className="revisit-statusbar">
          <span className={`revisit-pill ${job?.status || ''}`}>{statusLabel}</span>
          <span className="revisit-meta">{job ? `楼栋：${job.building}${job.limit_count > 0 ? ` · 上限 ${job.limit_count} 家` : ''}${job.dry_run ? ' · 演练' : ''}` : '还没有运行记录'}</span>
        </div>
        <div className="revisit-progress"><i style={{ width: `${p}%` }}/></div>
        <div className="revisit-progress-text">
          <span>{job ? (job.progress_total > 0 ? `${job.status === 'queued' ? '' : job.dry_run ? '演练 · ' : ''}${job.progress_done} / ${job.progress_total} 家（${p}%）` : job.status === 'queued' ? '等待本机助手领取任务…' : '准备中…') : '等待开始'}</span>
          <span>{job?.started_at ? `${job.ended_at ? '用时 ' : '已用时 '}${duration(elapsed)}` : ''}</span>
        </div>
        <div className="revisit-log" ref={logRef}>
          {logs.length === 0
            ? <div className="empty">{job?.status === 'queued' ? '任务已提交，等待本机补抓助手领取…' : '点击左侧「开始查询」后，这里会逐条显示每家企业的查询结果。'}</div>
            : logs.map((line, idx) => <div key={idx} className={/失败|出错/.test(line) ? 'err' : /^完成：|^范围：|^\[dry-run\]|^约消耗/.test(line) ? 'info' : /^\[\d+\/\d+\]/.test(line) ? 'ok' : ''}>{line}</div>)}
        </div>
        {job && !activeStatus && <div className={`revisit-summary ${job.status === 'error' ? 'err' : ''}`}>
          {job.status === 'done'
            ? (job.progress_total > 0 ? `本批处理完成：${job.progress_done} 家，用时 ${duration(elapsed)}。请查看上方日志最后的汇总。` : '运行完成，请查看上方日志。')
            : job.status === 'stopped'
              ? '已手动停止。已查到的企业已保存；重新点「开始查询」会从还没填的开始，不会重复花钱。'
              : job.status === 'error'
                ? `运行出错（退出码 ${job.exit_code ?? '未知'}）。请把上方日志最后的红色文字发给协助排查。`
                : ''}
        </div>}
      </section>
    </div>
  </div>;
}
