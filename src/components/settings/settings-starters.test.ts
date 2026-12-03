import type { CategoryRule, TaskTemplate } from "../../types";
import {
  CATEGORY_RULE_STARTERS,
  SETTINGS_TARGET_SECTION_STORAGE_KEY,
  TASK_TEMPLATE_STARTERS,
  buildStarterCategoryRule,
  buildStarterTaskTemplate,
  findMissingCategoryStarters,
  findMissingTemplateStarters,
  isCategoryStarterInstalled,
  isTemplateStarterInstalled,
  isValidSettingsSection,
  joinStarterDirectory,
  resolveInitialSettingsSection,
} from "./settings-starters";

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(
      message ?? `Expected ${String(expected)}, got ${String(actual)}`
    );
  }
}

function assertOk(cond: unknown, message?: string): asserts cond {
  if (!cond) {
    throw new Error(message ?? "Expected truthy value");
  }
}

// 1. 6 条常用分类规则定义与正则校验
assertEqual(CATEGORY_RULE_STARTERS.length, 6);
assertEqual(new Set(CATEGORY_RULE_STARTERS.map((s) => s.key)).size, 6);

const programs = CATEGORY_RULE_STARTERS.find((s) => s.name === "安装包 (Programs)");
assertOk(programs, "Missing Programs starter");
assertEqual(programs.rule_type, "regex");
assertEqual(programs.pattern, "\\.(exe|msi|msix|msixbundle|appx)$");
assertOk(new RegExp(programs.pattern, "i").test("MaobuSetup.msixbundle"));

const archives = CATEGORY_RULE_STARTERS.find((s) => s.name === "压缩归档 (Archives)");
assertOk(archives, "Missing Archives starter");
assertEqual(archives.rule_type, "regex");
assertOk(new RegExp(archives.pattern, "i").test("backup.tar.zst"));

const videos = CATEGORY_RULE_STARTERS.find((s) => s.name === "视频媒体 (Videos)");
assertOk(videos, "Missing Videos starter");
assertEqual(videos.rule_type, "mime");
assertEqual(videos.pattern, "video");

const music = CATEGORY_RULE_STARTERS.find((s) => s.name === "音频音乐 (Music)");
assertOk(music, "Missing Music starter");
assertEqual(music.rule_type, "mime");
assertEqual(music.pattern, "audio");

const isos = CATEGORY_RULE_STARTERS.find((s) => s.name === "系统镜像 (ISOs)");
assertOk(isos, "Missing ISOs starter");
assertEqual(isos.rule_type, "regex");
assertOk(new RegExp(isos.pattern, "i").test("Win11_24H2.iso"));
assertOk(new RegExp(isos.pattern, "i").test("disk.vhdx"));

const docs = CATEGORY_RULE_STARTERS.find((s) => s.name === "文档电子书 (Documents)");
assertOk(docs, "Missing Documents starter");
assertEqual(docs.rule_type, "regex");
assertOk(new RegExp(docs.pattern, "i").test("handbook.epub"));

// 2. Windows / POSIX / 根目录 / 空目录拼接
assertEqual(joinStarterDirectory("D:\\Downloads", "Programs"), "D:\\Downloads\\Programs");
assertEqual(joinStarterDirectory("D:\\Downloads\\", "Archives"), "D:\\Downloads\\Archives");
assertEqual(joinStarterDirectory("C:\\", "ISOs"), "C:\\ISOs");
assertEqual(joinStarterDirectory("C:", "ISOs"), "C:\\ISOs");
assertEqual(joinStarterDirectory("/home/user/Downloads", "Videos"), "/home/user/Downloads/Videos");
assertEqual(joinStarterDirectory("/home/user/Downloads/", "Music"), "/home/user/Downloads/Music");
assertEqual(joinStarterDirectory("/", "Documents"), "/Documents");
assertEqual(joinStarterDirectory("", "Programs"), "Programs");
assertEqual(joinStarterDirectory("   ", "/Programs/"), "Programs");

