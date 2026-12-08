import { QuestionItem, QuestionOption, QuestionStatement, QuestionType } from '../types';

export function getQuestionTypeLabel(type?: QuestionType | string): string {
  switch (type) {
    case 'pgk_mcma':
      return 'PGK MCMA';
    case 'pgk_kategori':
      return 'PGK Kategori';
    case 'isian':
      return 'Isian Singkat';
    case 'uraian':
      return 'Uraian';
    case 'pilihan_ganda':
    default:
      return 'Pilihan Ganda (PG)';
  }
}

export function getQuestionTypeBadgeClass(type?: QuestionType | string): string {
  switch (type) {
    case 'pgk_mcma':
      return 'bg-purple-950/70 border-purple-700/60 text-purple-300';
    case 'pgk_kategori':
      return 'bg-cyan-950/70 border-cyan-700/60 text-cyan-300';
    case 'isian':
      return 'bg-amber-950/70 border-amber-700/60 text-amber-300';
    case 'uraian':
      return 'bg-rose-950/70 border-rose-700/60 text-rose-300';
    case 'pilihan_ganda':
    default:
      return 'bg-indigo-950/70 border-indigo-700/60 text-indigo-300';
  }
}

export function getCategoryLabels(q?: Partial<QuestionItem> | null): string[] {
  const raw = Array.isArray(q?.categoryLabels)
    ? q!.categoryLabels.map((l) => String(l || '').trim()).filter(Boolean)
    : [];
  if (raw.length >= 2) {
    return raw.slice(0, 2);
  }
  const stmts = Array.isArray(q?.statements) ? q!.statements : [];
  const inferred = Array.from(
    new Set(stmts.map((s) => String(s?.correctCategory || '').trim()).filter(Boolean))
  );
  if (inferred.length >= 2) {
    return inferred.slice(0, 2);
  }
  if (inferred.length === 1) {
    const first = inferred[0].toLowerCase();
    if (first === 'sesuai') return ['Sesuai', 'Tidak Sesuai'];
    if (first === 'tidak sesuai') return ['Sesuai', 'Tidak Sesuai'];
    if (first === 'setuju') return ['Setuju', 'Tidak Setuju'];
    if (first === 'tidak setuju') return ['Setuju', 'Tidak Setuju'];
  }
  return ['Benar', 'Salah'];
}

export function formatStatementsSummary(statements?: QuestionStatement[]): string {
  if (!Array.isArray(statements) || statements.length === 0) return '';
  return statements
    .map((st, idx) => `${idx + 1}: ${String(st?.correctCategory || '-').trim()}`)
    .join(', ');
}

export function parseMcmaKeys(
  rawAnswer: string,
  options?: QuestionOption[]
): string[] {
  const validKeys = new Set(
    (options && options.length > 0
      ? options.map((o) => String(o.key || '').trim().toUpperCase())
      : ['A', 'B', 'C', 'D', 'E']
    ).filter(Boolean)
  );

  const raw = String(rawAnswer || '').trim();
  if (!raw) return [];

  // Direct text match against full option text first
  if (Array.isArray(options) && options.length > 0) {
    const exactTextOpt = options.find(
      (o) => o.text.trim().toUpperCase() === raw.toUpperCase()
    );
    if (exactTextOpt) {
      return [exactTextOpt.key.trim().toUpperCase()];
    }
  }

  // Split by comma, semicolon, slash, ampersand, "dan", or whitespace
  const parts = raw
    .split(/[,;/&\n]+|\bdan\b/i)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);

  const keys: string[] = [];
  for (const part of parts) {
    const letterMatch = part.match(/^([A-E])(?:\.|\)|:|\s|$)/);
    if (letterMatch && validKeys.has(letterMatch[1])) {
      if (!keys.includes(letterMatch[1])) keys.push(letterMatch[1]);
      continue;
    }
    if (Array.isArray(options)) {
      const byText = options.find((o) => o.text.trim().toUpperCase() === part);
      if (byText) {
        const k = byText.key.trim().toUpperCase();
        if (!keys.includes(k)) keys.push(k);
      }
    }
  }

  return keys.sort();
}

export function isOptionCorrect(opt: QuestionOption, q: QuestionItem): boolean {
  const keyNorm = String(opt.key || '').trim().toUpperCase();
  const textNorm = String(opt.text || '').trim().toUpperCase();
  const ansNorm = String(q.correctAnswer || '').trim().toUpperCase();
  if (!ansNorm) return false;

  if (q.type === 'pgk_mcma') {
    const selectedKeys = parseMcmaKeys(ansNorm, q.options);
    return selectedKeys.includes(keyNorm);
  }

  return (
    keyNorm === ansNorm ||
    textNorm === ansNorm ||
    ansNorm.startsWith(`${keyNorm}.`)
  );
}

export function parseCategoryAnswerMap(rawAnswer?: string): Record<number, string> {
  if (!rawAnswer) return {};
  try {
    const parsed = JSON.parse(rawAnswer);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: Record<number, string> = {};
      Object.entries(parsed).forEach(([k, v]) => {
        const idx = Number(k);
        if (Number.isInteger(idx) && idx >= 0 && typeof v === 'string' && v.trim()) {
          result[idx] = v.trim();
        }
      });
      return result;
    }
  } catch {
    // Fallback parsing e.g. "1: Benar, 2: Salah"
  }
  const fallback: Record<number, string> = {};
  const parts = String(rawAnswer).split(/[,;\n]+/);
  for (const part of parts) {
    const m = part.trim().match(/^(\d+)\s*[:.\-]\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]) - 1;
      if (idx >= 0) fallback[idx] = m[2].trim();
    }
  }
  return fallback;
}

