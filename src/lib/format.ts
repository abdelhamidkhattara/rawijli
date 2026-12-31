import { format, parseISO } from "date-fns";
import { ar, enUS } from "date-fns/locale";
import { getLanguage } from "@/i18n/core";

function locale() {
  return getLanguage() === "ar" ? ar : enUS;
}

function numberLocale() {
  return getLanguage() === "ar" ? "ar-u-nu-latn" : "en-US";
}

export function money(n: number, currency = "USD") {
  const maximumFractionDigits = n >= 1000 ? 0 : 2;
  if (getLanguage() === "ar") {
    const amount = new Intl.NumberFormat(numberLocale(), { maximumFractionDigits }).format(n);
    return currency === "USD" ? `$${amount}` : `${amount} ${currency}`;
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits,
  }).format(n);
}

export function compact(n: number) {
  return new Intl.NumberFormat(numberLocale(), {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

export function number(n: number) {
  return new Intl.NumberFormat(numberLocale()).format(n);
}

export function pct(n: number, digits = 2) {
  return `${n.toFixed(digits)}%`;
}

export function roas(n: number) {
  return `${n.toFixed(2)}${getLanguage() === "ar" ? "×" : "x"}`;
}

export function day(iso: string, pattern = "MMM d") {
  return format(parseISO(iso), pattern, { locale: locale() });
}

export function when(iso: string | null | undefined) {
  if (!iso) return "—";
  const date = parseISO(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "MMM d, h:mm a", { locale: locale() });
}
