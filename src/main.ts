import './styles/main.css';
import {
  buildPayload,
  buildReferenceCode,
  computeCompletion,
  generateMarkdownBrief,
  generatePlainSummary,
  getVisibleSections,
  hasAnswer,
  isConditionMet,
} from './lib/brief';
import { analyzeLogoFile } from './lib/palette';
import {
  CONTACT_EMAIL,
  WHATSAPP_NUMBER,
  hasLiveRelay,
  transmitBrief,
  triggerFileDownload,
} from './lib/submit';
import type { FormAnswers, Lang, LogoAnalysis, Question, Section } from './lib/types';

const STORAGE_KEY = 'djet_intake_draft_v1';
const MOTTO_HASH = 'e63b9560cae46fa64e291dc5023b2f6098d929d801f918f23a7bca3e9d731c82';

interface AppState {
  lang: Lang;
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
}

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function loadDraft(): Partial<Pick<AppState, 'lang' | 'answers'>> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || !parsed) return {};
    return {
      lang: parsed.lang === 'en' ? 'en' : 'ar',
      answers: typeof parsed.answers === 'object' && parsed.answers ? parsed.answers : {},
    };
  } catch {
    return {};
  }
}

function applyQueryPrefills(answers: FormAnswers): { lang?: Lang; prefilled: boolean } {
  const params = new URLSearchParams(window.location.search);
  let prefilled = false;
  let lang: Lang | undefined;

  const langP = params.get('lang');
  if (langP === 'ar' || langP === 'en') lang = langP;

  const setIfEmpty = (key: string, param: string) => {
    const v = params.get(param)?.trim();
    if (v && !hasAnswer(answers[key])) {
      answers[key] = v;
      prefilled = true;
    }
  };

  setIfEmpty('company_name_en', 'client');
  setIfEmpty('company_name_ar', 'client_ar');
  setIfEmpty('sector', 'sector');
  setIfEmpty('project_ref', 'ref');
  setIfEmpty('headquarters', 'hq');
  setIfEmpty('surface_theme', 'theme');
  setIfEmpty('budget_band', 'budget');
  setIfEmpty('domain_name', 'domain');

  const scope = params.get('scope')?.trim();
  if (scope && !hasAnswer(answers.project_types)) {
    answers.project_types = scope
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    prefilled = true;
  }

  const langs = params.get('ui_lang')?.trim();
  if (langs && !hasAnswer(answers.languages)) {
    answers.languages = langs;
    prefilled = true;
  }

  return { lang, prefilled };
}

const initialDraft = loadDraft();
const initialAnswers: FormAnswers = { ...(initialDraft.answers ?? {}) };
const prefill = applyQueryPrefills(initialAnswers);

