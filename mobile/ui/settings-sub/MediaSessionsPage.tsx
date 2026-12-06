import { useSettingsPageText } from "./settings-sub-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ExternalLink, HardDrive, Laptop, LoaderCircle, RefreshCw, ShieldCheck, Trash2, Tv } from "lucide-react";
import { call, message } from "../bridge";
import { DEFAULT_SITE_SESSIONS, siteLoginUrl, type SiteSession } from "./rules-model";
import { PlatformNamingSettings } from "./PlatformNamingSettings";
import { settingsSiteLabel } from "./settings-site-label";
import "../about/about.css";
import "./settings-sub.css";

export interface MediaSessionsPageProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
  onOpenLanDrop?: () => void;
  refreshKey?: number;
}

type SessionFilter = "all" | "signed" | "media" | "drive";

const SITE_BADGES: Record<string, { mono: string; color: string }> = {
  douyin: { mono: "抖", color: "#18181b" },
  tiktok: { mono: "TT", color: "#111827" },
  twitter: { mono: "X", color: "#0f172a" },
  x: { mono: "X", color: "#0f172a" },
  bilibili: { mono: "B", color: "#fb7299" },
  youtube: { mono: "Y", color: "#dc2626" },
  weibo: { mono: "微", color: "#e6162d" },
  xiaohongshu: { mono: "红", color: "#ff2442" },
  kuaishou: { mono: "快", color: "#ff5000" },
  xigua: { mono: "瓜", color: "#d97706" },
  baidupan: { mono: "百", color: "#0284c7" },
  quark: { mono: "夸", color: "#2563eb" },
  pikpak: { mono: "P", color: "#4f46e5" },
  pan123: { mono: "123", color: "#0f766e" },
  lanzou: { mono: "蓝", color: "#0ea5e9" },
};

function siteBadge(key: string, name: string): { mono: string; color: string } {
  return SITE_BADGES[key] ?? { mono: name.slice(0, 1) || "?", color: "#0866be" };
}

interface ClearReply {
  cleared?: boolean;
  sites?: SiteSession[];
}

