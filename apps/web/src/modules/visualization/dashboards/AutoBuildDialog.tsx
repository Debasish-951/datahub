/**
 * 1-Click "Auto-Build Dashboard & Alarms" wizard.
 *
 * Profiles an asset's LIVE numeric telemetry tags (and optional pasted sample JSON) to:
 *  - exclude empty container attributes (e.g. `bearings`) and non-numeric metadata
 *    keys (e.g. `*.unit`, `*.fault_indicator_unit`, `*.label`),
 *  - bind domain-specific industry widgets with accurate DE/NDE and axis slots,
 *  - pack widgets cleanly on the 12-column grid with zero overlap,
 *  - group all remaining live numeric metrics by dotted prefix into multi-series
 *    charts so no live tag is dropped,
 *  - build either a single focused dashboard or a full 3-dashboard suite (Overview,
 *    Diagnostics, Full Telemetry) plus optional draft alarm rules.
 */
import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListAssets } from "@workspace/api-client-react";
import { Sparkles, Check, AlertTriangle, LayoutGrid } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiFetch } from "@/lib/auth-api";
import { useProject } from "@/contexts/ProjectContext";
import { useCurrentUser } from "@/contexts/UserContext";
import { useProjectScope } from "@/hooks/useProjectScope";
import { useMetricChoices, type MetricChoice } from "./useWidgetData";
import { newNodeId } from "./vizStore";
import type { Widget } from "./types";

type BuildMode = "suite" | "complete" | "overview" | "diagnostics";

interface DraftAlarm {
  key: string;
  name: string;
  metric: string;
  operator: ">" | "<";
  threshold: number;
  severity: "warning" | "critical";
  enabled: boolean;
}

interface DashboardPlan {
  name: string;
  widgets: Widget[];
}

const META_SUFFIX_RE = /(?:^|[._-])(unit|units|uom|label|name|desc|description|type|id|deviceid|device_id|timestamp|timestampunix|capturedat|receivedat|fault_indicator_unit|status_text|message|note|notes|comment|firmware|version|serial|model)$/i;
const META_EXACT = new Set(["deviceId", "assetId", "timestamp", "timestampUnix", "capturedAt", "receivedAt", "units", "unit", "uom"]);

function isMetadataKey(tag: string): boolean {
  if (!tag) return true;
  if (META_EXACT.has(tag)) return true;
  return META_SUFFIX_RE.test(tag);
}

