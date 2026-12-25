import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, ExternalLink, FileDown, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import icon from "../../../src-tauri/icons/app-icon.svg";
import { call, message, type PlatformCompatibility } from "../bridge";
import { mobileText, useMobileText, type MobileMessage } from "../locale";
import { bytes } from "../model";
import { SegmentedSlider } from "../components/SegmentedSlider";
import { ToggleSwitch } from "../components/ToggleSwitch";
import {
  FALLBACK_PLATFORMS, filterCompatibilityByCategory, formatCheckedTime, formatEngineSummary,
  mergeCompatibilityItem, mobileCompatibilityBadge, PLATFORM_COMPAT_UPDATED_EVENT,
  platformLabel, platformNotes, platformScopeLabel,
  RELEASES_PAGE_URL, REPO_PAGE_URL,
  type AppInfo, type AppUpdateCheckResult, type PlatformCategory, type UpdatePrefs,
} from "./update-model";
import "./about.css";

export interface AboutPageProps {
  version: string;
  appInfo?: AppInfo | null;
  updateResult?: AppUpdateCheckResult | null;
  autoCheckUpdate?: boolean;
  checkingUpdate?: boolean;
  lastCheckedAt?: string | number;
  onBack: () => void;
  onCheckUpdate?: () => Promise<AppUpdateCheckResult | null> | void;
  onToggleAutoCheck?: (enabled: boolean) => Promise<void> | void;
  onOpenUpdateModal: (result: AppUpdateCheckResult) => void;
  onNotify: (msg: string) => void;
}

const CATEGORY_TABS: ReadonlyArray<[PlatformCategory, MobileMessage]> = [
  ["all", "about.platformAll"],
  ["media", "about.platformMedia"],
  ["drive", "about.platformDrive"],
];

