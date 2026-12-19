/**
 * Catalogue of 23 additional telemetry & industry-specific widgets placed into
 * their matching categories inside PRO_CATEGORIES (plus 3 new industry groups).
 *
 * Kept free of React components (only Lucide icons & types) so defs.ts,
 * registry.tsx, and WidgetConfigPanel.tsx share it without circular imports.
 */
import {
  Activity, AudioWaveform, BarChart3, BatteryCharging, Compass, Cpu,
  Droplets, Gauge, GitBranch, Grid3x3, HeartPulse, LayoutDashboard, Layers,
  Radio, Route, ShieldAlert, TrendingUp, Truck, Trophy, Waves, Wind, Zap,
} from "lucide-react";
import type { ProDef, ProField } from "../defs";

const num = (key: string, label: string, placeholder?: string, help?: string): ProField => ({
  key, label, kind: "number", placeholder, help,
});
const text = (key: string, label: string, placeholder?: string, help?: string): ProField => ({
  key, label, kind: "text", placeholder, help,
});

export const TELEMETRY_WIDGETS: ProDef[] = [
  // ── Charts Pro ─────────────────────────────────────────────────────────────
  {
    type: "dualaxis", label: "Dual-Axis Chart", icon: Layers, category: "Charts Pro", w: 6, h: 5, bind: "multi",
    roles: ["Left axis metric (e.g. Pressure bar)", "Right axis metric (e.g. Current A)"],
    bindHelp: "Primary metric plots on the left Y-axis; Series 1+ plot on the right Y-axis with independent scales.",
  },
  {
    type: "histogram", label: "Distribution Histogram", icon: BarChart3, category: "Charts Pro", w: 6, h: 5, bind: "single",
    fields: [
      num("bins", "Number of bins", "12"),
      num("limit", "Spec limit line", undefined, "Optional upper limit highlighted in red."),
    ],
  },
  {
    type: "corrmatrix", label: "Correlation Matrix", icon: Grid3x3, category: "Charts Pro", w: 6, h: 5, bind: "multi",
    bindHelp: "Add 2 to 6 metrics to compute pairwise Pearson correlation (−1 to +1) over the loaded range.",
  },

  // ── Equipment ──────────────────────────────────────────────────────────────
  {
    type: "vibcompass", label: "3-Axis Vibration Compass", icon: Compass, category: "Equipment", w: 5, h: 5, bind: "multi",
    roles: ["Axial velocity (mm/s)", "Horizontal velocity (mm/s)", "Vertical velocity (mm/s)"],
    fields: [
      num("good", "Zone A/B limit (mm/s)", "2.8"),
      num("warn", "Zone B/C limit (mm/s)", "4.5"),
      num("crit", "Zone C/D limit (mm/s)", "7.1"),
    ],
    need: "Bind vibration.axial, vibration.horizontal, and vibration.vertical in mm/s RMS.",
  },
  {
    type: "bearinghealth", label: "Bearing Health (DE/NDE)", icon: Activity, category: "Equipment", w: 6, h: 4, bind: "multi",
    roles: ["DE temperature (°C)", "DE crest factor", "DE kurtosis", "NDE temperature (°C)", "NDE crest factor", "NDE kurtosis"],
    fields: [
      num("tempWarn", "Temp warn ≥ (°C)", "70"),
      num("tempCrit", "Temp alarm ≥ (°C)", "80"),
      num("kurtWarn", "Kurtosis warn ≥", "5"),
    ],
  },
  {
    type: "phasebalance", label: "3-Phase Balance & PF", icon: Zap, category: "Equipment", w: 5, h: 4, bind: "multi",
    roles: ["Phase R (A or V)", "Phase Y (A or V)", "Phase B (A or V)", "Power Factor (0–1, optional)"],
    fields: [
      num("imbWarn", "Imbalance warn ≥ (%)", "5"),
      num("pfTarget", "PF target", "0.95"),
    ],
  },

  // ── Plant Status ───────────────────────────────────────────────────────────
  {
    type: "assethero", label: "Asset Summary Banner", icon: LayoutDashboard, category: "Plant Status", w: 12, h: 3, bind: "multi",
    bindHelp: "Series 0..3 appear as headline KPIs on the right side of the banner.",
    fields: [
      text("assetLabel", "Display name", "Cooling Pump #1"),
      num("staleSec", "Stale after (seconds)", "120"),
    ],
  },
  {
    type: "uptimeribbon", label: "Uptime / SLA Ribbon", icon: HeartPulse, category: "Plant Status", w: 8, h: 3, bind: "single",
    fields: [
      num("segments", "Timeline segments", "30"),
      num("runAbove", "Running above", "0"),
      num("warn", "Warn ≥"),
      num("crit", "Alarm ≥"),
    ],
  },
  {
    type: "leaderboard", label: "Top-N Leaderboard", icon: Trophy, category: "Plant Status", w: 5, h: 5, bind: "multi",
    bindHelp: "One series per asset. Ranks latest values from highest to lowest (or lowest first).",
    fields: [
      { key: "order", label: "Sort order", kind: "select", options: [{ value: "desc", label: "Highest first" }, { value: "asc", label: "Lowest first" }] },
      num("warn", "Warn ≥"),
      num("crit", "Critical ≥"),
    ],
  },

  // ── Alarms & Operations ────────────────────────────────────────────────────
  {
    type: "exceedance", label: "Threshold Exceedance", icon: ShieldAlert, category: "Alarms & Operations", w: 6, h: 5, bind: "single",
    fields: [
      num("warn", "Warn threshold", "70"),
      num("crit", "Critical threshold", "85"),
    ],
  },

  // ── Energy ─────────────────────────────────────────────────────────────────
  {
    type: "sankeyflow", label: "Energy / Flow Split", icon: GitBranch, category: "Energy", w: 6, h: 5, bind: "multi",
    roles: ["Main incomer total", "Branch 1", "Branch 2", "Branch 3", "Branch 4"],
    bindHelp: "Primary series is the source total; added series become proportional downstream branches.",
  },
  {
    type: "evcharger", label: "EV Charger Bay Status", icon: BatteryCharging, category: "Energy", w: 6, h: 4, bind: "multi",
    bindHelp: "One series per charger bay (power in kW; 0 = available, negative = fault).",
    fields: [num("maxKw", "Max bay power (kW)", "150")],
  },
  {
    type: "touload", label: "ToU Demand & Tariff", icon: TrendingUp, category: "Energy", w: 6, h: 5, bind: "single",
    fields: [
      num("contractMax", "Contracted demand (kW)", "450"),
      text("peakHours", "Peak hours (HH-HH)", "17-22"),
    ],
  },
  {
    type: "microgrid", label: "Microgrid Power Balance", icon: Zap, category: "Energy", w: 6, h: 4, bind: "multi",
    roles: ["Solar PV (kW)", "Grid import/export (kW)", "Plant load (kW)", "Battery power (kW)", "Battery SoC (%)"],
  },

  // ── Manufacturing & Fleet (new category) ───────────────────────────────────
  {
    type: "cncspindle", label: "CNC Spindle Monitor", icon: Cpu, category: "Manufacturing & Fleet", w: 6, h: 4, bind: "multi",
    roles: ["Spindle load (%)", "Spindle speed (rpm)", "Feed rate (mm/min)", "Cycle elapsed (%)"],
    fields: [text("toolName", "Active tool label", "Tool #04")],
  },
  {
    type: "prodpacetakt", label: "Production Pace / Takt", icon: Gauge, category: "Manufacturing & Fleet", w: 6, h: 5, bind: "multi",
    roles: ["Actual count (per interval)", "Reject count (optional)"],
    fields: [num("target", "Target per interval", "50")],
  },
  {
    type: "conveyorjam", label: "Conveyor & Jam Tracker", icon: AudioWaveform, category: "Manufacturing & Fleet", w: 6, h: 4, bind: "multi",
    roles: ["Belt speed (m/s)", "Drive torque (%)", "Belt slip (%)", "Jam count"],
    fields: [num("slipWarn", "Slip warn ≥ (%)", "2")],
  },
  {
    type: "fleetreefer", label: "Fleet / Reefer Route", icon: Truck, category: "Manufacturing & Fleet", w: 6, h: 4, bind: "multi",
    roles: ["Speed (km/h)", "Cargo temperature (°C)", "Fuel / SoC (%)", "Route progress (%)", "Door open (1/0)"],
    fields: [
      text("vehicleLabel", "Vehicle label", "Reefer #14"),
      num("tempMax", "Cargo high limit (°C)", "-15"),
    ],
  },

  // ── Water, Oil & Gas (new category) ────────────────────────────────────────
  {
    type: "waterprobe", label: "Water Quality Multi-Probe", icon: Droplets, category: "Water, Oil & Gas", w: 5, h: 4, bind: "multi",
    roles: ["pH", "Turbidity (NTU)", "Dissolved Oxygen (mg/L)", "COD (mg/L)"],
    fields: [
      num("phLo", "pH low", "6.5"),
      num("phHi", "pH high", "8.5"),
      num("turbMax", "Turbidity limit (NTU)", "2"),
      num("doMin", "DO minimum (mg/L)", "4"),
      num("codMax", "COD limit (mg/L)", "250"),
    ],
  },
  {
    type: "wellhead", label: "Wellhead Pressure Tree", icon: Waves, category: "Water, Oil & Gas", w: 5, h: 5, bind: "multi",
    roles: ["Tubing pressure (psi)", "Casing pressure (psi)", "Choke opening (/64\")", "Water cut (%)"],
    fields: [num("tubingWarn", "Tubing warn ≥ (psi)", "1800")],
  },
  {
    type: "dmaleak", label: "DMA Water Leak Monitor", icon: Route, category: "Water, Oil & Gas", w: 6, h: 5, bind: "single",
    fields: [
      num("baseMnf", "Expected night flow (m³/h)", "12"),
      text("nightHours", "Night window (HH-HH)", "01-05"),
    ],
  },

  // ── Building & Telecom (new category) ──────────────────────────────────────
  {
    type: "iaqcomfort", label: "Indoor Air Quality (IAQ)", icon: Wind, category: "Building & Telecom", w: 5, h: 4, bind: "multi",
    roles: ["CO₂ (ppm)", "PM2.5 (µg/m³)", "TVOC (ppb)", "Temperature (°C, optional)"],
    fields: [num("co2Warn", "CO₂ warn ≥ (ppm)", "1000"), num("pmWarn", "PM2.5 warn ≥ (µg/m³)", "15")],
  },
  {
    type: "rfsignal", label: "Gateway / RF Signal Card", icon: Radio, category: "Building & Telecom", w: 5, h: 4, bind: "multi",
    roles: ["RSSI (dBm)", "SNR (dB)", "Packet loss (%)", "Battery (V)", "Message rate (/h)"],
  },
];

/** Recommended defaults shown in the Widget Library's "Essentials" tab. */
export const ESSENTIAL_WIDGET_TYPES = new Set<string>([
  "card", "linepro", "dualaxis", "barpro", "donutpro", "gaugepro", "liquidtank",
  "kpitrend", "gridpro", "machinegrid", "uptimeribbon", "assethero", "alarmpanel",
  "sitesmap", "livetwin", "vibcompass", "bearinghealth", "leaderboard", "exceedance",
  "sankeyflow", "histogram",
]);

/** Categories considered "Industry" in the 3-tab Widget Library sidebar. */
export const INDUSTRY_CATEGORY_NAMES = new Set<string>([
  "Equipment", "Utilities", "Process Equipment", "Pharma & Cold Chain",
  "HVAC & Water", "Power & Facility", "Energy", "Process",
  "Manufacturing & Fleet", "Water, Oil & Gas", "Building & Telecom",
]);
