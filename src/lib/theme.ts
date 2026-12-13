/** Company colour → the app's `brand-*` palette (CSS variables read by tailwind.config.js). */
export const DEFAULT_BRAND = '#4f46e5';

type Rgb = [number, number, number];

const parse = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as Rgb;

function contrastWithWhite(c: Rgb) {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

export function brandPalette(hex: string): Record<string, string> {
  const white: Rgb = [255, 255, 255];
  const black: Rgb = [0, 0, 0];
  let base = parse(/^#[0-9a-f]{6}$/i.test(hex) ? hex : DEFAULT_BRAND);
  // White text sits on this colour (sidebar, buttons): darken pale choices until it is readable (WCAG AA 4.5:1).
  while (contrastWithWhite(base) < 4.5) base = mix(base, black, 0.06);
  const steps: [string, Rgb][] = [
    ['50', mix(base, white, 0.93)], ['100', mix(base, white, 0.86)], ['200', mix(base, white, 0.72)], ['300', mix(base, white, 0.52)],
    ['400', mix(base, white, 0.3)], ['500', mix(base, white, 0.12)], ['600', base], ['700', mix(base, black, 0.14)],
    ['800', mix(base, black, 0.3)], ['900', mix(base, black, 0.45)],
  ];
  return Object.fromEntries(steps.map(([k, c]) => [`--brand-${k}`, c.join(' ')]));
}

export function applyBrand(hex?: string | null) {
  Object.entries(brandPalette(hex || DEFAULT_BRAND)).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
}
