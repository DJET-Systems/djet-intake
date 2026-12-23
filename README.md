# DJET Systems — Client Discovery & Intake Portal (`intake.djet.online`)

> **Permanence by Design.** Reusable, zero-bloat, bilingual (**Arabic RTL default / English LTR toggle**) client discovery web app built strictly with **DJET Visual Identity v1.0** (`Ink #0A0A0A`, `Bone #F2F0EA`, `Signal #FF5A1F`, `IBM Plex Sans / Arabic / Mono`).

Designed specifically for engagements where a company approaches DJET Systems with **only a logo** (e.g., landing page + CMS/dashboard, corporate portal, internal system, or full digital ecosystem).

---

## Features

- **10 Structured Discovery Sections (~45 bilingual questions)** covering identity, brand/visual direction from a logo alone, scope & goals, sitemap/content readiness, **Dashboard/CMS control requirements**, **conditional sector-specific modules** (e.g., Engineering & Construction CAD/BIM/3ds Max/Before-After/RFQ fields), domain/email/hosting/integrations, asset handover checklist, timeline/budget/legal, and review/transmit.
- **Client-Side Logo Palette & Contrast Extractor:** Clients drop their logo (`PNG`/`JPG`/`SVG`) to preview it on `White #FFFFFF`, `Bone #F2F0EA`, and `Ink #0A0A0A` surfaces, extract dominant hex colors automatically (with WCAG contrast ratios), and embed the palette directly into the engineering brief — zero server upload required.
- **URL Pre-Fill Links for Every Client:** Share personalized links without storing any private client data in this repository:
  ```text
  https://intake.djet.online/?client=Acme+Construction&sector=construction&ref=DJET-BRF-001&scope=landing,portfolio,cms&lang=ar
  ```
- **Local Auto-Save Drafts:** Stored in `localStorage` so clients never lose progress.
- **Multiple Export & Relay Modes:**
  - Live POST to **Web3Forms** (`VITE_WEB3FORMS_KEY`) or any **custom webhook** (`VITE_INTAKE_WEBHOOK_URL`, e.g., Google Apps Script / Django API / n8n).
  - **Download `.md` Engineering Brief** (ready to drop straight into the client's repo as `DISCOVERY_BRIEF.md`).
  - **Download `.json` Payload** (machine-readable for scaffolding, quoting, or AI agents).
  - **Print / Save PDF Dossier** (`@media print` styled cleanly).
  - **Copy Markdown / Email (`mailto:`) / WhatsApp (`wa.me`)** fallback.

---

## Supported Query Parameters

| Param | Example | Maps To |
| :--- | :--- | :--- |
| `client` | `Acme+Contracting` | `company_name_en` |
| `client_ar` | `أكمي+للمقاولات` | `company_name_ar` |
| `sector` | `construction` / `healthcare` / `realestate` / `retail` | `sector` (unlocks tailored Section 06) |
| `ref` | `DJET-QTN-2026-001` | `project_ref` |
| `hq` | `Cairo,+Egypt` | `headquarters` |
| `scope` | `landing,portfolio,cms` | `project_types` (comma-separated) |
| `theme` | `light` / `dark` / `toggle` | `surface_theme` |
| `budget` | `15k_35k` / `35k_80k` | `budget_band` |
| `domain` | `example.com` | `domain_name` |
| `lang` | `ar` / `en` | UI language (`ar` RTL default) |

---

## Local Development & Build

```bash
npm install
npm run dev       # http://localhost:4180
npm run typecheck # strict TypeScript check
npm run build     # outputs dist/ for GitHub Pages / any static host
```

---

## Deployment (`intake.djet.online` via GitHub Pages)

1. Push to `main` (GitHub Actions workflow `.github/workflows/deploy.yml` builds and publishes `dist/` with `CNAME`).
2. In your DNS provider for `djet.online`, add:
   - **Type:** `CNAME` | **Name:** `intake` | **Value:** `djet-systems.github.io`
3. In GitHub Repo **Settings → Secrets & variables → Actions**:
   - **Recommended (Zero CORS issues, logs every client in Google Sheets + emails you):** Deploy [`docs/GOOGLE_APPS_SCRIPT_RELAY.js`](docs/GOOGLE_APPS_SCRIPT_RELAY.js) as a Google Apps Script Web App (`Anyone`), and set Variable `VITE_INTAKE_WEBHOOK_URL`.
   - *(Alternative)* Secret `VITE_WEB3FORMS_KEY` *(note: check Web3Forms domain allowlist if using a subdomain or `github.io` host)*.
   - *(Optional)* Variable `VITE_CONTACT_EMAIL` (defaults to `anas@djet.online`) & `VITE_WHATSAPP_NUMBER`.

---

## Question Bank Documentation

See [`docs/QUESTION_BANK.md`](docs/QUESTION_BANK.md) for the complete offline Arabic/English questionnaire reference.

---

```text
sha256("Permanence by Design") = e63b9560cae46fa64e291dc5023b2f6098d929d801f918f23a7bca3e9d731c82
```
