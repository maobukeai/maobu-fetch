export const CUSTOM_SPEED_LIMIT = 6;
const STORAGE_KEY = "maobu_mobile_custom_speed_presets_v1";

export function normalizeCustomSpeeds(values: unknown): number[] {
  return Array.isArray(values)
    ? [...new Set(values.map(Number).filter(n => Number.isInteger(n) && n > 0 && n <= 1048576))].slice(0, CUSTOM_SPEED_LIMIT)
    : [];
}

export function loadCustomSpeedPresets(): number[] {
  try {
    return normalizeCustomSpeeds(JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]"));
  } catch {
    return [];
  }
}

export function saveCustomSpeedPresets(values: number[]) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeCustomSpeeds(values)));
}
