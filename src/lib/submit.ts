import type { IntakePayload } from './types';

export interface SubmitResult {
  ok: boolean;
  mode: 'webhook' | 'web3forms' | 'manual';
  message: string;
}

const WEB3FORMS_KEY = (import.meta.env.VITE_WEB3FORMS_KEY ?? '').trim();
const CUSTOM_WEBHOOK_URL = (import.meta.env.VITE_INTAKE_WEBHOOK_URL ?? '').trim();
export const CONTACT_EMAIL = (import.meta.env.VITE_CONTACT_EMAIL ?? 'anas@djet.online').trim();
export const WHATSAPP_NUMBER = (import.meta.env.VITE_WHATSAPP_NUMBER ?? '').replace(/[^\d]/g, '');

export function hasLiveRelay(): boolean {
  return Boolean(CUSTOM_WEBHOOK_URL || WEB3FORMS_KEY);
}

export function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function transmitBrief(
  payload: IntakePayload,
  markdownBrief: string,
  honeypotChecked: boolean,
): Promise<SubmitResult> {
  if (honeypotChecked) {
    return { ok: true, mode: 'manual', message: 'Submission ignored.' };
  }

  // 1. Prefer custom DJET webhook (Google Apps Script / Django / n8n) if configured
  if (CUSTOM_WEBHOOK_URL) {
    const resp = await fetch(CUSTOM_WEBHOOK_URL, {
      method: 'POST',
      // Use text/plain so browsers skip CORS OPTIONS preflight on Google Apps Script web apps
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, markdownBrief }),
    });
    const text = await resp.text().catch(() => '');
    let parsed: { ok?: boolean; error?: string } = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!resp.ok || parsed.ok === false) {
      throw new Error(parsed.error || `Webhook HTTP ${resp.status}`);
    }
    return { ok: true, mode: 'webhook', message: 'Brief saved & emailed to DJET Systems.' };
  }

  // 2. Otherwise use Web3Forms (same relay pattern as djet.online)
  if (WEB3FORMS_KEY) {
    const comp = String(payload.answers.company_name_en || payload.answers.company_name_ar || 'New Client');
    const body = {
      access_key: WEB3FORMS_KEY,
      subject: `[DJET Intake ${payload.meta.reference}] ${comp}`,
      from_name: 'DJET Systems — Discovery Portal',
      name: String(payload.answers.contact_name || comp),
      email: String(payload.answers.contact_email || CONTACT_EMAIL),
      message: markdownBrief,
    };

    const resp = await fetch('https://api.web3forms.com/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.success) {
      throw new Error(String(data?.message || `HTTP ${resp.status}`));
    }
    return { ok: true, mode: 'web3forms', message: 'Brief transmitted via Web3Forms to DJET Systems.' };
  }

  return {
    ok: false,
    mode: 'manual',
    message: 'No live relay key configured in this build. Use Download .MD / .JSON, Email, or WhatsApp below.',
  };
}
