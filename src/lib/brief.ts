import { SECTIONS } from '../data/questions';
import type { FormAnswers, IntakePayload, Lang, LogoAnalysis, Question, QuestionCondition } from './types';

export interface MissingFieldLocation {
  id: string;
  label: string;
  sectionIndex: number;
  sectionCode: string;
  sectionTitle: string;
}

export function cleanControlChars(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

export function isConditionMet(cond: QuestionCondition | undefined, answers: FormAnswers): boolean {
  if (!cond) return true;
  const val = answers[cond.field];
  if (cond.equals) {
    return typeof val === 'string' && cond.equals.includes(val);
  }
  if (cond.includes) {
    if (Array.isArray(val)) return cond.includes.some((t) => val.includes(t));
    if (typeof val === 'string') return cond.includes.includes(val);
    return false;
  }
  return true;
}

export function getVisibleSections(answers: FormAnswers) {
  return SECTIONS.filter((s) => isConditionMet(s.showWhen, answers));
}

export function getVisibleQuestions(answers: FormAnswers): Question[] {
  return getVisibleSections(answers).flatMap((s) =>
    s.questions.filter((q) => isConditionMet(q.showWhen, answers)),
  );
}

export function hasAnswer(val: FormAnswers[string] | undefined): boolean {
  if (Array.isArray(val)) return val.length > 0;
  return typeof val === 'string' && val.trim().length > 0;
}

export function computeCompletion(answers: FormAnswers) {
  const qs = getVisibleQuestions(answers);
  const answered = qs.filter((q) => hasAnswer(answers[q.id])).length;
  const missingRequired = qs.filter((q) => q.required && !hasAnswer(answers[q.id]));
  const pct = qs.length === 0 ? 0 : Math.round((answered / qs.length) * 100);
  return { total: qs.length, answered, pct, missingRequired };
}

export function getMissingFieldLocations(answers: FormAnswers, lang: Lang): MissingFieldLocation[] {
  const list: MissingFieldLocation[] = [];
  const sections = getVisibleSections(answers);
  sections.forEach((sec, idx) => {
    sec.questions.forEach((q) => {
      if (isConditionMet(q.showWhen, answers) && q.required && !hasAnswer(answers[q.id])) {
        list.push({
          id: q.id,
          label: q.label[lang],
          sectionIndex: idx,
          sectionCode: sec.code,
          sectionTitle: sec.title[lang],
        });
      }
    });
  });
  return list;
}

function formatAnswerHuman(q: Question, raw: FormAnswers[string] | undefined, lang: Lang): string {
  if (!hasAnswer(raw) || raw === undefined) return '-';
  if (Array.isArray(raw)) {
    return raw
      .map((v) => cleanControlChars(String(q.options?.find((o) => o.value === v)?.label[lang] ?? v)))
      .join(' · ');
  }
  if (q.options) {
    return cleanControlChars(String(q.options.find((o) => o.value === raw)?.label[lang] ?? raw));
  }
  return cleanControlChars(String(raw));
}

export function buildReferenceCode(answers: FormAnswers): string {
  const existing = typeof answers.project_ref === 'string'
    ? cleanControlChars(answers.project_ref).trim().replace(/[^A-Za-z0-9_.\-]/g, '').slice(0, 48)
    : '';
  if (existing) return existing;
  const nameRaw = String(answers.company_name_en || answers.company_name_ar || 'CLIENT');
  const slug = nameRaw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 5) || 'CLNT';
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `DJET-BRF-${slug}-${date}`;
}

export function buildPayload(answers: FormAnswers, lang: Lang, logo: LogoAnalysis | null): IntakePayload {
  const sanitizedAnswers: FormAnswers = {};
  for (const [k, v] of Object.entries(answers)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (Array.isArray(v)) {
      sanitizedAnswers[k] = v.map((item) => cleanControlChars(String(item)).slice(0, 200));
    } else if (typeof v === 'string') {
      sanitizedAnswers[k] = cleanControlChars(v).slice(0, 4000);
    }
  }

  return {
    schemaVersion: '1.0.0',
    provider: 'DJET Systems',
    meta: {
      reference: buildReferenceCode(sanitizedAnswers),
      submittedAt: new Date().toISOString(),
      language: lang,
      sourceUrl: typeof window !== 'undefined' ? window.location.origin + window.location.pathname : '',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 200) : '',
    },
    answers: sanitizedAnswers,
    logoAnalysis: logo
      ? {
          fileName: logo.fileName,
          fileType: logo.fileType,
          fileSizeKb: logo.fileSizeKb,
          width: logo.width,
          height: logo.height,
          swatches: logo.swatches,
        }
      : null,
  };
}

