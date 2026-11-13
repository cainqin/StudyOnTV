import {useEffect,useMemo,useState} from 'react';
import {AlertCircle,CheckCircle2,ClipboardPaste,Download,FileSpreadsheet,Loader2,Upload} from 'lucide-react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {api} from './api';
import {downloadCsv,downloadXlsx,decodeBytes,parseCsv,readWorkbook,safeFileName,MAX_FILE_BYTES} from './lib/bankFile';
import {
  analyzeObjects, analyzeRows, BATCH_SIZE, EXPORT_HEADERS, MAX_ROWS,
  normalizeStem, findHeaderRow, type AnalyzeResult, type RawRow,
} from './lib/bankImport';

type Mode = 'append' | 'upsert' | 'replace';
type Dedupe = 'skip' | 'update' | 'allow';
type Result = {added:number;updated:number;skipped:number;errors:{row:number;message:string}[];backupId?:string;rolledBack?:boolean;dryRun?:boolean};

const TYPE_LABELS: Record<string,string> = {single:'单选',multiple:'多选',boolean:'判断',text:'填空',subjective:'主观题'};

const SAMPLE_ROWS: string[][] = [
  ['单选','1+1 等于多少？','1','2','3','4','','','','','B','','','','数学','一年级','1','基础加法','启用',''],
  ['多选','下面哪些是偶数？','2','3','4','5','','','','','A,C','','','','数学','一年级','2','能被 2 整除','启用',''],
  ['判断','地球绕太阳公转。','','','','','','','','','正确','','','','常识','三年级','1','常识判断','启用',''],
  ['填空','中国的首都是哪里？','','','','','','','','','','北京|北京市','','','常识','三年级','1','首都','启用',''],
  ['主观题','请用一句话描述春天的特点。','','','','','','','','','','','说出春天的一个特点即可','言之有理即可','语文','三年级','3','','启用',''],
];