export function MediaSessionsPage({ onBack, onNotify, onOpenLanDrop, refreshKey = 0 }: MediaSessionsPageProps) {
  const text = useSettingsPageText();
  const [sites, setSites] = useState<SiteSession[]>(DEFAULT_SITE_SESSIONS);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [filter, setFilter] = useState<SessionFilter>("all");
  const [error, setError] = useState("");

  const reload = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const list = await call<SiteSession[]>("site_sessions_list");
      if (Array.isArray(list) && list.length > 0) setSites(list);
    } catch (e) {
      setError(message(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (refreshKey > 0) void reload(true);
  }, [refreshKey, reload]);

  const mediaCount = useMemo(() => sites.filter(s => s.category !== "drive").length, [sites]);
  const driveCount = useMemo(() => sites.filter(s => s.category === "drive").length, [sites]);
  const loggedInCount = useMemo(() => sites.filter(s => s.logged_in).length, [sites]);
  const filteredSites = useMemo(() => sites.filter(site => {
    if (filter === "signed") return site.logged_in;
    if (filter === "media") return site.category !== "drive";
    if (filter === "drive") return site.category === "drive";
    return true;
  }), [sites, filter]);

  async function openLogin(site: SiteSession) {
    if (busyKey) return;
    setBusyKey(site.key);
    setError("");
    try {
      const res = await call<SiteSession[] | ClearReply>("site_session_open", { key: site.key, site: site.key })
        .catch(async () => {
          const url = siteLoginUrl(site);
          if (!url) throw new Error(text("loginPageError"));
          await call("resolve_page", { url });
          return null;
        });
      if (Array.isArray(res) && res.length > 0) setSites(res);
      else if (res && !Array.isArray(res) && Array.isArray(res.sites) && res.sites.length > 0) setSites(res.sites);
      else await reload(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyKey("");
    }
  }

  async function clearSite(site: SiteSession) {
    if (busyKey) return;
    setBusyKey(site.key);
    setError("");
    try {
      const res = await call<ClearReply>("site_session_clear", { key: site.key, site: site.key });
      if (Array.isArray(res?.sites) && res.sites.length > 0) setSites(res.sites);
      else await reload(true);
      onNotify(text("sessionCleared", { name: settingsSiteLabel(site.key, site.name) }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyKey("");
    }
  }

  async function clearAll() {
    if (busyKey) return;
    setBusyKey("__all__");
    setError("");
    try {
      const res = await call<ClearReply>("site_session_clear", { all: true });
      if (Array.isArray(res?.sites) && res.sites.length > 0) setSites(res.sites);
      else await reload(true);
      setConfirmClearAll(false);
      onNotify(text("allSessionsCleared"));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyKey("");
    }
  }

  const filterTabs: Array<{ key: SessionFilter; label: string }> = [
    { key: "all", label: text("sessionFilterAll", { count: sites.length }) },
    { key: "signed", label: text("sessionFilterSigned", { count: loggedInCount }) },
    { key: "media", label: text("sessionFilterMedia", { count: mediaCount }) },
    { key: "drive", label: text("sessionFilterDrive", { count: driveCount }) },
  ];

  const groupedSections = useMemo(() => {
    const mediaItems = filteredSites.filter(s => s.category !== "drive");
    const driveItems = filteredSites.filter(s => s.category === "drive");
    const allMedia = sites.filter(s => s.category !== "drive");
    const allDrive = sites.filter(s => s.category === "drive");
    const groups: Array<{
      key: "media" | "drive";
      title: string;
      signed: number;
      total: number;
      items: SiteSession[];
    }> = [];
    if (mediaItems.length > 0) {
      groups.push({
        key: "media",
        title: text("mediaSites"),
        signed: allMedia.filter(s => s.logged_in).length,
        total: allMedia.length,
        items: mediaItems,
      });
    }
    if (driveItems.length > 0) {
      groups.push({
        key: "drive",
        title: text("driveSites"),
        signed: allDrive.filter(s => s.logged_in).length,
        total: allDrive.length,
        items: driveItems,
      });
    }
    return groups;
  }, [filteredSites, sites, text]);

  return <section className="subPage sessPage" aria-label={text("sessionsTitle")}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
      <h2>{text("sessionsTitle")}</h2>
      <button type="button" className="icon" aria-label={text("sessionsRefresh")} disabled={loading || !!busyKey} onClick={() => void reload()}>
        <RefreshCw className={loading ? "spin" : ""} />
      </button>
    </header>
    <div className="subScroll">
      <div className="subSectionCard sessSummaryCard">
        <div className="between">
          <span className="sessSummaryText">
            <strong>{text("sessionTotal", { count: loggedInCount })}</strong>
            <small className="subHint">{text("sessionsPrivacy")}</small>
          </span>
          {!confirmClearAll && (
            <button
              type="button"
              className="sessClearBtn"
              aria-label={text("clearAllSessions")}
              disabled={busyKey !== "" || loggedInCount === 0}
              onClick={() => setConfirmClearAll(true)}
            >
              <Trash2 /><span>{text("clearAllShort")}</span>
            </button>
          )}
        </div>
        {confirmClearAll && (
          <div className="confirmStrip sessConfirmStrip" role="region" aria-label={text("confirmClearSessions")}>
            <span className="mutedSmall">{text("confirmClearSessionsHint")}</span>
            <div className="tools">
              <button type="button" disabled={busyKey !== ""} onClick={() => setConfirmClearAll(false)}>{text("cancel")}</button>
              <button type="button" className="dangerCompact" disabled={busyKey !== ""} onClick={() => void clearAll()}>
                {text("confirmClearAll")}
              </button>
            </div>
          </div>
        )}
        {onOpenLanDrop && (
          <div className="sessPcSyncCard">
            <div className="sessPcSyncInfo">
              <span className="sessPcSyncIcon" aria-hidden="true"><Laptop /></span>
              <div className="sessPcSyncText">
                <strong>{text("syncFromPcTitle")}</strong>
                <small>{text("syncFromPcHint")}</small>
              </div>
            </div>
            <button
              type="button"
              className="sessPcSyncBtn"
              data-sessions-pc-sync="true"
              disabled={busyKey !== ""}
              onClick={onOpenLanDrop}
            >
              <Laptop aria-hidden="true" />
              <span>{text("syncFromPc")}</span>
            </button>
          </div>
        )}
        <div className="sessFilterStrip" role="group" aria-label={text("sessionsTitle")}>
          {filterTabs.map(item => (
            <button
              key={item.key}
              type="button"
              className={"sessFilterChip" + (filter === item.key ? " active" : "")}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {filteredSites.length === 0 ? (
        <div className="subEmptyCard sessEmptyCard">
          <span className="subEmptyIcon"><ShieldCheck /></span>
          <p className="mutedSmall">{text("sessionFilterEmpty")}</p>
        </div>
      ) : (
        <div className="sessGroups">
          {groupedSections.map(group => (
            <section className="sessGroupSection" key={group.key} aria-label={group.title}>
              <div className="sessGroupHead">
                <h3>
                  {group.key === "drive" ? <HardDrive aria-hidden="true" /> : <Tv aria-hidden="true" />}
                  <span>{group.title}</span>
                </h3>
                <span className={`sessGroupBadge num${group.signed > 0 ? " hasSigned" : ""}`}>
                  {text("sessionGroupCount", { signed: group.signed, total: group.total })}
                </span>
              </div>
              <div className="sessTileGrid">
                {group.items.map(site => {
                  const itemBusy = busyKey === site.key || busyKey === "__all__";
                  const siteName = settingsSiteLabel(site.key, site.name);
                  const badge = siteBadge(site.key, siteName);
                  return <div className={`sessionRow sessTile${site.logged_in ? " isSignedIn" : ""}${itemBusy ? " isBusy" : ""}`} key={site.key}>
                    <div className="sessTileTop">
                      <span
                        className={`sessMono${badge.mono.length >= 3 ? " isCompactMono" : ""}`}
                        style={{ background: badge.color }}
                      >
                        {badge.mono}
                        <i className={"sessDot" + (site.logged_in ? " on" : "")} aria-hidden="true" />
                      </span>
                      <div className="sessTileInfo">
                        <strong>{siteName}</strong>
                        <small className="sessHost">{site.host}</small>
                      </div>
                    </div>
                    <div className="sessTileFoot">
                      <span className={`sessionStatus ${site.logged_in ? "loggedIn" : "guest"}`}>
                        {site.logged_in ? text("signedIn") : text("guest")}
                      </span>
                      <div className="sessionActions">
                        <button
                          type="button"
                          className={`sessActionBtn${site.logged_in ? "" : " isSignIn"}`}
                          disabled={itemBusy}
                          onClick={() => void openLogin(site)}
                        >
                          {itemBusy ? <LoaderCircle className="spin" /> : <ExternalLink />}
                          <span>{site.logged_in ? text("officialPage") : text("signIn")}</span>
                        </button>
                        {site.logged_in && <button
                          type="button"
                          className="icon sessTrashBtn"
                          aria-label={text("clearSession", { name: siteName })}
                          disabled={itemBusy}
                          onClick={() => void clearSite(site)}
                        >
                          <Trash2 />
                        </button>}
                      </div>
                    </div>
                  </div>;
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <PlatformNamingSettings onNotify={onNotify} />

      <p className="mutedSmall pair sessPrivacyFoot">
        <ShieldCheck />{text("officialSignInHint")}
      </p>
    </div>
  </section>;
}
