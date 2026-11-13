import {useMemo,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {Trash2,RefreshCw} from 'lucide-react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {api} from './api';

function join(values:any[], type?:string){
  const list=(values||[]).map(v=>String(v??'').trim()).filter(Boolean);
  return list.join(type==='text'?' / ':'、');
}
function correctOf(item:any){
  if(item.correctTexts?.length) return join(item.correctTexts,item.type);
  if(item.type==='text') return join(item.answers,'text');
  if(item.type==='boolean') return item.k===0?'正确':'错误';
  const indices=item.type==='multiple'?(item.correctIndices||[]):[item.k];
  return join(indices.map((i:number)=>(item.a||[])[i]),'single');
}
function userOf(item:any){
  if(item.userTexts?.length) return join(item.userTexts,item.type);
  if(item.userText) return item.userText;
  if(item.lastAnswer){
    try{
      const saved=JSON.parse(item.lastAnswer);
      if(saved.text) return saved.text;
      if(saved.selections) return join(saved.selections.map((i:number)=>(item.a||[])[i]),'single');
    }catch{}
  }
  return '未记录';
}

export default function WrongBook({sessionId}:{sessionId:number}){
 const client=useQueryClient();
 const [state,setState]=useState<'pending'|'cleared'>('pending');
 const [subject,setSubject]=useState('all');
 const [level,setLevel]=useState('all');
 const query=useQuery({queryKey:['wrong',sessionId,state],queryFn:()=>api(`/api/wrong-questions?state=${state}&limit=500`)});
 const items:any[]=query.data?.items||[];
 const subjects=useMemo(()=>[...new Set(items.map((q:any)=>q.subject).filter(Boolean))].sort(),[items]);
 const levels=useMemo(()=>[...new Set(items.map((q:any)=>q.level).filter(Boolean))].sort(),[items]);
 const filtered=items.filter((q:any)=>(subject==='all'||(q.subject||'')===subject)&&(level==='all'||(q.level||'')===level));
 const remove=useMutation({
  mutationFn:(id:string)=>api('/api/wrong-questions/'+encodeURIComponent(id),'DELETE'),
  onSuccess:(r:any)=>{client.invalidateQueries({queryKey:['wrong',sessionId]});client.invalidateQueries({queryKey:['state',sessionId]});toast.success(r.rewardMinutes?`已清题并发放 ${r.rewardMinutes} 分钟`:'已清除这道错题');},
  onError:(e:any)=>toast.error(e.message)
 });
 function clear(item:any){
  const warning=state==='pending'
   ? '清除后孩子不必再重试这道题。如果它正好属于本轮待清错题，会视为答对，可能立即发放使用时间。确定继续？'
   : '确定从错题本移除这条记录？';
  if(!window.confirm(`${item.q}\n\n${warning}`))return;
  remove.mutate(item.id);
 }
 return <>
  <div className="flex flex-wrap items-center gap-2">
   <Button type="button" size="sm" variant={state==='pending'?'secondary':'ghost'} onClick={()=>setState('pending')}>待清错题</Button>
   <Button type="button" size="sm" variant={state==='cleared'?'secondary':'ghost'} onClick={()=>setState('cleared')}>已清除</Button>
   <Button type="button" size="sm" variant="outline" onClick={()=>client.invalidateQueries({queryKey:['wrong',sessionId]})}><RefreshCw/>刷新</Button>
   <div className="ml-auto flex gap-2">
    <select aria-label="科目" className="h-9 rounded-lg border bg-background px-3 text-sm" value={subject} onChange={e=>setSubject(e.target.value)}><option value="all">全部科目</option>{subjects.map(v=><option key={v} value={v}>{v}</option>)}</select>
    <select aria-label="年级" className="h-9 rounded-lg border bg-background px-3 text-sm" value={level} onChange={e=>setLevel(e.target.value)}><option value="all">全部年级</option>{levels.map(v=><option key={v} value={v}>{v}</option>)}</select>
   </div>
  </div>
  <p className="mt-3 text-xs text-muted-foreground">共 {filtered.length} 道。错题本设备全局、跨天保留；家长清除本轮待清错题等同答对，发放前会二次确认。</p>
  <div className="mt-4 space-y-3">
   {query.isLoading&&<p className="empty-state">正在读取错题…</p>}
   {!query.isLoading&&!filtered.length&&<p className="empty-state">{state==='pending'?'没有待清错题。':'还没有已清除记录。'}</p>}
   {filtered.map((item:any)=>(
    <article key={item.id} className="rounded-xl border bg-card p-4">
     <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Badge variant="secondary">{({single:'单选',multiple:'多选',boolean:'判断',text:'填空',subjective:'主观题'} as any)[item.type]||'单选'}</Badge>
      {item.subject&&<span>{item.subject}</span>}{item.level&&<span>· {item.level}</span>}
      <span>· 错 {item.wrongCount||1} 次</span>
      {item.clearedAt?<span>· 已清除</span>:null}
      <Button className="ml-auto" size="sm" variant="ghost" onClick={()=>clear(item)}><Trash2/>清除</Button>
     </div>
     <p className="mt-2 whitespace-pre-wrap text-sm font-medium leading-6">{item.q}</p>
     <p className="mt-2 text-sm text-destructive/90"><b>你的答案：</b>{userOf(item)}</p>
     <p className="mt-1 text-sm text-emerald-600 dark:text-emerald-400"><b>正确答案：</b>{correctOf(item)}</p>
     {item.tip&&<p className="mt-2 whitespace-pre-wrap text-xs leading-6 text-muted-foreground"><b>解析：</b>{item.tip}</p>}
    </article>
   ))}
  </div>
 </>
}
