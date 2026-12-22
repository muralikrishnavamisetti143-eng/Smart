/** Company colour → the app's `brand-*` palette and the dark menu shades (CSS variables read by tailwind.config.js). */
export const DEFAULT_BRAND = '#0f766e';

type Rgb = [number, number, number];

const parse = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as Rgb;
const valid = (hex?: string | null): hex is string => !!hex && /^#[0-9a-f]{6}$/i.test(hex);

function contrastWithWhite(c: Rgb) {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** A colour dark enough for white text on it (WCAG AA 4.5:1): pale choices are darkened step by step. */
function readable(hex: string): Rgb {
  let base = parse(valid(hex) ? hex : DEFAULT_BRAND);
  while (contrastWithWhite(base) < 4.5) base = mix(base, [0, 0, 0], 0.06);
  return base;
}

/** Near-black tinted with the brand: the menu sits on a very dark shade of the company colour. */
const deep = (c: Rgb, t: number): Rgb => mix(c, mix(c, [4, 14, 14], 0.92), t);

export function brandPalette(hex: string): Record<string, string> {
  const white: Rgb = [255, 255, 255];
  const black: Rgb = [0, 0, 0];
  const base = readable(hex);
  const steps: [string, Rgb][] = [
    ['50', mix(base, white, 0.93)], ['100', mix(base, white, 0.86)], ['200', mix(base, white, 0.72)], ['300', mix(base, white, 0.52)],
    ['400', mix(base, white, 0.3)], ['500', mix(base, white, 0.12)], ['600', base], ['700', mix(base, black, 0.14)],
    ['800', mix(base, black, 0.3)], ['900', mix(base, black, 0.45)],
    // Sidebar: top and bottom of its gradient, and the muted text for its section labels.
    ['sidebar', deep(base, 0.62)], ['sidebar-end', deep(base, 0.72)], ['sidebar-muted', mix(base, white, 0.55)],
  ];
  return Object.fromEntries(steps.map(([k, c]) => [`--brand-${k}`, c.join(' ')]));
}

export function applyBrand(hex?: string | null, secondary?: string | null) {
  Object.entries(brandPalette(hex || DEFAULT_BRAND)).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
  if (secondary !== undefined) applySecondary(secondary); // undefined: keep the current second colour
}

/** Second company colour: `--brand-secondary` (made dark enough for white text); the lower end of the menu's gradient is a deep shade of it. */
export function applySecondary(hex?: string | null) {
  const root = document.documentElement.style;
  if (valid(hex)) {
    const c = readable(hex);
    root.setProperty('--brand-secondary', c.join(' '));
    root.setProperty('--brand-sidebar-end', deep(c, 0.72).join(' '));
  } else {
    root.removeProperty('--brand-secondary');
    // Back to the primary colour's own deep shade.
    const p = document.documentElement.style.getPropertyValue('--brand-600').trim().split(/\s+/).map(Number) as Rgb;
    if (p.length === 3 && p.every((n) => !Number.isNaN(n))) root.setProperty('--brand-sidebar-end', deep(p, 0.72).join(' '));
  }
}
