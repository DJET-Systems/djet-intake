import './styles/main.css';
import {
  buildPayload,
  buildReferenceCode,
  cleanControlChars,
  computeCompletion,
  generateMarkdownBrief,
  generatePlainSummary,
  getMissingFieldLocations,
  getVisibleSections,
  hasAnswer,
  isConditionMet,
} from './lib/brief';
import { analyzeLogoFile } from './lib/palette';
import {
  WHATSAPP_NUMBER,
  hasLiveRelay,
  transmitBrief,
  triggerFileDownload,
} from './lib/submit';
import type { FormAnswers, Lang, LogoAnalysis, Question, Section } from './lib/types';

const STORAGE_KEY = 'djet_intake_draft_v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface AppState {
  lang: Lang;
  langExplicit: boolean;
  answers: FormAnswers;
  logo: LogoAnalysis | null;
  activeStep: number; // 0..visibleSections.length (last = review)
  viewAll: boolean;
  reviewTab: 'summary' | 'markdown' | 'json';
  submitStatus: { kind: 'ok' | 'warn' | 'error'; text: string } | null;
  submitting: boolean;
  honeypot: boolean;
  toast: string | null;
  savedAt: string | null;
  lastSubmitAt: number;
}

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeTextInput(raw: unknown, maxLen: number): string {
  return cleanControlChars(String(raw ?? '')).trim().slice(0, maxLen);
}

function sanitizeAnswersObject(rawObj: unknown): FormAnswers {
  const clean: FormAnswers = {};
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return clean;
  for (const [k, v] of Object.entries(rawObj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k) || !/^[a-z0-9_]{1,64}$/i.test(k)) continue;
    if (Array.isArray(v)) {
      clean[k] = v
        .slice(0, 30)
        .filter((x): x is string => typeof x === 'string')
        .map((x) => cleanControlChars(x).slice(0, 200));
    } else if (typeof v === 'string') {
      clean[k] = cleanControlChars(v).slice(0, 4000);
    }
  }
  return clean;
}

function loadDraft(): Partial<Pick<AppState, 'lang' | 'langExplicit' | 'answers'>> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > 256 * 1024) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || !parsed || Array.isArray(parsed)) return {};
    const langExplicit = parsed.langExplicit === true;
    const lang: Lang | undefined =
      langExplicit && (parsed.lang === 'ar' || parsed.lang === 'en') ? parsed.lang : undefined;
    return {
      lang,
      langExplicit,
      answers: sanitizeAnswersObject(parsed.answers),
    };
  } catch {
    return {};
  }
}

function applyQueryPrefills(answers: FormAnswers): { lang?: Lang; prefilled: boolean } {
  const params = new URLSearchParams(window.location.search);
  let prefilled = false;
  let lang: Lang | undefined;

  const langP = params.get('lang')?.trim().toLowerCase();
  if (langP === 'ar' || langP === 'en') lang = langP;

  const setIfEmpty = (key: string, param: string, pattern?: RegExp, maxLen = 200) => {
    const v = sanitizeTextInput(params.get(param), maxLen);
    if (!v || hasAnswer(answers[key])) return;
    if (pattern && !pattern.test(v)) return;
    answers[key] = v;
    prefilled = true;
  };

  setIfEmpty('company_name_en', 'client', undefined, 160);
  setIfEmpty('company_name_ar', 'client_ar', undefined, 160);
  setIfEmpty('sector', 'sector', /^[a-z0-9_-]{1,40}$/i, 40);
  setIfEmpty('project_ref', 'ref', /^[A-Za-z0-9_.\-]{1,48}$/, 48);
  setIfEmpty('headquarters', 'hq', undefined, 160);
  setIfEmpty('surface_theme', 'theme', /^[a-z0-9_-]{1,32}$/i, 32);
  setIfEmpty('budget_band', 'budget', /^[a-z0-9_-]{1,40}$/i, 40);
  setIfEmpty('domain_name', 'domain', /^[A-Za-z0-9.\-/:]{1,180}$/, 180);

  const scope = sanitizeTextInput(params.get('scope'), 300);
  if (scope && !hasAnswer(answers.project_types)) {
    const validScopes = scope
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[a-z0-9_-]{1,40}$/i.test(s))
      .slice(0, 12);
    if (validScopes.length > 0) {
      answers.project_types = validScopes;
      prefilled = true;
    }
  }

  const langs = sanitizeTextInput(params.get('ui_lang'), 64);
  if (langs && !hasAnswer(answers.languages) && /^[a-z0-9_,-]{1,64}$/i.test(langs)) {
    answers.languages = langs;
    prefilled = true;
  }

  return { lang, prefilled };
}

const initialDraft = loadDraft();
const initialAnswers: FormAnswers = { ...(initialDraft.answers ?? {}) };
const prefill = applyQueryPrefills(initialAnswers);