function prettyLabel(tag: string): string {
  const cleaned = tag.replace(/[._-]+/g, " ").trim();
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

function prefixOf(tag: string): string {
  const parts = tag.split(".");
  if (parts.length <= 1) return "Core Metrics";
  return parts.slice(0, -1).join(".");
}

function headlineScore(tag: string): number {
  const l = tag.toLowerCase();
  if (/(^|[._])(flow|discharge_pressure|pressure|speed|rpm)($|[._])/.test(l)) return 100;
  if (/(^|[._])(motor_power|active_power|power|kw|mw)($|[._])/.test(l)) return 95;
  if (/(^|[._])(motor_current|current|amps)($|[._])/.test(l)) return 90;
  if (/(^|[._])(motor_voltage|voltage|volts)($|[._])/.test(l)) return 85;
  if (/overall_velocity|health_score|efficiency|soc/.test(l)) return 80;
  if (/temp|temperature/.test(l) && !/bearing/.test(l)) return 72;
  if (/humidity|co2|ph|turbidity|irradiance/.test(l)) return 68;
  if (l.includes(".")) return 30;
  return 55;
}

function sortByPriority(tags: string[]): string[] {
  return [...tags].sort((a, b) => headlineScore(b) - headlineScore(a) || a.localeCompare(b));
}

function filterDataTags(choices: MetricChoice[], pastedKeys: string[]): { usableTags: string[]; skippedCount: number; liveCount: number } {
  const liveKeys = choices.filter((c) => c.isLive).map((c) => c.key);
  const allCandidateKeys = [...new Set([...choices.map((c) => c.key), ...pastedKeys])];
  const baseKeys = liveKeys.length > 0
    ? [...new Set([...liveKeys, ...pastedKeys])]
    : allCandidateKeys;

  const isParentContainer = (k: string) => baseKeys.some((other) => other !== k && other.startsWith(`${k}.`));
  const usableTags = baseKeys.filter((k) => !isMetadataKey(k) && !isParentContainer(k));
  const skippedCount = allCandidateKeys.length - usableTags.length;

  return { usableTags, skippedCount, liveCount: liveKeys.length };
}

class GridPacker {
  private rowY = 0;
  private colX = 0;
  private rowH = 0;

  next(w: number, h: number): { x: number; y: number; w: number; h: number } {
    const clampedW = Math.min(12, Math.max(2, w));
    if (this.colX > 0 && this.colX + clampedW > 12) {
      this.rowY += this.rowH;
      this.colX = 0;
      this.rowH = 0;
    }
    const pos = { x: this.colX, y: this.rowY, w: clampedW, h };
    this.colX += clampedW;
    this.rowH = Math.max(this.rowH, h);
    if (this.colX >= 12) {
      this.rowY += this.rowH;
      this.colX = 0;
      this.rowH = 0;
    }
    return pos;
  }

  newRow() {
    if (this.colX > 0) {
      this.rowY += this.rowH;
      this.colX = 0;
      this.rowH = 0;
    }
  }
}

interface DetectedSignals {
  prioritized: string[];
  axial?: string;
  horiz?: string;
  vert?: string;
  ovVib?: string;
  deTemp?: string;
  deCrest?: string;
  deKurt?: string;
  ndeTemp?: string;
  ndeCrest?: string;
  ndeKurt?: string;
  pres?: string;
  flowOrAmp?: string;
  speed?: string;
  power?: string;
  voltage?: string;
  current?: string;
  temp?: string;
  rh?: string;
  door?: string;
  acPow?: string;
  irrad?: string;
  phaseR?: string;
  phaseY?: string;
  phaseB?: string;
  pf?: string;
  co2?: string;
  pm25?: string;
  tvoc?: string;
  ph?: string;
  turb?: string;
  doVal?: string;
  cod?: string;
}

function detectSignals(tags: string[]): DetectedSignals {
  const lower = (t: string) => t.toLowerCase();
  const find = (re: RegExp, exclude?: RegExp) =>
    tags.find((t) => {
      const l = lower(t);
      return re.test(l) && (!exclude || !exclude.test(l));
    });

  const isNde = /non[_-]?drive|(^|[._])nde([._]|$)/i;
  const isDe = /drive[_-]?end|(^|[._])de([._]|$)/i;

  const deTemp = find(/(drive[_-]?end|bearing.*de|(^|[._])de[._]).*temp/i, isNde);
  const ndeTemp = find(/(non[_-]?drive|bearing.*nde|(^|[._])nde[._]).*temp/i);
  const deCrest = find(/(drive[_-]?end|bearing.*de|(^|[._])de[._]).*crest/i, isNde) ?? find(/crest_factor|crest/i, isNde);
  const ndeCrest = find(/(non[_-]?drive|bearing.*nde|(^|[._])nde[._]).*crest/i);
  const deKurt = find(/(drive[_-]?end|bearing.*de|(^|[._])de[._]).*kurt/i, isNde) ?? find(/kurtosis|kurt/i, isNde);
  const ndeKurt = find(/(non[_-]?drive|bearing.*nde|(^|[._])nde[._]).*kurt/i);

  // If neither DE nor NDE matched by exact pattern, still match single bearing temp carefully
  const fallbackDeTemp = deTemp ?? tags.find((t) => isDe.test(lower(t)) && !isNde.test(lower(t)) && /temp/i.test(lower(t)));

  return {
    prioritized: sortByPriority(tags),
    axial: find(/(^|[._])axial($|[._])/),
    horiz: find(/(^|[._])(horizontal|horiz)($|[._])/),
    vert: find(/(^|[._])(vertical|vert)($|[._])/),
    ovVib: find(/overall_velocity|vibration\.overall|(^|[._])vibration$/),
    deTemp: fallbackDeTemp,
    deCrest,
    deKurt,
    ndeTemp,
    ndeCrest,
    ndeKurt,
    pres: find(/discharge_pressure|pressure|(^|[._])pres$/),
    flowOrAmp: find(/(^|[._])flow($|[._])|motor_current|current/),
    speed: find(/(^|[._])(speed|rpm)($|[._])/),
    power: find(/motor_power|active_power|(^|[._])(power|kw)($|[._])/),
    voltage: find(/motor_voltage|voltage/),
    current: find(/motor_current|current/),
    temp: find(/^temp|room.*temp|cold.*temp|ambient.*temp/, /bearing/),
    rh: find(/humidity|(^|[._])rh$/),
    door: find(/door/),
    acPow: find(/ac_power|solar.*power|pv.*kw/),
    irrad: find(/irradiance|ghi/),
    phaseR: find(/phase[_-]?r|current[_-]?r|voltage[_-]?r/),
    phaseY: find(/phase[_-]?y|current[_-]?y|voltage[_-]?y/),
    phaseB: find(/phase[_-]?b|current[_-]?b|voltage[_-]?b/),
    pf: find(/power[_-]?factor|(^|[._])pf$/),
    co2: find(/co2/),
    pm25: find(/pm25|pm2_5|pm2\.5/),
    tvoc: find(/tvoc/),
    ph: find(/(^|[._])ph($|[._])/),
    turb: find(/turbidity/),
    doVal: find(/dissolved_oxygen|(^|[._])do($|[._])/),
    cod: find(/(^|[._])cod($|[._])/),
  };
}

function buildAlarms(assetName: string, sig: DetectedSignals): DraftAlarm[] {
  const alarms: DraftAlarm[] = [];
  if (sig.ovVib) {
    alarms.push(
      { key: `${sig.ovVib}:w`, name: `${assetName} High Vibration (Warn)`, metric: sig.ovVib, operator: ">", threshold: 4.5, severity: "warning", enabled: true },
      { key: `${sig.ovVib}:c`, name: `${assetName} High Vibration (Crit)`, metric: sig.ovVib, operator: ">", threshold: 7.1, severity: "critical", enabled: true },
    );
  }
  if (sig.deTemp) alarms.push({ key: `${sig.deTemp}:w`, name: `${assetName} DE Bearing Overheat`, metric: sig.deTemp, operator: ">", threshold: 80, severity: "warning", enabled: true });
  if (sig.ndeTemp) alarms.push({ key: `${sig.ndeTemp}:w`, name: `${assetName} NDE Bearing Overheat`, metric: sig.ndeTemp, operator: ">", threshold: 80, severity: "warning", enabled: true });
  if (sig.temp && (sig.rh || sig.door)) {
    alarms.push({ key: `${sig.temp}:c`, name: `${assetName} High Temperature`, metric: sig.temp, operator: ">", threshold: -15, severity: "critical", enabled: false });
  }
  return alarms;
}

function buildGroupedTrendWidgets(
  assetId: string,
  tags: string[],
  used: Set<string>,
  pack: GridPacker,
  nextId: () => string,
  maxCharts = 8,
): Widget[] {
  const out: Widget[] = [];
  const groups = new Map<string, string[]>();
  for (const tag of tags) {
    if (used.has(tag)) continue;
    const p = prefixOf(tag);
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p)!.push(tag);
  }

  // Sort groups so core/non-nested groups appear first, then dotted sub-groups.
  const sortedGroups = [...groups.entries()].sort((a, b) => {
    if (a[0] === "Core Metrics") return -1;
    if (b[0] === "Core Metrics") return 1;
    return a[0].localeCompare(b[0]);
  });

  for (const [groupName, groupTags] of sortedGroups) {
    for (let i = 0; i < groupTags.length; i += 4) {
      if (out.length >= maxCharts) return out;
      const chunk = groupTags.slice(i, i + 4);
      const partLabel = groupTags.length > 4 ? ` (${Math.floor(i / 4) + 1})` : "";
      const pos = pack.next(6, 5);
      out.push({
        id: nextId(),
        type: "linepro",
        ...pos,
        config: {
          title: `${prettyLabel(groupName)}${partLabel}`,
          assetId,
          tag: chunk[0],
          overlays: chunk.slice(1).map((t) => ({ assetId, tag: t })),
        },
      });
    }
  }
  return out;
}

