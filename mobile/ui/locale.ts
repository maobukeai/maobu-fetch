import { useCallback } from "react";
import { getLocale, useLocale, type Locale } from "../../src/i18n";
import en from "./locales/en.json";
import zhCN from "./locales/zh-CN.json";

export { getLocale as getMobileLocale, setLocale as setMobileLocale, useLocale as useMobileLocale } from "../../src/i18n";
export type MobileLocale = Locale;
export type MobileMessage = keyof typeof zhCN;
export type MobileMessageParams = Record<string, string | number>;
export type MobileText<Key extends string> = (key: Key, params?: MobileMessageParams) => string;

export function createMobileMessages<Key extends string>(
  chinese: Record<Key, string>,
  english: NoInfer<Record<Key, string>>,
) {
  const catalogs: Record<MobileLocale, Record<Key, string>> = { "zh-CN": chinese, en: english };

  function translate(locale: MobileLocale, key: Key, params?: MobileMessageParams): string {
    const template = catalogs[locale][key];
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (token, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : token,
    );
  }

  function text(key: Key, params?: MobileMessageParams): string {
    return translate(getLocale(), key, params);
  }

  function useText(): MobileText<Key> {
    const locale = useLocale();
    return useCallback((key, params) => translate(locale, key, params), [locale]);
  }

  return { translate, text, useText };
}

export const { translate: translateMobile, text: mobileText, useText: useMobileText } = createMobileMessages(zhCN, en);
