import { useSettingsPageText } from "./settings-sub-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Gauge, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { call, message, type AppSettings } from "../bridge";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { CUSTOM_SPEED_LIMIT, loadCustomSpeedPresets, saveCustomSpeedPresets } from "./speed-presets-storage";
import {
  BUILTIN_CLEANUP_RULE_IDS, BUILTIN_SPEED_PRESETS, cleanupRuleLabel, formatSpeedPresetLabel,
  previewCleanupFilename, QUICK_RULE_TEMPLATES, validateCleanupRuleDraft,
  type CleanupRule, type SpeedPreset,
} from "./rules-model";
import "../about/about.css";
import "./settings-sub.css";

export interface RulesAndPresetsPageProps {
  speedLimitKbps?: number;
  onApplySpeedLimit?: (kbps: number) => Promise<void> | void;
  onBack: () => void;
  onNotify: (msg: string) => void;
  embedded?: boolean;
}

export function RulesAndPresetsPage({
  speedLimitKbps: externalSpeedLimit,
  onApplySpeedLimit,
  onBack,
  onNotify,
  embedded = false,
}: RulesAndPresetsPageProps) {
  const text = useSettingsPageText();
  const [rules, setRules] = useState<CleanupRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currentSpeed, setCurrentSpeed] = useState<number>(externalSpeedLimit ?? 0);
  const [customSpeeds, setCustomSpeeds] = useState<number[]>(() => loadCustomSpeedPresets());
  const [customSpeedOpen, setCustomSpeedOpen] = useState(false);
  const [newSpeedInput, setNewSpeedInput] = useState("");

  const [addingRule, setAddingRule] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftPattern, setDraftPattern] = useState("");
  const [draftReplacement, setDraftReplacement] = useState("");
  const [sampleName, setSampleName] = useState(() => text("cleanupSample"));

  useEffect(() => {
    if (externalSpeedLimit !== undefined) setCurrentSpeed(externalSpeedLimit);
  }, [externalSpeedLimit]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const tasks: [Promise<CleanupRule[]>, Promise<AppSettings | null>] = [
        call<CleanupRule[]>("cleanup_rules_list"),
        externalSpeedLimit === undefined
          ? call<AppSettings>("settings_get").catch(() => null)
          : Promise.resolve(null),
      ];
      const [list, settings] = await Promise.all(tasks);
      if (Array.isArray(list)) setRules(list);
      if (settings && typeof settings.speed_limit_kbps === "number") {
        setCurrentSpeed(settings.speed_limit_kbps);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, [externalSpeedLimit]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const speedPresets: SpeedPreset[] = useMemo(() => {
    const seen = new Set<number>(BUILTIN_SPEED_PRESETS);
    const extras: SpeedPreset[] = customSpeeds
      .filter(k => !seen.has(k))
      .map(kbps => ({ kbps, label: formatSpeedPresetLabel(kbps) }));
    return [...BUILTIN_SPEED_PRESETS.map(kbps => ({ kbps, label: formatSpeedPresetLabel(kbps), builtin: true })), ...extras];
  }, [customSpeeds, text]);

  async function applySpeed(kbps: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (onApplySpeedLimit) {
        await onApplySpeedLimit(kbps);
      } else {
        await call("settings_save", { speed_limit_kbps: kbps });
      }
      setCurrentSpeed(kbps);
      onNotify(text("globalSpeedSet", { limit: formatSpeedPresetLabel(kbps) }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  function addCustomSpeed() {
    const val = Math.round(Number(newSpeedInput.trim()));
    if (!Number.isFinite(val) || val <= 0 || val > 1048576) {
      setError(text("customSpeedRange"));
      return;
    }
    setError("");
    if (!speedPresets.some(p => p.kbps === val)) {
      const next = [...customSpeeds, val].slice(0, CUSTOM_SPEED_LIMIT);
      try { saveCustomSpeedPresets(next); } catch { setError(text("customSpeedSaveError")); return; }
      setCustomSpeeds(next);
    }
    setNewSpeedInput("");
    setCustomSpeedOpen(false);
    void applySpeed(val);
  }

  function removeCustomSpeed(kbps: number) {
    const next = customSpeeds.filter(v => v !== kbps);
    try { saveCustomSpeedPresets(next); } catch { setError(text("customSpeedSaveError")); return; }
    setCustomSpeeds(next);
  }

  async function toggleRule(rule: CleanupRule) {
    if (busy) return;
    setBusy(true);
    setError("");
    const updated = { ...rule, enabled: !rule.enabled };
    try {
      await call("cleanup_rule_save", updated);
      setRules(prev => prev.map(r => (r.id === rule.id ? updated : r)));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveNewRule() {
    const validation = validateCleanupRuleDraft({ name: draftName, pattern: draftPattern });
    if (validation) {
      setError(validation);
      return;
    }
    setBusy(true);
    setError("");
    const maxPriority = rules.reduce((m, r) => Math.max(m, r.priority), 40);
    const rule: CleanupRule = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: draftName.trim(),
      pattern: draftPattern.trim(),
      replacement: draftReplacement,
      enabled: true,
      priority: maxPriority + 10,
    };
    try {
      await call("cleanup_rule_save", rule);
      setDraftName("");
      setDraftPattern("");
      setDraftReplacement("");
      setAddingRule(false);
      await reload();
      onNotify(text("cleanupRuleAdded", { name: rule.name }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRule(rule: CleanupRule) {
    if (busy || BUILTIN_CLEANUP_RULE_IDS.has(rule.id)) return;
    setBusy(true);
    setError("");
    try {
      await call("cleanup_rule_delete", { id: rule.id });
      setRules(prev => prev.filter(r => r.id !== rule.id));
      onNotify(text("ruleDeleted", { name: cleanupRuleLabel(rule) }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const previewOutput = useMemo(() => {
    const previewList = addingRule && draftPattern.trim()
      ? [...rules, { id: "__draft__", name: draftName, pattern: draftPattern.trim(), replacement: draftReplacement, enabled: true, priority: 999 }]
      : rules;
    return previewCleanupFilename(sampleName, previewList);
  }, [sampleName, rules, addingRule, draftName, draftPattern, draftReplacement]);

  const savedChars = Math.max(0, sampleName.length - (previewOutput || "").length);

  const content = <div className={embedded ? "toolsPanelBody" : "subScroll"}>
      {error && <p className="error" role="alert">{error}</p>}

      <div className="subSectionCard rulesSpeedCard">
        <div className="between">
          <h3><Gauge /> {text("speedPresets")}</h3>
          <div className="rulesSpeedHeadRight">
            <span className="rulesCurrentPill">{text("currentSpeed", { limit: formatSpeedPresetLabel(currentSpeed) })}</span>
            <button type="button" className="miniBtn rulesCustomBtn" onClick={() => setCustomSpeedOpen(v => !v)}>
              {customSpeedOpen ? text("collapse") : <><Plus />{text("customSpeedToggle")}</>}
            </button>
          </div>
        </div>
        <div className="rulesSpeedGrid" role="group" aria-label={text("speedPresetsGroup")}>
          {speedPresets.map(preset => (
            <span className={`rulesPresetPill${currentSpeed === preset.kbps ? " active" : ""}`} key={preset.kbps}>
              <button
                type="button"
                className="rulesPresetBtn"
                aria-pressed={currentSpeed === preset.kbps}
                disabled={busy}
                onClick={() => void applySpeed(preset.kbps)}
              >
                {preset.label}
              </button>
              {!preset.builtin && <button
                type="button"
                className="rulesPresetDel"
                aria-label={text("removeCustomSpeed", { limit: preset.label })}
                onClick={() => removeCustomSpeed(preset.kbps)}
              ><X /></button>}
            </span>
          ))}
        </div>
        {customSpeedOpen && <div className="presetAddRow rulesSpeedAddRow">
          <input
            type="number"
            min="1"
            max="1048576"
            placeholder={text("customSpeedPlaceholder")}
            aria-label={text("customSpeed")}
            value={newSpeedInput}
            onChange={e => setNewSpeedInput(e.target.value)}
          />
          <button type="button" className="primary rulesSpeedAddBtn" disabled={busy || !newSpeedInput.trim()} onClick={addCustomSpeed}>
            <Plus />{text("addApply")}
          </button>
        </div>}
      </div>

      <div className="subSectionCard rulesCleanCard">
        <div className="between">
          <div>
            <h3><Sparkles /> {text("cleanupRules")}</h3>
            <small className="subHint">{text("cleanupRulesHint")}</small>
          </div>
          <button type="button" className="primary rulesAddBtn" onClick={() => setAddingRule(v => !v)}>
            {addingRule ? text("collapse") : <><Plus />{text("add")}</>}
          </button>
        </div>

        {addingRule && <div className="ruleForm rulesFormCard">
          <div className="chipWrap">
            {QUICK_RULE_TEMPLATES.map(tpl => (
              <button key={tpl.label} type="button" className="chipBtn" onClick={() => {
                setDraftName(text(tpl.label)); setDraftPattern(tpl.pattern); setDraftReplacement(tpl.replacement);
              }}>{text(tpl.label)}</button>
            ))}
          </div>
          <label className="field">{text("ruleName")}
            <input value={draftName} onChange={e => setDraftName(e.target.value)} placeholder={text("cleanupRuleNameExample")} />
          </label>
          <label className="field">{text("regexPattern")}
            <input autoCapitalize="none" value={draftPattern} onChange={e => setDraftPattern(e.target.value)} placeholder={text("regexExample")} />
          </label>
          <label className="field">{text("replaceWith")}
            <input value={draftReplacement} onChange={e => setDraftReplacement(e.target.value)} placeholder={text("emptyReplacement")} />
          </label>
          <div className="pair">
            <button type="button" onClick={() => setAddingRule(false)}>{text("cancel")}</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void saveNewRule()}>{text("saveRule")}</button>
          </div>
        </div>}

        <div className="rulesPreviewCard">
          <label className="field rulesPreviewLabel">
            <span className="between">
              <span>{text("cleanupPreview")}</span>
              {savedChars > 0
                ? <span className="rulesSavedPill">{text("cleanupSavedChars", { count: savedChars })}</span>
                : <span className="rulesUnmatchedHint">未命中当前规则</span>}
            </span>
            <input value={sampleName} onChange={e => setSampleName(e.target.value)} aria-label={text("testFilename")} />
          </label>
          <div className={"rulesPreviewOutLine" + (savedChars > 0 ? " isChanged" : "")}>
            <small className="mutedSmall">{text("cleanupResult")}</small>
            <strong>{previewOutput || "—"}</strong>
          </div>
        </div>

        {loading ? <p className="mutedSmall">{text("cleanupLoading")}</p> : rules.length === 0 ? (
          <div className="subEmptyCard">
            <span className="subEmptyIcon"><Sparkles /></span>
            <p className="mutedSmall">{text("cleanupEmpty")}</p>
          </div>
        ) : (
          <div className="ruleList rulesCardList">
            {rules.map(rule => {
              const isBuiltin = BUILTIN_CLEANUP_RULE_IDS.has(rule.id);
              const name = cleanupRuleLabel(rule);
              return <div className={`ruleRow rulesItemCard${rule.enabled ? "" : " isDisabled"}`} key={rule.id}>
                <div className="ruleMeta">
                  <div className="ruleTitle">
                    <strong>{name}</strong>
                    <span className={"ruleBuiltin" + (isBuiltin ? "" : " rulesCustomBadge")}>
                      {text(isBuiltin ? "builtin" : "customTag")}
                    </span>
                  </div>
                  <span className="rulePattern" title={rule.pattern}>
                    /{rule.pattern}/ → {rule.replacement || text("removeMatch")}
                  </span>
                </div>
                <div className="ruleControls">
                  <ToggleSwitch
                    checked={rule.enabled}
                    ariaLabel={text("enableRule", { name })}
                    disabled={busy}
                    onChange={() => void toggleRule(rule)}
                  />
                  {!isBuiltin && <button
                    type="button"
                    className="icon rulesDelBtn"
                    aria-label={text("deleteRule", { name })}
                    disabled={busy}
                    onClick={() => void deleteRule(rule)}
                  ><Trash2 /></button>}
                </div>
              </div>;
            })}
          </div>
        )}
      </div>
    </div>;

  if (embedded) return <div className="rulesPage rulesEmbedded">{content}</div>;

  return <section className="subPage rulesPage" aria-label={text("rulesAndShortcuts")}>
    <header className="subBar">
      <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
      <h2>{text("rulesTitle")}</h2>
      <button type="button" className="icon" aria-label={text("refreshRules")} disabled={loading || busy} onClick={() => void reload()}>
        <RefreshCw className={loading ? "spin" : ""} />
      </button>
    </header>
    {content}
  </section>;
}
