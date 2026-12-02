import { createMobileMessages, type MobileText } from "../locale";
import en from "../locales/settings-pages.en.json";
import zhCN from "../locales/settings-pages.zh-CN.json";

export type SettingsPageMessage = keyof typeof zhCN;
export type SettingsPageText = MobileText<SettingsPageMessage>;
export const { useText: useSettingsPageText, text: settingsPageText, translate: translateSettingsPage } = createMobileMessages(zhCN, en);
