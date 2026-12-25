import type { ReactNode } from "react";
import {
  Bell, ChevronRight, Database, Download, Globe, Info, Languages,
  Monitor, Moon, Search, Sun, Wrench, X,
} from "lucide-react";
import type { AppUpdateCheckResult } from "../about/update-model";
import type { DownloadDirConfig, StorageInfo, ThemeMode } from "../bridge";
import { CustomSelect } from "../components/CustomSelect";
import { SegmentedSlider } from "../components/SegmentedSlider";
import type { MobileLocale } from "../locale";
import {
  searchSettingsHub,
  type SettingsFocusTarget,
  type SettingsHubSubPage,
  type SettingsSearchItem,
  type SettingsSubPage,
} from "../settings-hub-model";
import type { SettingsTranslator } from "../settings-workbench";
import { InlineStorageRow } from "./InlineStorageRow";

const THEME_OPTIONS = [
  { value: "system", label: "themeSystem", icon: <Monitor size={13} aria-hidden="true" /> },
  { value: "light", label: "themeLight", icon: <Sun size={13} aria-hidden="true" /> },
  { value: "dark", label: "themeDark", icon: <Moon size={13} aria-hidden="true" /> },
] as const;

interface HubRowSpec {
  id: string;
  tone: string;
  icon: ReactNode;
  title: string;
  summary: string;
  summaryAccent?: boolean;
  dirty?: boolean;
  onClick: () => void;
}

