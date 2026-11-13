import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Download,History,Loader2,Plus,RotateCcw,ShieldCheck} from 'lucide-react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {api,downloadBackup} from './api';

function formatTime(value: number): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN',{hour12:false});
}

export default function BankBackupDialog({open,onClose,onRestored,questionCount}:{
  open: boolean;
  onClose: () => void;
  onRestored: () => void;
  questionCount: number;
}) {
  const client = useQueryClient();
  const [busy,setBusy] = useState('');
  const backups = useQuery({
    queryKey:['bank-backups'],
    queryFn:()=>api('/api/questions/backups'),
    enabled:open,
  });
  const items = backups.data?.items || [];

  async function create() {
    setBusy('create');
    try {
      const response: any = await api('/api/questions/backup','POST',{});
      toast.success(`已备份 ${response.backup?.count ?? questionCount} 题`);
      client.invalidateQueries({queryKey:['bank-backups']});
    } catch (error: any) { toast.error(error?.message || '备份失败'); }
    finally { setBusy(''); }
  }

  async function restore(id: string) {
    if (!window.confirm('恢复这份备份会覆盖当前题库。系统会先自动备份当前题库，确定继续吗？')) return;
    setBusy(id);
    try {
      const response: any = await api('/api/questions/restore','POST',{id},60000);
      toast.success(`已恢复 ${response.restored} 题`);
      client.invalidateQueries({queryKey:['bank-backups']});
      onRestored();
    } catch (error: any) { toast.error(error?.message || '恢复失败'); }
    finally { setBusy(''); }
  }

  async function download(id: string) {
    setBusy(id);
    try { await downloadBackup(id); }
    catch (error: any) { toast.error(error?.message || '下载失败'); }
    finally { setBusy(''); }
  }

  return <Dialog open={open} onOpenChange={(value)=>{if(!value&&!busy)onClose();}}>
    <DialogContent className="flex max-h-[88svh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="border-b px-5 py-4 text-left">
        <DialogTitle className="flex items-center gap-2"><History className="size-4"/>备份与恢复</DialogTitle>
        <DialogDescription>覆盖题库前会自动备份；这里保留最近 5 份，可下载或一键恢复。</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-4 flex items-center gap-3 rounded-xl border bg-secondary/40 p-3">
          <ShieldCheck className="size-5 shrink-0 text-primary"/>
          <div className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">当前题库 <b className="text-foreground">{questionCount}</b> 题。备份保存在本机，不会上传到网络。</div>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={create}>{busy==='create'?<Loader2 className="animate-spin"/>:<Plus/>}立即备份</Button>
        </div>
        {backups.isLoading ? <p className="py-8 text-center text-sm text-muted-foreground">加载备份…</p>
          : !items.length ? <p className="py-8 text-center text-sm text-muted-foreground">还没有备份。点击「立即备份」创建第一份。</p>
          : <div className="divide-y rounded-xl border">
            {items.map((item:any)=><div key={item.id} className="flex flex-wrap items-center gap-2 px-3 py-3 text-sm">
              <div className="min-w-0 flex-1"><div className="font-medium">{formatTime(item.createdAt)}</div><div className="mt-0.5 text-xs text-muted-foreground">{item.count} 题 · {Math.max(1,Math.round((item.size||0)/1024))} KB · <span className="font-mono">{item.id}</span></div></div>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={()=>download(item.id)}>{busy===item.id?<Loader2 className="animate-spin"/>:<Download/>}</Button>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={()=>restore(item.id)}>{busy===item.id?<Loader2 className="animate-spin"/>:<RotateCcw/>}恢复</Button>
            </div>)}
          </div>}
      </div>
      <DialogFooter className="border-t px-5 py-3"><Button variant="outline" onClick={onClose} disabled={!!busy}>关闭</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