function buildSinglePlan(
  kind: "complete" | "overview" | "diagnostics",
  dashName: string,
  assetId: string,
  assetName: string,
  tags: string[],
  sig: DetectedSignals,
  seedPrefix: string,
): DashboardPlan {
  const widgets: Widget[] = [];
  const pack = new GridPacker();
  let wid = 1;
  const nextId = () => `ab-${seedPrefix}-${Date.now().toString(36)}-${wid++}`;
  const push = (type: string, w: number, h: number, config: Record<string, any>) => {
    const pos = pack.next(w, h);
    widgets.push({ id: nextId(), type, ...pos, config });
  };

  const heroTags = sig.prioritized.slice(0, 4);
  if (heroTags.length > 0 && (kind === "complete" || kind === "overview")) {
    push("assethero", 12, 3, {
      title: `${assetName} Overview`,
      assetId,
      assetLabel: assetName,
      tag: heroTags[0],
      overlays: heroTags.slice(1).map((t) => ({ assetId, tag: t })),
    });
  }

  // Executive KPI sparkline strip (Overview & Complete)
  if (kind === "overview" || kind === "complete") {
    const kpiCount = kind === "overview" ? 8 : 4;
    const kpiTags = sig.prioritized.slice(0, kpiCount);
    if (kpiTags.length > 0) {
      pack.newRow();
      const w = kpiTags.length >= 4 ? 3 : kpiTags.length === 3 ? 4 : 6;
      for (const tag of kpiTags) {
        push("kpitrend", w, 3, { title: prettyLabel(tag), assetId, tag });
      }
    }
  }

  // Radial Gauges (Overview & Complete)
  if (kind === "overview" || kind === "complete") {
    const gaugeTags = sig.prioritized.slice(0, kind === "overview" ? 4 : 3);
    if (gaugeTags.length > 0) {
      pack.newRow();
      const w = gaugeTags.length >= 4 ? 3 : 4;
      for (const tag of gaugeTags) {
        push("gaugepro", w, 4, { title: prettyLabel(tag), assetId, tag });
      }
    }
  }

  // Domain-specific industry widgets (Complete & Diagnostics)
  const used = new Set<string>();
  if (kind === "complete" || kind === "diagnostics") {
    pack.newRow();
    if (sig.axial && sig.horiz && sig.vert) {
      push("vibcompass", 6, 5, {
        title: "3-Axis Vibration Compass",
        assetId,
        tag: sig.axial,
        overlays: [{ assetId, tag: sig.horiz }, { assetId, tag: sig.vert }],
      });
      used.add(sig.axial); used.add(sig.horiz); used.add(sig.vert);
    }

    if (sig.deTemp || sig.ndeTemp) {
      const slots = [
        sig.deTemp ?? "",
        sig.deCrest ?? "",
        sig.deKurt ?? "",
        sig.ndeTemp ?? "",
        sig.ndeCrest ?? "",
        sig.ndeKurt ?? "",
      ];
      const primary = slots.find(Boolean) ?? "";
      push("bearinghealth", 6, 5, {
        title: "Bearing Health (DE / NDE)",
        assetId,
        tag: primary,
        overlays: slots.slice(1).map((t) => ({ assetId, tag: t })),
      });
      for (const s of slots) if (s) used.add(s);
    }

    if (sig.phaseR && sig.phaseY && sig.phaseB) {
      const overlays = [{ assetId, tag: sig.phaseY }, { assetId, tag: sig.phaseB }];
      if (sig.pf) overlays.push({ assetId, tag: sig.pf });
      push("phasebalance", 6, 4, { title: "3-Phase Balance & PF", assetId, tag: sig.phaseR, overlays });
      used.add(sig.phaseR); used.add(sig.phaseY); used.add(sig.phaseB);
      if (sig.pf) used.add(sig.pf);
    }

    if (sig.temp && (sig.rh || sig.door)) {
      push("coldroom", 6, 5, {
        title: "Cold Room Monitor",
        assetId,
        tag: sig.temp,
        overlays: [{ assetId, tag: sig.door ?? sig.rh ?? "" }],
      });
      used.add(sig.temp);
      if (sig.door) used.add(sig.door);
      if (sig.rh) used.add(sig.rh);
    }

    if (sig.acPow && sig.irrad) {
      push("solarpv", 6, 5, {
        title: "Solar PV Plant",
        assetId,
        tag: sig.acPow,
        overlays: [{ assetId, tag: sig.irrad }],
      });
      used.add(sig.acPow); used.add(sig.irrad);
    }

    if (sig.co2 && (sig.pm25 || sig.tvoc)) {
      const ov = [sig.pm25, sig.tvoc, sig.temp].filter((x): x is string => !!x);
      push("iaqcomfort", 6, 4, {
        title: "Indoor Air Quality (IAQ)",
        assetId,
        tag: sig.co2,
        overlays: ov.map((t) => ({ assetId, tag: t })),
      });
      used.add(sig.co2);
      ov.forEach((t) => used.add(t));
    }

    if (sig.ph && (sig.turb || sig.doVal || sig.cod)) {
      const ov = [sig.turb, sig.doVal, sig.cod].filter((x): x is string => !!x);
      push("waterprobe", 6, 4, {
        title: "Water Quality Multi-Probe",
        assetId,
        tag: sig.ph,
        overlays: ov.map((t) => ({ assetId, tag: t })),
      });
      used.add(sig.ph);
      ov.forEach((t) => used.add(t));
    }
  }

  // Dual-Axis comparison
  const dualA = sig.pres ?? sig.power ?? sig.voltage;
  const dualB = sig.flowOrAmp ?? sig.speed ?? sig.current;
  if (dualA && dualB && dualA !== dualB) {
    const labelA = sig.pres ? "Pressure" : sig.power ? "Power" : "Voltage";
    const labelB = sig.flowOrAmp?.toLowerCase().includes("flow") ? "Flow" : sig.speed ? "Speed" : "Load";
    push("dualaxis", 6, 5, {
      title: `${labelA} vs ${labelB}`,
      assetId,
      tag: dualA,
      overlays: [{ assetId, tag: dualB }],
    });
  }

  // Uptime / SLA Ribbon
  const primaryRun = sig.power ?? sig.speed ?? sig.flowOrAmp ?? sig.prioritized[0];
  if (primaryRun) {
    push("uptimeribbon", 6, 4, {
      title: "Uptime / SLA Ribbon",
      assetId,
      tag: primaryRun,
      segments: 30,
      runAbove: 0,
    });
  }

  // Analytics Row: Correlation Matrix + Histogram + Threshold Exceedance
  if (sig.prioritized.length >= 3) {
    const corrTags = sig.prioritized.slice(0, 6);
    push("corrmatrix", 6, 5, {
      title: "Signal Correlation Matrix",
      assetId,
      tag: corrTags[0],
      overlays: corrTags.slice(1).map((t) => ({ assetId, tag: t })),
    });
  }

  if (kind === "complete" || kind === "diagnostics") {
    const riskTag = sig.ovVib ?? sig.deTemp ?? sig.current ?? sig.pres ?? sig.prioritized[0];
    if (riskTag) {
      const warn = riskTag === sig.ovVib ? 4.5 : riskTag === sig.deTemp ? 70 : undefined;
      const crit = riskTag === sig.ovVib ? 7.1 : riskTag === sig.deTemp ? 80 : undefined;
      push("exceedance", 6, 5, {
        title: `Threshold Watch · ${prettyLabel(riskTag)}`,
        assetId,
        tag: riskTag,
        ...(warn != null ? { warn } : {}),
        ...(crit != null ? { crit } : {}),
      });
    }

    const histTag = sig.ovVib ?? sig.pres ?? sig.power ?? sig.prioritized[0];
    if (histTag) {
      push("histogram", 6, 5, {
        title: `Distribution · ${prettyLabel(histTag)}`,
        assetId,
        tag: histTag,
        bins: 12,
      });
    }
  }

  // Grouped multi-series trend charts covering ALL remaining live numeric metrics
  if (kind === "complete" || kind === "diagnostics") {
    pack.newRow();
    const maxCharts = kind === "complete" ? 10 : 6;
    const trendWidgets = buildGroupedTrendWidgets(assetId, tags, used, pack, nextId, maxCharts);
    widgets.push(...trendWidgets);
  }

  // If overview mode has fewer widgets, add 2 grouped core trend charts for context
  if (kind === "overview") {
    pack.newRow();
    const trendWidgets = buildGroupedTrendWidgets(assetId, sig.prioritized.slice(0, 8), new Set(), pack, nextId, 2);
    widgets.push(...trendWidgets);
  }

  return { name: dashName.slice(0, 120), widgets };
}