const NOTES: string[][] = [
  ['想玩挑战 · 题库导入模板'],
  ['1. 只修改「题目」Sheet；「说明」Sheet 可以保留或删除。'],
  ['2. 「题型」可写 单选/多选/判断/填空/主观题，也可写 single/multiple/boolean/text/subjective。'],
  ['3. 选择题：选项从 A 列开始填写，至少 2 个；正确答案写字母（单选 B，多选 A,C）。'],
  ['4. 判断题：正确答案写 正确/错误、√/×、对/错、是/否、T/F、0/1。'],
  ['5. 填空题：「可接受答案」用 | 或换行分隔。'],
  ['6. 主观题：填写「参考答案」和/或「评分标准」。'],
  ['7. 「难度」为 1–5；「状态」写 启用/暂停，留空默认启用。'],
  ['8. 「ID」留空表示新增；填写已有 ID 可覆盖更新。'],
  ['9. 单次最多 5000 题，文件不超过 4MB。'],
];

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export default function BankImportDialog({open,onClose,onImported,questions}:{
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  questions: any[];
}) {
  const [source,setSource] = useState<'file'|'json'>('file');
  const [fileName,setFileName] = useState('');
  const [rows,setRows] = useState<RawRow[]|null>(null);
  const [jsonItems,setJsonItems] = useState<any[]|null>(null);
  const [jsonText,setJsonText] = useState('');
  const [sheetName,setSheetName] = useState('');
  const [sheets,setSheets] = useState<{name:string;rows:RawRow[]}[]>([]);
  const [analysis,setAnalysis] = useState<AnalyzeResult|null>(null);
  const [fileError,setFileError] = useState('');
  const [mode,setMode] = useState<Mode>('append');
  const [dedupe,setDedupe] = useState<Dedupe>('skip');
  const [subject,setSubject] = useState('');
  const [level,setLevel] = useState('');
  const [busy,setBusy] = useState(false);
  const [progress,setProgress] = useState(0);
  const [result,setResult] = useState<Result|null>(null);
  const [confirmReplace,setConfirmReplace] = useState('');

  const existingStems = useMemo(() => {
    const map = new Map<string,string>();
    questions.forEach((item) => { if (item?.q) map.set(normalizeStem(item.q),String(item.id || '')); });
    return map;
  },[questions]);

  const effectiveDedupe: Dedupe = mode === 'append' ? dedupe : 'allow';

  useEffect(() => {
    if (!open) return;
    setFileName(''); setRows(null); setJsonItems(null); setJsonText(''); setSheets([]); setSheetName('');
    setAnalysis(null); setFileError(''); setMode('append'); setDedupe('skip'); setSubject(''); setLevel('');
    setBusy(false); setProgress(0); setResult(null); setConfirmReplace(''); setSource('file');
  },[open]);

  useEffect(() => {
    if (!rows && !jsonItems) { setAnalysis(null); return; }
    try {
      const options = {defaults:{subject,level}, existingStems, dedupe:effectiveDedupe};
      const next = rows ? analyzeRows(rows,options) : analyzeObjects(jsonItems || [],options);
      setAnalysis(next);
      setFileError('');
    } catch (error) {
      setAnalysis(null);
      setFileError(errorText(error));
    }
  },[rows,jsonItems,subject,level,effectiveDedupe,existingStems]);

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    setFileError(''); setResult(null); setAnalysis(null); setRows(null); setJsonItems(null); setSheets([]); setSheetName('');
    if (file.size > MAX_FILE_BYTES) { setFileError('文件超过 4MB，请拆分后导入'); return; }
    const name = file.name;
    setFileName(name);
    const extension = name.split('.').pop()?.toLowerCase() || '';
    try {
      if (extension === 'json') {
        const text = decodeBytes(await file.arrayBuffer());
        setSource('json'); setJsonText(text); parseJson(text);
      } else if (extension === 'csv' || extension === 'txt') {
        const text = decodeBytes(await file.arrayBuffer());
        const nextRows = parseCsv(text);
        if (!nextRows.length) throw new Error('CSV 文件是空的');
        setSource('file'); setRows(nextRows);
      } else if (extension === 'xlsx') {
        const nextSheets = await readWorkbook(await file.arrayBuffer());
        const usable = nextSheets.filter((sheet) => sheet.rows.some((row) => row.some((cell) => String(cell ?? '').trim() !== '')));
        if (!usable.length) throw new Error('Excel 文件是空的');
        setSource('file'); setSheets(usable);
        const preferred = Math.max(0,usable.findIndex((sheet) => findHeaderRow(sheet.rows) >= 0));
        selectSheet(usable,preferred);
      } else if (extension === 'xls') {
        throw new Error('不支持旧版 .xls 文件，请另存为 .xlsx 或 CSV');
      } else {
        throw new Error('请选择 .xlsx、.csv 或 .json 文件');
      }
    } catch (error) {
      setFileError(errorText(error));
    }
  }

  function selectSheet(list: {name:string;rows:RawRow[]}[],index: number) {
    const sheet = list[index];
    if (!sheet) return;
    setSheetName(sheet.name);
    setRows(sheet.rows);
  }

  function parseJson(text = jsonText) {
    try {
      const parsed = JSON.parse(text.replace(/^\uFEFF/,''));
      const items = Array.isArray(parsed) ? parsed : parsed?.items;
      if (!Array.isArray(items) || !items.length) throw new Error('JSON 中没有题目，需要数组或 {items:[...]}');
      if (items.length > MAX_ROWS) throw new Error('题目超过 ' + MAX_ROWS + ' 道，请拆分后分批导入');
      setSource('json'); setRows(null); setJsonItems(items); setFileError('');
    } catch (error) {
      setAnalysis(null);
      setFileError(errorText(error));
    }
  }

  function chooseJsonSource() {
    setSource('json'); setRows(null); setSheets([]); setFileName(''); setAnalysis(null);
    if (jsonText.trim()) parseJson(jsonText);
  }

  async function downloadTemplate(format: 'xlsx'|'csv') {
    try {
      if (format === 'csv') downloadCsv([EXPORT_HEADERS,...SAMPLE_ROWS], '想玩挑战-题库导入模板.csv');
      else await downloadXlsx([
        {name:'题目',rows:[EXPORT_HEADERS,...SAMPLE_ROWS],widths:[9,42,20,20,20,20,20,20,20,20,14,24,28,28,12,12,9,32,9,24]},
        {name:'说明',rows:NOTES,widths:[100]},
      ], '想玩挑战-题库导入模板.xlsx');
      toast.success('模板已下载');
    } catch (error: any) { toast.error(error?.message || '模板下载失败'); }
  }

  function downloadProblems() {
    if (!analysis?.errors.length) return;
    downloadCsv([['行号','问题','原始内容'],...analysis.errors.map((item) => [String(item.row),item.message,item.raw || ''])], safeFileName('题库导入问题行-'+Date.now()));
  }

  async function runImport() {
    if (!analysis?.items.length) return toast.error('没有可导入的题目');
    if (mode === 'replace' && confirmReplace.trim() !== '覆盖题库') return toast.error('请输入「覆盖题库」确认');
    setBusy(true); setProgress(0); setResult(null);
    const defaults = {subject:subject.trim(),level:level.trim()};
    const items = analysis.items;
    const total = items.length;
    const summary: Result = {added:0,updated:0,skipped:analysis.duplicates,errors:[...analysis.errors]};
    try {
      if (mode === 'replace') {
        const response: any = await api('/api/questions/import','POST',{items,mode,dedupe:'allow',defaults,dryRun:false},60000);
        summary.added = response.added || 0;
        summary.updated = response.updated || 0;
        summary.skipped = response.skipped || 0;
        summary.backupId = response.backupId || '';
        summary.rolledBack = !!response.rolledBack;
        (response.errors || []).forEach((item: any) => summary.errors.push({row:item.row,message:item.message}));
        setProgress(100);
      } else {
        for (let offset = 0; offset < total; offset += BATCH_SIZE) {
          const chunk = items.slice(offset,offset + BATCH_SIZE);
          const sourceRows = analysis.itemRows.slice(offset,offset + BATCH_SIZE);
          try {
            const response: any = await api('/api/questions/import','POST',{items:chunk,mode,dedupe,defaults,dryRun:false},30000);
            summary.added += response.added || 0;
            summary.updated += response.updated || 0;
            summary.skipped += response.skipped || 0;
            (response.errors || []).forEach((item: any) => summary.errors.push({row:sourceRows[(item.row || 1) - 1] || item.row,message:item.message}));
          } catch (batchError) {
            for (let index = 0; index < chunk.length; index++) {
              try {
                const response: any = await api('/api/questions/import','POST',{items:[chunk[index]],mode,dedupe,defaults,dryRun:false},20000);
                summary.added += response.added || 0;
                summary.updated += response.updated || 0;
                summary.skipped += response.skipped || 0;
                (response.errors || []).forEach((item: any) => summary.errors.push({row:sourceRows[index] || item.row,message:item.message}));
              } catch (itemError) {
                summary.errors.push({row:sourceRows[index] || offset + index + 1,message:errorText(itemError)});
              }
            }
          }
          setProgress(Math.round(Math.min(total,offset + chunk.length) / total * 100));
        }
      }
      setResult(summary);
      onImported();
      if (!summary.errors.length) toast.success(`导入完成：新增 ${summary.added} 题，更新 ${summary.updated} 题`);
    } catch (error: any) {
      toast.error(error?.message || '导入失败');
    } finally {
      setBusy(false);
    }
  }

  const preview = analysis?.items.slice(0,12) || [];
  const canImport = !!analysis?.items.length && !busy && (mode !== 'replace' || (confirmReplace.trim() === '覆盖题库' && analysis.errors.length === 0));

  return <Dialog open={open} onOpenChange={(value) => { if (!value && !busy) onClose(); }}>
    <DialogContent className="flex max-h-[92svh] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl max-sm:top-0 max-sm:left-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0">
      <DialogHeader className="border-b px-5 py-4 text-left"><DialogTitle>导入题库</DialogTitle><DialogDescription>支持 Excel、CSV 和 JSON；导入前会先预览和校验，有问题的行可以单独下载。</DialogDescription></DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {result ? <div className="space-y-4">
          <div className="rounded-xl border border-green-600/30 bg-green-600/5 p-4">
            <h3 className="flex items-center gap-2 font-semibold"><CheckCircle2 className="size-5 text-green-600"/>导入完成</h3>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
              <div className="rounded-lg bg-background p-2"><b className="block text-lg">{result.added}</b><span className="text-xs text-muted-foreground">新增</span></div>
              <div className="rounded-lg bg-background p-2"><b className="block text-lg">{result.updated}</b><span className="text-xs text-muted-foreground">更新</span></div>
              <div className="rounded-lg bg-background p-2"><b className="block text-lg">{result.skipped}</b><span className="text-xs text-muted-foreground">跳过重复</span></div>
            </div>
            {result.backupId && <p className="mt-3 text-xs text-muted-foreground">覆盖前已自动备份：<span className="font-mono">{result.backupId}</span></p>}
            {result.rolledBack && <p className="mt-3 rounded-lg bg-destructive/10 p-2 text-xs text-destructive">存在错误行，覆盖已回滚，原题库未改变。</p>}
          </div>
          {!!result.errors.length && <div className="rounded-xl border p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium text-destructive"><AlertCircle className="size-4"/>有 {result.errors.length} 行未导入</div>
            <div className="max-h-52 space-y-1 overflow-y-auto text-xs">{result.errors.slice(0,50).map((item,index) => <div key={index} className="rounded bg-secondary/60 px-2 py-1"><b>第 {item.row} 行</b>：{item.message}</div>)}</div>
          </div>}
        </div> : <>
          <div className="mb-4 flex gap-1 rounded-lg bg-secondary/60 p-1">
            <button type="button" className={'flex-1 rounded-md px-3 py-1.5 text-sm '+(source==='file'?'bg-background font-medium shadow-sm':'text-muted-foreground')} onClick={()=>{setSource('file');setJsonItems(null);}}><Upload className="mr-1 inline size-4"/>文件</button>
            <button type="button" className={'flex-1 rounded-md px-3 py-1.5 text-sm '+(source==='json'?'bg-background font-medium shadow-sm':'text-muted-foreground')} onClick={chooseJsonSource}><ClipboardPaste className="mr-1 inline size-4"/>粘贴 JSON</button>
          </div>

          {source === 'file' ? <>
            <div className="rounded-xl border border-dashed p-5 text-center">
              <FileSpreadsheet className="mx-auto mb-2 size-8 text-muted-foreground"/>
              <p className="text-sm font-medium">选择或拖拽题库文件</p>
              <p className="mt-1 text-xs text-muted-foreground">支持 .xlsx、.csv、.json，单次最多 5000 题、4MB</p>
              <input id="bank-import-file" type="file" accept=".xlsx,.csv,.json,.txt" className="sr-only" onChange={(event)=>{chooseFile(event.target.files?.[0]);event.currentTarget.value='';}}/>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" onClick={()=>document.getElementById('bank-import-file')?.click()}><Upload/>选择文件</Button>
                <Button size="sm" variant="ghost" onClick={()=>downloadTemplate('xlsx')}><Download/>下载 Excel 模板</Button>
                <Button size="sm" variant="ghost" onClick={()=>downloadTemplate('csv')}><Download/>下载 CSV 模板</Button>
              </div>
              {fileName && <p className="mt-3 truncate text-xs text-muted-foreground">{fileName}{sheetName ? ' · '+sheetName : ''}</p>}
            </div>
            {sheets.length > 1 && <div className="mt-3 flex items-center gap-2 text-xs"><span className="text-muted-foreground">工作表</span><select className="h-8 rounded-lg border bg-background px-2" value={sheetName} onChange={(event)=>{const index=sheets.findIndex((sheet)=>sheet.name===event.target.value);selectSheet(sheets,index);}}>{sheets.map((sheet)=><option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}</select></div>}
          </> : <>
            <div className="mb-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={()=>parseJson()}><ClipboardPaste/>解析 JSON</Button><Button size="sm" variant="ghost" onClick={()=>setJsonText('')}>清空</Button></div>
            <Textarea aria-label="题库 JSON" rows={9} placeholder='粘贴 [{"type":"single","q":"题干","a":["A","B"],"k":0}] 或 {"items":[...]}' value={jsonText} onChange={(event)=>setJsonText(event.target.value)}/>
          </>}

          {fileError && <p role="alert" className="mt-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{fileError}</p>}

          {analysis && <>
            <div className="mt-4 grid grid-cols-2 gap-2 text-center text-sm sm:grid-cols-4">
              <div className="rounded-lg border p-2"><b className="block text-lg">{analysis.total}</b><span className="text-xs text-muted-foreground">数据行</span></div>
              <div className="rounded-lg border p-2"><b className="block text-lg text-green-700 dark:text-green-400">{analysis.items.length}</b><span className="text-xs text-muted-foreground">可导入</span></div>
              <div className="rounded-lg border p-2"><b className="block text-lg text-amber-700 dark:text-amber-400">{analysis.duplicates}</b><span className="text-xs text-muted-foreground">重复跳过</span></div>
              <div className="rounded-lg border p-2"><b className="block text-lg text-destructive">{analysis.errors.length}</b><span className="text-xs text-muted-foreground">问题行</span></div>
            </div>
            {!!analysis.errors.length && <div className="mt-3 rounded-xl border p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-destructive"><AlertCircle className="size-4"/>问题行（只跳过这些行）<Button size="sm" variant="ghost" className="ml-auto" onClick={downloadProblems}>下载问题行</Button></div>
              <div className="mt-2 max-h-36 space-y-1 overflow-y-auto text-xs">{analysis.errors.slice(0,20).map((item,index)=><div key={index} className="rounded bg-secondary/60 px-2 py-1"><b>第 {item.row} 行</b>：{item.message}</div>)}</div>
            </div>}
            {preview.length > 0 && <div className="mt-3 overflow-hidden rounded-xl border">
              <div className="border-b bg-secondary/50 px-3 py-2 text-xs font-medium">预览（前 {preview.length} 题）</div>
              <div className="max-h-56 divide-y overflow-y-auto">{preview.map((item,index)=><div key={index} className="px-3 py-2 text-xs"><div className="flex items-center gap-2"><span className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{TYPE_LABELS[item.type]||'单选'}</span><span className="truncate text-muted-foreground">{item.subject||'—'}{item.level?' · '+item.level:''}</span>{item.enabled===false&&<span className="text-amber-700">暂停</span>}</div><p className="mt-1 line-clamp-2 text-sm">{item.q}</p></div>)}</div>
            </div>}

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div><Label>导入方式</Label><select className="mt-1.5 h-9 w-full rounded-lg border bg-background px-3 text-sm" value={mode} onChange={(event)=>setMode(event.target.value as Mode)}><option value="append">追加新增（推荐）</option><option value="upsert">按 ID 更新（无 ID 则新增）</option><option value="replace">覆盖全部（先自动备份）</option></select></div>
              <div><Label>重复题干</Label><select className="mt-1.5 h-9 w-full rounded-lg border bg-background px-3 text-sm" value={mode==='append'?dedupe:'allow'} disabled={mode!=='append'} onChange={(event)=>setDedupe(event.target.value as Dedupe)}><option value="skip">跳过（默认）</option><option value="update">更新已有题目</option><option value="allow">照常新增</option></select></div>
              <div><Label>默认科目（补空）</Label><Input className="mt-1.5" value={subject} onChange={(event)=>setSubject(event.target.value)} placeholder="例如 数学"/></div>
              <div><Label>默认年级（补空）</Label><Input className="mt-1.5" value={level} onChange={(event)=>setLevel(event.target.value)} placeholder="例如 五年级"/></div>
            </div>

            {mode === 'replace' && <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-xs leading-6 text-destructive">覆盖会删除当前全部 {questions.length} 题，然后导入本次题目。系统会先自动备份，可在「备份」中恢复。</p>
              {!!analysis.errors.length && <p className="mt-1 text-xs font-medium text-destructive">还有 {analysis.errors.length} 个问题行，请先修正后再覆盖。</p>}
              <Input className="mt-2" value={confirmReplace} onChange={(event)=>setConfirmReplace(event.target.value)} placeholder="输入：覆盖题库"/>
            </div>}
          </>}
        </>}
      </div>
      <DialogFooter className="border-t px-5 py-3">
        {result ? <Button onClick={onClose}>完成</Button> : <>
          <Button variant="outline" onClick={onClose} disabled={busy}>取消</Button>
          <Button onClick={runImport} disabled={!canImport}>{busy?<><Loader2 className="animate-spin"/>导入中 {progress}%</>:<>导入 {analysis?.items.length||0} 题</>}</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