const state: AppState = {
  lang: prefill.lang ?? initialDraft.lang ?? 'ar',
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
      JSON.stringify({ lang: state.lang, answers: state.answers, updatedAt: new Date().toISOString() }),
    );
    state.savedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    // Ignore storage quota / private-mode issues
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
      ${q.required ? 'required' : ''}
    />`;
  } else if (q.type === 'textarea') {
    control = `<textarea
      class="textarea-input"
      id="q-${esc(q.id)}"
      data-qid="${esc(q.id)}"
      rows="${q.rows ?? 3}"
      placeholder="${ph}"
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
      <option value="">${t('— اختر القطاع —', '— Select sector —')}</option>
      ${opts}
    </select>`;
  } else if (q.type === 'radio') {
    const cards = (q.options ?? [])
      .map((o) => {
        const selected = strVal === o.value;
        return `<label class="opt-card ${selected ? 'selected' : ''}">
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
        return `<label class="opt-card ${selected ? 'selected' : ''}">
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
              <div class="swatch-color" style="background:${esc(sw.hex)}"></div>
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
    ? `<p class="field-help mono" style="margin-top:0.7rem;">✓ ${esc(logo.fileName)} — ${logo.width}×${logo.height}px · ${logo.fileSizeKb} KB ${t('(تُضاف الألوان تلقائياً للملخص — يرجى إرفاق الملف الأصلي بمجلد Drive)', '(Colors auto-added to brief — attach original file in Drive folder)')}</p>`
    : '';

  return `<div class="logo-lab">
    <div class="logo-lab-head">
      <div>
        <div class="logo-lab-title">
          <span>${t('مختبر استخراج ألوان الشعار (مباشر بالمتصفح)', 'Live Logo Palette & Contrast Extractor')}</span>
          <span class="logo-lab-tag">Client-Side</span>
        </div>
        <p class="logo-lab-sub">${t(
          'ارفع شعار شركتك (PNG / JPG / SVG) لاستخراج الألوان السائدة فوراً واختبار ظهوره على الخلفية الفاتحة والداكنة. لا يتم رفع الصورة لأي خادم خارجي.',
          'Drop your logo (PNG / JPG / SVG) to extract dominant hex colors and check contrast on White, Bone, and Ink. Processed 100% locally in your browser.',
        )}</p>
      </div>
      <label class="upload-btn">
        <span>${logo ? t('تغيير الشعار', 'Replace Logo') : t('ارفع الشعار لمعاينة الألوان', 'Upload Logo to Analyze')}</span>
        <input type="file" id="logo-file-input" accept="image/*" />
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
      ? t('مراجعة الملخص وإرسال الطلب ←', 'Review & Transmit →')
      : t('القسم التالي ←', 'Next Section →');

  return `<section class="section-card" id="sec-${esc(sec.id)}">
    <div class="section-header">
      <div class="section-code">// SECTION ${esc(sec.code)}</div>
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
                ? `<button type="button" class="btn-secondary" data-nav="${index - 1}">${t('→ السابق', '← Previous')}</button>`
                : `<span></span>`
            }
            ${showNext ? `<button type="button" class="btn-primary" data-nav="${index + 1}">${nextLabel}</button>` : ''}
          </div>`
        : ''
    }
  </section>`;
}

function renderReviewSection(totalSections: number): string {
  const comp = computeCompletion(state.answers);
  const ref = buildReferenceCode(state.answers);
  const md = generateMarkdownBrief(state.answers, state.lang, state.logo);
  const payload = buildPayload(state.answers, state.lang, state.logo);
  const jsonStr = JSON.stringify(payload, null, 2);
  const company = String(state.answers.company_name_en || state.answers.company_name_ar || t('شركة جديدة', 'New Client'));
  const liveReady = hasLiveRelay();

  const missingHtml =
    comp.missingRequired.length > 0
      ? `<div class="missing-alert">
          <strong>${t(`تنبيه: يوجد ${comp.missingRequired.length} حقل إلزامي غير مكتمل:`, `${comp.missingRequired.length} required field(s) still empty:`)}</strong>
          <ul>${comp.missingRequired.map((q) => `<li>${esc(q.label[state.lang])}</li>`).join('')}</ul>
        </div>`
      : '';

  const summaryItems = [
    { k: t('المرجع', 'Reference'), v: ref },
    { k: t('الشركة', 'Company'), v: company },
    { k: t('القطاع', 'Sector'), v: String(state.answers.sector || '—') },
    { k: t('مسؤول التواصل', 'Primary Contact'), v: [state.answers.contact_name, state.answers.contact_email, state.answers.contact_phone].filter(Boolean).join(' · ') || '—' },
    { k: t('النطاق المطلوب', 'Scope'), v: Array.isArray(state.answers.project_types) ? state.answers.project_types.join(', ') : '—' },
    { k: t('الثيم واللغات', 'Theme & Languages'), v: `${String(state.answers.surface_theme || '—')} · ${String(state.answers.languages || '—')}` },
    { k: t('الأصول المستخرجة من الشعار', 'Logo Palette'), v: state.logo?.swatches?.map((s) => s.hex).join(' · ') || t('لم يُرفع شعار بعد', 'No logo analyzed yet') },
    { k: t('الجدول والميزانية', 'Timeline & Budget'), v: `${String(state.answers.launch_timeline || '—')} · ${String(state.answers.budget_band || '—')}` },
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
  const mailHref = `mailto:${encodeURIComponent(CONTACT_EMAIL)}?subject=${encodeURIComponent(`[DJET Intake ${ref}] ${company}`)}&body=${encodeURIComponent(generatePlainSummary(state.answers, state.lang, state.logo).slice(0, 1800))}`;

  const statusHtml = state.submitStatus
    ? `<div class="status-box ${state.submitStatus.kind}" role="status" aria-live="polite">${esc(state.submitStatus.text)}</div>`
    : !liveReady
      ? `<div class="status-box warn">${t(
          'ملاحظة: وضع التصدير اليدوي مفعّل في هذه النسخة. نزّل ملف (.MD / .JSON) أو اضغط البريد / PDF لمشاركة الملخص مع DJET Systems.',
          'Manual export mode: no live relay key is set in this build. Download .MD / .JSON, Print PDF, or send via Email below.',
        )}</div>`
      : '';

  return `<section class="section-card" id="sec-review">
    <div class="section-header">
      <div class="section-code">// 10 · REVIEW & TRANSMIT</div>
      <h2 class="section-title">${t('مراجعة ملخص المشروع وإرساله إلى DJET Systems', 'Review Brief & Transmit to DJET Systems')}</h2>
      <p class="section-sub">${t(
        `اكتمال الاستبيان: ${comp.pct}% (${comp.answered}/${comp.total} سؤال) — المرجع: ${ref}`,
        `Completeness: ${comp.pct}% (${comp.answered}/${comp.total} answered) — Reference: ${ref}`,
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
      <button type="button" class="btn-primary" id="btn-transmit" ${state.submitting || comp.missingRequired.length > 0 ? 'disabled' : ''}>
        ${state.submitting ? t('جارٍ الإرسال...', 'Transmitting...') : t('إرسال الطلب إلى DJET Systems', 'Transmit to DJET Systems')}
      </button>
      <button type="button" class="btn-secondary" id="btn-dl-md">${t('تحميل Brief (.md)', 'Download .MD')}</button>
      <button type="button" class="btn-secondary" id="btn-dl-json">${t('تحميل Data (.json)', 'Download .JSON')}</button>
      <button type="button" class="btn-secondary" id="btn-copy-md">${t('نسخ الملخص', 'Copy Markdown')}</button>
      <button type="button" class="btn-secondary" id="btn-print">${t('طباعة / PDF', 'Print / PDF')}</button>
      <a class="btn-secondary" href="${esc(mailHref)}">${t('فتح البريد', 'Email Brief')}</a>
      ${waHref ? `<a class="btn-secondary" href="${esc(waHref)}" target="_blank" rel="noopener">${t('إرسال عبر واتساب', 'Send WhatsApp')}</a>` : ''}
    </div>

    ${statusHtml}

    ${
      !state.viewAll
        ? `<div class="step-controls">
            <button type="button" class="btn-secondary" data-nav="${totalSections - 1}">${t('→ تعديل القسم السابق', '← Edit Previous')}</button>
            <button type="button" class="btn-secondary" id="btn-reset-draft">${t('مسح المسودة وبدء جديد', 'Reset Draft')}</button>
          </div>`
        : `<div class="step-controls">
            <span></span>
            <button type="button" class="btn-secondary" id="btn-reset-draft">${t('مسح المسودة وبدء جديد', 'Reset Draft')}</button>
          </div>`
    }
  </section>`;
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
  const companyLabel = String(state.answers.company_name_en || state.answers.company_name_ar || '').trim();

  const navItems = visibleSections
    .map((sec, idx) => {
      const prog = sectionProgress(sec);
      const isActive = !state.viewAll && state.activeStep === idx;
      return `<button type="button" class="step-btn ${isActive ? 'active' : ''}" data-nav="${idx}">
        <span class="step-code">${esc(sec.code)}</span>
        <span>${esc(sec.title[state.lang])}</span>
        <span class="step-dot ${prog}" aria-hidden="true"></span>
      </button>`;
    })
    .join('');

  const reviewActive = !state.viewAll && state.activeStep === visibleSections.length;
  const reviewBtn = `<button type="button" class="step-btn ${reviewActive ? 'active' : ''}" data-nav="${visibleSections.length}">
    <span class="step-code">10</span>
    <span>${t('المراجعة والإرسال', 'Review & Transmit')}</span>
    <span class="step-dot ${comp.missingRequired.length === 0 ? 'done' : 'partial'}" aria-hidden="true"></span>
  </button>`;

  const mainContent = state.viewAll
    ? visibleSections.map((s, i) => renderSection(s, i, visibleSections.length)).join('') +
      renderReviewSection(visibleSections.length)
    : state.activeStep < visibleSections.length
      ? renderSection(visibleSections[state.activeStep], state.activeStep, visibleSections.length)
      : renderReviewSection(visibleSections.length);

  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand-link" href="https://djet.online" target="_blank" rel="noopener">
          <img src="./brand/logos/djet-horizontal-bone.svg" alt="DJET Systems" class="brand-logo" />
          <span class="brand-tag">DISCOVERY PORTAL</span>
        </a>
        <div class="topbar-actions">
          <button type="button" class="chip-btn ${state.viewAll ? 'active' : ''}" id="btn-toggle-view">
            ${state.viewAll ? t('عرض خطوة بخطوة', 'Step View') : t('عرض كل الأقسام', 'All Sections')}
          </button>
          <button type="button" class="chip-btn ghost" id="btn-toggle-lang">
            ${state.lang === 'ar' ? 'EN' : 'عربي'}
          </button>
        </div>
      </div>
      <div class="progress-rail" role="progressbar" aria-valuenow="${comp.pct}" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-fill" style="width:${comp.pct}%"></div>
      </div>
    </header>

    <section class="hero">
      <div class="hero-inner">
        <div>
          <div class="kicker">// DJET SYSTEMS — PROJECT DISCOVERY & BRAND INTAKE</div>
          <div class="signal-bar"></div>
          <h1>${
            companyLabel
              ? t(`استبيان تأسيس المشروع — ${esc(companyLabel)}`, `Project Discovery Brief — ${esc(companyLabel)}`)
              : t('استبيان تأسيس المشاريع الرقمية والهوية البصرية', 'Build Your System Right — Even From Just a Logo')
          }</h1>
          <p class="hero-sub">${t(
            'أجب عن الأسئلة في ~8 دقائق لنصمّم ونبني موقعك أو لوحة التحكم أو نظام شركتك بدقة هندسية، مع حفظ تلقائي للمسودة ومستخرج مباشر لألوان الشعار.',
            'Complete this structured intake in ~8 minutes so DJET Systems can design and engineer your website, dashboard, or system with zero guesswork. Drafts auto-save locally.',
          )}</p>
          ${state.savedAt ? `<div class="draft-banner">● ${t(`تم الحفظ تلقائياً (${state.savedAt})`, `Draft auto-saved (${state.savedAt})`)}</div>` : ''}
        </div>
        <aside class="hero-stat">
          <div class="stat-label">${t('نسبة الاكتمال', 'COMPLETENESS')}</div>
          <div class="stat-value">${comp.pct}%</div>
          <div class="stat-sub">${comp.answered} / ${comp.total} ${t('سؤال مكتمل', 'answered')}</div>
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
      <div>${mainContent}</div>
    </main>

    <section class="signal-footer-band">
      <div class="signal-band-inner">
        <div>
          <div class="mono" style="font-size:0.72rem;letter-spacing:0.14em;color:rgba(10,10,10,0.75);">// DJET SYSTEMS · PERMANENCE BY DESIGN</div>
          <strong>${t('تحتاج موقعاً أو نظاماً مصمماً للبقاء؟', 'Engineering systems designed to last.')}</strong>
        </div>
        <div class="signal-band-links">
          <a href="https://djet.online/" target="_blank" rel="noopener" class="btn-band-ink">${t('زيارة موقع DJET Systems', 'Visit DJET.online')}</a>
          <a href="mailto:${esc(CONTACT_EMAIL)}" class="btn-band-outline">${esc(CONTACT_EMAIL)}</a>
        </div>
      </div>
    </section>

    <footer class="site-footer">
      <div class="footer-inner">
        <img src="./brand/dividers/divider-bars-signal.svg" alt="" class="footer-divider" aria-hidden="true" />
        <div class="footer-row">
          <a href="https://djet.online/" target="_blank" rel="noopener">
            <img src="./brand/logos/djet-stacked-bone.svg" alt="DJET Systems" class="footer-logo" />
          </a>
          <div>
            <p class="mono" style="font-size:0.78rem;color:#F2F0EA;">DJET Systems · Permanence by Design · <a href="https://djet.online/" style="color:#FF5A1F;">djet.online</a></p>
            <p class="hash-line">sha256("Permanence by Design") = ${MOTTO_HASH}</p>
          </div>
        </div>
      </div>
    </footer>

    ${state.toast ? `<div class="toast" role="status">${esc(state.toast)}</div>` : ''}
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById('btn-toggle-lang')?.addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : 'ar';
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
        state.answers[qid] = el.value;
        persistDraft();
        // Update progress bar subtly without stealing input focus
        const comp = computeCompletion(state.answers);
        const fill = document.querySelector<HTMLElement>('.progress-fill');
        const val = document.querySelector<HTMLElement>('.hero-stat .stat-value');
        const sub = document.querySelector<HTMLElement>('.hero-stat .stat-sub');
        if (fill) fill.style.width = `${comp.pct}%`;
        if (val) val.textContent = `${comp.pct}%`;
        if (sub) sub.textContent = `${comp.answered} / ${comp.total} ${t('سؤال مكتمل', 'answered')}`;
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
      showToast(t('تم تحليل الشعار واستخراج الألوان بنجاح', 'Logo analyzed & palette extracted'));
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
      showToast(t('تعذر النسخ التلقائي — استخدم زر التحميل', 'Copy failed — use Download'));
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
    const comp = computeCompletion(state.answers);
    if (comp.missingRequired.length > 0) {
      state.submitStatus = {
        kind: 'error',
        text: t('يرجى إكمال الحقول الإلزامية قبل الإرسال.', 'Please complete all required fields first.'),
      };
      render();
      return;
    }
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
          'تعذر الإرسال التلقائي في هذه اللحظة — استخدم أزرار «تحميل .MD / .JSON» أو «فتح البريد» أو «طباعة / PDF» لإرسال الطلب مباشرة:',
          'Direct relay unavailable from this browser/origin — please use Download .MD / .JSON, Email Brief, or Print / PDF above:',
        )} (${detail})`,
      };
    } finally {
      state.submitting = false;
      render();
    }
  });
}

if (prefill.prefilled) {
  persistDraft();
}
render();
