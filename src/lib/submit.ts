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

  const tasks: Array<{ name: string; run: () => Promise<void> }> = [];

  // 1. Custom DJET webhook (Google Apps Script -> Google Sheets + multi-email Gmail)
  if (CUSTOM_WEBHOOK_URL) {
    tasks.push({
      name: 'sheet_relay',
      run: async () => {
        const resp = await fetch(CUSTOM_WEBHOOK_URL, {
          method: 'POST',
          // text/plain skips CORS OPTIONS preflight on Google Apps Script web apps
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
      },
    });
  }

  // 2. Web3Forms relay (uses FormData per official snippet to avoid CORS OPTIONS preflight)
  if (WEB3FORMS_KEY) {
    tasks.push({
      name: 'web3forms',
      run: async () => {
        const comp = String(payload.answers.company_name_en || payload.answers.company_name_ar || 'New Client');
        const fd = new FormData();
        fd.append('access_key', WEB3FORMS_KEY);
        fd.append('subject', `[DJET Intake ${payload.meta.reference}] ${comp}`);
        fd.append('from_name', 'DJET Systems — Discovery Portal');
        fd.append('name', String(payload.answers.contact_name || comp));
        fd.append('email', String(payload.answers.contact_email || CONTACT_EMAIL));
        fd.append('message', markdownBrief);

        const resp = await fetch('https://api.web3forms.com/submit', {
          method: 'POST',
          body: fd,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.success) {
          throw new Error(String(data?.message || `HTTP ${resp.status}`));
        }
      },
    });
  }

  if (tasks.length === 0) {
    return {
      ok: false,
      mode: 'manual',
      message: 'No live relay key configured in this build. Use Download .MD / .JSON, Email, or WhatsApp below.',
    };
  }

  const results = await Promise.allSettled(tasks.map((t) => t.run()));
  const succeeded = tasks.filter((_, i) => results[i].status === 'fulfilled').map((t) => t.name);
  const failed = tasks
    .map((t, i) => (results[i].status === 'rejected' ? `${t.name}: ${String((results[i] as PromiseRejectedResult).reason?.message || results[i].reason)}` : null))
    .filter((v): v is string => Boolean(v));

  if (succeeded.length === 0) {
    throw new Error(failed.join(' | '));
  }

  const mode: SubmitResult['mode'] = succeeded.includes('sheet_relay') ? 'webhook' : 'web3forms';
  const note = failed.length > 0 ? ` (backup pending: ${failed.join(', ')})` : '';
  return {
    ok: true,
    mode,
    message: `Brief saved & emailed to DJET Systems via ${succeeded.join(' + ')}.${note}`,
  };
}
