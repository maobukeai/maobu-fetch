import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  ClipboardPaste,
  CornerDownLeft,
  FileDown,
  Gauge,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Settings,
  Smartphone,
  Sun,
} from "lucide-react";
import { t, useLocale } from "../../i18n";
import type { AppSettings, ColorScheme, DownloadTask } from "../../types";
import { formatBytes } from "../../formatters";
import { modalEscapeStack } from "../common/Modal";
import {
  filterCommandItems,
  formatSpeedLimitKbps,
  SETTINGS_TARGET_SECTION_KEY,
  type CommandSearchItem,
} from "./workspace-hub-model";

interface PaletteActionItem extends CommandSearchItem {
  groupKey: "actions" | "speed" | "theme" | "settings" | "tasks";
  icon: ReactNode;
  badge?: string;
  onSelect: () => void;
}

const PALETTE_SPEED_PRESETS = [0, 1024, 2048, 5120, 10240] as const;

const SETTINGS_SECTION_ITEMS: ReadonlyArray<{
  section: string;
  labelKey: string;
  keywords: string[];
}> = [
  { section: "general", labelKey: "commandPalette.settingsGeneral", keywords: ["general", "常规", "下载目录", "语言", "开机"] },
  { section: "download", labelKey: "commandPalette.settingsDownload", keywords: ["download", "下载", "并发", "连接", "重试"] },
  { section: "network", labelKey: "commandPalette.settingsNetwork", keywords: ["network", "proxy", "speed", "网络", "代理", "限速", "带宽"] },
  { section: "bt", labelKey: "commandPalette.settingsBt", keywords: ["bt", "torrent", "magnet", "磁力", "做种", "tracker"] },
  { section: "browser", labelKey: "commandPalette.settingsBrowser", keywords: ["browser", "extension", "chrome", "edge", "浏览器", "扩展", "配对"] },
  { section: "rules", labelKey: "commandPalette.settingsRules", keywords: ["rules", "category", "分类", "规则", "目录"] },
  { section: "credentials", labelKey: "commandPalette.settingsCredentials", keywords: ["credentials", "cookie", "youtube", "媒体", "凭证"] },
  { section: "shortcuts", labelKey: "commandPalette.settingsShortcuts", keywords: ["shortcuts", "hotkey", "keyboard", "快捷键"] },
  { section: "about", labelKey: "commandPalette.settingsAbout", keywords: ["about", "version", "update", "关于", "更新", "版本"] },
];

