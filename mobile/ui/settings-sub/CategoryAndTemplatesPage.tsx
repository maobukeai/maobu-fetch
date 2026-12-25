import { useSettingsPageText, type SettingsPageMessage } from "./settings-sub-text";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft, FileText, FolderOpen, Globe2, Layers, Pencil, Plus,
  RefreshCw, SlidersHorizontal, Trash2, Zap,
} from "lucide-react";
import { call, message } from "../bridge";
import { CustomSelect } from "../components/CustomSelect";
import { SegmentedSlider } from "../components/SegmentedSlider";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { DomainTemplates } from "./DomainTemplates";
import { formatSpeedPresetLabel } from "./rules-model";
import {
  ALLOWED_CONNECTIONS, formatHeadersText,
  validateCategoryRule, validateTaskTemplate,
  type CollisionPolicy, type MobileCategoryRule, type MobileTaskTemplate,
} from "./category-templates-model";
import "../about/about.css";
import "./settings-sub.css";

export interface CategoryAndTemplatesPageProps {
  onBack: () => void;
  onNotify: (msg: string) => void;
  initialTab?: "categories" | "templates";
  embedded?: boolean;
}

type SubTab = "categories" | "templates";
const COLLISION_LABELS = { rename: "rename", overwrite: "overwriteMatching", skip: "skipDownload" } as const;
const RULE_TYPE_LABELS = new Map<string, SettingsPageMessage>([
  ["ext", "extension"], ["domain", "domain"], ["mime", "mimeType"], ["regex", "filenameRegex"],
]);

function ruleVisual(ruleType?: string) {
  if (ruleType === "domain") return { icon: <Globe2 />, tone: "tileTone-indigo" };
  if (ruleType === "mime") return { icon: <FileText />, tone: "tileTone-amber" };
  if (ruleType === "regex") return { icon: <SlidersHorizontal />, tone: "tileTone-ok" };
  return { icon: <Layers />, tone: "tileTone-blue" };
}