const state: AppState = {
  lang: prefill.lang ?? initialDraft.lang ?? 'en',
  langExplicit: Boolean(prefill.lang || initialDraft.langExplicit),
  answers: initialAnswers,
  logo: null,
  activeStep: 0,
  viewAll: false,
  reviewTab: 'summary',
  submitStatus: null,
  submitting: false,
  honeypot: false,
  toast: null,
  savedAt: null,
  lastSubmitAt: 0,
};

let toastTimer: number | undefined;
function showToast(msg: string) {
  state.toast = msg;
  render();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toast = null;
    render();
  }, 2400);
}

function persistDraft() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        lang: state.lang,
        langExplicit: state.langExplicit,
        answers: state.answers,
        updatedAt: new Date().toISOString(),
      }),
    );
    state.savedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

function sectionProgress(sec: Section): 'empty' | 'partial' | 'done' {
  const qs = sec.questions.filter((q) => isConditionMet(q.showWhen, state.answers));
  if (qs.length === 0) return 'empty';
  const count = qs.filter((q) => hasAnswer(state.answers[q.id])).length;
  if (count === 0) return 'empty';
  const reqs = qs.filter((q) => q.required);
  if (reqs.length > 0 && reqs.every((q) => hasAnswer(state.answers[q.id])) && count >= Math.ceil(qs.length * 0.6)) {
    return 'done';
  }
  return count === qs.length ? 'done' : 'partial';
}

function t(ar: string, en: string): string {
  return state.lang === 'ar' ? ar : en;
}

function validateBeforeSubmit(): string | null {
  const missing = getMissingFieldLocations(state.answers, state.lang);
  if (missing.length > 0) {
    return t(
      'يرجى إكمال الحقول الإلزامية المشار إليها أولاً.',
      'Complete all highlighted required fields before transmitting.',
    );
  }

  const email = sanitizeTextInput(state.answers.contact_email, 180);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return t(
      'البريد الإلكتروني الرسمي في القسم 01 غير صالح.',
      'Primary email in Section 01 is not a valid address.',
    );
  }

  const drive = sanitizeTextInput(state.answers.drive_link, 500);
  if (drive && !/^https?:\/\//i.test(drive)) {
    return t(
      'رابط مجلد الأصول يجب أن يبدأ بـ https:// أو http://.',
      'Assets link must begin with https:// or http://.',
    );
  }

  return null;
}

function renderQuestion(q: Question): string {
  if (!isConditionMet(q.showWhen, state.answers)) return '';
  const val = state.answers[q.id];
  const strVal = typeof val === 'string' ? val : '';
  const arrVal = Array.isArray(val) ? val : [];
  const label = esc(q.label[state.lang]);
  const help = q.help ? `<p class="field-help">${esc(q.help[state.lang])}</p>` : '';
  const reqMark = q.required ? `<span class="req-star" aria-hidden="true">*</span>` : '';
  const maxBadge =
    q.type === 'checkbox' && q.maxSelect
      ? `<span class="limit-badge">${t(`حتى ${q.maxSelect}`, `max ${q.maxSelect}`)}</span>`
      : '';
  const ph = q.placeholder ? esc(q.placeholder[state.lang]) : '';
  let control = '';

  if (q.type === 'text' || q.type === 'email' || q.type === 'tel' || q.type === 'url') {
    control = `<input
      class="text-input"
      type="${q.type}"
      id="q-${esc(q.id)}"
      data-qid="${esc(q.id)}"
      value="${esc(strVal)}"
      placeholder="${ph}"
      maxlength="${q.type === 'email' ? 180 : 400}"
      ${q.required ? 'required' : ''}
    />`;
  } else if (q.type === 'textarea') {
    control = `<textarea
      class="textarea-input"
      id="q-${esc(q.id)}"
      data-qid="${esc(q.id)}"
      rows="${q.rows ?? 3}"
      placeholder="${ph}"
      maxlength="4000"
      ${q.required ? 'required' : ''}
    >${esc(strVal)}</textarea>`;
  } else if (q.type === 'select') {
    const opts = (q.options ?? [])
      .map(
        (o) =>
          `<option value="${esc(o.value)}" ${strVal === o.value ? 'selected' : ''}>${esc(o.label[state.lang])}</option>`,
      )
      .join('');
    control = `<select class="select-input" id="q-${esc(q.id)}" data-qid="${esc(q.id)}" ${q.required ? 'required' : ''}>
      <option value="">${t('اختر القطاع', 'Select sector')}</option>
      ${opts}
    </select>`;
  } else if (q.type === 'radio') {
    const cards = (q.options ?? [])
      .map((o) => {
        const selected = strVal === o.value;
        return `<label class="opt-row ${selected ? 'selected' : ''}">
          <input type="radio" name="q-${esc(q.id)}" data-qid="${esc(q.id)}" value="${esc(o.value)}" ${selected ? 'checked' : ''} />
          <span class="opt-mark radio" aria-hidden="true"></span>
          <span>${esc(o.label[state.lang])}</span>
        </label>`;
      })
      .join('');
    control = `<div class="options-grid" role="radiogroup" aria-label="${label}">${cards}</div>`;
  } else if (q.type === 'checkbox') {
    const cards = (q.options ?? [])
      .map((o) => {
        const selected = arrVal.includes(o.value);
        return `<label class="opt-row ${selected ? 'selected' : ''}">
          <input type="checkbox" data-qid="${esc(q.id)}" data-max="${q.maxSelect ?? ''}" value="${esc(o.value)}" ${selected ? 'checked' : ''} />
          <span class="opt-mark check" aria-hidden="true"></span>
          <span>${esc(o.label[state.lang])}</span>
        </label>`;
      })
      .join('');
    control = `<div class="options-grid" role="group" aria-label="${label}">${cards}</div>`;
  }

  return `<div class="field ${q.wide || q.type === 'radio' || q.type === 'checkbox' ? 'wide' : ''}">
    <label class="field-label" for="q-${esc(q.id)}">${label}${reqMark}${maxBadge}</label>
    ${help}
    ${control}
  </div>`;
}

