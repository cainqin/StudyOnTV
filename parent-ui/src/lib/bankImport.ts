export type CellValue = string | number | boolean | Date | null | undefined;
export type RawRow = CellValue[];
export type QuestionItem = Record<string, any>;

export interface ImportDefaults {
  subject?: string;
  level?: string;
}

export interface RowProblem {
  row: number;
  message: string;
  raw?: string;
}

export interface AnalyzeOptions {
  defaults?: ImportDefaults;
  existingStems?: Map<string, string>;
  dedupe?: 'skip' | 'update' | 'allow';
}

export interface AnalyzeResult {
  items: QuestionItem[];
  itemRows: number[];
  itemUpdated: boolean[];
  errors: RowProblem[];
  duplicates: number;
  blank: number;
  total: number;
  headerRow: number;
}

export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 30;
export const MAX_BYTES = 4 * 1024 * 1024;
export const BATCH_SIZE = 50;

export const EXPORT_HEADERS = [
  '题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E', '选项F', '选项G', '选项H',
  '正确答案', '可接受答案', '参考答案', '评分标准', '科目', '年级', '难度', '解析', '状态', 'ID',
];

type ColumnKey = 'type' | 'q' | 'correct' | 'accepted' | 'modelAnswer' | 'rubric' | 'subject' | 'level' | 'difficulty' | 'tip' | 'status' | 'id';

const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  type: ['题型', '类型', 'type'],
  q: ['题干', '题目', '问题', 'question', 'stem', 'title'],
  correct: ['正确答案', '答案', 'correct', 'answer', 'key'],
  accepted: ['可接受答案', '填空答案', 'answerlist', 'answers', 'accepted'],
  modelAnswer: ['参考答案', 'modelanswer', 'reference', 'referenceanswer'],
  rubric: ['评分标准', '评分', 'rubric', 'scoring'],
  subject: ['科目', '学科', 'subject'],
  level: ['年级', 'level', 'grade'],
  difficulty: ['难度', '星级', 'difficulty', 'stars', 'star'],
  tip: ['解析', '提示', 'tip', 'explanation'],
  status: ['状态', '是否启用', '启用', 'status', 'enabled'],
  id: ['id', '编号', '题目编号', 'questionid'],
};

const TYPE_ALIASES: Record<string, string> = {
  '单选': 'single', '单选题': 'single', 'single': 'single', 'choice': 'single',
  '多选': 'multiple', '多选题': 'multiple', 'multiple': 'multiple', 'multi': 'multiple',
  '判断': 'boolean', '判断题': 'boolean', 'boolean': 'boolean', 'truefalse': 'boolean', 'tf': 'boolean',
  '填空': 'text', '填空题': 'text', 'text': 'text', 'fill': 'text', 'blank': 'text',
  '主观': 'subjective', '主观题': 'subjective', 'subjective': 'subjective', 'essay': 'subjective', '问答': 'subjective', '问答题': 'subjective',
};

const TYPE_LABELS: Record<string, string> = {
  single: '单选', multiple: '多选', boolean: '判断', text: '填空', subjective: '主观题',
};

const CHOICE_TYPES = new Set(['single', 'multiple', 'boolean']);
const OPTION_HEADER = /^(?:选项|option)?([a-h])$/;
const TRUE_WORDS = new Set(['正确', '对', '是', '√', '✓', 't', 'true', '0']);
const FALSE_WORDS = new Set(['错误', '错', '否', '×', '✗', 'x', 'f', 'false', '1']);

function toHalfWidth(value: string): string {
  return value
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ');
}

