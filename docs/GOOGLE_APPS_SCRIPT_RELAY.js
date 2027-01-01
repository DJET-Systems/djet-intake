/**
 * DJET Systems — Relay Backend (Google Sheets + Dual Gmail Delivery)
 *
 * Setup / Update:
 * 1. Open your Google Apps Script project attached to the DJET Systems Google Sheet.
 * 2. Replace the entire Code.gs contents with this file.
 * 3. Deploy -> Manage deployments -> Edit (pencil icon) -> Version: New version -> Deploy.
 *
 * Handles both:
 *  - intake.djet.online dossiers (logged to "Intakes" tab)
 *  - djet.online Silent Dispatch ("Message Us", logged to "Dispatches" tab)
 *
 * Notifies strictly the configured Gmail recipients (no djet.online mailbox).
 */

const RECIPIENT_EMAILS = [
  'anasghareib@gmail.com',
  'ansgrb@gmail.com',
];

const INTAKE_SHEET = 'Intakes';
const DISPATCH_SHEET = 'Dispatches';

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
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const data = JSON.parse(raw);
    const meta = data.meta || {};
    const a = data.answers || {};
    const ref = String(meta.reference || '');
    const markdownBrief = String(data.markdownBrief || '');
    const recipients = RECIPIENT_EMAILS.join(',');
    const replyAddr = String(a.contact_email || '').trim();
    const mailOpts = { to: recipients };
    if (replyAddr) {
      mailOpts.replyTo = replyAddr;
    }

    if (data.kind === 'dispatch') {
      const sender = String(a.contact_name || a.company_name_en || 'Anonymous');
      const msg = String(a.extra_notes || markdownBrief);
      const sheet = getOrCreateSheet(DISPATCH_SHEET, DISPATCH_HEADERS);
      sheet.appendRow([
        meta.submittedAt || new Date().toISOString(),
        ref,
        sender,
        replyAddr,
        msg,
        String(meta.sourceUrl || ''),
        JSON.stringify(data),
      ]);

      mailOpts.subject = '[DJET Dispatch ' + ref + '] ' + sender;
      mailOpts.body =
        markdownBrief +
        '\n\n---\nLogged in Dispatches Sheet: ' +
        SpreadsheetApp.getActiveSpreadsheet().getUrl();
      MailApp.sendEmail(mailOpts);

      return jsonReply({ ok: true, kind: 'dispatch', reference: ref, notified: RECIPIENT_EMAILS });
    }

    const logo = data.logoAnalysis || null;
    const swatches = (logo && Array.isArray(logo.swatches))
      ? logo.swatches.map(function (s) { return s.hex; }).join(', ')
      : '';
    const scope = Array.isArray(a.project_types) ? a.project_types.join(', ') : String(a.project_types || '');
    const companyEn = String(a.company_name_en || '');
    const companyAr = String(a.company_name_ar || '');

    const sheet = getOrCreateSheet(INTAKE_SHEET, INTAKE_HEADERS);
    sheet.appendRow([
      meta.submittedAt || new Date().toISOString(),
      ref,
      companyEn,
      companyAr,
      String(a.sector || ''),
      String(a.contact_name || ''),
      replyAddr,
      String(a.contact_phone || ''),
      scope,
      String(a.surface_theme || ''),
      String(a.languages || ''),
      String(a.launch_timeline || ''),
      String(a.budget_band || ''),
      swatches,
      String(a.drive_link || ''),
      markdownBrief,
      JSON.stringify(data),
    ]);

    mailOpts.subject = '[DJET Intake ' + ref + '] ' + (companyEn || companyAr || 'New Client');
    mailOpts.body =
      markdownBrief +
      '\n\n---\nLogged in Intakes Sheet: ' +
      SpreadsheetApp.getActiveSpreadsheet().getUrl();
    MailApp.sendEmail(mailOpts);

    return jsonReply({ ok: true, kind: 'intake', reference: ref, notified: RECIPIENT_EMAILS });
  } catch (err) {
    return jsonReply({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