function buildPlans(
  mode: BuildMode,
  baseName: string,
  assetId: string,
  assetName: string,
  tags: string[],
): { plans: DashboardPlan[]; alarms: DraftAlarm[] } {
  const sig = detectSignals(tags);
  const alarms = buildAlarms(assetName, sig);

  if (mode === "suite") {
    const trimmed = baseName.slice(0, 100);
    return {
      alarms,
      plans: [
        buildSinglePlan("overview", `${trimmed} — Overview`, assetId, assetName, tags, sig, "ov"),
        buildSinglePlan("diagnostics", `${trimmed} — Diagnostics`, assetId, assetName, tags, sig, "dg"),
        buildSinglePlan("complete", `${trimmed} — Full Telemetry`, assetId, assetName, tags, sig, "ft"),
      ],
    };
  }
  return {
    alarms,
    plans: [buildSinglePlan(mode, baseName, assetId, assetName, tags, sig, mode.slice(0, 2))],
  };
}

function flattenKeys(obj: unknown, prefix = "", out: string[] = []): string[] {
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (META_EXACT.has(k)) continue;
      if ((k === "metrics" || k === "data") && prefix === "" && v && typeof v === "object") {
        flattenKeys(v, "", out);
      } else {
        flattenKeys(v, prefix ? `${prefix}.${k}` : k, out);
      }
    }
  } else if (typeof obj === "number" || typeof obj === "boolean") {
    if (prefix && !isMetadataKey(prefix)) out.push(prefix);
  }
  return out;
}

