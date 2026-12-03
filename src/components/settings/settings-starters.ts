import type { CategoryRule, CategoryRuleType, TaskTemplate } from "../../types";
import { SETTINGS_SECTION_META, type SettingsSectionId } from "./settings-fusion";

export const SETTINGS_TARGET_SECTION_STORAGE_KEY = "maobu_settings_target_section";

export interface CategoryRuleStarter {
  key: string;
  name: string;
  shortLabel: string;
  rule_type: CategoryRuleType;
  pattern: string;
  subfolder: string;
  description: string;
}

export interface TaskTemplateStarter {
  key: string;
  name: string;
  shortLabel: string;
  domain_pattern: string;
  connections: 1 | 2 | 4 | 8 | 16 | 32;
  description: string;
}

export const CATEGORY_RULE_STARTERS: ReadonlyArray<CategoryRuleStarter> = [
  {
    key: "programs",
    name: "安装包 (Programs)",
    shortLabel: "安装包",
    rule_type: "regex",
    pattern: "\\.(exe|msi|msix|msixbundle|appx)$",
    subfolder: "Programs",
    description: "自动归类 Windows 安装程序 (.exe / .msi / .msix / .appx)",
  },
  {
    key: "archives",
    name: "压缩归档 (Archives)",
    shortLabel: "压缩归档",
    rule_type: "regex",
    pattern: "\\.(zip|7z|rar|tar|gz|xz|zst)$",
    subfolder: "Archives",
    description: "自动归类常见压缩包 (.zip / .7z / .rar / .tar / .gz / .xz / .zst)",
  },
  {
    key: "videos",
    name: "视频媒体 (Videos)",
    shortLabel: "视频媒体",
    rule_type: "mime",
    pattern: "video",
    subfolder: "Videos",
    description: "按 MIME 主类型 video 自动归类视频文件",
  },
  {
    key: "music",
    name: "音频音乐 (Music)",
    shortLabel: "音频音乐",
    rule_type: "mime",
    pattern: "audio",
    subfolder: "Music",
    description: "按 MIME 主类型 audio 自动归类音乐与音频文件",
  },
  {
    key: "isos",
    name: "系统镜像 (ISOs)",
    shortLabel: "系统镜像",
    rule_type: "regex",
    pattern: "\\.(iso|img|wim|vhd|vhdx)$",
    subfolder: "ISOs",
    description: "自动归类系统光盘与虚拟磁盘镜像 (.iso / .img / .wim / .vhd / .vhdx)",
  },
  {
    key: "documents",
    name: "文档电子书 (Documents)",
    shortLabel: "文档电子书",
    rule_type: "regex",
    pattern: "\\.(pdf|epub|mobi|docx|xlsx|pptx)$",
    subfolder: "Documents",
    description: "自动归类电子书与办公文档 (.pdf / .epub / .mobi / .docx / .xlsx / .pptx)",
  },
];

export const TASK_TEMPLATE_STARTERS: ReadonlyArray<TaskTemplateStarter> = [
  {
    key: "github-releases",
    name: "GitHub Releases 高速下载",
    shortLabel: "GitHub Releases",
    domain_pattern: "*.github.com",
    connections: 16,
    description: "针对 GitHub 及子域名启用 16 路并发加速",
  },
  {
    key: "huggingface-models",
    name: "HuggingFace 模型库",
    shortLabel: "HuggingFace",
    domain_pattern: "*.huggingface.co",
    connections: 16,
    description: "针对 HuggingFace 大模型权重与数据集启用 16 路并发",
  },
  {
    key: "opensource-mirrors",
    name: "开源镜像站加速",
    shortLabel: "开源镜像站",
    domain_pattern: "mirrors.*",
    connections: 32,
    description: "针对开源镜像站大文件与系统镜像启用 32 路高并发",
  },
];

/**
 * Cleanly join a subfolder name onto a Windows or POSIX base download directory.
 * Falls back gracefully to the trimmed subfolder name when baseDownloadDir is empty.
 */
