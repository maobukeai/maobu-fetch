import { useSettingsPageText } from "./settings-sub-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ExternalLink, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { call, message } from "../bridge";
import { DEFAULT_SITE_SESSIONS, siteLoginUrl, type SiteSession } from "./rules-model";
import { PlatformNamingSettings } from "./PlatformNamingSettings";
import { settingsSiteLabel } from "./settings-site-label";
import "../about/about.css";
import "./settings-sub.css";

export interface MediaSessionsPageProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
}

interface ClearReply {
  cleared?: boolean;
  sites?: SiteSession[];
}

export function MediaSessionsPage({ onBack, onNotify }: MediaSessionsPageProps) {
  const text = useSettingsPageText();
  const [sites, setSites] = useState<SiteSession[]>(DEFAULT_SITE_SESSIONS);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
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

  const mediaSites = useMemo(() => sites.filter(s => s.category !== "drive"), [sites]);
  const driveSites = useMemo(() => sites.filter(s => s.category === "drive"), [sites]);
  const loggedInCount = useMemo(() => sites.filter(s => s.logged_in).length, [sites]);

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

  function renderGroup(title: string, items: SiteSession[]) {
    if (!items.length) return null;
    return <div className="subSectionCard">
      <div className="between">
        <h3>{title}</h3>
        <small className="mutedSmall">{text("sessionGroupCount", { signed: items.filter(i => i.logged_in).length, total: items.length })}</small>
      </div>
      <div className="sessionList">
        {items.map(site => {
          const itemBusy = busyKey === site.key || busyKey === "__all__";
          const siteName = settingsSiteLabel(site.key, site.name);
          return <div className="sessionRow" key={site.key}>
            <div className="sessionInfo">
              <div className="sessionNameLine">
                <strong>{siteName}</strong>
                <span className={`sessionStatus ${site.logged_in ? "loggedIn" : "guest"}`}>
                  {site.logged_in ? text("signedIn") : text("guest")}
                </span>
              </div>
              <small className="mutedSmall">{site.host}</small>
            </div>
            <div className="sessionActions">
              <button type="button" disabled={itemBusy} onClick={() => void openLogin(site)}>
                <ExternalLink />{site.logged_in ? text("officialPage") : text("signIn")}
              </button>
              {site.logged_in && <button
                type="button"
                className="icon"
                aria-label={text("clearSession", { name: siteName })}
                disabled={itemBusy}
                onClick={() => void clearSite(site)}
              >
                <Trash2 />
              </button>}
            </div>
          </div>;
        })}
      </div>
    </div>;
  }

  return <section className="subPage" aria-label={text("sessionsTitle")}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
      <h2>{text("sessionsTitle")}</h2>
      <button type="button" className="icon" aria-label={text("sessionsRefresh")} disabled={loading || !!busyKey} onClick={() => void reload()}>
        <RefreshCw className={loading ? "spin" : ""} />
      </button>
    </header>
    <div className="subScroll">
      <div className="subSectionCard">
        <div className="between">
          <span>
            <strong>{text("sessionTotal", { count: loggedInCount })}</strong>
            <small className="subHint">{text("sessionsPrivacy")}</small>
          </span>
        </div>
        {!confirmClearAll ? (
          <div className="tools">
            <button type="button" disabled={busyKey !== "" || loggedInCount === 0} onClick={() => setConfirmClearAll(true)}>
              <Trash2 />{text("clearAllSessions")}
            </button>
          </div>
        ) : (
          <div className="confirmStrip" role="region" aria-label={text("confirmClearSessions")}>
            <span className="mutedSmall">{text("confirmClearSessionsHint")}</span>
            <div className="tools">
              <button type="button" disabled={busyKey !== ""} onClick={() => setConfirmClearAll(false)}>{text("cancel")}</button>
              <button type="button" className="dangerCompact" disabled={busyKey !== ""} onClick={() => void clearAll()}>
                {text("confirmClearAll")}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {renderGroup(text("mediaSites"), mediaSites)}
      {renderGroup(text("driveSites"), driveSites)}
      <PlatformNamingSettings onNotify={onNotify} />

      <p className="mutedSmall pair">
        <ShieldCheck />{text("officialSignInHint")}
      </p>
    </div>
  </section>;
}