// 3. 分类规则构造与去重检测
const builtRule = buildStarterCategoryRule(CATEGORY_RULE_STARTERS[0], "D:\\Downloads\\", 5);
assertEqual(builtRule.id, "starter-category-programs");
assertEqual(builtRule.name, "安装包 (Programs)");
assertEqual(builtRule.rule_type, "regex");
assertEqual(builtRule.target_directory, "D:\\Downloads\\Programs");
assertEqual(builtRule.enabled, true);
assertEqual(builtRule.priority, 5);

const existingRules: CategoryRule[] = [
  builtRule,
  {
    id: "custom-video-rule",
    name: "My Videos",
    rule_type: "mime",
    pattern: "VIDEO",
    target_directory: "E:\\Clips",
    enabled: true,
    priority: 1,
  },
];

assertEqual(isCategoryStarterInstalled(CATEGORY_RULE_STARTERS[0], existingRules), true);
assertEqual(isCategoryStarterInstalled(CATEGORY_RULE_STARTERS[2], existingRules), true);
assertEqual(isCategoryStarterInstalled(CATEGORY_RULE_STARTERS[1], existingRules), false);

const missingRules = findMissingCategoryStarters(existingRules);
assertEqual(missingRules.length, 4);
assertOk(!missingRules.some((s) => s.key === "programs"));
assertOk(!missingRules.some((s) => s.key === "videos"));

// 4. 3 条任务模板定义与合法连接数校验
const allowedConnections = new Set([1, 2, 4, 8, 16, 32]);
assertEqual(TASK_TEMPLATE_STARTERS.length, 3);
for (const starter of TASK_TEMPLATE_STARTERS) {
  assertOk(allowedConnections.has(starter.connections));
  const tpl = buildStarterTaskTemplate(starter, 10);
  assertEqual(tpl.enabled, true);
  assertEqual(tpl.priority, 10);
  assertEqual(tpl.speed_limit, null);
  assertEqual(tpl.headers, null);
  assertEqual(tpl.destination, null);
  assertEqual(tpl.completion_action, null);
}

assertEqual(TASK_TEMPLATE_STARTERS[0].connections, 16);
assertEqual(TASK_TEMPLATE_STARTERS[1].connections, 16);
assertEqual(TASK_TEMPLATE_STARTERS[2].connections, 32);
assertEqual(TASK_TEMPLATE_STARTERS[2].domain_pattern, "mirrors.*");

// 5. 任务模板已添加检测（ID / 名称 / 归一化域名）
const existingTemplates: TaskTemplate[] = [
  {
    id: "user-gh",
    name: "My GitHub",
    domain_pattern: "github.com",
    connections: 16,
    speed_limit: null,
    headers: null,
    destination: null,
    completion_action: null,
    enabled: true,
    priority: 0,
  },
  buildStarterTaskTemplate(TASK_TEMPLATE_STARTERS[2], 1),
];

assertEqual(isTemplateStarterInstalled(TASK_TEMPLATE_STARTERS[0], existingTemplates), true);
assertEqual(isTemplateStarterInstalled(TASK_TEMPLATE_STARTERS[1], existingTemplates), false);
assertEqual(isTemplateStarterInstalled(TASK_TEMPLATE_STARTERS[2], existingTemplates), true);

const missingTemplates = findMissingTemplateStarters(existingTemplates);
assertEqual(missingTemplates.length, 1);
assertEqual(missingTemplates[0].key, "huggingface-models");

// 6. 设置页深链目标校验与解析
assertEqual(SETTINGS_TARGET_SECTION_STORAGE_KEY, "maobu_settings_target_section");
assertEqual(isValidSettingsSection("download"), true);
assertEqual(isValidSettingsSection("rules"), true);
assertEqual(isValidSettingsSection("nonexistent"), false);
assertEqual(isValidSettingsSection(null), false);

assertEqual(resolveInitialSettingsSection("network", null), "network");
assertEqual(resolveInitialSettingsSection("network", "bt"), "bt");
assertEqual(resolveInitialSettingsSection("invalid", "templates"), "templates");
assertEqual(resolveInitialSettingsSection("invalid", "also-invalid"), "general");
assertEqual(resolveInitialSettingsSection(undefined, undefined), "general");

console.log("Passed 6 / 6 settings-starters tests.");