export function generateMarkdownBrief(answers: FormAnswers, lang: Lang, logo: LogoAnalysis | null): string {
  const ref = buildReferenceCode(answers);
  const comp = cleanControlChars(
    String(answers.company_name_en || answers.company_name_ar || (lang === 'ar' ? 'عميل جديد' : 'New Client')),
  ).slice(0, 160);
  const lines: string[] = [];

  lines.push(`# DJET Systems · Client Discovery Brief`);
  lines.push('');
  lines.push(`- **Client:** ${comp}`);
  lines.push(`- **Reference:** \`${ref}\``);
  lines.push(`- **Generated:** ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  lines.push(`- **Language:** ${lang.toUpperCase()}`);
  lines.push('');

  if (logo) {
    lines.push(`## Logo Analysis & Extracted Palette`);
    lines.push('');
    lines.push(`- **File:** \`${logo.fileName}\` (${logo.fileType}, ${logo.width}x${logo.height}px, ${logo.fileSizeKb} KB)`);
    if (logo.swatches.length > 0) {
      lines.push('');
      lines.push(`| Hex | Share | Contrast on Bone (#F2F0EA) | Contrast on Ink (#0A0A0A) |`);
      lines.push(`| :--- | :---: | :---: | :---: |`);
      for (const sw of logo.swatches) {
        lines.push(`| \`${sw.hex}\` | ${sw.pct}% | ${sw.contrastOnLight}:1 | ${sw.contrastOnDark}:1 |`);
      }
    }
    lines.push('');
  }

  for (const section of getVisibleSections(answers)) {
    const visibleQs = section.questions.filter((q) => isConditionMet(q.showWhen, answers) && hasAnswer(answers[q.id]));
    if (visibleQs.length === 0) continue;
    lines.push(`## ${section.code} · ${section.title[lang]}`);
    lines.push('');
    for (const q of visibleQs) {
      const val = formatAnswerHuman(q, answers[q.id], lang).replace(/\n/g, '  \n  ');
      lines.push(`- **${q.label[lang]}:** ${val}`);
    }
    lines.push('');
  }

  lines.push(`---`);
  lines.push(`*Prepared via DJET Systems Discovery Portal (\`intake.djet.online\`). Permanence by Design.*`);
  return lines.join('\n');
}

export function generatePlainSummary(answers: FormAnswers, lang: Lang, logo: LogoAnalysis | null): string {
  const ref = buildReferenceCode(answers);
  const comp = cleanControlChars(String(answers.company_name_en || answers.company_name_ar || 'Client')).slice(0, 160);
  const lines = [
    `DJET Systems Discovery Brief [${ref}]`,
    `Client: ${comp}`,
    `Contact: ${cleanControlChars(String(answers.contact_name || ''))} (${cleanControlChars(String(answers.contact_email || ''))} / ${cleanControlChars(String(answers.contact_phone || ''))})`,
    `Sector: ${cleanControlChars(String(answers.sector || ''))}`,
    `Scope: ${Array.isArray(answers.project_types) ? answers.project_types.join(', ') : ''}`,
    `Theme: ${cleanControlChars(String(answers.surface_theme || ''))} | Languages: ${cleanControlChars(String(answers.languages || ''))}`,
    `Timeline: ${cleanControlChars(String(answers.launch_timeline || ''))} | Budget: ${cleanControlChars(String(answers.budget_band || ''))}`,
  ];
  if (logo?.swatches?.length) {
    lines.push(`Extracted Logo Palette: ${logo.swatches.map((s) => s.hex).join(', ')}`);
  }
  if (hasAnswer(answers.drive_link)) {
    lines.push(`Assets Folder: ${cleanControlChars(String(answers.drive_link))}`);
  }
  lines.push('');
  lines.push(generateMarkdownBrief(answers, lang, logo));
  return lines.join('\n');
}