function renderLogoLab(): string {
  const logo = state.logo;
  const previews = logo
    ? `<div class="logo-previews">
        <div class="preview-tile white">
          <img src="${esc(logo.previewDataUrl)}" alt="Logo on white" />
          <span class="preview-caption">White #FFFFFF</span>
        </div>
        <div class="preview-tile bone">
          <img src="${esc(logo.previewDataUrl)}" alt="Logo on bone" />
          <span class="preview-caption">Bone #F2F0EA</span>
        </div>
        <div class="preview-tile ink">
          <img src="${esc(logo.previewDataUrl)}" alt="Logo on ink" />
          <span class="preview-caption">Ink #0A0A0A</span>
        </div>
      </div>`
    : '';

  const swatches = logo?.swatches?.length
    ? `<div class="swatches-row">
        ${logo.swatches
          .map(
            (sw) => `<button type="button" class="swatch-card" data-copy-hex="${esc(sw.hex)}" title="${t('نسخ كود اللون', 'Copy hex')}">
              <div class="swatch-color" data-hex="${esc(sw.hex)}"></div>
              <div class="swatch-meta">
                <strong>${esc(sw.hex)} (${sw.pct}%)</strong>
                <span>L ${sw.contrastOnLight}:1 · D ${sw.contrastOnDark}:1</span>
              </div>
            </button>`,
          )
          .join('')}
      </div>`
    : '';

  const metaLine = logo
    ? `<p class="field-help mono logo-meta-line">&#10003; ${esc(logo.fileName)} · ${logo.width}x${logo.height}px · ${logo.fileSizeKb} KB ${t('(تُضاف الألوان تلقائياً للملخص. يرجى إرفاق الملف الأصلي بمجلد Drive)', '(Palette attached to brief. Link original vector asset in Drive below)')}</p>`
    : '';

  return `<div class="logo-lab">
    <div class="logo-lab-head">
      <div>
        <div class="logo-lab-title">
          <span>${t('مختبر استخراج ألوان الشعار (مباشر بالمتصفح)', 'Live Logo Palette &amp; Contrast Extractor')}</span>
          <span class="logo-lab-tag">LOCAL SANDBOX</span>
        </div>
        <p class="logo-lab-sub">${t(
          'ارفع شعار شركتك (PNG / JPG / WebP / SVG) لاستخراج الألوان السائدة فوراً واختبار ظهوره على الخلفية الفاتحة والداكنة. المعالجة محلية 100%.',
          'Load your emblem (PNG, JPEG, WebP, or SVG) to extract dominant hex colors and check contrast on White, Bone, and Ink. Processed 100% locally in memory.',
        )}</p>
      </div>
      <label class="btn-sweep btn-sweep-signal upload-btn">
        <span>${logo ? t('تغيير الشعار', 'Replace Emblem') : t('رفع الشعار للتحليل', 'Upload Emblem')}</span>
        <input type="file" id="logo-file-input" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" />
      </label>
    </div>
    ${previews}
    ${swatches}
    ${metaLine}
  </div>`;
}

