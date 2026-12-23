import type { LogoAnalysis, LogoSwatch } from './types';

function relativeLuminance(r: number, g: number, b: number): number {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 10) / 10;
}

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function rgbDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Pure browser-side logo analyzer: renders uploaded image/SVG to an offscreen canvas,
 * quantizes non-transparent & non-pure-white pixels into up to 6 dominant brand colors,
 * and computes WCAG contrast ratios against DJET Bone (#F2F0EA) and Ink (#0A0A0A).
 */
export async function analyzeLogoFile(file: File): Promise<LogoAnalysis> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Unsupported file type. Upload PNG, JPEG, WebP, or SVG.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode image preview.'));
    el.src = dataUrl;
  });

  const maxDim = 96;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 96, img.naturalHeight || 96));
  const w = Math.max(1, Math.round((img.naturalWidth || 96) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 96) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  ctx.drawImage(img, 0, 0, w, h);

  const pixels = ctx.getImageData(0, 0, w, h).data;
  const buckets = new Map<string, { count: number; sumR: number; sumG: number; sumB: number }>();
  let totalSampled = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const a = pixels[i + 3];
    if (a < 140) continue;
    // Skip near-white background pixels so actual logo inks stand out
    if (r > 246 && g > 246 && b > 246) continue;
    totalSampled += 1;
    const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
    const entry = buckets.get(key) ?? { count: 0, sumR: 0, sumG: 0, sumB: 0 };
    entry.count += 1;
    entry.sumR += r;
    entry.sumG += g;
    entry.sumB += b;
    buckets.set(key, entry);
  }

  const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
  const chosen: Array<{ rgb: [number, number, number]; count: number }> = [];

  for (const item of sorted) {
    const rgb: [number, number, number] = [item.sumR / item.count, item.sumG / item.count, item.sumB / item.count];
    if (chosen.some((c) => rgbDist(c.rgb, rgb) < 42)) continue;
    chosen.push({ rgb, count: item.count });
    if (chosen.length >= 6) break;
  }

  const lumBone = relativeLuminance(0xf2, 0xf0, 0xea);
  const lumInk = relativeLuminance(0x0a, 0x0a, 0x0a);

  const swatches: LogoSwatch[] = chosen.map((c) => {
    const [r, g, b] = c.rgb;
    const lum = relativeLuminance(r, g, b);
    return {
      hex: toHex(r, g, b),
      pct: totalSampled > 0 ? Math.max(1, Math.round((c.count / totalSampled) * 100)) : 0,
      contrastOnLight: contrastRatio(lum, lumBone),
      contrastOnDark: contrastRatio(lum, lumInk),
    };
  });

  return {
    fileName: file.name,
    fileType: file.type || 'image/*',
    fileSizeKb: Math.max(1, Math.round(file.size / 1024)),
    width: img.naturalWidth || w,
    height: img.naturalHeight || h,
    previewDataUrl: dataUrl,
    swatches,
  };
}