export function CategoryAndTemplatesPage({
  onBack,
  onNotify,
  initialTab = "categories",
  embedded = false,
}: CategoryAndTemplatesPageProps) {
  const text = useSettingsPageText();
  const [tab, setTab] = useState<SubTab>(initialTab);
  const [rules, setRules] = useState<MobileCategoryRule[]>([]);
  const [templates, setTemplates] = useState<MobileTaskTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Category rule editor state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [ruleName, setRuleName] = useState("");
  const [ruleType, setRuleType] = useState("ext");
  const [rulePattern, setRulePattern] = useState("");
  const [ruleTargetDir, setRuleTargetDir] = useState("");
  const [rulePriority, setRulePriority] = useState(10);

  // Task template editor state
  const [editingTplId, setEditingTplId] = useState<string | null>(null);
  const [tplFormOpen, setTplFormOpen] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplConns, setTplConns] = useState(8);
  const [tplSpeed, setTplSpeed] = useState(0);
  const [tplSchedule, setTplSchedule] = useState("");
  const [tplCollision, setTplCollision] = useState<CollisionPolicy>("rename");
  const [tplDirUri, setTplDirUri] = useState("");
  const [tplDirLabel, setTplDirLabel] = useState("");
  const [tplHeaders, setTplHeaders] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [rList, tList] = await Promise.all([
        call<MobileCategoryRule[]>("category_rules_list"),
        call<MobileTaskTemplate[]>("task_templates_list"),
      ]);
      if (Array.isArray(rList)) setRules(rList);
      if (Array.isArray(tList)) setTemplates(tList);
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  function openNewRule() {
    setEditingRuleId(null);
    setRuleName(""); setRuleType("ext"); setRulePattern(""); setRuleTargetDir("");
    setRulePriority(Math.min(9999, rules.reduce((max, rule) => Math.max(max, rule.priority), 0) + 10));
    setRuleFormOpen(true); setError("");
  }

  function openEditRule(rule: MobileCategoryRule) {
    setEditingRuleId(rule.id);
    setRuleName(rule.name);
    setRuleType(rule.rule_type || "ext");
    setRulePattern(rule.pattern);
    setRuleTargetDir(rule.target_directory);
    setRulePriority(rule.priority);
    setRuleFormOpen(true); setError("");
  }

  async function saveRule() {
    const err = validateCategoryRule({
      name: ruleName, rule_type: ruleType, pattern: rulePattern, target_directory: ruleTargetDir,
    });
    if (err) { setError(err); return; }
    setBusy(true); setError("");
    try {
      const existing = editingRuleId ? rules.find(r => r.id === editingRuleId) : null;
      await call("category_rule_save", {
        id: editingRuleId || undefined,
        name: ruleName.trim(),
        rule_type: ruleType,
        pattern: rulePattern.trim(),
        target_directory: ruleTargetDir.trim(),
        enabled: existing ? existing.enabled : true,
        priority: rulePriority,
      });
      setRuleFormOpen(false);
      await reload();
      onNotify(editingRuleId ? text("archiveUpdated") : text("archiveAdded"));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function toggleRule(rule: MobileCategoryRule, enabled: boolean) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await call("category_rule_save", { ...rule, enabled });
      setRules(prev => prev.map(r => (r.id === rule.id ? { ...r, enabled } : r)));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function deleteRule(rule: MobileCategoryRule) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await call("category_rule_delete", { id: rule.id });
      setRules(prev => prev.filter(r => r.id !== rule.id));
      onNotify(text("ruleDeleted", { name: rule.name }));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  function openNewTemplate() {
    setEditingTplId(null);
    setTplName(""); setTplConns(8); setTplSpeed(0); setTplCollision("rename");
    setTplDirUri(""); setTplDirLabel(""); setTplHeaders(""); setTplSchedule("");
    setTplFormOpen(true); setError("");
  }

  function openEditTemplate(tpl: MobileTaskTemplate) {
    setEditingTplId(tpl.id);
    setTplName(tpl.name);
    setTplConns(tpl.connections || 8);
    setTplSpeed(tpl.speed_limit_kbps || 0);
    setTplSchedule(tpl.scheduled_at || "");
    setTplCollision(tpl.collision_policy || "rename");
    setTplDirUri(tpl.save_dir_uri || "");
    setTplDirLabel(tpl.save_dir_label || "");
    setTplHeaders(formatHeadersText(tpl.headers));
    setTplFormOpen(true); setError("");
  }

  async function pickTemplateDir() {
    try {
      const picked = await call<{ treeUri: string; label: string } | null>("dir_pick_for_task");
      if (picked && picked.treeUri) {
        setTplDirUri(picked.treeUri);
        setTplDirLabel(picked.label || text("chosenCustomDir"));
      }
    } catch (e) { setError(message(e)); }
  }

  async function saveTemplate() {
    const res = validateTaskTemplate({
      name: tplName, connections: tplConns, speed_limit_kbps: tplSpeed, scheduled_at: tplSchedule, headersText: tplHeaders,
    });
    if (res.error) { setError(res.error); return; }
    setBusy(true); setError("");
    try {
      await call("task_template_save", {
        id: editingTplId || undefined,
        name: tplName.trim(),
        connections: tplConns,
        speed_limit_kbps: Math.round(tplSpeed),
        scheduled_at: tplSchedule,
        collision_policy: tplCollision,
        save_dir_uri: tplDirUri || undefined,
        save_dir_label: tplDirLabel || undefined,
        headers: res.headers,
      });
      setTplFormOpen(false);
      await reload();
      onNotify(editingTplId ? text("taskTemplateUpdated") : text("taskTemplateAdded"));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function deleteTemplate(tpl: MobileTaskTemplate) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await call("task_template_delete", { id: tpl.id });
      setTemplates(prev => prev.filter(t => t.id !== tpl.id));
      onNotify(text("templateDeleted", { name: tpl.name }));
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const activeFormOpen = tab === "categories" ? ruleFormOpen : tplFormOpen;
  const toggleActiveForm = () => {
    if (tab === "categories") {
      if (ruleFormOpen) setRuleFormOpen(false);
      else openNewRule();
    } else if (tplFormOpen) {
      setTplFormOpen(false);
    } else {
      openNewTemplate();
    }
  };

  const content = <>
    <div className="catSegBar">
      <SegmentedSlider
        options={[
          { value: "categories" as const, label: text("archiveRules"), badge: rules.length },
          { value: "templates" as const, label: text("taskTemplates"), badge: templates.length },
        ]}
        value={tab}
        onChange={setTab}
        variant="pill"
        size="sm"
        ariaLabel={text("archiveTabs")}
      />
    </div>
    <div className={embedded ? "toolsPanelBody" : "subScroll"}>
      {error && <p className="error" role="alert">{error}</p>}

      {tab === "categories" ? (
        <div className="subSectionCard catSection">
          <div className="catSecHead">
            <div>
              <h3><Layers /> {text("extensionRules")}</h3>
              <small className="subHint">{text("archiveHint")}</small>
            </div>
            <button type="button" className="miniBtn catInlineAddBtn" onClick={toggleActiveForm}>
              {activeFormOpen ? text("collapse") : <><Plus size={13} />{text("add")}</>}
            </button>
          </div>

          {ruleFormOpen && <div className="ruleForm catFormCard">
            <label className="field">{text("ruleName")}
              <input value={ruleName} onChange={e => setRuleName(e.target.value)} placeholder={text("ruleNameExample")} />
            </label>
            <div className="pair">
              <label className="field">{text("matchBy")}
                <CustomSelect
                  value={ruleType}
                  onChange={next => setRuleType(String(next))}
                  options={[
                    { value: "ext", label: text("extensions") },
                    { value: "domain", label: text("sourceDomain") },
                    { value: "mime", label: text("mimeType") },
                    { value: "regex", label: text("filenameRegex") },
                  ]}
                />
              </label>
              <label className="field">{text("archiveFolder")}
                <input value={ruleTargetDir} onChange={e => setRuleTargetDir(e.target.value)} placeholder={text("videoFolderExample")} />
              </label>
            </div>
            <label className="field">{text("matchPattern")}
              <input autoCapitalize="none" value={rulePattern} onChange={e => setRulePattern(e.target.value)}
                placeholder={ruleType === "ext" ? "mp4,mkv,mov,webm" : ruleType === "mime" ? "video" : ruleType === "regex" ? "\\.mp4$" : "example.com"} />
            </label>
            <label className="field">{text("matchOrder")}<input type="number" min="0" max="9999" inputMode="numeric" value={rulePriority}
              onChange={e => setRulePriority(Number(e.target.value))} /><small>{text("matchOrderHint")}</small></label>
            <div className="pair">
              <button type="button" onClick={() => setRuleFormOpen(false)}>{text("cancel")}</button>
              <button type="button" className="primary" disabled={busy} onClick={() => void saveRule()}>{text("saveRule")}</button>
            </div>
          </div>}

          {loading ? <p className="mutedSmall">{text("archiveLoading")}</p> : rules.length === 0 ? (
            <div className="subEmptyCard">
              <span className="subEmptyIcon"><Layers /></span>
              <p className="mutedSmall">{text("archiveEmpty")}</p>
            </div>
          ) : (
            <div className="ruleList catCardList">
              {rules.map(rule => {
                const visual = ruleVisual(rule.rule_type);
                return (
                  <div className={`ruleRow catRuleCard catRuleCardV2${rule.enabled ? "" : " isDisabled"}`} key={rule.id}>
                    <div className="catRuleTopRow">
                      <span className={`catRuleIcon ${visual.tone}`}>{visual.icon}</span>
                      <div className="catRuleHeading">
                        <strong>{rule.name}</strong>
                        <span className="ruleBuiltin catDirPill">→ {rule.target_directory}</span>
                      </div>
                      <ToggleSwitch
                        checked={rule.enabled}
                        disabled={busy}
                        ariaLabel={text("enableRule", { name: rule.name })}
                        onChange={next => void toggleRule(rule, next)}
                      />
                    </div>
                    <div className="catRuleBottomRow">
                      <span className="rulePattern" title={rule.pattern}>{text("ruleWithOrder", { pattern: rule.pattern, order: rule.priority })}</span>
                      <div className="ruleControls">
                        <button type="button" className="icon catActBtn" aria-label={text("editRule", { name: rule.name })} onClick={() => openEditRule(rule)}>
                          <Pencil />
                        </button>
                        <button type="button" className="icon catActBtn catDelBtn" aria-label={text("deleteRule", { name: rule.name })} disabled={busy} onClick={() => void deleteRule(rule)}>
                          <Trash2 />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="subSectionCard catSection">
          <div className="catSecHead">
            <div>
              <h3><Zap /> {text("taskTemplatePresets")}</h3>
              <small className="subHint">{text("taskTemplateHint")}</small>
            </div>
            <button type="button" className="miniBtn catInlineAddBtn" onClick={toggleActiveForm}>
              {activeFormOpen ? text("collapse") : <><Plus size={13} />{text("add")}</>}
            </button>
          </div>

          {tplFormOpen && <div className="ruleForm catFormCard">
            <label className="field">{text("templateName")}
              <input value={tplName} onChange={e => setTplName(e.target.value)} placeholder={text("templateNameExample")} />
            </label>
            <div className="pair">
              <label className="field">{text("defaultConnections")}
                <CustomSelect
                  value={tplConns}
                  onChange={next => setTplConns(Number(next))}
                  options={ALLOWED_CONNECTIONS.map(c => ({ value: c, label: text("connections", { count: c }) }))}
                />
              </label>
              <label className="field">{text("taskSpeedLimit")}
                <input type="number" min="0" value={tplSpeed} onChange={e => setTplSpeed(Math.max(0, Number(e.target.value)))} />
              </label>
            </div>
            <label className="field">{text("scheduledStart")}
              <input type="time" value={tplSchedule} onChange={e => setTplSchedule(e.target.value)} />
              <small>{text("scheduledStartHint")}</small>
            </label>
            {tplSchedule && <button type="button" className="miniBtn" onClick={() => setTplSchedule("")}>{text("clearScheduledStart")}</button>}
            <label className="field">{text("collisionPolicy")}
              <CustomSelect
                value={tplCollision}
                onChange={next => setTplCollision(next as CollisionPolicy)}
                options={[
                  { value: "rename", label: text("rename") },
                  { value: "skip", label: text("skip") },
                  { value: "overwrite", label: text("overwrite") },
                ]}
              />
            </label>
            <div className="between">
              <span className="mutedSmall">{text("destination", { folder: tplDirLabel || text("globalFolder") })}</span>
              <div className="tools">
                {tplDirUri && <button type="button" className="miniBtn" onClick={() => { setTplDirUri(""); setTplDirLabel(""); }}>{text("restoreDefaults")}</button>}
                <button type="button" className="miniBtn" onClick={() => void pickTemplateDir()}><FolderOpen />{text("chooseFolder")}</button>
              </div>
            </div>
            <label className="field">{text("defaultHeaders")}
              <textarea rows={2} value={tplHeaders} onChange={e => setTplHeaders(e.target.value)} placeholder={"Referer: https://example.com/"} />
            </label>
            <div className="pair">
              <button type="button" onClick={() => setTplFormOpen(false)}>{text("cancel")}</button>
              <button type="button" className="primary" disabled={busy} onClick={() => void saveTemplate()}>{text("saveTemplate")}</button>
            </div>
          </div>}

          {loading ? <p className="mutedSmall">{text("taskTemplatesLoading")}</p> : templates.length === 0 ? (
            <div className="subEmptyCard">
              <span className="subEmptyIcon"><Zap /></span>
              <p className="mutedSmall">{text("taskTemplatesEmpty")}</p>
            </div>
          ) : (
            <div className="ruleList catCardList">
              {templates.map(tpl => (
                <div className="ruleRow catRuleCard" key={tpl.id}>
                  <span className="catRuleIcon tileTone-blue"><Zap /></span>
                  <div className="ruleMeta">
                    <div className="ruleTitle">
                      <strong>{tpl.name}</strong>
                      <span className="ruleBuiltin catDirPill">{text("connectionCount", { count: tpl.connections })}</span>
                      <span className="ruleBuiltin">{formatSpeedPresetLabel(tpl.speed_limit_kbps || 0)}</span>
                    </div>
                    <span className="rulePattern">
                      {text(COLLISION_LABELS[tpl.collision_policy || "rename"])}
                      {tpl.scheduled_at ? text("templateScheduled", { time: tpl.scheduled_at }) : ""}
                      {tpl.save_dir_label ? ` · ${tpl.save_dir_label}` : ""}
                      {tpl.headers && Object.keys(tpl.headers).length > 0 ? text("templateHeaders", { count: Object.keys(tpl.headers).length }) : ""}
                    </span>
                  </div>
                  <div className="ruleControls">
                    <button type="button" className="icon catActBtn" aria-label={text("editTemplate", { name: tpl.name })} onClick={() => openEditTemplate(tpl)}>
                      <Pencil />
                    </button>
                    <button type="button" className="icon catActBtn catDelBtn" aria-label={text("deleteTemplate", { name: tpl.name })} disabled={busy} onClick={() => void deleteTemplate(tpl)}>
                      <Trash2 />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {tab === "templates" && <DomainTemplates onNotify={onNotify} />}
    </div>
  </>;

  if (embedded) return <div className="catPage catEmbedded">{content}</div>;

  return <section className="subPage catPage" aria-label={text("archiveTitle")}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
      <h2>{text("archiveTitle")}</h2>
      <button type="button" className="icon" aria-label={text("refresh")} disabled={loading || busy} onClick={() => void reload()}>
        <RefreshCw className={loading ? "spin" : ""} />
      </button>
    </header>
    {content}
  </section>;
}