function renderSection(sec: Section, index: number, totalSections: number): string {
  const qsHtml = sec.questions.map(renderQuestion).join('');
  const showPrev = !state.viewAll && index > 0;
  const showNext = !state.viewAll;
  const nextLabel =
    index === totalSections - 1
      ? t('مراجعة الملخص وإرسال الطلب &#8592;', 'Review &amp; Transmit &#8594;')
      : t('القسم التالي &#8592;', 'Next Section &#8594;');

  return `<section class="section-block" id="sec-${esc(sec.id)}">
    <div class="section-header">
      <div class="section-code">SECTION ${esc(sec.code)}</div>
      <h2 class="section-title">${esc(sec.title[state.lang])}</h2>
      <p class="section-sub">${esc(sec.subtitle[state.lang])}</p>
    </div>
    ${sec.includeLogoLab ? renderLogoLab() : ''}
    <div class="fields-grid">${qsHtml}</div>
    ${
      !state.viewAll
        ? `<div class="step-controls">
            ${
              showPrev
                ? `<button type="button" class="btn-sweep btn-ghost-outline" data-nav="${index - 1}">${t('&#8594; السابق', '&#8592; Previous')}</button>`
                : `<span></span>`
            }
            ${showNext ? `<button type="button" class="btn-sweep btn-sweep-signal" data-nav="${index + 1}">${nextLabel}</button>` : ''}
          </div>`
        : ''
    }
  </section>`;
}

