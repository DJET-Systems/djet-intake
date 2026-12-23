/**
 * DJET Systems — Free Intake Backend Relay (Google Sheets + Gmail Email)
 *
 * Setup (60 seconds):
 * 1. Create a Google Sheet named "DJET Systems — Client Intakes".
 * 2. Open Extensions -> Apps Script, paste this file, and replace RECIPIENT_EMAIL if needed.
 * 3. Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 4. Copy the /exec Web App URL into GitHub Repo Settings -> Secrets & variables -> Actions:
 *      VITE_INTAKE_WEBHOOK_URL = https://script.google.com/macros/s/.../exec (Secret or Variable)
 * 5. Re-run the GitHub Pages workflow (or push to main).
 *
 * Updating this script later? In Apps Script: Deploy -> Manage deployments -> Edit -> New version -> Deploy.
 *
 * Every client brief submitted on intake.djet.online is:
 *  - Saved permanently as a structured row in Google Sheets
 *  - Emailed instantly to RECIPIENT_EMAIL with full Markdown Brief + JSON payload
 */

const RECIPIENT_EMAILS = [
  'anas@djet.online',
  'ansgrb@gmail.com',
  'anasghareib@gmail.com',
];
const SHEET_NAME = 'Intakes';

const HEADERS = [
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

function jsonReply(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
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
    const logo = data.logoAnalysis || null;
    const swatches = (logo && Array.isArray(logo.swatches))
      ? logo.swatches.map(function (s) { return s.hex; }).join(', ')
      : '';
    const scope = Array.isArray(a.project_types) ? a.project_types.join(', ') : String(a.project_types || '');
    const companyEn = String(a.company_name_en || '');
    const companyAr = String(a.company_name_ar || '');
    const ref = String(meta.reference || '');
    const markdownBrief = String(data.markdownBrief || '');

    const sheet = getOrCreateSheet();
    sheet.appendRow([
      meta.submittedAt || new Date().toISOString(),
      ref,
      companyEn,
      companyAr,
      String(a.sector || ''),
      String(a.contact_name || ''),
      String(a.contact_email || ''),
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

    const subject = '[DJET Intake ' + ref + '] ' + (companyEn || companyAr || 'New Client');
    const recipients = RECIPIENT_EMAILS.join(',');
    MailApp.sendEmail({
      to: recipients,
      replyTo: String(a.contact_email || RECIPIENT_EMAILS[0]),
      subject: subject,
      body: markdownBrief + '\n\n---\nLogged in Google Sheet: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    });

    return jsonReply({ ok: true, reference: ref, notified: RECIPIENT_EMAILS });
  } catch (err) {
    return jsonReply({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
