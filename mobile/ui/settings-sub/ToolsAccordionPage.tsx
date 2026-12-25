import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarClock, ChevronDown, ChevronRight, KeyRound, Layers, QrCode, SlidersHorizontal } from "lucide-react";
import { call, type DownloadTask } from "../bridge";
import type { SettingsTranslator } from "../settings-workbench";
import type { MobileCategoryRule, MobileTaskTemplate } from "./category-templates-model";
import { CategoryAndTemplatesPage } from "./CategoryAndTemplatesPage";
import { MediaSessionsPage } from "./MediaSessionsPage";
import { RulesAndPresetsPage } from "./RulesAndPresetsPage";
import { BUILTIN_SPEED_PRESETS, type CleanupRule, type SiteSession } from "./rules-model";
import { ScheduleAndStatsPage } from "./ScheduleAndStatsPage";
import { loadCustomSpeedPresets } from "./speed-presets-storage";

export type ToolAccordionKey = "categories" | "sessions" | "rules" | "schedule";

interface ToolCounts {
  catRules?: number;
  templates?: number;
  signed?: number;
  sites?: number;
  cleanupRules?: number;
  speedPresets?: number;
}

export function ToolsAccordionPage({
  text,
  tasks,
  sessionsRevision = 0,
  initialTool = null,
  onOpenLanDrop,
  onNotify,
}: {
  text: SettingsTranslator;
  tasks: DownloadTask[];
  sessionsRevision?: number;
  initialTool?: ToolAccordionKey | null;
  onOpenLanDrop?: () => void;
  onNotify: (msg: string) => void;
}) {
  const [openKey, setOpenKey] = useState<ToolAccordionKey | null>(initialTool);
  const [counts, setCounts] = useState<ToolCounts>(() => ({
    speedPresets: BUILTIN_SPEED_PRESETS.length + loadCustomSpeedPresets().length,
  }));
  const rowRefs = useRef<Partial<Record<ToolAccordionKey, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (initialTool) setOpenKey(initialTool);
  }, [initialTool]);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      call<MobileCategoryRule[]>("category_rules_list"),
      call<MobileTaskTemplate[]>("task_templates_list"),
      call<SiteSession[]>("site_sessions_list"),
      call<CleanupRule[]>("cleanup_rules_list"),
    ]).then(([rRes, tRes, sRes, cRes]) => {
      if (!active) return;
      const next: ToolCounts = {
        speedPresets: BUILTIN_SPEED_PRESETS.length + loadCustomSpeedPresets().length,
      };
      if (rRes.status === "fulfilled" && Array.isArray(rRes.value)) next.catRules = rRes.value.length;
      if (tRes.status === "fulfilled" && Array.isArray(tRes.value)) next.templates = tRes.value.length;
      if (sRes.status === "fulfilled" && Array.isArray(sRes.value)) {
        next.sites = sRes.value.length;
        next.signed = sRes.value.filter(s => s.logged_in).length;
      }
      if (cRes.status === "fulfilled" && Array.isArray(cRes.value)) next.cleanupRules = cRes.value.length;
      setCounts(prev => ({ ...prev, ...next }));
    });
    return () => { active = false; };
  }, [sessionsRevision, openKey]);

  const scheduledCount = useMemo(() => {
    const now = Date.now();
    return tasks.filter(t => typeof t.scheduled_at === "number"
      && (t.status === "scheduled" || (t.status === "paused" && t.scheduled_at > now))).length;
  }, [tasks]);

  const handleToggle = (key: ToolAccordionKey) => {
    setOpenKey(prev => {
      const next = prev === key ? null : key;
      if (next) {
        requestAnimationFrame(() => {
          rowRefs.current[next]?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        });
      }
      return next;
    });
  };

  const items: Array<{
    key: ToolAccordionKey;
    tone: string;
    icon: ReactNode;
    title: string;
    summary: string;
    content: ReactNode;
  }> = [
    {
      key: "categories",
      tone: "tileTone-indigo",
      icon: <Layers />,
      title: text("categories"),
      summary: counts.catRules !== undefined && counts.templates !== undefined
        ? `${counts.catRules} 规则 · ${counts.templates} 模板`
        : text("categoriesHint"),
      content: <CategoryAndTemplatesPage embedded onBack={() => setOpenKey(null)} onNotify={onNotify} />,
    },
    {
      key: "sessions",
      tone: "tileTone-amber",
      icon: <KeyRound />,
      title: text("sessions"),
      summary: counts.signed !== undefined && counts.sites !== undefined
        ? `${counts.signed}/${counts.sites} 已登录`
        : text("sessionsHint"),
      content: <MediaSessionsPage embedded onBack={() => setOpenKey(null)} onNotify={onNotify}
        onOpenLanDrop={onOpenLanDrop} refreshKey={sessionsRevision} />,
    },
    {
      key: "rules",
      tone: "tileTone-ok",
      icon: <SlidersHorizontal />,
      title: text("rules"),
      summary: counts.cleanupRules !== undefined
        ? `${counts.speedPresets ?? 6} 档 · ${counts.cleanupRules} 规则`
        : text("rulesHint"),
      content: <RulesAndPresetsPage embedded onBack={() => setOpenKey(null)} onNotify={onNotify} />,
    },
    {
      key: "schedule",
      tone: "tileTone-soft",
      icon: <CalendarClock />,
      title: text("schedule"),
      summary: scheduledCount > 0 ? `${scheduledCount} 个定时任务` : "统计与定时",
      content: <ScheduleAndStatsPage embedded tasks={tasks} onBack={() => setOpenKey(null)} onNotify={onNotify} />,
    },
  ];

  return <div className="settingsFlatStack settingsToolsAccordionStack">
    {onOpenLanDrop && (
      <div className="settingsHubCard">
        <button
          type="button"
          className="settingsHubRow settingsHubRowTall settingsNavRow"
          data-tool-row="lan"
          onClick={onOpenLanDrop}
        >
          <span className="settingsHubIcon tileTone-blue" aria-hidden="true"><QrCode /></span>
          <span className="settingsHubRowText">
            <strong className="settingsHubRowTitle">{text("lan")}</strong>
            <small className="settingsHubRowSub">{text("lanHint")}</small>
          </span>
          <ChevronRight className="settingsHubChevron" aria-hidden="true" />
        </button>
      </div>
    )}

    <div className="settingsHubCard settingsToolsAccordionCard" aria-label={text("tools")}>
      {items.map(item => {
        const isOpen = openKey === item.key;
        return (
          <div
            key={item.key}
            ref={el => { rowRefs.current[item.key] = el; }}
            className={"settingsToolAccordionItem" + (isOpen ? " isExpanded" : "")}
            data-tool-section={item.key}
          >
            <button
              type="button"
              className="settingsHubRow settingsToolToggle"
              data-tool-toggle={item.key}
              aria-expanded={isOpen}
              onClick={() => handleToggle(item.key)}
            >
              <span className={`settingsHubIcon ${item.tone}`} aria-hidden="true">{item.icon}</span>
              <span className="settingsHubRowText">
                <strong className="settingsHubRowTitle">{item.title}</strong>
              </span>
              <span className="settingsHubRowRight">
                <span className="settingsHubRowValue">{item.summary}</span>
                <ChevronDown className="settingsHubChevron settingsHubAccordionChevron" aria-hidden="true" />
              </span>
            </button>
            {isOpen && (
              <div className="settingsToolPanel">
                {item.content}
              </div>
            )}
          </div>
        );
      })}
    </div>
  </div>;
}
