/** Phone number helpers. Everything stored is E.164 (+91XXXXXXXXXX). */

export function toE164(input: string): string | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  const plus = raw.startsWith("+");
  let d = raw.replace(/\D/g, "");
  if (!d) return null;
  if (plus) return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = `91${d.slice(1)}`;
  else if (d.length === 10) d = `91${d}`;
  if (d.startsWith("91") && d.length !== 12) return null;
  return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
}

/** Last 10 digits: how numbers from Vonage (various formats, extensions excluded) are compared. */
export const last10 = (n: unknown) => String(n ?? "").replace(/\D/g, "").slice(-10);

export function sameNumber(a: unknown, b: unknown): boolean {
  const x = last10(a);
  const y = last10(b);
  return x.length >= 7 && x === y;
}

/** The shape Vonage wants for a pstn destination. */
export function forVonage(e164: string, format: "digits" | "plus" | "national"): string {
  const d = e164.replace(/\D/g, "");
  if (format === "plus") return `+${d}`;
  if (format === "national") return d.startsWith("91") ? `0${d.slice(2)}` : d;
  return d;
}

export const mask = (n: unknown) => String(n ?? "").replace(/\d(?=\d{4})/g, "•");
