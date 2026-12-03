/**
 * Decimal-string money helpers (no float arithmetic).
 * Money travels as strings like "12345.00". Internally we convert to integer paise.
 * Used by the mock backend for all maths and by the UI only for validation/comparison
 * (the UI never recomputes totals — it shows server totals).
 */

export type Money = string;

const MONEY_RE = /^-?\d+(\.\d{1,2})?$/;

export function isMoney(v: unknown): v is string {
  return typeof v === 'string' && MONEY_RE.test(v.trim());
}

/** "1234.5" → 123450 (integer paise). Parses the string; never multiplies floats. */
export function toPaise(v: string | number | null | undefined): number {
  if (v === null || v === undefined || v === '') return 0;
  const s = typeof v === 'number' ? String(v) : v.trim();
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [int = '0', frac = ''] = body.split('.');
  const f = (frac + '00').slice(0, 2);
  const rest = frac.slice(2);
  let p = Number(int || '0') * 100 + Number(f);
  if (rest && Number(rest[0]) >= 5) p += 1; // round half up on the third decimal
  return neg ? -p : p;
}

/** 123450 → "1234.50" */
export function fromPaise(p: number): Money {
  const n = Math.round(p);
  const neg = n < 0;
  const a = Math.abs(n);
  const s = `${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

export function sumMoney(values: (string | null | undefined)[]): Money {
  return fromPaise(values.reduce((acc, v) => acc + toPaise(v ?? '0'), 0));
}

export function subMoney(a: string, b: string): Money {
  return fromPaise(toPaise(a) - toPaise(b));
}

/** -1 / 0 / 1 */
export function cmpMoney(a: string | null | undefined, b: string | null | undefined): number {
  const d = toPaise(a ?? '0') - toPaise(b ?? '0');
  return d === 0 ? 0 : d < 0 ? -1 : 1;
}

/** Normalise user input "1,234.5" → "1234.50" (or null if invalid). */
export function normaliseMoney(input: string): Money | null {
  const s = input.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return fromPaise(toPaise(s));
}

/** Percentage string ("12", "0.75") → basis points × 100 (i.e. 1/10000 of a percent) as integer. */
export function rateToMicro(rate: string | number): number {
  const s = String(rate).trim();
  const [int = '0', frac = ''] = s.split('.');
  return Number(int) * 10000 + Number((frac + '0000').slice(0, 4));
}

/** paise × percent (string) → paise, rounded half-up. */
export function percentOf(paise: number, rate: string | number): number {
  const micro = rateToMicro(rate); // 12% → 120000
  return Math.round((paise * micro) / 1_000_000);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n]!;
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
}
function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
}

/** Indian numbering: "Rupees Forty Two Thousand Five Hundred and Paise Fifty Only". */
export function amountInWords(m: Money): string {
  const p = Math.abs(toPaise(m));
  let r = Math.floor(p / 100);
  const paise = p % 100;
  if (r === 0 && paise === 0) return 'Rupees Zero Only';
  const parts: string[] = [];
  const crore = Math.floor(r / 10_000_000);
  r %= 10_000_000;
  const lakh = Math.floor(r / 100_000);
  r %= 100_000;
  const thousand = Math.floor(r / 1000);
  r %= 1000;
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (r) parts.push(threeDigits(r));
  const rupees = parts.length ? `Rupees ${parts.join(' ')}` : 'Rupees Zero';
  return `${rupees}${paise ? ` and Paise ${twoDigits(paise)}` : ''} Only`;
}