export function AboutPage({
  version,
  appInfo: externalInfo,
  updateResult: externalUpdate,
  autoCheckUpdate: externalAutoCheck,
  checkingUpdate: externalChecking,
  lastCheckedAt: externalLastChecked,
  onBack,
  onCheckUpdate,
  onToggleAutoCheck,
  onOpenUpdateModal,
  onNotify,
}: AboutPageProps) {
  const t = useMobileText();
  const [localInfo, setLocalInfo] = useState<AppInfo | null>(null);
  const [localAutoCheck, setLocalAutoCheck] = useState(true);
  const [localCheckedAt, setLocalCheckedAt] = useState<string | number>("");
  const [localUpdate, setLocalUpdate] = useState<AppUpdateCheckResult | null>(null);
  const [localChecking, setLocalChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [compat, setCompat] = useState<PlatformCompatibility[]>([]);
  const [aboutTab, setAboutTab] = useState<"overview" | "matrix">("overview");
  const [category, setCategory] = useState<PlatformCategory>("all");
  const [expandedKey, setExpandedKey] = useState("");
  const [verifyingKey, setVerifyingKey] = useState("");
  const [exportingDiagnostics, setExportingDiagnostics] = useState(false);

  const info = externalInfo ?? localInfo;
  const updateResult = externalUpdate ?? localUpdate;
  const autoCheck = externalAutoCheck ?? localAutoCheck;
  const checking = externalChecking ?? localChecking;
  const checkedAt = externalLastChecked || updateResult?.checked_at || localCheckedAt;

  useEffect(() => {
    let active = true;
    const tasks: Array<Promise<unknown>> = [
      call<PlatformCompatibility[]>("platform_compatibility_list")
        .then(list => { if (active && Array.isArray(list)) setCompat(list); })
        .catch(() => {}),
    ];
    if (externalInfo === undefined) {
      tasks.push(
        call<AppInfo>("app_info")
          .then(res => { if (active && res && typeof res === "object") setLocalInfo(res); })
          .catch(() => {}),
      );
    }
    if (externalAutoCheck === undefined) {
      tasks.push(
        call<UpdatePrefs>("update_prefs_get")
          .then(prefs => {
            if (!active || !prefs || typeof prefs !== "object") return;
            setLocalAutoCheck(prefs.auto_check_update !== false);
            const checked = prefs.last_check_at ?? prefs.last_checked_at;
            if (checked) setLocalCheckedAt(checked);
          })
          .catch(() => {}),
      );
    }
    void Promise.all(tasks);
    return () => { active = false; };
  }, [externalInfo, externalAutoCheck]);

  // Listen for live platform verification updates triggered by completed downloads or manual verify.
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<PlatformCompatibility>).detail;
      if (!detail || typeof detail !== "object" || !detail.platform) return;
      setCompat(prev => mergeCompatibilityItem(prev.length > 0 ? prev : FALLBACK_PLATFORMS, detail));
    };
    window.addEventListener(PLATFORM_COMPAT_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(PLATFORM_COMPAT_UPDATED_EVENT, onUpdated);
  }, []);

  const effectiveCompat = compat.length > 0 ? compat : FALLBACK_PLATFORMS;
  const visibleCompat = useMemo(
    () => filterCompatibilityByCategory(effectiveCompat, category),
    [effectiveCompat, category],
  );

  async function handleCheckUpdate() {
    if (checking) return;
    setCheckError("");
    if (onCheckUpdate) {
      try {
        const res = await onCheckUpdate();
        if (res?.error) setCheckError(res.error);
        else if (res && res.has_update && res.selected_apk) onOpenUpdateModal(res);
      } catch (e) {
        setCheckError(message(e));
      }
      return;
    }
    setLocalChecking(true);
    try {
      const res = await call<AppUpdateCheckResult>("app_check_update");
      setLocalUpdate(res);
      setLocalCheckedAt(res.checked_at || new Date().toISOString());
      if (res.error) setCheckError(res.error);
      else if (res.has_update && res.selected_apk) onOpenUpdateModal(res);
      else onNotify(mobileText("about.latestToast", { version: res.current_version || version }));
    } catch (e) {
      setCheckError(message(e));
    } finally {
      setLocalChecking(false);
    }
  }

  async function handleToggleAuto(next: boolean) {
    if (onToggleAutoCheck) {
      await onToggleAutoCheck(next);
      return;
    }
    setLocalAutoCheck(next);
    try {
      await call("update_prefs_set", { auto_check_update: next });
      onNotify(mobileText(next ? "about.autoCheckEnabled" : "about.autoCheckDisabled"));
    } catch (e) {
      setLocalAutoCheck(!next);
      onNotify(message(e));
    }
  }

  async function handleVerifyPlatform(platformKey: string) {
    if (verifyingKey) return;
    const key = platformKey.trim().toLowerCase();
    setVerifyingKey(key);
    try {
      const updated = await call<PlatformCompatibility>("platform_compatibility_verify", { platform: key });
      if (updated && updated.platform) {
        setCompat(prev => mergeCompatibilityItem(prev.length > 0 ? prev : FALLBACK_PLATFORMS, updated));
        setExpandedKey(key);
        const badge = mobileCompatibilityBadge(updated, displayVersion);
        onNotify(mobileText("about.platformResult", { platform: platformLabel(key), status: badge.label }));
      }
    } catch (e) {
      onNotify(message(e));
    } finally {
      setVerifyingKey("");
    }
  }

  async function openExternal(url: string) {
    try {
      await call("open_external_url", { url });
    } catch (e) {
      onNotify(message(e));
    }
  }

  async function exportDiagnostics() {
    if (exportingDiagnostics) return;
    setExportingDiagnostics(true);
    try {
      const result = await call<{ saved: boolean }>("diagnostics_export_recent");
      if (result?.saved) onNotify(mobileText("about.diagnosticsSaved"));
    } catch (e) {
      onNotify(message(e));
    } finally {
      setExportingDiagnostics(false);
    }
  }

  const displayVersion = info?.version || version || "0.10.29";
  const abiLabel = info?.abi || updateResult?.abi || "arm64-v8a";
  const completed = info?.completed_tasks ?? 0;

  return <section className="subPage aboutPage" aria-label={t("about.ariaLabel")}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={t("about.back")} onClick={onBack}><ArrowLeft /></button>
      <h2>{t("about.title")}</h2>
    </header>
    <div className="aboutSegBar">
      <SegmentedSlider
        options={[
          { value: "overview" as const, label: t("about.tabOverview") },
          { value: "matrix" as const, label: t("about.tabMatrix"), badge: effectiveCompat.length },
        ]}
        value={aboutTab}
        onChange={setAboutTab}
        variant="pill"
        size="sm"
        role="tablist"
        ariaLabel={t("about.tabs")}
      />
    </div>
    <div className="subScroll">
      {aboutTab === "overview" ? (
        <div className="aboutFlatStack">
          <div className="aboutCard aboutHeroCard aboutHeroClean">
            <img className="aboutLogo" src={icon} alt="" aria-hidden="true" />
            <div className="aboutHeroText">
              <strong>{t("about.brand")}</strong>
              <span className="aboutHeroMeta num">
                v{displayVersion} · {abiLabel}{info?.version_code ? ` · ${t("about.build", { code: info.version_code })}` : ""}
              </span>
              <span className="aboutHeroEngine">{formatEngineSummary(info)}</span>
            </div>
          </div>

          <div className="aboutGroup">
            <h3 className="aboutGroupLabel">{t("about.update")}</h3>
            <div className="aboutCard aboutFlatCard">
              <div className="aboutUpdateRow aboutUpdateRowClean">
                <div className="aboutUpdateMeta">
                  <span className="aboutUpdatePrimary">
                    {updateResult && (!updateResult.has_update || !updateResult.selected_apk) && !updateResult.error && !checkError
                      ? t("about.latest", { version: displayVersion })
                      : t("about.lastChecked", { time: formatCheckedTime(checkedAt) })}
                  </span>
                  {updateResult && (!updateResult.has_update || !updateResult.selected_apk) && !updateResult.error && !checkError && (
                    <small className="subHint">{t("about.lastChecked", { time: formatCheckedTime(checkedAt) })}</small>
                  )}
                </div>
                <button type="button" className="aboutCheckBtn" disabled={checking} onClick={() => void handleCheckUpdate()}>
                  <RefreshCw size={13.5} className={checking ? "spin" : ""} aria-hidden="true" />
                  <span>{t(checking ? "about.checking" : "about.check")}</span>
                </button>
              </div>

              <div className="aboutSectionDivider">
                <ToggleSwitch
                  label={t("about.autoCheck")}
                  hint={t("about.autoCheckHint")}
                  checked={autoCheck}
                  onChange={next => void handleToggleAuto(next)}
                />
              </div>

              {updateResult?.has_update && updateResult.latest && updateResult.selected_apk && <div className="aboutUpdateBanner">
                <div className="aboutUpdateBannerText">
                  <strong><Sparkles /> {t("update.newVersion", { version: updateResult.latest.version })}</strong>
                  <small>{updateResult.selected_apk?.name || t("about.verifiedDownloadHint")}</small>
                </div>
                <button type="button" onClick={() => onOpenUpdateModal(updateResult)}>{t("about.viewUpdate")}</button>
              </div>}

              {(checkError || updateResult?.error) && (
                <p className="error" role="alert">
                  {t("about.checkFailed", { detail: checkError || updateResult?.error || "" })}
                </p>
              )}
            </div>
          </div>

          <section className="aboutGroup" aria-labelledby="about-diagnostics-heading">
            <h3 id="about-diagnostics-heading" className="aboutGroupLabel">{t("about.diagnostics")}</h3>
            <div className="aboutCard aboutFlatCard">
              <div className="aboutDiagRow">
                <span className="aboutDiagHint">{t("about.diagnosticsHint")}</span>
                <button type="button" className="aboutDiagBtn" disabled={exportingDiagnostics} onClick={() => void exportDiagnostics()}>
                  <FileDown size={14} aria-hidden="true" />
                  <span>{t(exportingDiagnostics ? "about.diagnosticsSaving" : "about.diagnosticsExport")}</span>
                </button>
              </div>
            </div>
          </section>

          <div className="aboutGroup">
            <h3 className="aboutGroupLabel"><ShieldCheck size={13} aria-hidden="true" /><span>{t("about.licensePrivacy")}</span></h3>
            <div className="aboutCard aboutFlatCard">
              <div className="aboutLegalList">
                <p><strong>{t("about.licenseLabel")}</strong>{t("about.licenseText")}</p>
                <p><strong>{t("about.btPrivacyLabel")}</strong>{t("about.btPrivacyText")}</p>
                <p><strong>{t("about.telegramLabel")}</strong>{t("about.telegramText")}</p>
              </div>
              <div className="aboutLinks aboutSectionDivider">
                <button type="button" onClick={() => void openExternal(RELEASES_PAGE_URL)}>
                  <ExternalLink aria-hidden="true" /><span>{t("about.githubReleases")}</span>
                </button>
                <button type="button" onClick={() => void openExternal(REPO_PAGE_URL)}>
                  <ExternalLink aria-hidden="true" /><span>{t("about.repository")}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="aboutFlatStack">
          <div className="aboutCard aboutMatrixCard">
            <div className="between">
              <h3 className="aboutMatrixTitle">{t("about.platforms")}</h3>
              <small className="mutedSmall num">{t("about.platformCount", { count: visibleCompat.length })}</small>
            </div>
            <SegmentedSlider
              options={CATEGORY_TABS.map(([value, key]) => ({ value, label: t(key, { count: effectiveCompat.length }) }))}
              value={category}
              onChange={setCategory}
              variant="pill"
              size="sm"
              ariaLabel={t("about.platformCategory")}
            />
            <p className="mutedSmall aboutMatrixHint">{t("about.platformHint")}</p>
            <div className="compatList">
              {visibleCompat.map(item => {
                const key = String(item.platform).trim().toLowerCase();
                const label = platformLabel(key);
                const badge = mobileCompatibilityBadge(item, displayVersion);
                const rec = item.verification;
                const expanded = expandedKey === key;
                const busyThis = verifyingKey === key;
                return <div className={"compatItem" + (expanded ? " isExpanded" : "")} key={key}>
                  <div className="compatRow">
                    <button
                      type="button"
                      className="compatToggle"
                      aria-expanded={expanded}
                      onClick={() => setExpandedKey(expanded ? "" : key)}
                    >
                      <span className="compatNameWrap">
                        <ChevronDown className="compatChevron" aria-hidden="true" />
                        <span className="compatName">{label}</span>
                      </span>
                      <span
                        className="compatTagClean"
                        style={{ "--compat-color": badge.color } as CSSProperties}
                      >
                        <i className="compatStatusDot" aria-hidden="true" />
                        <span>{badge.label}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="miniBtn compatVerifyBtnClean"
                      aria-label={t("about.verifyAria", { platform: label })}
                      disabled={Boolean(verifyingKey)}
                      onClick={() => void handleVerifyPlatform(key)}
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      <span>{t(busyThis ? "about.verifying" : "about.verify")}</span>
                    </button>
                  </div>
                  {expanded && <div className="compatBody">
                    <p>{platformNotes(item)}</p>
                    {item.known_issues && item.known_issues.length > 0 && <ul className="compatIssues">
                      {item.known_issues.map((issue, idx) => <li key={idx}>{issue}</li>)}
                    </ul>}
                    {rec && <div className="compatEvidence">
                      <span>{t("about.platformScope", {
                        scope: platformScopeLabel(rec.scope), date: item.last_tested_at || t("about.platformDateMissing"),
                      })}</span>
                      <span>{t("about.platformVersions", { app: rec.app_version || "—", tool: rec.tool_version || "—" })}</span>
                      {rec.sample && <span>{t("about.platformSample", { sample: rec.sample })}</span>}
                    </div>}
                  </div>}
                </div>;
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  </section>;
}