export function SettingsIndexView({
  text,
  version,
  hasUpdate,
  updateResult,
  onOpenUpdateModal,
  onOpenSubPage,
  onOpenLanDrop,
  themeMode,
  onSelectTheme,
  language,
  onSelectLanguage,
  busy,
  storageExpanded,
  onToggleStorage,
  dir,
  storage,
  totalStorageBytes,
  usedStoragePct,
  onPickDir,
  onOpenDir,
  onResetDir,
  onUpdateDirAutoSave,
  onStorageReload,
  onNotify,
  onReview,
  searchOpen,
  searchQuery,
  onSearchChange,
  onCloseSearch,
  summaries,
  dirtyPages,
  tagCount,
}: {
  text: SettingsTranslator;
  version: string;
  hasUpdate: boolean;
  updateResult?: AppUpdateCheckResult | null;
  onOpenUpdateModal: (res: AppUpdateCheckResult) => void;
  onOpenSubPage: (sub: SettingsSubPage | null, focusTarget?: SettingsFocusTarget | null, returnSub?: SettingsHubSubPage | null) => void;
  onOpenLanDrop?: () => void;
  themeMode: ThemeMode;
  onSelectTheme: (mode: ThemeMode) => void;
  language: MobileLocale;
  onSelectLanguage: (next: MobileLocale) => void;
  busy: boolean;
  storageExpanded: boolean;
  onToggleStorage: () => void;
  dir: DownloadDirConfig;
  storage: StorageInfo | null;
  totalStorageBytes: number;
  usedStoragePct: number;
  onPickDir: () => void;
  onOpenDir: () => void;
  onResetDir: () => void;
  onUpdateDirAutoSave: (p: Partial<Pick<DownloadDirConfig, "autoSaveOnComplete" | "autoCategorySubfolder">>) => void;
  onStorageReload: () => void;
  onNotify: (msg: string) => void;
  onReview?: () => void;
  searchOpen: boolean;
  searchQuery: string;
  onSearchChange: (next: string) => void;
  onCloseSearch: () => void;
  summaries: {
    storage: string;
    downloads: string;
    network: string;
    alerts: string;
    tools: string;
    data: string;
  };
  dirtyPages: Partial<Record<SettingsHubSubPage, boolean>>;
  tagCount: number;
}) {
  const hasQuery = searchQuery.trim().length > 0;
  const searchResults = hasQuery ? searchSettingsHub(searchQuery) : [];

  const handleJump = (item: SettingsSearchItem) => {
    onCloseSearch();
    if (item.subPage === "lan") {
      onOpenLanDrop?.();
      return;
    }
    onOpenSubPage(item.subPage, item.focusTarget ?? null, null);
  };

  const groups: Array<{ label: string; rows: HubRowSpec[] }> = [
    {
      label: text("hubGroupDownloads"),
      rows: [
        {
          id: "downloads",
          tone: "tileTone-blue",
          icon: <Download />,
          title: text("hubDownloads"),
          summary: summaries.downloads,
          dirty: Boolean(dirtyPages.downloads),
          onClick: () => onOpenSubPage("downloads", null, null),
        },
        {
          id: "network",
          tone: "tileTone-ok",
          icon: <Globe />,
          title: text("hubNetwork"),
          summary: summaries.network,
          dirty: Boolean(dirtyPages.network),
          onClick: () => onOpenSubPage("network", null, null),
        },
        {
          id: "alerts",
          tone: "tileTone-amber",
          icon: <Bell />,
          title: text("hubAlerts"),
          summary: summaries.alerts,
          dirty: Boolean(dirtyPages.alerts),
          onClick: () => onOpenSubPage("alerts", null, null),
        },
      ],
    },
    {
      label: text("hubGroupTools"),
      rows: [
        {
          id: "tools",
          tone: "tileTone-soft",
          icon: <Wrench />,
          title: text("hubTools"),
          summary: summaries.tools,
          onClick: () => onOpenSubPage("tools", null, null),
        },
        {
          id: "data",
          tone: "tileTone-indigo",
          icon: <Database />,
          title: text("hubData"),
          summary: summaries.data,
          onClick: () => onOpenSubPage("data", null, null),
        },
        {
          id: "about",
          tone: "tileTone-blue",
          icon: <Info />,
          title: text("about"),
          summary: hasUpdate && updateResult?.latest
            ? text("hubUpdateAvailable", { version: updateResult.latest.version })
            : version ? `v${version}` : "",
          summaryAccent: hasUpdate,
          onClick: () => onOpenSubPage("about", null, null),
        },
      ],
    },
  ];

  return <div className="settingsHubBody">
    {searchOpen && <div className="settingsHubSearchRow">
      <div className="settingsSearchBox">
        <Search className="settingsSearchIcon" aria-hidden="true" />
        <input
          type="search"
          autoFocus
          value={searchQuery}
          onChange={e => onSearchChange(e.target.value)}
          placeholder={text("searchPlaceholder")}
          aria-label={text("searchSettingsLabel")}
        />
        {hasQuery && <span className="settingsSearchCount">{text("searchMatchCount", { count: searchResults.length })}</span>}
        {hasQuery && <button type="button" className="settingsSearchClear" aria-label={text("clearSearch")} onClick={() => onSearchChange("")}>
          <X aria-hidden="true" />
        </button>}
      </div>
    </div>}

    {hasUpdate && updateResult && !hasQuery && (
      <div className="aboutUpdateBanner" role="status">
        <div className="updateBannerInfo">
          <strong>{text("versionReady", { version: updateResult.latest!.version })}</strong>
        </div>
        <button type="button" onClick={() => onOpenUpdateModal(updateResult)}>{text("viewUpdate")}</button>
      </div>
    )}

    {hasQuery ? (
      searchResults.length > 0 ? (
        <div className="settingsHubGroup">
          <div className="settingsHubCard" role="list" aria-label={text("searchSettingsLabel")}>
            {searchResults.map(item => {
              const title = item.id === "tags"
                ? text("tags", { count: tagCount })
                : text(item.labelKey);
              return <button key={item.id} type="button" className="settingsHubRow" onClick={() => handleJump(item)}>
                <span className="settingsHubRowText">
                  <strong className="settingsHubRowTitle">{title}</strong>
                  <small className="settingsHubRowSub">{text("hubSearchJump")} · {text(item.breadcrumbKey)}</small>
                </span>
                <ChevronRight className="settingsHubChevron" aria-hidden="true" />
              </button>;
            })}
          </div>
        </div>
      ) : (
        <div className="settingsSearchEmpty" role="status">
          <span className="settingsSearchEmptyIcon" aria-hidden="true"><Search /></span>
          <strong>{text("searchEmptyTitle")}</strong>
          <p>{text("searchEmptyHint")}</p>
          <button type="button" onClick={() => onSearchChange("")}>{text("clearSearch")}</button>
        </div>
      )
    ) : (
      <div className="settingsHubGroups">
        <div className="settingsHubGroup" data-focus-target="appearance">
          <h2 className="settingsHubGroupLabel">{text("hubGroupGeneral")}</h2>
          <div className="settingsHubCard">
            <div className="settingsHubThemeRow">
              <SegmentedSlider
                options={THEME_OPTIONS.map(option => ({ ...option, label: text(option.label) }))}
                value={themeMode}
                onChange={onSelectTheme}
                variant="pill"
                size="sm"
                role="radiogroup"
                ariaLabel={text("theme")}
              />
            </div>
            <label className="settingsHubInlineRow">
              <span className="settingsHubIcon tileTone-indigo" aria-hidden="true"><Languages /></span>
              <span className="settingsHubRowTitle">{text("language")}</span>
              <CustomSelect
                ariaLabel={text("language")}
                value={language}
                disabled={busy}
                onChange={next => onSelectLanguage(next === "en" ? "en" : "zh-CN")}
                options={[
                  { value: "zh-CN", label: text("languageChinese") },
                  { value: "en", label: text("languageEnglish") },
                ]}
              />
            </label>
            <InlineStorageRow
              text={text}
              expanded={storageExpanded}
              onToggle={onToggleStorage}
              dir={dir}
              storage={storage}
              summary={summaries.storage}
              totalStorageBytes={totalStorageBytes}
              usedStoragePct={usedStoragePct}
              busy={busy}
              onPickDir={onPickDir}
              onOpenDir={onOpenDir}
              onResetDir={onResetDir}
              onUpdateDirAutoSave={onUpdateDirAutoSave}
              onStorageReload={onStorageReload}
              onNotify={onNotify}
              onReview={onReview}
            />
          </div>
        </div>
        {groups.map(group => (
          <div key={group.label} className="settingsHubGroup">
            <h2 className="settingsHubGroupLabel">{group.label}</h2>
            <div className="settingsHubCard">
              {group.rows.map(row => (
                <button
                  key={row.id}
                  type="button"
                  className="settingsHubRow settingsNavRow"
                  data-hub-row={row.id}
                  onClick={row.onClick}
                >
                  <span className={`settingsHubIcon ${row.tone}`} aria-hidden="true">{row.icon}</span>
                  <span className="settingsHubRowTitle">{row.title}</span>
                  <span className="settingsHubRowRight">
                    {row.dirty && <span className="settingsHubDirtyPill">{text("hubUnsavedDot")}</span>}
                    {row.summary && (
                      <span className={"settingsHubRowValue" + (row.summaryAccent ? " isAccent" : "")}>
                        {row.summary}
                      </span>
                    )}
                    <ChevronRight className="settingsHubChevron" aria-hidden="true" />
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    )}
  </div>;
}
