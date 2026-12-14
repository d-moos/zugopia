import type { ContentBundle, LocaleCode } from "../schema";

/**
 * Resolves localized text with strict fallback:
 * - gsw (Swiss-German, user-written) -> de -> en -> key
 * - de -> en -> key
 * - en -> key
 */
export function resolveText(
  bundle: ContentBundle | null,
  locale: LocaleCode,
  key: string | undefined
): string {
  if (!key) return "";
  if (!bundle) return key;
  const { en, de, gsw } = bundle.locales;
  if (locale === "gsw") {
    if (gsw[key] && gsw[key].trim().length > 0) return gsw[key];
    if (de[key] && de[key].trim().length > 0) return de[key];
    return en[key] ?? key;
  }
  if (locale === "de") {
    if (de[key] && de[key].trim().length > 0) return de[key];
    return en[key] ?? key;
  }
  return en[key] ?? key;
}

export function isUsingGswFallback(
  bundle: ContentBundle | null,
  locale: LocaleCode,
  key: string | undefined
): boolean {
  if (locale !== "gsw" || !bundle || !key) return false;
  const val = bundle.locales.gsw[key];
  return !val || val.trim().length === 0;
}
