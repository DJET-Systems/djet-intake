/**
 * DJET Systems — Relay Backend (Google Sheets + Dual Gmail Delivery)
 *
 * Setup / Update:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Replace Code.gs completely with this file.
 * 3. Deploy -> Manage deployments -> Edit (pencil) -> Version: New version -> Deploy.
 *
 * Security hardening included:
 *  - Spreadsheet formula-injection neutralization (CWE-1236) on all cell writes
 *  - Strict CR/LF header stripping on email subject & replyTo validation
 *  - Field length truncation bounds & kind allowlist ("dispatch" | "intake")
 */

const RECIPIENT_EMAILS = [
  'anasghareib@gmail.com',
  'ansgrb@gmail.com',
];

const INTAKE_SHEET = 'Intakes';
const DISPATCH_SHEET = 'Dispatches';
const MAX_PAYLOAD_BYTES = 128 * 1024;

const INTAKE_HEADERS = [
  'Timestamp (UTC)',
  'Reference',
  'Company (EN)',
  'Company (AR)',
  'Sector',
  'Contact Name',
  'Email',
  'Phone / WhatsApp',
  'Scope',
  'Theme',
  'Languages',
  'Timeline',
  'Budget',
  'Logo Palette (Hex)',
  'Drive Link',
  'Markdown Brief',
  'Raw JSON',
];

const DISPATCH_HEADERS = [
  'Timestamp (UTC)',
  'Reference',
  'Sender / Organization',
  'Return Channel (Email)',
  'Message',
  'Source URL',
  'Raw JSON',
];

function jsonReply(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function cleanStr(val, maxLen) {
  const s = String(val === null || val === undefined ? '' : val)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

function cleanSingleLine(val, maxLen) {
  return cleanStr(val, maxLen).replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeSheetCell(val, maxLen) {
  const s = cleanStr(val, maxLen || 4000);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function getOrCreateSheet(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function doGet() {
  return jsonReply({ ok: true, service: 'djet-intake-relay' });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    if (raw.length > MAX_PAYLOAD_BYTES) {
      return jsonReply({ ok: false, error: 'Payload exceeds size limit.' });
    }

    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return jsonReply({ ok: false, error: 'Invalid payload.' });
    }

    const meta = (data.meta && typeof data.meta === 'object') ? data.meta : {};
    const a = (data.answers && typeof data.answers === 'object') ? data.answers : {};
    const kind = data.kind === 'dispatch' ? 'dispatch' : 'intake';
    const ref = cleanSingleLine(meta.reference, 64);
    const submittedAt = cleanSingleLine(meta.submittedAt || new Date().toISOString(), 64);
    const markdownBrief = cleanStr(data.markdownBrief, 24000);

    const recipients = RECIPIENT_EMAILS.join(',');
    const rawEmail = cleanSingleLine(a.contact_email, 180);
    const validReply = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail) ? rawEmail : '';
    const mailOpts = { to: recipients };
    if (validReply) {
      mailOpts.replyTo = validReply;
    }

    if (kind === 'dispatch') {
      const sender = cleanSingleLine(a.contact_name || a.company_name_en || 'Anonymous', 120);
      const msg = cleanStr(a.extra_notes || markdownBrief, 4000);
      const sheet = getOrCreateSheet(DISPATCH_SHEET, DISPATCH_HEADERS);
      sheet.appendRow([
        sanitizeSheetCell(submittedAt, 64),
        sanitizeSheetCell(ref, 64),
        sanitizeSheetCell(sender, 120),
        sanitizeSheetCell(rawEmail, 180),
        sanitizeSheetCell(msg, 4000),
        sanitizeSheetCell(cleanSingleLine(meta.sourceUrl, 200), 200),
        sanitizeSheetCell(raw, 24000),
      ]);

      mailOpts.subject = cleanSingleLine('[DJET Dispatch ' + ref + '] ' + sender, 180);
      mailOpts.body =
        markdownBrief +
        '\n\n---\nLogged in Dispatches Sheet: ' +
        SpreadsheetApp.getActiveSpreadsheet().getUrl();
      MailApp.sendEmail(mailOpts);

      return jsonReply({ ok: true, kind: 'dispatch', reference: ref, notified: RECIPIENT_EMAILS });
    }

    const logo = (data.logoAnalysis && typeof data.logoAnalysis === 'object') ? data.logoAnalysis : null;
    const swatches = (logo && Array.isArray(logo.swatches))
      ? logo.swatches.slice(0, 8).map(function (s) { return cleanSingleLine(s && s.hex, 16); }).join(', ')
      : '';
    const scope = Array.isArray(a.project_types)
      ? a.project_types.slice(0, 20).map(function (v) { return cleanSingleLine(v, 48); }).join(', ')
      : cleanSingleLine(a.project_types, 240);
    const companyEn = cleanSingleLine(a.company_name_en, 160);
    const companyAr = cleanSingleLine(a.company_name_ar, 160);

    const sheet = getOrCreateSheet(INTAKE_SHEET, INTAKE_HEADERS);
    sheet.appendRow([
      sanitizeSheetCell(submittedAt, 64),
      sanitizeSheetCell(ref, 64),
      sanitizeSheetCell(companyEn, 160),
      sanitizeSheetCell(companyAr, 160),
      sanitizeSheetCell(a.sector, 80),
      sanitizeSheetCell(a.contact_name, 140),
      sanitizeSheetCell(rawEmail, 180),
      sanitizeSheetCell(a.contact_phone, 64),
      sanitizeSheetCell(scope, 240),
      sanitizeSheetCell(a.surface_theme, 64),
      sanitizeSheetCell(a.languages, 120),
      sanitizeSheetCell(a.launch_timeline, 120),
      sanitizeSheetCell(a.budget_band, 120),
      sanitizeSheetCell(swatches, 160),
      sanitizeSheetCell(a.drive_link, 300),
      sanitizeSheetCell(markdownBrief, 24000),
      sanitizeSheetCell(raw, 24000),
    ]);

    mailOpts.subject = cleanSingleLine('[DJET Intake ' + ref + '] ' + (companyEn || companyAr || 'New Client'), 180);
    mailOpts.body =
      markdownBrief +
      '\n\n---\nLogged in Intakes Sheet: ' +
      SpreadsheetApp.getActiveSpreadsheet().getUrl();
    MailApp.sendEmail(mailOpts);

    return jsonReply({ ok: true, kind: 'intake', reference: ref, notified: RECIPIENT_EMAILS });
  } catch (err) {
    return jsonReply({ ok: false, error: 'Processing error.' });
  }
}
