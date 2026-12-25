import type { RefObject } from "react";
import {
  ArrowLeft, Package, ShieldAlert,
} from "lucide-react";
import type { DownloadTask, ExtractorStatus, MobileAppSettings, ProxyTestResult, Tag } from "../bridge";
import type { CompletedHistoryPolicy } from "../completed-history";
import type { MobileCompletionAction } from "../completion-action";
import type { MobileLocale } from "../locale";
import { bytes } from "../model";
import type { SettingsFocusTarget, SettingsHubSubPage, SettingsSubPage } from "../settings-hub-model";
import { formatExtractorSummary, type SettingsTranslator } from "../settings-workbench";
import type { PortableMobilePrefs } from "./backupClientWorkspace";
import { BackupSettings } from "./BackupSettings";
import { CompletedHistorySettings } from "./CompletedHistorySettings";
import { DownloadsSettingsCard, ProxySettingsFold } from "./DownloadsSettingsCard";
import { NotificationSettings } from "./NotificationSettings";
import { TagSettings } from "./TagSettings";
import { TaskListSettings } from "./TaskListSettings";
import { ToolsAccordionPage, type ToolAccordionKey } from "./ToolsAccordionPage";
import { BtSettings, DefaultRetrySettings } from "./TransferSettings";

const SUB_TITLES: Record<SettingsHubSubPage, Parameters<SettingsTranslator>[0]> = {
  downloads: "hubDownloads",
  network: "hubNetwork",
  alerts: "hubAlerts",
  tools: "hubTools",
  data: "hubData",
};

