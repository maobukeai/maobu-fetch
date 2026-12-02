import { createMobileMessages } from "./locale";
import en from "./locales/settings-en.json";
import zhCN from "./locales/settings-zh-CN.json";

export const { useText: useSettingsText, text: settingsText, translate: translateSettings } = createMobileMessages(zhCN, en);
