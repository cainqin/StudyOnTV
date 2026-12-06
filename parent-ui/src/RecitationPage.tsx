import {useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {BookOpenCheck,Plus,Trash2,Play,RotateCcw} from 'lucide-react';
import {toast} from 'sonner';
import {api,recordingUrl} from './api';
import {Panel,Row} from './RulesPage';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter} from '@/components/ui/dialog';

const empty = {id:'',title:'',grade:'',unit:'',content:'',translation:''};

export default function RecitationPage({sessionId}:{sessionId:number}) {
  const client = useQueryClient();
  const texts = useQuery({queryKey:['english-texts',sessionId],queryFn:()=>api('/api/english/texts?all=1')});
  const stats = useQuery({queryKey:['english-stats',sessionId],queryFn:()=>api('/api/english/stats')});
  const [selected,setSelected] = useState<string>('');
  const [editing,setEditing] = useState<any>(null);
  const [audio,setAudio] = useState('');

  const recordings = useQuery({
    queryKey:['english-recordings',sessionId,selected],
    queryFn:()=>api('/api/english/recordings?textId=' + encodeURIComponent(selected)),
    enabled:!!selected,
  });

  const save = useMutation({
    mutationFn:(body:any)=>api('/api/english/texts','POST',body),
    onSuccess:()=>{setEditing(null);client.invalidateQueries({queryKey:['english-texts',sessionId]});client.invalidateQueries({queryKey:['english-stats',sessionId]});toast.success('课文已保存');},
    onError:(e:any)=>toast.error(e.message),
  });
  const del = useMutation({
    mutationFn:(id:string)=>api('/api/english/texts/' + encodeURIComponent(id),'DELETE'),
    onSuccess:()=>{setSelected('');client.invalidateQueries({queryKey:['english-texts',sessionId]});client.invalidateQueries({queryKey:['english-stats',sessionId]});toast.success('课文已删除');},
    onError:(e:any)=>toast.error(e.message),
  });
  const review = useMutation({
    mutationFn:({id,value}:{id:string;value:string})=>api('/api/english/recordings/' + id + '/review','POST',{review:value}),
    onSuccess:()=>{client.invalidateQueries({queryKey:['english-recordings',sessionId,selected]});toast.success('已标记');},
    onError:(e:any)=>toast.error(e.message),
  });
  const delRec = useMutation({
    mutationFn:(id:string)=>api('/api/english/recordings/' + encodeURIComponent(id),'DELETE'),
    onSuccess:()=>{client.invalidateQueries({queryKey:['english-recordings',sessionId,selected]});toast.success('录音已删除');},
    onError:(e:any)=>toast.error(e.message),
  });

  async function play(id:string) {
    try { const url = await recordingUrl(id); setAudio(url); } catch (e:any) { toast.error(e.message); }
  }

  const items = texts.data?.items || [];
  const selectedText = items.find((t:any)=>t.id === selected);
  const recs = recordings.data?.items || [];

  return <div className="sections">
    <Panel title="英语背诵" icon={BookOpenCheck}>
      <Row title="课文数" note={`朗读完成 ${stats.data?.readDone||0} · 背诵完成 ${stats.data?.reciteDone||0} · 全文完成 ${stats.data?.fullDone||0}`}>
        <span className="text-sm text-muted-foreground">{stats.data?.texts||0} 篇</span>
      </Row>
      <Row title="新增课文" note="手动填写英文原文和中文翻译；逐句在朗读/背诵时自动拆分">
        <Button size="sm" onClick={()=>setEditing({...empty})}><Plus/>新增课文</Button>
      </Row>
    </Panel>

    <Panel title="课文列表" icon={BookOpenCheck}>
      {!items.length ? <p className="empty-state">还没有英语课文。</p> :
        items.map((t:any)=><div key={t.id} className="setting-row">
          <button type="button" className="text-left min-w-0 flex-1" onClick={()=>setSelected(selected===t.id?'':t.id)}>
            <div className="text-sm font-medium">{t.title}</div>
            <div className="text-xs text-muted-foreground">{t.grade}{t.unit?' · '+t.unit:''}</div>
          </button>
          <Button size="sm" variant="ghost" onClick={()=>setEditing(t)}>编辑</Button>
          <Button size="sm" variant="ghost" className="text-destructive" onClick={()=>{if(confirm('删除这篇课文及其录音？'))del.mutate(t.id);}}><Trash2/></Button>
        </div>)}
    </Panel>

    {selectedText && <Panel title={'录音 · ' + selectedText.title} icon={BookOpenCheck}>
      <p className="text-xs text-muted-foreground mb-2">{selectedText.content.slice(0,120)}…</p>
      {!recs.length ? <p className="empty-state">还没有录音。</p> :
        recs.map((r:any)=><div key={r.id} className="setting-row">
          <div className="min-w-0 flex-1">
            <div className="text-sm">{r.mode==='read'?'朗读':(r.scope==='full'?'全文背诵':'逐句背诵')}{r.sentenceIndex>=0?(' · 第 '+(r.sentenceIndex+1)+' 句'):''}</div>
            <div className="text-xs text-muted-foreground">{Math.round((r.durationMs||0)/1000)} 秒{r.parentReview?(' · '+(r.parentReview==='redo'?'需重背':'已确认')):''}</div>
          </div>
          <Button size="sm" variant="outline" onClick={()=>play(r.id)}><Play/></Button>
          <Button size="sm" variant="ghost" onClick={()=>review.mutate({id:r.id,value:r.parentReview==='redo'?'ok':'redo'})}><RotateCcw/>{r.parentReview==='redo'?'确认':'需重背'}</Button>
          <Button size="sm" variant="ghost" className="text-destructive" onClick={()=>{if(confirm('删除这条录音？'))delRec.mutate(r.id);}}><Trash2/></Button>
        </div>)}
    </Panel>}

    {audio && <audio controls src={audio} className="w-full mt-2"/>}

    <Dialog open={!!editing} onOpenChange={(v)=>{if(!v)setEditing(null);}}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>{editing?.id?'编辑课文':'新增课文'}</DialogTitle><DialogDescription>英文原文用于朗读/背诵，中文翻译用于提示。</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <div><Label>标题</Label><Input value={editing?.title||''} onChange={e=>setEditing({...editing,title:e.target.value})} placeholder="Unit 1 My School"/></div>
            <div><Label>年级</Label><Input value={editing?.grade||''} onChange={e=>setEditing({...editing,grade:e.target.value})} placeholder="五年级"/></div>
            <div><Label>单元</Label><Input value={editing?.unit||''} onChange={e=>setEditing({...editing,unit:e.target.value})} placeholder="Unit 1"/></div>
          </div>
          <div><Label>英文原文</Label><Textarea rows={8} value={editing?.content||''} onChange={e=>setEditing({...editing,content:e.target.value})} placeholder="Welcome to my school. ..."/></div>
          <div><Label>中文翻译</Label><Textarea rows={5} value={editing?.translation||''} onChange={e=>setEditing({...editing,translation:e.target.value})} placeholder="欢迎来到我的学校……"/></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={()=>setEditing(null)}>取消</Button>
          <Button disabled={save.isPending || !editing?.title || !editing?.content} onClick={()=>save.mutate(editing)}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