export function CommandPalette({
  open,
  tasks,
  settings,
  onClose,
  onNewTask,
  onPasteNewTask,
  onOpenLanDrop,
  onOpenInsights,
  onStartAll,
  onPauseAll,
  onSetSpeedLimit,
  onSetColorScheme,
  onOpenSettings,
  onFocusTask,
}: {
  open: boolean;
  tasks: DownloadTask[];
  settings: AppSettings;
  onClose: () => void;
  onNewTask: () => void;
  onPasteNewTask: () => void;
  onOpenLanDrop: () => void;
  onOpenInsights: () => void;
  onStartAll: () => void;
  onPauseAll: () => void;
  onSetSpeedLimit: (kbps: number) => void;
  onSetColorScheme: (scheme: ColorScheme) => void;
  onOpenSettings: (section: string) => void;
  onFocusTask: (taskId: string) => void;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const entry = () => onCloseRef.current();
    modalEscapeStack.push(entry);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (modalEscapeStack[modalEscapeStack.length - 1] !== entry) return;
      if (event.key === "Escape") {
        event.preventDefault();
        entry();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    requestAnimationFrame(() => inputRef.current?.focus());

    return () => {
      const idx = modalEscapeStack.indexOf(entry);
      if (idx >= 0) modalEscapeStack.splice(idx, 1);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const allItems = useMemo<PaletteActionItem[]>(() => {
    if (!open) return [];
    const run = (fn: () => void) => () => {
      onCloseRef.current();
      fn();
    };

    const actionsGroup = t("commandPalette.groupActions");
    const speedGroup = t("commandPalette.groupSpeed");
    const themeGroup = t("commandPalette.groupTheme");
    const settingsGroup = t("commandPalette.groupSettings");
    const tasksGroup = t("commandPalette.groupTasks");
    const unlimitedLabel = t("quickSpeed.unlimited");

    const baseActions: PaletteActionItem[] = [
      {
        id: "action-new-task",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.newTask"),
        keywords: ["new", "add", "download", "新建", "任务"],
        badge: "Ctrl+N",
        icon: <Plus size={14} />,
        onSelect: run(onNewTask),
      },
      {
        id: "action-paste-new",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.pasteNewTask"),
        keywords: ["paste", "clipboard", "剪贴板", "粘贴", "新建"],
        icon: <ClipboardPaste size={14} />,
        onSelect: run(onPasteNewTask),
      },
      {
        id: "action-lan-drop",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.openLanDrop"),
        keywords: ["lan", "phone", "qr", "mobile", "局域网", "手机", "传链"],
        icon: <Smartphone size={14} />,
        onSelect: run(onOpenLanDrop),
      },
      {
        id: "action-insights",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.openInsights"),
        keywords: ["stats", "insights", "schedule", "统计", "计划", "图表"],
        icon: <BarChart3 size={14} />,
        onSelect: run(onOpenInsights),
      },
      {
        id: "action-start-all",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.startAll"),
        keywords: ["start", "resume", "all", "全部开始", "继续"],
        icon: <Play size={14} />,
        onSelect: run(onStartAll),
      },
      {
        id: "action-pause-all",
        groupKey: "actions",
        group: actionsGroup,
        title: t("commandPalette.pauseAll"),
        keywords: ["pause", "stop", "all", "全部暂停", "暂停"],
        icon: <Pause size={14} />,
        onSelect: run(onPauseAll),
      },
    ];

    const speedActions: PaletteActionItem[] = PALETTE_SPEED_PRESETS.map((kbps) => {
      const formatted = formatSpeedLimitKbps(kbps, unlimitedLabel);
      const isActive = settings.speed_limit_kbps === kbps;
      return {
        id: `speed-${kbps}`,
        groupKey: "speed",
        group: speedGroup,
        title: t("commandPalette.speedPreset", { value: formatted }),
        keywords: ["speed", "limit", "bandwidth", "限速", "带宽", formatted, String(kbps)],
        badge: isActive ? t("commandPalette.speedCurrent") : undefined,
        icon: <Gauge size={14} />,
        onSelect: run(() => onSetSpeedLimit(kbps)),
      };
    });

    const themeActions: PaletteActionItem[] = [
      {
        id: "theme-light",
        groupKey: "theme",
        group: themeGroup,
        title: t("commandPalette.themeLight"),
        keywords: ["theme", "light", "主题", "浅色", "亮色"],
        badge: settings.color_scheme === "light" ? t("commandPalette.speedCurrent") : undefined,
        icon: <Sun size={14} />,
        onSelect: run(() => onSetColorScheme("light")),
      },
      {
        id: "theme-dark",
        groupKey: "theme",
        group: themeGroup,
        title: t("commandPalette.themeDark"),
        keywords: ["theme", "dark", "主题", "深色", "暗色"],
        badge: settings.color_scheme === "dark" ? t("commandPalette.speedCurrent") : undefined,
        icon: <Moon size={14} />,
        onSelect: run(() => onSetColorScheme("dark")),
      },
      {
        id: "theme-system",
        groupKey: "theme",
        group: themeGroup,
        title: t("commandPalette.themeSystem"),
        keywords: ["theme", "system", "auto", "主题", "系统"],
        badge: settings.color_scheme === "system" ? t("commandPalette.speedCurrent") : undefined,
        icon: <Monitor size={14} />,
        onSelect: run(() => onSetColorScheme("system")),
      },
    ];

    const settingsActions: PaletteActionItem[] = SETTINGS_SECTION_ITEMS.map((entry) => ({
      id: `settings-${entry.section}`,
      groupKey: "settings",
      group: settingsGroup,
      title: t(entry.labelKey),
      keywords: ["settings", "设置", ...entry.keywords],
      icon: <Settings size={14} />,
      onSelect: run(() => {
        try {
          sessionStorage.setItem(SETTINGS_TARGET_SECTION_KEY, entry.section);
        } catch {}
        onOpenSettings(entry.section);
      }),
    }));

    const taskActions: PaletteActionItem[] = tasks.map((task) => ({
      id: `task-${task.id}`,
      groupKey: "tasks",
      group: tasksGroup,
      title: task.file_name || task.url,
      subtitle: `${t(`status.${task.status}`)} · ${
        task.total_bytes > 0 ? formatBytes(task.total_bytes) : formatBytes(task.downloaded_bytes)
      }`,
      keywords: [task.url, task.status, task.category],
      icon: <FileDown size={14} />,
      onSelect: run(() => onFocusTask(task.id)),
    }));

    return [
      ...baseActions,
      ...speedActions,
      ...themeActions,
      ...settingsActions,
      ...taskActions,
    ];
  }, [
    open,
    tasks,
    settings.speed_limit_kbps,
    settings.color_scheme,
    onNewTask,
    onPasteNewTask,
    onOpenLanDrop,
    onOpenInsights,
    onStartAll,
    onPauseAll,
    onSetSpeedLimit,
    onSetColorScheme,
    onOpenSettings,
    onFocusTask,
  ]);

  const filteredItems = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const nonTasks = allItems.filter((item) => item.groupKey !== "tasks");
      const recentTasks = allItems
        .filter((item) => item.groupKey === "tasks")
        .slice(0, 6);
      return [...nonTasks, ...recentTasks];
    }
    return filterCommandItems(allItems, trimmed).slice(0, 40);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-palette-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open, filteredItems.length]);

  if (!open) return null;

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex(
          (prev) => (prev - 1 + filteredItems.length) % filteredItems.length
        );
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filteredItems[activeIndex];
      if (target) target.onSelect();
    }
  };

  let lastGroup = "";
  const content = (
    <div
      className="modal-layer ws-palette-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="dialog-material ws-palette-material"
        role="dialog"
        aria-modal="true"
        aria-label={t("toolbar.commandPaletteAria")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="ws-palette-panel">
          <div className="ws-palette-search">
            <Search size={15} className="ws-palette-search-icon" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={t("commandPalette.placeholder")}
              aria-label={t("commandPalette.placeholder")}
            />
            <kbd className="ws-kbd">Esc</kbd>
          </div>

          <div className="ws-palette-list" ref={listRef} role="listbox">
            {filteredItems.length === 0 ? (
              <div className="ws-palette-empty">{t("commandPalette.empty")}</div>
            ) : (
              filteredItems.map((item, idx) => {
                const showGroup = item.group && item.group !== lastGroup;
                if (item.group) lastGroup = item.group;
                const isSelected = idx === activeIndex;
                return (
                  <div key={item.id}>
                    {showGroup && (
                      <div className="ws-palette-group">{item.group}</div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-palette-index={idx}
                      className={
                        isSelected
                          ? "ws-palette-item active"
                          : "ws-palette-item"
                      }
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => item.onSelect()}
                    >
                      <span className="ws-palette-item-icon">{item.icon}</span>
                      <span className="ws-palette-item-main">
                        <span className="ws-palette-item-title">{item.title}</span>
                        {item.subtitle && (
                          <span className="ws-palette-item-sub">
                            {item.subtitle}
                          </span>
                        )}
                      </span>
                      {item.badge && (
                        <span className="ws-palette-item-badge">{item.badge}</span>
                      )}
                      {isSelected && (
                        <CornerDownLeft size={12} className="ws-palette-enter" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="ws-palette-footer">
            <span>{t("commandPalette.footerHint")}</span>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(content, document.body)
    : content;
}
