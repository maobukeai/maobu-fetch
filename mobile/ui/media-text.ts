import { createMobileMessages } from "./locale";
import en from "./locales/media.en.json";
import zhCN from "./locales/media.zh-CN.json";

export const { translate: translateMedia, text: mediaText, useText: useMediaText } = createMobileMessages(zhCN, en);
export type MediaText = ReturnType<typeof useMediaText>;