export function AutoBuildDialog({
  open, onClose, onCreated, parentId = null,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (nodeId: string) => void;
  parentId?: string | null;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { currentProjectId } = useProject();
  const { canAction } = useCurrentUser();
  const canCreateAlarms = canAction("manage_alarms", "alarms", "write");
  const { inScope } = useProjectScope();
  const { data: assetsRaw } = useListAssets();
  const assets = useMemo(
    () => ((assetsRaw as any[] | undefined) ?? []).filter((a) => inScope(a.id, { strict: true })),
    [assetsRaw, inScope],
  );

  const [assetId, setAssetId] = useState("");
  const [dashName, setDashName] = useState("");
  const [mode, setMode] = useState<BuildMode>("complete");
  const [sampleJson, setSampleJson] = useState("");
  const [alarmChoices, setAlarmChoices] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;

  const asset = assets.find((a) => a.id === assetId);
  const metricChoices = useMetricChoices(assetId || undefined);

  const tagProfile = useMemo(() => {
    let pasted: string[] = [];
    let jsonError: string | null = null;
    if (sampleJson.trim()) {
      try { pasted = flattenKeys(JSON.parse(sampleJson)); }
      catch { jsonError = "Invalid JSON — sample tags are ignored until fixed."; }
    }
    return { ...filterDataTags(metricChoices, pasted), jsonError };
  }, [metricChoices, sampleJson]);

  const effectiveBaseName = (dashName.trim() || `${asset?.name ?? "Asset"} Dashboard`).slice(0, 100);

  const blueprint = useMemo(
    () => (assetId && tagProfile.usableTags.length > 0
      ? buildPlans(mode, effectiveBaseName, assetId, asset?.name ?? "Asset", tagProfile.usableTags)
      : null),
    [assetId, asset?.name, effectiveBaseName, mode, tagProfile.usableTags],
  );

  const totalWidgets = blueprint?.plans.reduce((sum, p) => sum + p.widgets.length, 0) ?? 0;

  async function handleBuild() {
    if (busy || !assetId || !blueprint || totalWidgets === 0) return;
    setBusy(true);
    let firstNodeId = "";
    let builtCount = 0;
    let createdAlarms = 0;
    let failedAlarms = 0;
    try {
      for (const plan of blueprint.plans) {
        if (plan.widgets.length === 0) continue;
        const nodeId = newNodeId();
        const res = await apiFetch("/api/viz-nodes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: nodeId,
            name: plan.name,
            parentId,
            projectId: currentProjectId ?? null,
            widgets: plan.widgets,
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        if (!firstNodeId) firstNodeId = nodeId;
        builtCount++;
      }

      if (canCreateAlarms) {
        for (const al of blueprint.alarms) {
          const checked = alarmChoices[al.key] ?? al.enabled;
          if (!checked) continue;
          const aRes = await apiFetch("/api/alarm-rules", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: al.name,
              assetId,
              alarmType: "threshold",
              metric: al.metric,
              operator: al.operator,
              threshold: al.threshold,
              severity: al.severity,
              enabled: true,
            }),
          }).catch(() => null);
          if (aRes?.ok) createdAlarms++;
          else failedAlarms++;
        }
      }

      toast({
        title: builtCount > 1 ? `Built ${builtCount} dashboards` : "Dashboard built",
        description: `Created ${builtCount} dashboard(s) with ${totalWidgets} widget(s)${createdAlarms ? ` and ${createdAlarms} alarm rule(s)` : ""}${failedAlarms ? ` (${failedAlarms} alarm rule(s) failed)` : ""}.`,
        ...(failedAlarms ? { variant: "destructive" as const } : {}),
      });
      if (openRef.current) {
        if (firstNodeId) onCreated(firstNodeId);
        onClose();
      }
    } catch (err: any) {
      toast({
        title: builtCount > 0 ? `Partial build (${builtCount} dashboard(s) created)` : "Auto-Build failed",
        description: err?.message ?? String(err),
        variant: "destructive",
      });
    } finally {
      if (builtCount > 0) await qc.invalidateQueries({ queryKey: ["viz-nodes"] });
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="w-4 h-4 text-primary" /> Auto-Build Dashboard &amp; Alarms</DialogTitle>
          <DialogDescription>
            Automatically profiles live numeric telemetry (skipping empty container/metadata attributes) and builds rich, data-backed dashboards.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Target Asset</Label>
              <Select
                value={assetId}
                onValueChange={(id) => {
                  setAssetId(id);
                  setAlarmChoices({});
                  const a = assets.find((x) => x.id === id);
                  if (a) setDashName(`${a.name} Dashboard`.slice(0, 100));
                }}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Choose an asset…" /></SelectTrigger>
                <SelectContent>{assets.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Base Dashboard Name</Label>
              <Input className="h-8 text-xs" maxLength={100} value={dashName} onChange={(e) => setDashName(e.target.value)} placeholder="e.g. Pump Diagnostics" />
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs flex items-center gap-1.5"><LayoutGrid className="w-3.5 h-3.5 text-primary" /> Build Mode</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as BuildMode)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="complete">Complete Dashboard (Hero + KPIs + Gauges + Industry + All Live Trends)</SelectItem>
                <SelectItem value="suite">Create All 3 Dashboards (Overview + Diagnostics + Full Telemetry)</SelectItem>
                <SelectItem value="overview">Executive Overview (Hero + KPI Sparklines + Gauges + Uptime + Matrix)</SelectItem>
                <SelectItem value="diagnostics">Diagnostics &amp; Condition Monitoring (Vibration + Bearings + Exceedance + Trends)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Optional Sample JSON Payload (for tags not received yet)</Label>
            <textarea
              className="w-full h-20 rounded-md border border-border bg-background p-2 text-xs font-mono resize-y"
              placeholder='{"deviceId":"pump","metrics":{"flow":120,"vibration":{"axial":2.7,"horizontal":3.3,"vertical":2.9}}}'
              value={sampleJson}
              onChange={(e) => setSampleJson(e.target.value)}
            />
            {tagProfile.jsonError && (
              <p className="text-[11px] text-destructive">{tagProfile.jsonError}</p>
            )}
          </div>

          {blueprint && (
            <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                  Preview: {tagProfile.usableTags.length} numeric tag(s) → {blueprint.plans.length} dashboard(s), {totalWidgets} widget(s)
                </p>
                {tagProfile.skippedCount > 0 && (
                  <span className="text-[11px] text-muted-foreground">
                    Skipped {tagProfile.skippedCount} empty / metadata tag(s)
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {blueprint.plans.map((plan, idx) => (
                  <div key={`${idx}-${plan.name}`} className="space-y-1">
                    <p className="text-[11px] font-medium text-foreground">{plan.name} <span className="text-muted-foreground">({plan.widgets.length} widgets)</span></p>
                    <div className="flex flex-wrap gap-1.5">
                      {plan.widgets.map((w) => (
                        <span key={w.id} className="px-2 py-0.5 rounded-full bg-background border border-border text-[11px]">
                          {w.config.title ?? w.type} <span className="text-muted-foreground">({w.type})</span>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {blueprint.alarms.length > 0 && canCreateAlarms && (
                <div>
                  <p className="font-semibold mb-1 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> Draft Alarm Rules (optional)</p>
                  <div className="space-y-1">
                    {blueprint.alarms.map((al) => {
                      const checked = alarmChoices[al.key] ?? al.enabled;
                      return (
                        <label key={al.key} className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => setAlarmChoices((prev) => ({ ...prev, [al.key]: e.target.checked }))}
                            className="accent-primary"
                          />
                          <span className="truncate">{al.name} — <code className="font-mono text-[10px]">{al.metric} {al.operator} {al.threshold}</code></span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void handleBuild()} disabled={busy || !blueprint || totalWidgets === 0}>
            {busy ? "Building…" : mode === "suite" ? "Build 3 Dashboards & Alarms" : "Build Dashboard & Alarms"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