export function isQuestionAnswered(q: QuestionItem, rawAnswer?: string): boolean {
  const val = String(rawAnswer || '').trim();
  if (!val) return false;
  if (q.type === 'pgk_kategori') {
    const stmts = Array.isArray(q.statements) ? q.statements : [];
    const ansMap = parseCategoryAnswerMap(val);
    if (stmts.length === 0) return Object.keys(ansMap).length > 0;
    return stmts.every((_, idx) => Boolean(ansMap[idx]));
  }
  if (q.type === 'pgk_mcma') {
    return parseMcmaKeys(val, q.options).length > 0;
  }
  return true;
}

export function scoreQuestionItem(q: QuestionItem, rawStudentAnswer?: string): number {
  const qPts = Number(q.points) || 10;
  const studentRaw = String(rawStudentAnswer || '').trim();
  if (!studentRaw) return 0;

  if (q.type === 'pgk_mcma') {
    const expectedKeys = parseMcmaKeys(q.correctAnswer, q.options);
    const studentKeys = parseMcmaKeys(studentRaw, q.options);
    if (expectedKeys.length === 0 || studentKeys.length === 0) return 0;

    const expectedSet = new Set(expectedKeys);
    let correctPicked = 0;
    let wrongPicked = 0;
    for (const k of studentKeys) {
      if (expectedSet.has(k)) correctPicked += 1;
      else wrongPicked += 1;
    }
    if (correctPicked === expectedSet.size && wrongPicked === 0) {
      return qPts;
    }
    // Proportional partial credit only if student did not pick wrong distractors
    if (wrongPicked === 0 && correctPicked > 0) {
      return Math.round((correctPicked / expectedSet.size) * qPts);
    }
    return 0;
  }

  if (q.type === 'pgk_kategori') {
    const stmts = Array.isArray(q.statements) ? q.statements : [];
    if (stmts.length === 0) return 0;
    const studentMap = parseCategoryAnswerMap(studentRaw);
    let matched = 0;
    stmts.forEach((st, idx) => {
      const expectedCat = String(st.correctCategory || '').trim().toLowerCase();
      const pickedCat = String(studentMap[idx] || '').trim().toLowerCase();
      if (expectedCat && pickedCat && expectedCat === pickedCat) {
        matched += 1;
      }
    });
    if (matched === stmts.length) return qPts;
    if (matched > 0) return Math.round((matched / stmts.length) * qPts);
    return 0;
  }

  const studentAns = studentRaw.toUpperCase();
  const expectedAns = String(q.correctAnswer || '').trim().toUpperCase();
  if (!expectedAns) return 0;

  if (q.type === 'pilihan_ganda' && Array.isArray(q.options) && q.options.length > 0) {
    const matchedOpt = q.options.find((o) => String(o?.key || '').trim().toUpperCase() === studentAns);
    const optText = matchedOpt ? String(matchedOpt?.text || '').trim().toUpperCase() : '';
    if (
      studentAns === expectedAns ||
      (optText && optText === expectedAns) ||
      expectedAns.startsWith(`${studentAns}.`)
    ) {
      return qPts;
    }
    return 0;
  }

  return studentAns === expectedAns ? qPts : 0;
}

export function formatQuestionForGasBridge(q: QuestionItem): {
  type: 'choice' | 'essay';
  question: string;
  options: string[];
  answer: number;
} {
  const cleanQuestion = String(q.question || '')
    .replace(/^[\s\u00A0]*(?:undefined\s*\.?\s*|\.+\s+|(?:no\.?\s*)?\d{1,3}[\.\)\-:]\s+)+/i, '')
    .trim();
  const basePrompt = q.stimulus ? `${q.stimulus}\n\n${cleanQuestion}` : cleanQuestion;

  if (q.type === 'pilihan_ganda') {
    const optionsArray = (q.options || []).map((o) => `${o.key}. ${o.text}`);
    const ansNorm = String(q.correctAnswer || '').trim().toUpperCase();
    let correctIndex = (q.options || []).findIndex((o) => {
      const keyNorm = o.key.trim().toUpperCase();
      const textNorm = o.text.trim().toUpperCase();
      return (
        ansNorm !== '' &&
        (keyNorm === ansNorm || textNorm === ansNorm || ansNorm.startsWith(`${keyNorm}.`))
      );
    });
    if (correctIndex === -1) correctIndex = 0;
    return {
      type: optionsArray.length >= 2 ? 'choice' : 'essay',
      question: basePrompt,
      options: optionsArray,
      answer: correctIndex,
    };
  }

  if (q.type === 'pgk_mcma') {
    const optsText = (q.options || []).map((o) => `${o.key}. ${o.text}`).join('\n');
    return {
      type: 'essay',
      question: `[PGK MCMA - Pilih lebih dari satu jawaban yang benar]\n${basePrompt}${
        optsText ? `\n\nPilihan:\n${optsText}` : ''
      }`,
      options: [],
      answer: 0,
    };
  }

  if (q.type === 'pgk_kategori') {
    const labels = getCategoryLabels(q);
    const stmtsText = (q.statements || [])
      .map((s, i) => `${i + 1}. ${s.text}`)
      .join('\n');
    return {
      type: 'essay',
      question: `[PGK Kategori - Tentukan ${labels.join(' / ')} untuk setiap pernyataan]\n${basePrompt}${
        stmtsText ? `\n\nPernyataan:\n${stmtsText}` : ''
      }`,
      options: [],
      answer: 0,
    };
  }

  return {
    type: 'essay',
    question: basePrompt,
    options: [],
    answer: 0,
  };
}
