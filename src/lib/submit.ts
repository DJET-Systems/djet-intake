import type { IntakePayload } from './types';

export interface SubmitResult {
  ok: boolean;
  mode: 'webhook' | 'web3forms' | 'manual';
  message: string;
}

const WEB3FORMS_KEY = (import.meta.env.VITE_WEB3FORMS_KEY ?? '').trim();
const RAW_WEBHOOK_URL = (import.meta.env.VITE_INTAKE_WEBHOOK_URL ?? '').trim();
const CUSTOM_WEBHOOK_URL = /^https:\/\//i.test(RAW_WEBHOOK_URL) ? RAW_WEBHOOK_URL : '';
export const CONTACT_EMAIL = (import.meta.env.VITE_CONTACT_EMAIL ?? '').trim();
export const WHATSAPP_NUMBER = (import.meta.env.VITE_WHATSAPP_NUMBER ?? '').replace(/[^\d]/g, '');

const REQUEST_TIMEOUT_MS = 15000;

export function hasLiveRelay(): boolean {
  return Boolean(CUSTOM_WEBHOOK_URL || WEB3FORMS_KEY);
}

export function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const safeName = filename.replace(/[^\w.\-]/g, '_').slice(0, 120) || 'brief.txt';
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchWithTimeout(input: string, init: RequestInit): Promise<Response> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? window.setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : 0;
  try {
    return await fetch(input, { ...init, signal: ctrl ? ctrl.signal : undefined });
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export async function transmitBrief(
  payload: IntakePayload,
  markdownBrief: string,
  honeypotChecked: boolean,
): Promise<SubmitResult> {
  if (honeypotChecked) {
    return { ok: true, mode: 'manual', message: 'Submission ignored.' };
  }

  if (!CUSTOM_WEBHOOK_URL && !WEB3FORMS_KEY) {
    return {
      ok: false,
      mode: 'manual',
      message: 'Manual export mode: use Download .MD / .JSON or Print PDF below.',
    };
  }

  const errors: string[] = [];

  // 1. Primary: DJET Google Apps Script relay (Google Sheets + dual Gmail delivery; zero CORS preflight)
  if (CUSTOM_WEBHOOK_URL) {
    try {
      const resp = await fetchWithTimeout(CUSTOM_WEBHOOK_URL, {
        method: 'POST',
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
      return {
        ok: true,
        mode: 'webhook',
        message: 'Brief transmitted and archived to DJET Systems.',
      };
    } catch (err) {
      errors.push(`relay: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Fallback: Web3Forms (FormData)
  if (WEB3FORMS_KEY) {
    try {
      const comp = String(payload.answers.company_name_en || payload.answers.company_name_ar || 'New Client');
      const fd = new FormData();
      fd.append('access_key', WEB3FORMS_KEY);
      fd.append('subject', `[DJET Intake ${payload.meta.reference}] ${comp}`);
      fd.append('from_name', 'DJET Systems Discovery Portal');
      fd.append('name', String(payload.answers.contact_name || comp));
      if (payload.answers.contact_email || CONTACT_EMAIL) {
        fd.append('email', String(payload.answers.contact_email || CONTACT_EMAIL));
      }
      fd.append('message', markdownBrief);

      const resp = await fetchWithTimeout('https://api.web3forms.com/submit', {
        method: 'POST',
        body: fd,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.success) {
        throw new Error(String(data?.message || `HTTP ${resp.status}`));
      }
      return {
        ok: true,
        mode: 'web3forms',
        message: 'Brief transmitted to DJET Systems.',
      };
    } catch (err) {
      errors.push(`fallback: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(errors.join(' | '));
}