export function SettingsHubSubPageView({
  subPage,
  focusTarget,
  text,
  scrollRef,
  onBack,
  onOpenExternalSub,
  onOpenLanDrop,
  tasks = [],
  sessionsRevision = 0,
  value,
  patch,
  busy,
  runBusy,
  error,
  setError,
  language,
  online,
  metered,
  clipboard,
  onClipboardChange,
  quality,
  onQualityChange,
  defaultCompletion,
  onDefaultCompletionChange,
  updatingTrackers,
  onUpdateTrackers,
  proxyPasswordInput,
  onProxyPasswordChange,
  clearProxyPwd,
  onClearProxyPwd,
  testingProxy,
  onTestProxy,
  proxyResult,
  extractor,
  confirmClear,
  onSetConfirmClear,
  onClearExtractor,
  historyDraft,
  onHistoryChange,
  tags,
  onTagsReload,
  onRefreshAfterRestore,
  onNotify,
  onReview,
  backupBackRef,
  saveBar,
}: {
  subPage: SettingsHubSubPage;
  focusTarget: SettingsFocusTarget | null;
  text: SettingsTranslator;
  scrollRef: RefObject<HTMLDivElement | null>;
  onBack: () => void;
  onOpenExternalSub: (sub: SettingsSubPage, returnSub: SettingsHubSubPage | null) => void;
  onOpenLanDrop?: () => void;
  tasks?: DownloadTask[];
  sessionsRevision?: number;
  value: MobileAppSettings | undefined;
  patch: <K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) => void;
  busy: boolean;
  runBusy: (fn: () => Promise<void>) => Promise<void>;
  error: string;
  setError: (msg: string) => void;
  language: MobileLocale;
  online: boolean;
  metered: boolean;
  clipboard: boolean;
  onClipboardChange: (v: boolean) => void;
  quality: number;
  onQualityChange: (q: number) => void;
  defaultCompletion: MobileCompletionAction | undefined;
  onDefaultCompletionChange: (v: MobileCompletionAction) => void;
  updatingTrackers: boolean;
  onUpdateTrackers: () => void;
  proxyPasswordInput: string;
  onProxyPasswordChange: (next: string) => void;
  clearProxyPwd: boolean;
  onClearProxyPwd: () => void;
  testingProxy: boolean;
  onTestProxy: () => void;
  proxyResult: ProxyTestResult | null;
  extractor: ExtractorStatus | null;
  confirmClear: boolean;
  onSetConfirmClear: (v: boolean) => void;
  onClearExtractor: () => void;
  historyDraft: CompletedHistoryPolicy;
  onHistoryChange: (next: CompletedHistoryPolicy) => void;
  tags: Tag[];
  onTagsReload: () => Promise<void>;
  onRefreshAfterRestore: (settingsApplied: boolean, tagsImported: boolean, workspaceApplied: boolean, prefs?: PortableMobilePrefs) => Promise<void>;
  onNotify: (msg: string) => void;
  onReview?: () => void;
  backupBackRef?: RefObject<(() => boolean) | null>;
  saveBar: React.ReactNode;
}) {
  const extractorBadge = formatExtractorSummary(extractor, text);
  const title = text(SUB_TITLES[subPage]);
  const initialTool: ToolAccordionKey | null = focusTarget === "toolCategories"
    ? "categories"
    : focusTarget === "toolSessions"
      ? "sessions"
      : focusTarget === "toolRules"
        ? "rules"
        : focusTarget === "toolSchedule"
          ? "schedule"
          : null;

  const needSettings = subPage === "downloads" || subPage === "network" || subPage === "alerts";

  const flatFolds = false;

  return <section className="subPage settingsPage settingsSubPage" aria-label={title} data-flat-folds={flatFolds ? "true" : undefined}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={text("hubBack")} onClick={onBack}><ArrowLeft /></button>
      <h2 key={`${subPage}:${language}`}>{title}</h2>
    </header>
    <div className={"subScroll settingsSubScroll" + (saveBar ? " hasSaveBar" : "")} ref={scrollRef}>
      {subPage === "tools" && (
        <ToolsAccordionPage
          text={text}
          tasks={tasks}
          sessionsRevision={sessionsRevision}
          initialTool={initialTool}
          onOpenLanDrop={onOpenLanDrop}
          onNotify={onNotify}
        />
      )}

      {needSettings && !value && !error && <p className="empty">{text("loading")}</p>}

      {subPage === "downloads" && value && (
        <DownloadsSettingsCard
          value={value} patch={patch} online={online} metered={metered}
          clipboard={clipboard} onClipboardChange={onClipboardChange}
          quality={quality} onQualityChange={onQualityChange}
          defaultCompletion={defaultCompletion} onDefaultCompletionChange={onDefaultCompletionChange}
          busy={busy} text={text}
        />
      )}

      {subPage === "network" && value && (
        <div className="settingsFlatStack">
          <div className="settingsHubGroup" data-focus-target="bt">
            <BtSettings value={value} patch={patch} updating={updatingTrackers} onUpdate={onUpdateTrackers} />
            <p className="settingsGroupFooterNote"><ShieldAlert size={12.5} aria-hidden="true" /><span>{text("btPrivacy")}</span></p>
          </div>

          <div className="settingsHubGroup">
            <h3 className="settingsHubGroupLabel">{text("hubGroupProxy")}</h3>
            <div className="settingsCard settingsFlatCard">
              <ProxySettingsFold
                value={value} patch={patch}
                proxyPasswordInput={proxyPasswordInput}
                onProxyPasswordChange={onProxyPasswordChange}
                clearProxyPwd={clearProxyPwd}
                onClearProxyPwd={onClearProxyPwd}
                testingProxy={testingProxy}
                onTestProxy={onTestProxy}
                proxyResult={proxyResult}
                text={text}
                defaultOpen
              />
            </div>
          </div>

          <div className="settingsHubGroup">
            <h3 className="settingsHubGroupLabel">{text("hubGroupRetryExtractor")}</h3>
            <div className="settingsCard settingsFlatCard settingsGroupedFolds">
              <DefaultRetrySettings value={value} patch={patch} defaultOpen={focusTarget === "retry"} />
              <details className="settingsFold settingsFlushFold" open={focusTarget === "extractor" || undefined} data-focus-target="extractor">
                <summary data-summary={extractorBadge.text} data-summary-tone={extractorBadge.tone}><Package size={14} aria-hidden="true" /><span>{text("extractor")}</span></summary>
                <div className="settingsFlushFoldBody">
                  <div className="extractorRow">
                    <div><strong>{text("extractor")}</strong>
                      <small className="subHint">{extractor?.installed
                        ? text("extractorInstalled", { version: extractor.version, size: bytes(extractor.total_bytes || extractor.size_bytes) })
                        : text("extractorMissing")}</small></div>
                    {extractor?.installed && (!confirmClear
                      ? <button type="button" disabled={busy} onClick={() => onSetConfirmClear(true)}>{text("clearCache")}</button>
                      : <div className="tools"><button type="button" disabled={busy} onClick={() => onSetConfirmClear(false)}>{text("cancel")}</button>
                          <button type="button" className="dangerCompact" disabled={busy} onClick={onClearExtractor}>{text("confirmClear")}</button></div>)}
                  </div>
                  <button type="button" className="textBtn compactBtn" onClick={() => onOpenExternalSub("about", "network")}>{text("supportMatrix")}</button>
                </div>
              </details>
            </div>
          </div>
        </div>
      )}

      {subPage === "alerts" && value && (
        <div className="settingsFlatStack">
          <NotificationSettings value={value} patch={patch} defaultOpen />
          <CompletedHistorySettings policy={historyDraft} onChange={onHistoryChange} defaultOpen />
        </div>
      )}

      {subPage === "data" && (
        <div className="settingsFlatStack">
          <TagSettings tags={tags} busy={busy} runBusy={runBusy} onReload={onTagsReload} onNotify={onNotify} defaultOpen />
          <TaskListSettings onNotify={onNotify} onReview={onReview} backRef={backupBackRef} defaultOpen />
          <BackupSettings onChanged={onRefreshAfterRestore} onNotify={onNotify} onReview={onReview} backRef={backupBackRef} defaultOpen />
        </div>
      )}

      {error && <p className="error" role="alert">{error}</p>}
    </div>
    {saveBar}
  </section>;
}
