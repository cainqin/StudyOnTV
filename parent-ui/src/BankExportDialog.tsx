import {useEffect,useMemo,useState} from 'react';
import {Download,FileJson,FileSpreadsheet,FileText} from 'lucide-react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {downloadCsv,downloadJson,downloadXlsx,safeFileName} from '@/lib/bankFile';
import {EXPORT_HEADERS,itemToRow} from '@/lib/bankImport';

type Scope = 'all' | 'filtered' | 'selected';
type Format = 'xlsx' | 'csv' | 'json';

function dateStamp(): string {
  const date = new Date();
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}

export default function BankExportDialog({open,onClose,questions,filteredIncludingPaused,selected}:{
  open: boolean;
  onClose: () => void;
  questions: any[];
  filteredIncludingPaused: any[];
  selected: string[];
}) {
  const [scope,setScope] = useState<Scope>('all');
  const [format,setFormat] = useState<Format>('xlsx');
  const [includePaused,setIncludePaused] = useState(true);
  const [includeId,setIncludeId] = useState(true);
  const [includeAnswers,setIncludeAnswers] = useState(true);
  const [busy,setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setBusy(false);
      if (!selected.length && scope === 'selected') setScope('all');
    }
  },[open,selected.length,scope]);

  const source = useMemo(() => {
    if (scope === 'selected') return questions.filter((q) => selected.includes(q.id));
    if (scope === 'filtered') return filteredIncludingPaused;
    return questions;
  },[scope,questions,filteredIncludingPaused,selected]);

  const items = useMemo(() => includePaused ? source : source.filter((q) => q.enabled !== false),[source,includePaused]);

  function exportItems() {
    return items.map((sourceItem) => {
      const item: any = {...sourceItem};
      if (!includeId) delete item.id;
      if (!includeAnswers) {
        delete item.k; delete item.correctIndices; delete item.answers;
        delete item.modelAnswer; delete item.rubric; delete item.tip;
      }
      return item;
    });
  }

  async function run() {
    if (!items.length) return toast.error('没有可导出的题目');
    setBusy(true);
    try {
      const scopeLabel = scope === 'selected' ? '已选' : scope === 'filtered' ? '筛选' : '全部';
      const base = safeFileName(`想玩挑战-题库-${scopeLabel}-${dateStamp()}`);
      if (format === 'json') {
        downloadJson({
          version: 2,
          name: '想玩挑战题库',
          exportedAt: new Date().toISOString(),
          scope: {type: scope, count: items.length},
          items: exportItems(),
        }, base + '.json');
      } else if (format === 'csv') {
        downloadCsv([EXPORT_HEADERS,...items.map(itemToRow)], base + '.csv');
      } else {
        await downloadXlsx([{
          name: '题目',
          rows: [EXPORT_HEADERS,...items.map(itemToRow)],
          widths: [9,42,20,20,20,20,20,20,20,20,14,24,28,28,12,12,9,32,9,24],
        }], base + '.xlsx');
      }
      toast.success(`已导出 ${items.length} 题`);
      onClose();
    } catch (error: any) {
      toast.error(error?.message || '导出失败');
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={(value) => { if (!value && !busy) onClose(); }}>
    <DialogContent className="editor-dialog">
      <DialogHeader>
        <DialogTitle>导出题库</DialogTitle>
        <DialogDescription>Excel / CSV 适合家长编辑；JSON 适合备份和再次导入。</DialogDescription>
      </DialogHeader>
      <div className="editor-body space-y-5">
        <div>
          <div className="mb-2 text-xs font-medium">导出范围</div>
          <div className="grid grid-cols-3 gap-2">
            {([
              ['all',`全部 ${questions.length} 题`],
              ['filtered',`当前筛选 ${filteredIncludingPaused.length} 题`],
              ['selected',`已勾选 ${selected.length} 题`],
            ] as [Scope,string][]).map(([value,label]) => <button key={value} type="button" disabled={value === 'selected' && !selected.length}
              onClick={() => setScope(value)}
              className={'rounded-xl border px-3 py-2.5 text-sm ' + (scope === value ? 'border-primary bg-primary/5 font-medium' : 'text-muted-foreground hover:bg-secondary/50')}>{label}</button>)}
          </div>
        </div>

        <div>
          <div className="mb-2 text-xs font-medium">文件格式</div>
          <div className="grid grid-cols-3 gap-2">
            {([
              ['xlsx','Excel','.xlsx',FileSpreadsheet],
              ['csv','CSV','.csv',FileText],
              ['json','JSON','可回导',FileJson],
            ] as [Format,string,string,any][]).map(([value,label,note,Icon]) => <button key={value} type="button" onClick={() => setFormat(value)}
              className={'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left ' + (format === value ? 'border-primary bg-primary/5' : 'text-muted-foreground hover:bg-secondary/50')}>
              <Icon className="size-4 shrink-0"/><span className="min-w-0"><span className="block text-sm font-medium text-foreground">{label}</span><span className="block text-[10px]">{note}</span></span>
            </button>)}
          </div>
        </div>

        <div className="space-y-2 rounded-xl border p-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={includePaused} onChange={(event) => setIncludePaused(event.target.checked)}/>包含已暂停题目</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={includeId} onChange={(event) => setIncludeId(event.target.checked)}/>包含题目 ID（用于按 ID 更新）</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={includeAnswers} onChange={(event) => setIncludeAnswers(event.target.checked)}/>包含答案与解析</label>
        </div>

        <p className="rounded-lg bg-secondary/60 p-3 text-xs leading-6 text-muted-foreground">将导出 <b className="text-foreground">{items.length}</b> 题。CSV 使用 UTF-8 编码，Excel 可直接打开编辑；公式开头的单元格会自动转义，避免被当作公式执行。</p>
      </div>
      <DialogFooter className="editor-footer">
        <Button variant="outline" onClick={onClose} disabled={busy}>取消</Button>
        <Button onClick={run} disabled={busy || !items.length}><Download/>{busy ? '导出中…' : '导出'}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
