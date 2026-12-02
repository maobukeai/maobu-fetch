import { call, type MobileTaskTemplate, type ThemeMode } from "../bridge";
import type { MobileCompletionAction } from "../completion-action";
import { loadCustomSpeedPresets, normalizeCustomSpeeds, saveCustomSpeedPresets } from "./speed-presets-storage";

export interface PortableMobilePrefs {
  theme_mode?: ThemeMode;
  media_quality_max?: number;
  clipboard_enabled?: boolean;
  default_completion_action?: MobileCompletionAction;
}

type ManualPreset = Pick<MobileTaskTemplate, "id" | "name" | "connections" | "speed_limit_kbps" | "collision_policy" | "scheduled_at">;
export interface ClientWorkspace {
  mobile_prefs?: PortableMobilePrefs | null;
  speed_presets_kbps?: number[];
  manual_templates?: ManualPreset[];
}

export async function snapshotClientWorkspace(): Promise<ClientWorkspace> {
  const [prefs, clipboardEnabled, presets] = await Promise.all([
    call<PortableMobilePrefs>("mobile_prefs_get"), call<boolean>("clipboard_enabled"),
    call<Array<MobileTaskTemplate & { is_builtin?: boolean }>>("task_templates_list"),
  ]);
  return {
    mobile_prefs: { theme_mode: prefs.theme_mode, media_quality_max: prefs.media_quality_max,
      default_completion_action: prefs.default_completion_action, clipboard_enabled: clipboardEnabled },
    speed_presets_kbps: loadCustomSpeedPresets(),
    manual_templates: presets.filter(preset => !preset.is_builtin && !preset.id.startsWith("builtin-")).map(
      ({ id, name, connections, speed_limit_kbps, collision_policy, scheduled_at }) => ({ id, name, connections, speed_limit_kbps, collision_policy, scheduled_at }),
    ),
  };
}

export async function mergeClientWorkspace(workspace: ClientWorkspace | undefined) {
  const prefs = workspace?.mobile_prefs ?? undefined;
  if (prefs) {
    const { theme_mode, media_quality_max, default_completion_action, clipboard_enabled } = prefs;
    if (theme_mode !== undefined || media_quality_max !== undefined || default_completion_action !== undefined) {
      await call("mobile_prefs_set", { theme_mode, media_quality_max, default_completion_action });
    }
    if (clipboard_enabled !== undefined) await call("clipboard_enabled", { value: clipboard_enabled });
  }

  let imported = 0;
  let skipped = 0;
  if (workspace?.speed_presets_kbps?.length) {
    const current = loadCustomSpeedPresets();
    const next = normalizeCustomSpeeds([...current, ...workspace.speed_presets_kbps]);
    if (next.length > current.length) saveCustomSpeedPresets(next);
    imported += next.length - current.length;
    skipped += workspace.speed_presets_kbps.length - (next.length - current.length);
  }
  if (workspace?.manual_templates?.length) {
    const existing = new Set((await call<MobileTaskTemplate[]>("task_templates_list")).map(template => template.id));
    for (const template of workspace.manual_templates) {
      if (existing.has(template.id)) { skipped += 1; continue; }
      await call("task_template_save", template);
      existing.add(template.id);
      imported += 1;
    }
  }
  return { prefs, imported, skipped };
}
