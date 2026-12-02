import { createMobileMessages, type MobileMessageParams, type MobileText } from "./locale";
import en from "./locales/composer.en.json";
import zhCN from "./locales/composer.zh-CN.json";

export type ComposerMessage = keyof typeof zhCN;
type ComposerText = MobileText<ComposerMessage>;
type ComposerErrorKey = Extract<ComposerMessage, `error.${string}`>;
const catalog = createMobileMessages(zhCN, en);

export const useComposerText = catalog.useText;

export class ComposerError extends Error {
  constructor(readonly key: ComposerErrorKey, readonly params?: MobileMessageParams) {
    super(catalog.translate("zh-CN", key, params));
  }

  localized(text: ComposerText): string {
    return text(this.key, this.params);
  }
}