export function cellText(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const normalized = value.replace(/[\u00a0\u3000]/g, ' ').trim();
    return normalized.length > 1 && normalized.startsWith("'") ? normalized.slice(1) : normalized;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

export function normalizeHeader(value: CellValue): string {
  return toHalfWidth(cellText(value))
    .replace(/[\s\u00a0]+/g, '')
    .replace(/[()（）【】[\]{}：:，,。.;；、_/\\-]/g, '')
    .toLowerCase();
}

export function normalizeStem(value: CellValue): string {
  return cellText(value).replace(/\s+/g, ' ').toLowerCase();
}

export function findHeaderRow(rows: RawRow[], maxScan = 10): number {
  const limit = Math.min(rows.length, maxScan);
  for (let index = 0; index < limit; index++) {
    const titles = (rows[index] || []).map(normalizeHeader);
    if (titles.some((title) => HEADER_ALIASES.q.includes(title))) return index;
  }
  return -1;
}

export interface ColumnMap {
  type: number; q: number; correct: number; accepted: number; modelAnswer: number; rubric: number;
  subject: number; level: number; difficulty: number; tip: number; status: number; id: number;
  options: {index: number; letter: string}[];
}

export function mapColumns(headerRow: RawRow): ColumnMap {
  const map: ColumnMap = {
    type: -1, q: -1, correct: -1, accepted: -1, modelAnswer: -1, rubric: -1,
    subject: -1, level: -1, difficulty: -1, tip: -1, status: -1, id: -1, options: [],
  };
  const keys = Object.keys(HEADER_ALIASES) as ColumnKey[];
  (headerRow || []).forEach((cell, index) => {
    const title = normalizeHeader(cell);
    if (!title) return;
    const option = OPTION_HEADER.exec(title);
    if (option) {
      map.options.push({index, letter: option[1].toUpperCase()});
      return;
    }
    for (const key of keys) {
      if (map[key] >= 0) continue;
      if (HEADER_ALIASES[key].some((alias) => normalizeHeader(alias) === title)) {
        map[key] = index;
        return;
      }
    }
  });
  map.options.sort((a, b) => a.letter.localeCompare(b.letter));
  return map;
}

export function normalizeType(value: CellValue): string | null {
  return TYPE_ALIASES[normalizeHeader(value)] || null;
}

export function parseDifficulty(value: CellValue): number {
  const text = cellText(value);
  if (!text) return 2;
  const stars = (text.match(/[★⭐]/g) || []).length;
  if (stars > 0) return Math.min(5, stars);
  const digits = parseInt(text.replace(/[^\d]/g, ''), 10);
  return digits >= 1 && digits <= 5 ? digits : 2;
}

export function parseChoiceAnswer(value: CellValue): number[] {
  const text = toHalfWidth(cellText(value)).toUpperCase().replace(/[，、;；\s]+/g, ',');
  if (!text) return [];
  const tokens = text.split(',').filter(Boolean);
  const indices: number[] = [];
  for (const token of tokens) {
    if (/^[A-H]$/.test(token)) indices.push(token.charCodeAt(0) - 65);
    else if (/^\d+$/.test(token)) indices.push(parseInt(token, 10) - 1);
    else if (/^[A-H]{2,}$/.test(token)) for (const ch of token) indices.push(ch.charCodeAt(0) - 65);
    else return [];
  }
  return Array.from(new Set(indices)).sort((a, b) => a - b);
}

export function parseBooleanAnswer(value: CellValue): number | null {
  const text = toHalfWidth(cellText(value)).toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  if (TRUE_WORDS.has(text)) return 0;
  if (FALSE_WORDS.has(text)) return 1;
  return null;
}

export function parseTextAnswers(value: CellValue): string[] {
  return cellText(value).split(/[\r\n|]+/).map((item) => item.trim()).filter(Boolean);
}

export function parseEnabled(value: CellValue): boolean {
  const text = normalizeHeader(value);
  if (!text) return true;
  if (['暂停', '停用', '禁用', 'disabled', 'false', '0', '否'].includes(text)) return false;
  return true;
}

function effectiveWidth(row: RawRow): number {
  let width = row.length;
  while (width > 0 && cellText(row[width - 1]) === '') width--;
  return width;
}

function buildQuestion(typeText: string, textAt: (index: number) => string, row: RawRow, columns: ColumnMap, defaults: ImportDefaults): QuestionItem {
  let type = 'single';
  if (typeText) {
    const normalized = normalizeType(typeText);
    if (!normalized) throw new Error('不认识的题型「' + typeText + '」');
    type = normalized;
  }
  const q = textAt(columns.q);
  if (!q) throw new Error('题干不能为空');
  if (q.length > 5000) throw new Error('题干超过 5000 字');

  const item: QuestionItem = {type, q};
  if (CHOICE_TYPES.has(type)) {
    let options: string[] = [];
    if (type === 'boolean') options = ['正确', '错误'];
    else {
      options = columns.options.map((option) => textAt(option.index));
      while (options.length && !options[options.length - 1]) options.pop();
      if (options.some((option) => !option)) throw new Error('选项列中间不能留空，请删除多余的空选项列');
      if (options.length < 2) throw new Error('选择题至少需要 2 个选项');
      if (options.length > 8) throw new Error('选择题最多支持 8 个选项');
    }

    const answerText = textAt(columns.correct);
    if (!answerText) throw new Error(type === 'boolean' ? '请填写判断答案（正确/错误）' : '请填写正确答案');
    if (type === 'boolean') {
      const k = parseBooleanAnswer(row[columns.correct]);
      if (k === null) throw new Error('判断题答案无法识别（可写 正确/错误、√/×、对/错、是/否、T/F、0/1）');
      item.a = options;
      item.k = k;
    } else {
      const indices = parseChoiceAnswer(row[columns.correct]);
      if (!indices.length) throw new Error('正确答案无法识别（单选写 B 或 2，多选写 A,C）');
      for (const index of indices) {
        if (index < 0 || index >= options.length) {
          const letter = index >= 0 ? String.fromCharCode(65 + index) : String(index + 1);
          throw new Error('答案 ' + letter + ' 超出选项范围（共 ' + options.length + ' 个选项）');
        }
      }
      item.a = options;
      if (type === 'multiple') item.correctIndices = indices;
      else {
        if (indices.length !== 1) throw new Error('单选题只能有一个正确答案');
        item.k = indices[0];
      }
    }
  } else if (type === 'text') {
    const answers = parseTextAnswers(row[columns.accepted]);
    if (!answers.length) throw new Error('填空题请填写「可接受答案」');
    item.answers = answers;
  } else {
    const modelAnswer = textAt(columns.modelAnswer);
    const rubric = textAt(columns.rubric);
    if (modelAnswer) item.modelAnswer = modelAnswer;
    if (rubric) item.rubric = rubric;
  }

  item.difficulty = parseDifficulty(columns.difficulty >= 0 ? row[columns.difficulty] : '');
  const tip = textAt(columns.tip);
  if (tip) item.tip = tip;
  item.subject = textAt(columns.subject) || (defaults.subject || '').trim() || '常识';
  item.level = textAt(columns.level) || (defaults.level || '').trim();
  item.enabled = columns.status >= 0 ? parseEnabled(row[columns.status]) : true;
  const id = textAt(columns.id);
  if (id) item.id = id;
  return item;
}

export function itemFromObject(source: any, defaults: ImportDefaults = {}): QuestionItem {
  const item: QuestionItem = Object.assign({}, source);
  const typeText = cellText(item.type);
  if (typeText) {
    const type = normalizeType(typeText);
    if (!type) throw new Error('不认识的题型「' + typeText + '」');
    item.type = type;
  } else item.type = 'single';
  item.q = cellText(item.q ?? item.stem);
  if (!item.q) throw new Error('题干不能为空');
  if (String(item.q).length > 5000) throw new Error('题干超过 5000 字');
  item.difficulty = item.difficulty === undefined ? 2 : Number(item.difficulty);
  if (!Number.isInteger(item.difficulty) || item.difficulty < 1 || item.difficulty > 5) throw new Error('难度需要为 1–5 星');
  item.subject = cellText(item.subject) || (defaults.subject || '').trim() || '常识';
  item.level = cellText(item.level) || (defaults.level || '').trim();
  item.enabled = item.enabled === undefined ? true : parseEnabled(item.enabled);
  const type = item.type;
  if (CHOICE_TYPES.has(type)) {
    const options = type === 'boolean' ? ['正确', '错误'] : (Array.isArray(item.a) ? item.a.map((v: any) => cellText(v)) : []);
    if (options.length < 2 || options.length > 8) throw new Error('选择题需要 2–8 个选项');
    if (options.some((option) => !option)) throw new Error('选项不能为空');
    item.a = options;
    if (type === 'boolean') {
      const k = Number(item.k);
      if (!Number.isInteger(k) || ![0, 1].includes(k)) throw new Error('判断题答案必须为 0 或 1');
      item.k = k;
      delete item.correctIndices;
    } else if (type === 'multiple') {
      const indices = Array.isArray(item.correctIndices) ? item.correctIndices.map(Number) : [];
      if (!indices.length) throw new Error('多选题请填写 correctIndices');
      for (const index of indices) if (!Number.isInteger(index) || index < 0 || index >= options.length) throw new Error('多选题答案下标超出范围');
      item.correctIndices = Array.from(new Set(indices)).sort((a, b) => a - b);
      delete item.k;
    } else {
      const k = Number(item.k);
      if (!Number.isInteger(k) || k < 0 || k >= options.length) throw new Error('单选题答案下标超出范围');
      item.k = k;
      delete item.correctIndices;
    }
  } else if (type === 'text') {
    const answers = Array.isArray(item.answers) ? item.answers.map((v: any) => cellText(v)).filter(Boolean) : [];
    if (!answers.length) throw new Error('填空题需要至少一个可接受答案');
    item.answers = answers;
  } else {
    item.modelAnswer = cellText(item.modelAnswer);
    item.rubric = cellText(item.rubric);
  }
  const id = cellText(item.id);
  if (id) item.id = id; else delete item.id;
  return item;
}

export function analyzeRows(rows: RawRow[], options: AnalyzeOptions = {}): AnalyzeResult {
  const headerRow = findHeaderRow(rows);
  if (headerRow < 0) throw new Error('没有找到表头：第一行需要包含「题干」列，可下载模板参考');
  const columns = mapColumns(rows[headerRow] || []);
  if (columns.q < 0) throw new Error('表头缺少「题干」列');
  if (rows.length - headerRow - 1 > MAX_ROWS) throw new Error('数据超过 ' + MAX_ROWS + ' 行，请拆分文件后分批导入');

  const defaults = options.defaults || {};
  const existing = options.existingStems || new Map<string, string>();
  const dedupe = options.dedupe || 'skip';
  const items: QuestionItem[] = [];
  const itemRows: number[] = [];
  const itemUpdated: boolean[] = [];
  const errors: RowProblem[] = [];
  let duplicates = 0;
  let blank = 0;
  let total = 0;

  for (let index = headerRow + 1; index < rows.length; index++) {
    const row = rows[index] || [];
    if (effectiveWidth(row) > MAX_COLUMNS) {
      errors.push({row: index + 1, message: '列数超过 ' + MAX_COLUMNS + '，请删除多余列'});
      continue;
    }
    if (!row.some((cell) => cellText(cell) !== '')) {
      blank++;
      continue;
    }
    total++;
    const textAt = (column: number) => (column >= 0 && column < row.length ? cellText(row[column]) : '');
    try {
      const item = buildQuestion(textAt(columns.type), textAt, row, columns, defaults);
      const stem = normalizeStem(item.q);
      const known = existing.has(stem);
      const existingId = existing.get(stem) || '';
      if (known && dedupe !== 'allow') {
        if (dedupe === 'skip' || !existingId) { duplicates++; continue; }
        item.id = existingId;
        itemUpdated.push(true);
      } else {
        itemUpdated.push(false);
        existing.set(stem, item.id || '');
      }
      items.push(item);
      itemRows.push(index + 1);
    } catch (error) {
      errors.push({row: index + 1, message: error instanceof Error ? error.message : String(error), raw: row.map((cell) => cellText(cell)).join('\t')});
    }
  }
  return {items, itemRows, itemUpdated, errors, duplicates, blank, total, headerRow};
}

export function analyzeObjects(source: any[], options: AnalyzeOptions = {}): AnalyzeResult {
  if (source.length > MAX_ROWS) throw new Error('数据超过 ' + MAX_ROWS + ' 行，请拆分文件后分批导入');
  const defaults = options.defaults || {};
  const existing = options.existingStems || new Map<string, string>();
  const dedupe = options.dedupe || 'skip';
  const items: QuestionItem[] = [];
  const itemRows: number[] = [];
  const itemUpdated: boolean[] = [];
  const errors: RowProblem[] = [];
  let duplicates = 0;
  let total = 0;
  source.forEach((value, index) => {
    total++;
    try {
      const item = itemFromObject(value, defaults);
      const stem = normalizeStem(item.q);
      const known = existing.has(stem);
      const existingId = existing.get(stem) || '';
      if (known && dedupe !== 'allow') {
        if (dedupe === 'skip' || !existingId) { duplicates++; return; }
        item.id = existingId;
        itemUpdated.push(true);
      } else {
        itemUpdated.push(false);
        existing.set(stem, item.id || '');
      }
      items.push(item);
      itemRows.push(index + 1);
    } catch (error) {
      errors.push({row: index + 1, message: error instanceof Error ? error.message : String(error)});
    }
  });
  return {items, itemRows, itemUpdated, errors, duplicates, blank: 0, total, headerRow: 0};
}

export function answerOf(item: QuestionItem): string {
  if (item.type === 'subjective') return item.modelAnswer || '由家长批改';
  if (item.type === 'text') return (item.answers || []).join(' / ');
  const options = item.type === 'boolean' ? ['正确', '错误'] : (item.a || []);
  if (item.type === 'multiple') return (item.correctIndices || []).map((index: number) => options[index]).join('、');
  return options[item.k] || '';
}

export function itemToRow(item: QuestionItem): string[] {
  const type = item.type || 'single';
  const options = type === 'boolean' ? ['正确', '错误'] : (item.a || []);
  const correct = type === 'boolean'
    ? (item.k === 0 ? '正确' : '错误')
    : type === 'multiple'
      ? (item.correctIndices || []).map((index: number) => String.fromCharCode(65 + index)).join(',')
      : (item.k === undefined ? '' : String.fromCharCode(65 + item.k));
  return [
    TYPE_LABELS[type] || '单选',
    item.q || '',
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (type === 'boolean' ? '' : (options[index] || ''))),
    correct,
    type === 'text' ? (item.answers || []).join('|') : '',
    type === 'subjective' ? (item.modelAnswer || '') : '',
    type === 'subjective' ? (item.rubric || '') : '',
    item.subject || '',
    item.level || '',
    String(item.difficulty || 2),
    item.tip || '',
    item.enabled === false ? '暂停' : '启用',
    item.id || '',
  ];
}