function renderReviewSection(totalSections: number): string {
  const comp = computeCompletion(state.answers);
  const missingLocs = getMissingFieldLocations(state.answers, state.lang);
  const ref = buildReferenceCode(state.answers);
  const md = generateMarkdownBrief(state.answers, state.lang, state.logo);
  const payload = buildPayload(state.answers, state.lang, state.logo);
  const jsonStr = JSON.stringify(payload, null, 2);
  const company = sanitizeTextInput(
    state.answers.company_name_en || state.answers.company_name_ar || t('شركة جديدة', 'New Client'),
    160,
  );
  const liveReady = hasLiveRelay();

  const missingHtml =
    missingLocs.length > 0
      ? `<div class="missing-alert">
          <strong>${t(`يوجد ${missingLocs.length} حقل إلزامي غير مكتمل (اضغط للانتقال):`, `${missingLocs.length} required field(s) incomplete (click to jump):`)}</strong>
          <ul>${missingLocs
            .map(
              (m) =>
                `<li><button type="button" class="missing-jump-btn" data-jump-sec="${m.sectionIndex}" data-jump-qid="q-${esc(m.id)}"><span class="mono">[${esc(m.sectionCode)}]</span> ${esc(m.label)} &#8594;</button></li>`,
            )
            .join('')}</ul>
        </div>`
      : '';

  const summaryItems = [
    { k: t('المرجع', 'Reference'), v: ref },
    { k: t('الشركة', 'Company'), v: company },
    { k: t('القطاع', 'Sector'), v: String(state.answers.sector || '-') },
    { k: t('مسؤول التواصل', 'Primary Contact'), v: [state.answers.contact_name, state.answers.contact_email, state.answers.contact_phone].filter(Boolean).join(' · ') || '-' },
    { k: t('النطاق المطلوب', 'Scope'), v: Array.isArray(state.answers.project_types) ? state.answers.project_types.join(', ') : '-' },
    { k: t('الثيم واللغات', 'Theme & Languages'), v: `${String(state.answers.surface_theme || '-')} · ${String(state.answers.languages || '-')}` },
    { k: t('الأصول المستخرجة من الشعار', 'Logo Palette'), v: state.logo?.swatches?.map((s) => s.hex).join(' · ') || t('لم يُرفع شعار بعد', 'No emblem analyzed yet') },
    { k: t('الجدول والميزانية', 'Timeline & Budget'), v: `${String(state.answers.launch_timeline || '-')} · ${String(state.answers.budget_band || '-')}` },
  ];

  const tabBody =
    state.reviewTab === 'summary'
      ? `<div class="summary-grid">${summaryItems
          .map((i) => `<div class="summary-item"><div class="s-k">${esc(i.k)}</div><div class="s-v">${esc(i.v)}</div></div>`)
          .join('')}</div>`
      : state.reviewTab === 'markdown'
        ? `<pre class="brief-pre" dir="ltr">${esc(md)}</pre>`
        : `<pre class="brief-pre" dir="ltr">${esc(jsonStr)}</pre>`;

  const waHref = WHATSAPP_NUMBER
    ? `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(generatePlainSummary(state.answers, state.lang, state.logo).slice(0, 1800))}`
    : '';

  const statusHtml = state.submitStatus
    ? `<div class="status-box ${state.submitStatus.kind}" role="status" aria-live="polite">${esc(state.submitStatus.text)}</div>`
    : !liveReady
      ? `<div class="status-box warn">${t(
          'ملاحظة: وضع التصدير اليدوي مفعّل في هذه النسخة. نزّل ملف (.MD / .JSON) أو اطبع PDF لمشاركة الملخص مع DJET Systems.',
          'Manual export mode active in this build. Download .MD / .JSON or Print PDF below.',
        )}</div>`
      : '';

  return `<section class="section-block" id="sec-review">
    <div class="section-header">
      <div class="section-code">10 · REVIEW &amp; TRANSMIT</div>
      <h2 class="section-title">${t('مراجعة ملخص المشروع وإرساله إلى DJET Systems', 'Review Brief &amp; Transmit to DJET Systems')}</h2>
      <p class="section-sub">${t(
        `اكتمال الاستبيان: ${comp.pct}% (${comp.answered}/${comp.total} سؤال) · المرجع: ${ref}`,
        `Completeness: ${comp.pct}% (${comp.answered}/${comp.total} answered) · Reference: ${ref}`,
      )}</p>
    </div>

    ${missingHtml}

    <input type="checkbox" class="sr-only" id="botcheck" tabindex="-1" aria-hidden="true" ${state.honeypot ? 'checked' : ''} />

    <div class="tab-bar" role="tablist">
      <button type="button" class="tab-btn ${state.reviewTab === 'summary' ? 'active' : ''}" data-rtab="summary">SUMMARY</button>
      <button type="button" class="tab-btn ${state.reviewTab === 'markdown' ? 'active' : ''}" data-rtab="markdown">BRIEF.MD</button>
      <button type="button" class="tab-btn ${state.reviewTab === 'json' ? 'active' : ''}" data-rtab="json">PAYLOAD.JSON</button>
    </div>

    ${tabBody}

    <div class="action-grid">
      <button type="button" class="btn-sweep btn-sweep-signal" id="btn-transmit" ${state.submitting ? 'disabled' : ''}>
        ${state.submitting ? t('جارٍ الإرسال...', 'Transmitting...') : t('إرسال الطلب إلى DJET Systems', 'Transmit to DJET Systems')}
      </button>
      <button type="button" class="btn-sweep btn-ghost-outline" id="btn-dl-md">${t('تحميل (.MD)', 'Download .MD')}</button>
      <button type="button" class="btn-sweep btn-ghost-outline" id="btn-dl-json">${t('تحميل (.JSON)', 'Download .JSON')}</button>
      <button type="button" class="btn-sweep btn-ghost-outline" id="btn-copy-md">${t('نسخ الملخص', 'Copy Brief')}</button>
      <button type="button" class="btn-sweep btn-ghost-outline" id="btn-print">${t('طباعة / PDF', 'Print / PDF')}</button>
      ${waHref ? `<a class="btn-sweep btn-ghost-outline" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">${t('إرسال عبر واتساب', 'Send WhatsApp')}</a>` : ''}
    </div>

    ${statusHtml}

    ${
      !state.viewAll
        ? `<div class="step-controls">
            <button type="button" class="btn-sweep btn-ghost-outline" data-nav="${totalSections - 1}">${t('&#8594; تعديل القسم السابق', '&#8592; Edit Previous')}</button>
            <button type="button" class="btn-sweep btn-ghost-outline danger-outline" id="btn-reset-draft">${t('مسح المسودة', 'Reset Draft')}</button>
          </div>`
        : `<div class="step-controls">
            <span></span>
            <button type="button" class="btn-sweep btn-ghost-outline danger-outline" id="btn-reset-draft">${t('مسح المسودة', 'Reset Draft')}</button>
          </div>`
    }
  </section>`;
}

function applyDomDynamicStyles(pct: number) {
  const fill = document.getElementById('progress-fill');
  if (fill) {
    fill.style.transform = `scaleX(${Math.max(0, Math.min(1, pct / 100)).toFixed(4)})`;
  }

  document.querySelectorAll<HTMLElement>('.swatch-color[data-hex]').forEach((el) => {
    const hex = el.dataset.hex ?? '';
    if (/^#[0-9A-F]{6}$/i.test(hex)) {
      el.style.backgroundColor = hex;
    }
  });
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';

  const visibleSections = getVisibleSections(state.answers);
  if (state.activeStep > visibleSections.length) {
    state.activeStep = visibleSections.length;
  }

  const comp = computeCompletion(state.answers);
  const companyLabel = sanitizeTextInput(state.answers.company_name_en || state.answers.company_name_ar, 120);

  const navItems = visibleSections
    .map((sec, idx) => {
      const prog = sectionProgress(sec);
      const isActive = !state.viewAll && state.activeStep === idx;
      return `<button type="button" class="step-btn ${isActive ? 'active' : ''}" data-nav="${idx}">
        <span class="step-code">${esc(sec.code)}</span>
        <span class="step-name">${esc(sec.title[state.lang])}</span>
        <span class="step-dot ${prog}" aria-hidden="true"></span>
      </button>`;
    })
    .join('');

  const reviewActive = !state.viewAll && state.activeStep === visibleSections.length;
  const reviewBtn = `<button type="button" class="step-btn ${reviewActive ? 'active' : ''}" data-nav="${visibleSections.length}">
    <span class="step-code">10</span>
    <span class="step-name">${t('المراجعة والإرسال', 'Review & Transmit')}</span>
    <span class="step-dot ${comp.missingRequired.length === 0 ? 'done' : 'partial'}" aria-hidden="true"></span>
  </button>`;

  const mainContent = state.viewAll
    ? visibleSections.map((s, i) => renderSection(s, i, visibleSections.length)).join('') +
      renderReviewSection(visibleSections.length)
    : state.activeStep < visibleSections.length
      ? renderSection(visibleSections[state.activeStep], state.activeStep, visibleSections.length)
      : renderReviewSection(visibleSections.length);

  root.innerHTML = `
    <header class="topbar" id="topbar">
      <div class="progress-rail" role="progressbar" aria-valuenow="${comp.pct}" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-fill" id="progress-fill"></div>
      </div>
      <div class="topbar-inner">
        <a class="brand-link" href="https://djet.online" target="_blank" rel="noopener noreferrer">
          <img src="/brand/logos/djet-horizontal-bone.svg" alt="DJET Systems" class="brand-logo" />
          <span class="brand-tag">DISCOVERY PORTAL</span>
        </a>
        <div class="topbar-actions">
          <button type="button" class="chip-btn ${state.viewAll ? 'active' : ''}" id="btn-toggle-view">
            ${state.viewAll ? t('خطوة بخطوة', 'Step View') : t('كل الأقسام', 'All Sections')}
          </button>
          <button type="button" class="chip-btn ghost" id="btn-toggle-lang">
            ${state.lang === 'ar' ? 'EN' : 'عربي'}
          </button>
        </div>
      </div>
    </header>

    <section class="hero">
      <div class="hero-inner">
        <div>
          <div class="kicker">DJET SYSTEMS · CLOSED DISCOVERY PORTAL</div>
          <div class="signal-bar"></div>
          <h1>${
            companyLabel
              ? t(`استبيان تأسيس المشروع: ${esc(companyLabel)}`, `Project Discovery Brief: ${esc(companyLabel)}`)
              : t('حدد ملامح النظام. ابدأ من الشعار.', 'Define Your System.<br />Start From Your Emblem.')
          }</h1>
          <p class="hero-sub">${t(
            'أجب عن الأسئلة في ~8 دقائق لنصمّم ونبني نظامك أو موقعك أو لوحة التحكم بدقة تامة، مع حفظ تلقائي للمسودة ومختبر فوري لألوان الشعار.',
            'Complete this structured brief in ~8 minutes so DJET Systems can architect your surface, command portal, or core operations with zero guesswork.',
          )}</p>
          ${state.savedAt ? `<div class="draft-banner mono">&#9679; ${t(`حفظ تلقائي (${state.savedAt})`, `Draft synced locally (${state.savedAt})`)}</div>` : ''}
        </div>
        <aside class="hero-stat">
          <div class="stat-label">${t('اكتمال الملف', 'COMPLETENESS')}</div>
          <div class="stat-value">${comp.pct}%</div>
          <div class="stat-sub mono">${comp.answered} / ${comp.total} ${t('مكتمل', 'answered')}</div>
        </aside>
      </div>
    </section>

    <main class="workspace">
      <nav class="step-nav" aria-label="${t('أقسام الاستبيان', 'Intake Sections')}">
        <div class="step-nav-head">
          <span>${t('الأقسام', 'SECTIONS')}</span>
          <span>${comp.pct}%</span>
        </div>
        ${navItems}
        ${reviewBtn}
      </nav>
      <div class="main-column">${mainContent}</div>
    </main>

    <section class="signal-footer-band">
      <div class="signal-band-inner">
        <div>
          <div class="signal-kicker mono">DJET SYSTEMS · PERMANENCE BY DESIGN</div>
          <strong>${t('أنظمة خاصة مصممة لتبقى.', 'Some software launches. Some software lasts.')}</strong>
        </div>
        <div class="signal-band-links">
          <a href="https://djet.online/" target="_blank" rel="noopener noreferrer" class="btn-band-ink">${t('العودة إلى djet.online &#8592;', 'Return to djet.online &#8594;')}</a>
        </div>
      </div>
    </section>

    <footer class="site-footer">
      <div class="footer-inner">
        <img src="/brand/dividers/divider-bars-signal.svg" alt="" class="footer-divider" aria-hidden="true" />
        <div class="footer-row">
          <a href="https://djet.online/" target="_blank" rel="noopener noreferrer">
            <img src="/brand/logos/djet-stacked-bone.svg" alt="DJET Systems" class="footer-logo" />
          </a>
          <div class="footer-meta mono">
            <p class="footer-motto">Permanence by Design · <a href="https://djet.online/" target="_blank" rel="noopener noreferrer">djet.online</a></p>
          </div>
        </div>
      </div>
    </footer>

    ${state.toast ? `<div class="toast" role="status">${esc(state.toast)}</div>` : ''}
  `;

  applyDomDynamicStyles(comp.pct);
  bindEvents();
}

function jumpToField(secIdx: number, qid: string) {
  state.activeStep = secIdx;
  state.viewAll = false;
  render();
  window.setTimeout(() => {
    const target = document.getElementById(qid);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.focus({ preventScroll: true });
    }
  }, 40);
}

function bindEvents() {
  document.getElementById('btn-toggle-lang')?.addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : 'ar';
    state.langExplicit = true;
    persistDraft();
    render();
  });

  document.getElementById('btn-toggle-view')?.addEventListener('click', () => {
    state.viewAll = !state.viewAll;
    render();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.nav ?? '0');
      state.activeStep = idx;
      state.viewAll = false;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-jump-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const secIdx = Number(btn.dataset.jumpSec ?? '0');
      const qid = btn.dataset.jumpQid ?? '';
      jumpToField(secIdx, qid);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.rtab;
      if (tab === 'summary' || tab === 'markdown' || tab === 'json') {
        state.reviewTab = tab;
        render();
      }
    });
  });

  // Text / email / tel / url / textarea / select inputs
  document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-qid]').forEach((el) => {
    const qid = el.dataset.qid!;
    if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
      el.addEventListener('change', () => {
        if (el.type === 'radio') {
          state.answers[qid] = el.value;
        } else {
          const max = el.dataset.max ? Number(el.dataset.max) : 0;
          const prev = Array.isArray(state.answers[qid]) ? [...(state.answers[qid] as string[])] : [];
          if (el.checked) {
            if (max > 0 && prev.length >= max) {
              el.checked = false;
              showToast(t(`الحد الأقصى ${max} اختيارات`, `Maximum ${max} selections`));
              return;
            }
            if (!prev.includes(el.value)) prev.push(el.value);
          } else {
            const i = prev.indexOf(el.value);
            if (i >= 0) prev.splice(i, 1);
          }
          state.answers[qid] = prev;
        }
        persistDraft();
        render();
      });
    } else if (el instanceof HTMLSelectElement) {
      el.addEventListener('change', () => {
        state.answers[qid] = el.value;
        persistDraft();
        render();
      });
    } else {
      el.addEventListener('input', () => {
        state.answers[qid] = cleanControlChars(el.value).slice(0, 4000);
        persistDraft();
        const comp = computeCompletion(state.answers);
        const fill = document.getElementById('progress-fill');
        const val = document.querySelector<HTMLElement>('.hero-stat .stat-value');
        const sub = document.querySelector<HTMLElement>('.hero-stat .stat-sub');
        if (fill) fill.style.transform = `scaleX(${Math.max(0, Math.min(1, comp.pct / 100)).toFixed(4)})`;
        if (val) val.textContent = `${comp.pct}%`;
        if (sub) sub.textContent = `${comp.answered} / ${comp.total} ${t('مكتمل', 'answered')}`;
      });
    }
  });

  // Live Logo Palette Extractor
  const fileInput = document.getElementById('logo-file-input') as HTMLInputElement | null;
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      state.logo = await analyzeLogoFile(file);
      showToast(t('تم تحليل الشعار واستخراج الألوان بنجاح', 'Emblem analyzed & palette extracted'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Logo error');
    }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-copy-hex]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hex = btn.dataset.copyHex ?? '';
      try {
        await navigator.clipboard.writeText(hex);
        showToast(`${t('تم نسخ', 'Copied')} ${hex}`);
      } catch {
        showToast(hex);
      }
    });
  });

  const botcheck = document.getElementById('botcheck') as HTMLInputElement | null;
  botcheck?.addEventListener('change', () => {
    state.honeypot = botcheck.checked;
  });

  document.getElementById('btn-dl-md')?.addEventListener('click', () => {
    const ref = buildReferenceCode(state.answers).toLowerCase();
    const md = generateMarkdownBrief(state.answers, state.lang, state.logo);
    triggerFileDownload(`${ref}-discovery-brief.md`, md, 'text/markdown;charset=utf-8');
    showToast(t('تم تحميل ملف Brief (.md)', 'Downloaded .md brief'));
  });

  document.getElementById('btn-dl-json')?.addEventListener('click', () => {
    const ref = buildReferenceCode(state.answers).toLowerCase();
    const payload = buildPayload(state.answers, state.lang, state.logo);
    triggerFileDownload(`${ref}-payload.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    showToast(t('تم تحميل ملف JSON', 'Downloaded .json payload'));
  });

  document.getElementById('btn-copy-md')?.addEventListener('click', async () => {
    const md = generateMarkdownBrief(state.answers, state.lang, state.logo);
    try {
      await navigator.clipboard.writeText(md);
      showToast(t('تم نسخ الملخص الكامل', 'Markdown brief copied'));
    } catch {
      showToast(t('تعذر النسخ التلقائي. استخدم زر التحميل', 'Copy failed. Use Download'));
    }
  });

  document.getElementById('btn-print')?.addEventListener('click', () => window.print());

  document.getElementById('btn-reset-draft')?.addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY);
    state.answers = {};
    state.logo = null;
    state.activeStep = 0;
    state.submitStatus = null;
    state.savedAt = null;
    render();
    showToast(t('تم مسح المسودة', 'Draft cleared'));
  });

  document.getElementById('btn-transmit')?.addEventListener('click', async () => {
    const validationErr = validateBeforeSubmit();
    if (validationErr) {
      state.submitStatus = { kind: 'error', text: validationErr };
      render();
      return;
    }

    const nowMs = Date.now();
    if (nowMs - state.lastSubmitAt < 3500) {
      state.submitStatus = {
        kind: 'warn',
        text: t('يرجى الانتظار بضع ثوانٍ قبل إعادة الإرسال.', 'Please wait a moment before transmitting again.'),
      };
      render();
      return;
    }
    state.lastSubmitAt = nowMs;

    state.submitting = true;
    state.submitStatus = null;
    render();
    try {
      const payload = buildPayload(state.answers, state.lang, state.logo);
      const md = generateMarkdownBrief(state.answers, state.lang, state.logo);
      const res = await transmitBrief(payload, md, state.honeypot);
      state.submitStatus = {
        kind: res.ok ? 'ok' : 'warn',
        text: res.message,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      state.submitStatus = {
        kind: 'error',
        text: `${t(
          'تعذر الإرسال التلقائي في هذه اللحظة. استخدم أزرار التحميل (.MD / .JSON) أو طباعة PDF:',
          'Direct relay unavailable from this browser. Use Download .MD / .JSON or Print PDF above:',
        )} (${detail})`,
      };
    } finally {
      state.submitting = false;
      render();
    }
  });
}

