import type {RawRow} from './bankImport';

export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export interface SheetRows {
  name: string;
  rows: RawRow[];
}

export function detectDelimiter(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim()).slice(0, 5);
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  for (const line of lines) {
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (!quoted && ch in counts) counts[ch]++;
    }
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

export function decodeBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch {}
  for (const encoding of ['gb18030', 'gbk']) {
    try { return new TextDecoder(encoding).decode(bytes); } catch {}
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function parseCsv(text: string, delimiter?: string): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  const separator = delimiter || detectDelimiter(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === separator) { row.push(field); field = ''; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  while (rows.length && rows[rows.length - 1].every((cell) => cell.trim() === '')) rows.pop();
  return rows;
}

export async function readWorkbook(data: ArrayBuffer): Promise<SheetRows[]> {
  if (data.byteLength > MAX_FILE_BYTES) throw new Error('文件超过 4MB，请拆分后导入');
  let module: any;
  try {
    module = await import('read-excel-file/universal');
  } catch {
    throw new Error('Excel 解析组件加载失败，请刷新页面后重试');
  }
  const readAll = module.default || module.readXlsxFile;
  if (typeof readAll !== 'function') throw new Error('Excel 解析组件不可用');
  let sheets: any[];
  try {
    sheets = await readAll(data, {parseNumber: (value: string) => value});
  } catch (error: any) {
    if (error?.name === 'InvalidInputError') {
      switch (error.code) {
        case 'XLS_FILE_NOT_SUPPORTED': throw new Error('不支持旧版 .xls 文件，请另存为 .xlsx 或 CSV');
        case 'FILE_NOT_SUPPORTED': throw new Error('文件格式不支持，请选择 .xlsx 或 .csv');
        case 'INVALID_ZIP': throw new Error('文件已损坏，或不是有效的 .xlsx 文件');
        case 'NO_DATA': throw new Error('文件是空的');
        default: throw new Error('无法读取该文件（' + (error.code || 'unknown') + '）');
      }
    }
    if (error?.name === 'InvalidSpreadsheetError') throw new Error('Excel 内容异常（可能已加密或损坏），请取消密码或另存后重试');
    throw new Error('读取 Excel 失败：' + (error?.message || error?.name || String(error)));
  }
  return (sheets || []).map((sheet: any) => ({
    name: String(sheet?.sheet ?? sheet?.name ?? 'Sheet'),
    rows: (sheet?.data ?? sheet?.rows ?? []) as RawRow[],
  }));
}

function protectCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

function csvCell(value: unknown): string {
  const text = protectCell(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function downloadJson(data: unknown, name: string): void {
  downloadBlob(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json;charset=utf-8'}), name);
}

export function downloadCsv(rows: unknown[][], name: string): void {
  const text = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  downloadBlob(new Blob([text], {type: 'text/csv;charset=utf-8'}), name);
}

export async function downloadXlsx(sheets: {name: string; rows: unknown[][]; widths?: number[]}[], name: string): Promise<void> {
  let module: any;
  try {
    module = await import('write-excel-file/browser');
  } catch {
    throw new Error('Excel 导出组件加载失败，请刷新页面后重试');
  }
  const writeXlsxFile = module.default || module.writeXlsxFile;
  const payload = sheets.map((sheet) => ({
    sheet: sheet.name,
    data: sheet.rows.map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))),
    columns: sheet.widths?.map((width) => ({width})),
  }));
  const result = await writeXlsxFile(payload);
  const blob = await result.toBlob();
  downloadBlob(blob, name);
}

export function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|\r\n]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || '题库';
}
