import { TASK_PRIORITY_PRESETS } from "../../src/priority";
import { sameOriginHeaders } from "../../src/media-page-url";
import { ComposerError } from "./composer-text";

export const mobilePriorities = [
  { value: TASK_PRIORITY_PRESETS.high, key: "priority.high" },
  { value: TASK_PRIORITY_PRESETS.normal, key: "priority.normal" },
  { value: TASK_PRIORITY_PRESETS.low, key: "priority.low" },
] as const;

export function sameComposerOrigin(source: string, target?: string) {
  return !!target && sameOriginHeaders(source, target, { same: "yes" }).same === "yes";
}

export function composerHeaders(source: string, target: string, fields: Record<string, string>) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(sameOriginHeaders(source, target, fields))) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (/[\u0000-\u001f\u007f]/.test(value) || new TextEncoder().encode(trimmed).length > 4096) {
      throw new ComposerError("error.headerLine", { name });
    }
    if (name === "Authorization" && new URL(target).protocol !== "https:") {
      throw new ComposerError("error.authorizationHttps");
    }
    headers[name] = trimmed;
  }
  return Object.keys(headers).length ? headers : undefined;
}
