import {useQuery} from '@tanstack/react-query';
import {BarChart,Bar,ResponsiveContainer,XAxis,YAxis,Tooltip,CartesianGrid} from 'recharts';
import {ChartColumn,History,Timer} from 'lucide-react';
import {api} from './api';
import {Panel} from './RulesPage';

function duration(ms: number): string {
  const total = Math.max(0, Math.round((ms || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  if (minutes) return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
  return `${seconds} 秒`;
}

const STATUS: Record<string,string> = {
  passed: '通过',
  retry_passed: '补考通过',
  failed: '未通过',
  abandoned: '中途退出',
};

function eventLabel(event: any): string {
  const p = event.payload || {};
  switch (event.type) {
    case 'challenge_attempt': return `挑战${STATUS[p.status] || '结束'} · ${p.target || p.answered || 0} 题 · ${duration(p.durationMs)}`;
    case 'answer': return p.correct ? '答题正确' : '答题错误';
    case 'quiz': return '完成任务';
    case 'quiz_pass': return `解锁 ${p.minutes || 0} 分钟`;
    case 'extra_added': return `加练池增加 ${p.count || 0} 题`;
    case 'review_submitted': return '提交作答，等待批改';
    case 'review_graded': return `作答评分 ${p.score || 0} 分`;
    case 'question_added': return '新增题目';
    default: return event.type;
  }
}

export default function RecordsPage({sessionId}:{sessionId:number}) {
  const history = useQuery({queryKey:['history',sessionId],queryFn:()=>api('/api/history?days=7'),refetchInterval:15000});
  const events = useQuery({queryKey:['events',sessionId],queryFn:()=>api('/api/events?limit=100'),refetchInterval:10000});
  const attempts = useQuery({queryKey:['challenge-attempts',sessionId],queryFn:()=>api('/api/challenge/attempts?days=7&limit=100'),refetchInterval:15000});
  const days = history.data?.items || [];
  const items = attempts.data?.items || [];
  const summary = attempts.data?.summary || {};

  return <div className="sections">
    <Panel title="最近 7 天使用时间" icon={ChartColumn}>
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={days.slice().reverse()} margin={{left:-20,right:4,top:10,bottom:0}}>
            <CartesianGrid stroke="var(--border)" vertical={false}/>
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{fontSize:12,fill:'var(--muted-foreground)'}}/>
            <YAxis tickLine={false} axisLine={false} tick={{fontSize:12,fill:'var(--muted-foreground)'}}/>
            <Tooltip formatter={(v:any)=>[Number(v).toFixed(1)+' 分钟','使用时长']} contentStyle={{borderRadius:14,border:'1px solid var(--border)',background:'var(--popover)',color:'var(--popover-foreground)'}} cursor={{fill:'var(--secondary)'}}/>
            <Bar dataKey="watch" fill="#066fd1" radius={[6,6,0,0]} maxBarSize={40}/>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Panel>

    <Panel title="挑战用时（近 7 天）" icon={Timer}>
      {!items.length ? <p className="empty-state">升级后完成挑战会记录用时。</p> : <>
        <div className="setting-row">
          <span className="text-sm">共 <b>{summary.count || 0}</b> 次 · 总用时 <b>{duration(summary.totalMs)}</b> · 平均 <b>{duration(summary.avgMs)}</b></span>
          <span className="text-xs text-muted-foreground">通过 {summary.passed || 0} 次 · 未通过 {summary.failed || 0} · 中途退出 {summary.abandoned || 0}</span>
        </div>
        <div className="divide-y">
          {items.slice(0,30).map((item:any,index:number)=><div key={item.roundId || index} className="setting-row">
            <div className="min-w-0">
              <div className="text-sm"><b>{STATUS[item.status] || item.status}</b><span className="text-muted-foreground"> · {item.tierMinutes} 分钟档 · {item.correct || 0}/{item.target || item.answered || 0} 题</span></div>
              <div className="mt-0.5 text-xs text-muted-foreground">主答题 {duration(item.mainDurationMs)}{item.retryDurationMs ? ` · 错题 ${duration(item.retryDurationMs)}` : ''}</div>
            </div>
            <div className="shrink-0 text-end">
              <div className="text-sm font-medium">{duration(item.durationMs)}</div>
              <div className="text-xs text-muted-foreground">{new Date(item.ts || item.finishedAt).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</div>
            </div>
          </div>)}
        </div>
      </>}
    </Panel>

    <Panel title="答题记录" icon={History}>
      {days.map((d:any)=><div key={d.label} className="setting-row">
        <span className="text-sm">{d.label}</span>
        <span className="text-xs text-muted-foreground">{d.answered} 题 · 正确率 {d.accuracy}% · 解锁 {d.rounds} 次{d.challengeCount ? ` · 挑战 ${d.challengeCount} 次/${duration((d.challengeMinutes || 0) * 60000)}` : ''}</span>
      </div>)}
    </Panel>

    <Panel title="近期动态" icon={History}>
      {!events.data?.items?.length ? <p className="empty-state">还没有记录</p> : events.data.items.slice(0,20).map((e:any,i:number)=><div key={i} className="setting-row">
        <span className="text-sm">{eventLabel(e)}</span>
        <span className="text-xs text-muted-foreground whitespace-nowrap">{new Date(e.ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</span>
      </div>)}
    </Panel>
  </div>;
}