export function joinStarterDirectory(baseDownloadDir: string, subfolder: string): string {
  const cleanSub = subfolder.trim().replace(/^[/\\]+|[/\\]+$/g, "");
  const cleanBase = baseDownloadDir.trim();
  if (!cleanBase) {
    return cleanSub;
  }
  if (!cleanSub) {
    return cleanBase;
  }

  const isWindowsDrive = /^[A-Za-z]:/.test(cleanBase);
  const sep = cleanBase.includes("\\") || isWindowsDrive ? "\\" : "/";

  // Handle bare POSIX root "/" or Windows root "C:\" / "C:"
  if (cleanBase === "/") {
    return `/${cleanSub}`;
  }
  if (/^[A-Za-z]:[/\\]*$/.test(cleanBase)) {
    return `${cleanBase.slice(0, 2)}\\${cleanSub}`;
  }

  const trimmedBase = cleanBase.replace(/[/\\]+$/, "");
  return `${trimmedBase}${sep}${cleanSub}`;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeDomainKey(pattern: string): string {
  return pattern.trim().toLowerCase().replace(/^\*\./, "");
}

export function buildStarterCategoryRule(
  starter: CategoryRuleStarter,
  baseDownloadDir: string,
  nextPriority: number
): CategoryRule {
  return {
    id: `starter-category-${starter.key}`,
    name: starter.name,
    rule_type: starter.rule_type,
    pattern: starter.pattern,
    target_directory: joinStarterDirectory(baseDownloadDir, starter.subfolder),
    enabled: true,
    priority: nextPriority,
  };
}

export function isCategoryStarterInstalled(
  starter: CategoryRuleStarter,
  existingRules: ReadonlyArray<CategoryRule>
): boolean {
  const starterId = `starter-category-${starter.key}`;
  const targetName = normalizeText(starter.name);
  const targetPattern = normalizeText(starter.pattern);

  return existingRules.some((rule) => {
    if (rule.id === starterId) return true;
    if (normalizeText(rule.name) === targetName) return true;
    return (
      rule.rule_type === starter.rule_type &&
      normalizeText(rule.pattern) === targetPattern
    );
  });
}

export function findMissingCategoryStarters(
  existingRules: ReadonlyArray<CategoryRule>
): CategoryRuleStarter[] {
  return CATEGORY_RULE_STARTERS.filter(
    (starter) => !isCategoryStarterInstalled(starter, existingRules)
  );
}

export function buildStarterTaskTemplate(
  starter: TaskTemplateStarter,
  nextPriority: number
): TaskTemplate {
  return {
    id: `starter-template-${starter.key}`,
    name: starter.name,
    domain_pattern: starter.domain_pattern,
    connections: starter.connections,
    speed_limit: null,
    headers: null,
    destination: null,
    completion_action: null,
    enabled: true,
    priority: nextPriority,
  };
}

export function isTemplateStarterInstalled(
  starter: TaskTemplateStarter,
  existingTemplates: ReadonlyArray<TaskTemplate>
): boolean {
  const starterId = `starter-template-${starter.key}`;
  const targetName = normalizeText(starter.name);
  const targetDomain = normalizeDomainKey(starter.domain_pattern);

  return existingTemplates.some((tpl) => {
    if (tpl.id === starterId) return true;
    if (normalizeText(tpl.name) === targetName) return true;
    return normalizeDomainKey(tpl.domain_pattern) === targetDomain;
  });
}

export function findMissingTemplateStarters(
  existingTemplates: ReadonlyArray<TaskTemplate>
): TaskTemplateStarter[] {
  return TASK_TEMPLATE_STARTERS.filter(
    (starter) => !isTemplateStarterInstalled(starter, existingTemplates)
  );
}

export function isValidSettingsSection(value: unknown): value is SettingsSectionId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SETTINGS_SECTION_META, value)
  );
}

export function resolveInitialSettingsSection(
  initialSection?: string | null,
  storedSection?: string | null
): SettingsSectionId {
  if (isValidSettingsSection(storedSection)) {
    return storedSection;
  }
  if (isValidSettingsSection(initialSection)) {
    return initialSection;
  }
  return "general";
}