// Persistent velocity-reactive topology constellation canvas (shared across DJET ecosystem)
function initTopologyBackdrop() {
  const canvas = document.getElementById('topology-canvas') as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = window.innerWidth;
  let height = window.innerHeight;
  canvas.width = width;
  canvas.height = height;

  const nodes: Array<{ x: number; y: number; vx: number; vy: number; r: number; depth: number; signal: boolean }> = [];
  const count = width < 640 ? 24 : 42;
  const maxDist = width < 640 ? 180 : 250;
  let lastY = window.scrollY || 0;
  let scrollVel = 0;

  function seedNodes() {
    nodes.length = 0;
    for (let i = 0; i < count; i++) {
      nodes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.24,
        vy: (Math.random() - 0.5) * 0.24,
        r: Math.random() * 1.4 + 0.6,
        depth: Math.random() * 0.4 + 0.15,
        signal: Math.random() < 0.2,
      });
    }
  }

  window.addEventListener(
    'scroll',
    () => {
      const sy = window.scrollY || 0;
      scrollVel = scrollVel * 0.72 + (sy - lastY) * 0.28;
      lastY = sy;
    },
    { passive: true },
  );

  window.addEventListener('resize', () => {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width;
    canvas.height = height;
    seedNodes();
  });

  function frame() {
    ctx!.clearRect(0, 0, width, height);
    scrollVel *= 0.9;
    const boost = Math.min(6, Math.abs(scrollVel) * 0.22);
    const alphaBase = 0.22 + Math.min(0.35, boost * 0.03);

    for (const n of nodes) {
      n.x += n.vx;
      n.y += n.vy - scrollVel * n.depth * 0.4;
      if (n.x < 0) n.x = width;
      if (n.x > width) n.x = 0;
      if (n.y < 0) n.y = height;
      if (n.y > height) n.y = 0;

      ctx!.beginPath();
      ctx!.arc(n.x, n.y, n.r + boost * 0.25, 0, Math.PI * 2);
      ctx!.fillStyle = n.signal ? '#FF5A1F' : '#8C8B86';
      ctx!.fill();
    }

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < maxDist) {
          const op = 1 - dist / maxDist;
          ctx!.beginPath();
          ctx!.moveTo(a.x, a.y);
          ctx!.lineTo(b.x, b.y);
          ctx!.strokeStyle =
            a.signal || b.signal
              ? `rgba(255, 90, 31, ${op * (alphaBase + 0.12)})`
              : `rgba(140, 139, 134, ${op * alphaBase})`;
          ctx!.lineWidth = 1;
          ctx!.stroke();
        }
      }
    }

    requestAnimationFrame(frame);
  }

  seedNodes();
  frame();
}

if (prefill.prefilled) {
  persistDraft();
}
initTopologyBackdrop();
render();
