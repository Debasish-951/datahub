/**
 * Industry-specific telemetry widgets (12 types) covering Manufacturing/CNC,
 * Energy/Grid/EV, Water/Oil & Gas, and Smart Building/Fleet/Telecom.
 */
import {
  ResponsiveContainer, BarChart, Bar, Cell, XAxis, YAxis, Tooltip,
  ReferenceLine, AreaChart, Area, CartesianGrid,
} from "recharts";
import { type ProProps, COL, n, clamp, lastOf, fmtNum, useData, nameOf } from "../common";

const TIP = {
  isAnimationActive: false,
  contentStyle: {
    fontSize: 11,
    background: "hsl(var(--popover))",
    color: "hsl(var(--popover-foreground))",
    border: "1px solid hsl(var(--popover-border))",
    borderRadius: 6,
    padding: "6px 10px",
  },
} as const;
const AX = { tick: { fontSize: 9 }, stroke: "hsl(var(--muted-foreground))" } as const;

function valAt(p: ProProps, idx: number, fallback: number | null): number | null {
  if (!p.bound) return fallback;
  return lastOf(p.rows, `s${idx}`);
}

// ── 1. CNC Spindle Monitor ────────────────────────────────────────────────────
export function CncSpindle(p: ProProps) {
  const load = valAt(p, 0, 76), rpm = valAt(p, 1, 8420), feed = valAt(p, 2, 1250), cycle = valAt(p, 3, 74);
  const tool = p.c.toolName || "Tool #04";
  const loadCol = load == null ? COL.neutral : load >= 90 ? COL.bad : load >= 75 ? COL.warn : COL.ok;
  const frac = clamp((load ?? 0) / 100, 0, 1);

  return (
    <div className="h-full w-full flex items-center gap-3 p-2.5">
      <svg viewBox="0 0 84 84" className="w-24 h-24 shrink-0">
        <circle cx={42} cy={42} r={34} fill="none" stroke={COL.track} strokeWidth={8} />
        <circle cx={42} cy={42} r={34} fill="none" stroke={loadCol} strokeWidth={8} strokeDasharray={`${(frac * 213.6).toFixed(1)} 214`} transform="rotate(-90 42 42)" strokeLinecap="round" />
        <text x={42} y={44} textAnchor="middle" fontSize={14} fontWeight={700} fill={COL.fg}>{fmtNum(load, 0)}%</text>
        <text x={42} y={56} textAnchor="middle" fontSize={7} fill={COL.muted}>LOAD</text>
      </svg>
      <div className="flex-1 min-w-0 grid grid-cols-2 gap-2 text-xs">
        <div><div className="text-[10px] text-muted-foreground">SPINDLE</div><div className="font-bold tabular-nums text-blue-500">{fmtNum(rpm, 0)} rpm</div></div>
        <div><div className="text-[10px] text-muted-foreground">FEED RATE</div><div className="font-bold tabular-nums text-emerald-500">{fmtNum(feed, 0)} mm/m</div></div>
        <div><div className="text-[10px] text-muted-foreground">ACTIVE TOOL</div><div className="font-semibold truncate">{tool}</div></div>
        <div>
          <div className="text-[10px] text-muted-foreground">CYCLE</div>
          <div className="h-2 rounded-full bg-muted overflow-hidden mt-1">
            <div className="h-full rounded-full bg-primary pro-ease" style={{ width: `${clamp(cycle ?? 0, 0, 100)}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ── 2. Production Pace / Takt Board ───────────────────────────────────────────
export function ProdPaceTakt(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 2, 46, 12, 10);
  const target = n(p.c.target, 50)!;
  const chartRows = isSample ? rows.slice(-8) : rows.slice(-12);
  const actualTotal = isSample ? 412 : chartRows.reduce((s, r) => s + (Number(r[keys[0]]) || 0), 0);
  const rejectTotal = isSample ? 6 : (keys[1] ? chartRows.reduce((s, r) => s + (Number(r[keys[1]]) || 0), 0) : 0);
  const rejectPct = actualTotal > 0 ? (rejectTotal / actualTotal) * 100 : 0;

  return (
    <div className="h-full w-full flex flex-col gap-1.5 p-1.5">
      <div className="grid grid-cols-2 gap-2 shrink-0">
        <div className="rounded-md border border-border bg-card px-2.5 py-1.5">
          <div className="text-[9px] text-muted-foreground uppercase">Actual / Target</div>
          <div className="text-base font-bold tabular-nums text-emerald-500">{fmtNum(actualTotal, 0)} <span className="text-[10px] text-muted-foreground font-normal">/ {fmtNum(target * chartRows.length, 0)}</span></div>
        </div>
        <div className="rounded-md border border-border bg-card px-2.5 py-1.5">
          <div className="text-[9px] text-muted-foreground uppercase">Reject Rate</div>
          <div className="text-base font-bold tabular-nums text-amber-500">{rejectPct.toFixed(1)}% <span className="text-[10px] text-muted-foreground font-normal">({fmtNum(rejectTotal, 0)})</span></div>
        </div>
      </div>
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartRows} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.4} vertical={false} />
            <XAxis dataKey="t" {...AX} minTickGap={14} />
            <YAxis {...AX} />
            <Tooltip {...TIP} />
            <ReferenceLine y={target} stroke={COL.primary} strokeDasharray="3 3" />
            <Bar dataKey={keys[0]} name="Output" radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {chartRows.map((r, i) => <Cell key={i} fill={Number(r[keys[0]]) >= target ? COL.ok : COL.warn} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ── 3. Conveyor Belt & Jam Tracker ────────────────────────────────────────────
export function ConveyorJam(p: ProProps) {
  const speed = valAt(p, 0, 1.8), torque = valAt(p, 1, 62), slip = valAt(p, 2, 1.9), jams = valAt(p, 3, 2);
  const slipWarn = n(p.c.slipWarn, 2)!;
  const running = (speed ?? 0) > 0.05;

  return (
    <div className="h-full w-full flex flex-col justify-center gap-3 p-2.5">
      <svg viewBox="0 0 280 54" className="w-full h-14">
        <rect x={16} y={20} width={248} height={24} rx={12} fill={COL.track} stroke={COL.border} strokeWidth={2} />
        <line x1={30} y1={32} x2={250} y2={32} stroke={running ? COL.primary : COL.neutral} strokeWidth={3} strokeDasharray="8 8" className={running ? "pro-dash" : undefined} />
        <circle cx={30} cy={32} r={9} fill={COL.card} stroke={running ? COL.ok : COL.neutral} strokeWidth={2} />
        <circle cx={250} cy={32} r={9} fill={COL.card} stroke={running ? COL.ok : COL.neutral} strokeWidth={2} />
        <rect x={88} y={6} width={18} height={14} rx={2} fill={COL.warn} />
        <rect x={174} y={6} width={18} height={14} rx={2} fill={COL.primary} />
      </svg>
      <div className="grid grid-cols-4 gap-2 text-center">
        <div><div className="text-[9px] text-muted-foreground">SPEED</div><div className="text-xs font-bold tabular-nums">{fmtNum(speed, 1)} m/s</div></div>
        <div><div className="text-[9px] text-muted-foreground">TORQUE</div><div className="text-xs font-bold tabular-nums text-emerald-500">{fmtNum(torque, 0)}%</div></div>
        <div><div className="text-[9px] text-muted-foreground">SLIP</div><div className="text-xs font-bold tabular-nums" style={{ color: slip != null && slip >= slipWarn ? COL.warn : COL.ok }}>{fmtNum(slip, 1)}%</div></div>
        <div><div className="text-[9px] text-muted-foreground">JAMS</div><div className="text-xs font-bold tabular-nums" style={{ color: (jams ?? 0) > 0 ? COL.bad : COL.ok }}>{fmtNum(jams, 0)}</div></div>
      </div>
    </div>
  );
}

// ── 4. EV Charger Bay Status ──────────────────────────────────────────────────
export function EvCharger(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 4, 60, 20, 4);
  const maxKw = n(p.c.maxKw, 150)!;
  const bays = isSample
    ? [
        { name: "BAY 1", kw: 82 },
        { name: "BAY 2", kw: 0 },
        { name: "BAY 3", kw: 118 },
        { name: "BAY 4", kw: -1 },
      ]
    : keys.map((k, i) => ({ name: nameOf(p, k, i), kw: lastOf(rows, k) ?? 0 }));

  return (
    <div className="h-full w-full grid grid-cols-2 gap-2 p-1.5 overflow-auto">
      {bays.map((b) => {
        const fault = b.kw < 0;
        const charging = b.kw > 0.5;
        const col = fault ? COL.bad : charging ? COL.primary : COL.ok;
        const state = fault ? "Fault" : charging ? "Charging" : "Available";
        const pct = charging ? clamp((b.kw / maxKw) * 100, 0, 100) : 0;
        return (
          <div key={b.name} className="rounded-lg border p-2.5 flex flex-col justify-between bg-card" style={{ borderColor: `${col}66` }}>
            <div className="flex items-center justify-between text-[10px] font-bold" style={{ color: col }}>
              <span className="truncate">{b.name}</span><span>{state}</span>
            </div>
            <div className="text-sm font-bold tabular-nums my-1">{fault ? "ERR" : `${fmtNum(b.kw, 0)} kW`}</div>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full" style={{ width: `${pct}%`, background: col }} /></div>
          </div>
        );
      })}
    </div>
  );
}

// ── 5. Time-of-Use Demand & Tariff ────────────────────────────────────────────
export function TouLoad(p: ProProps) {
  const { rows, keys } = useData(p, 1, 310, 110, 24);
  const contractMax = n(p.c.contractMax, 450)!;
  const peak = String(p.c.peakHours || "17-22");
  return (
    <div className="h-full w-full flex flex-col">
      <div className="flex items-center justify-between px-2 pt-1 text-[10px] text-muted-foreground shrink-0">
        <span>Peak window: <strong>{peak}:00</strong></span>
        <span>Contract: <strong className="text-red-500">{fmtNum(contractMax, 0)} kW</strong></span>
      </div>
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.4} vertical={false} />
            <XAxis dataKey="t" {...AX} minTickGap={22} />
            <YAxis {...AX} />
            <Tooltip {...TIP} />
            <ReferenceLine y={contractMax} stroke={COL.bad} strokeDasharray="4 3" label={{ value: "Max", position: "insideTopRight", fontSize: 9, fill: COL.bad }} />
            <Area type="monotone" dataKey={keys[0]} name="Demand (kW)" stroke={COL.primary} fill={COL.primary} fillOpacity={0.18} strokeWidth={2} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ── 6. Microgrid Power Balance ────────────────────────────────────────────────
export function Microgrid(p: ProProps) {
  const solar = valAt(p, 0, 145), grid = valAt(p, 1, 82), load = valAt(p, 2, 195), bess = valAt(p, 3, -32), soc = valAt(p, 4, 78);
  return (
    <div className="h-full w-full p-1">
      <svg viewBox="0 0 280 120" className="w-full h-full">
        <line x1={72} y1={36} x2={126} y2={60} stroke="#f59e0b" strokeWidth={2} strokeDasharray="5 5" className="pro-dash" />
        <line x1={72} y1={84} x2={126} y2={60} stroke={COL.primary} strokeWidth={2} strokeDasharray="5 5" className="pro-dash" />
        <line x1={154} y1={60} x2={208} y2={36} stroke={COL.ok} strokeWidth={2} strokeDasharray="5 5" className="pro-dash" />
        <line x1={154} y1={60} x2={208} y2={84} stroke="#8b5cf6" strokeWidth={2} strokeDasharray="5 5" className="pro-dash" />
        <rect x={12} y={18} width={62} height={36} rx={6} fill={COL.card} stroke="#f59e0b" />
        <text x={43} y={32} textAnchor="middle" fontSize={7} fill="#f59e0b" fontWeight={700}>SOLAR PV</text>
        <text x={43} y={46} textAnchor="middle" fontSize={9.5} fill={COL.fg} fontWeight={700}>{fmtNum(solar, 0)} kW</text>
        <rect x={12} y={66} width={62} height={36} rx={6} fill={COL.card} stroke={COL.primary} />
        <text x={43} y={80} textAnchor="middle" fontSize={7} fill={COL.primary} fontWeight={700}>GRID</text>
        <text x={43} y={94} textAnchor="middle" fontSize={9.5} fill={COL.fg} fontWeight={700}>{fmtNum(grid, 0)} kW</text>
        <circle cx={140} cy={60} r={16} fill={COL.track} stroke={COL.muted} />
        <text x={140} y={63} textAnchor="middle" fontSize={7.5} fontWeight={700} fill={COL.fg}>BUS</text>
        <rect x={206} y={18} width={62} height={36} rx={6} fill={COL.card} stroke={COL.ok} />
        <text x={237} y={32} textAnchor="middle" fontSize={7} fill={COL.ok} fontWeight={700}>PLANT LOAD</text>
        <text x={237} y={46} textAnchor="middle" fontSize={9.5} fill={COL.fg} fontWeight={700}>{fmtNum(load, 0)} kW</text>
        <rect x={206} y={66} width={62} height={36} rx={6} fill={COL.card} stroke="#8b5cf6" />
        <text x={237} y={80} textAnchor="middle" fontSize={7} fill="#8b5cf6" fontWeight={700}>BESS {fmtNum(soc, 0)}%</text>
        <text x={237} y={94} textAnchor="middle" fontSize={9.5} fill={COL.fg} fontWeight={700}>{fmtNum(bess, 0)} kW</text>
      </svg>
    </div>
  );
}

// ── 7. Water Quality Multi-Probe ──────────────────────────────────────────────
export function WaterProbe(p: ProProps) {
  const ph = valAt(p, 0, 7.2), turb = valAt(p, 1, 0.8), doVal = valAt(p, 2, 5.4), cod = valAt(p, 3, 218);
  const phLo = n(p.c.phLo, 6.5)!, phHi = n(p.c.phHi, 8.5)!, turbMax = n(p.c.turbMax, 2)!, doMin = n(p.c.doMin, 4)!, codMax = n(p.c.codMax, 250)!;
  const rows = [
    { name: "pH", v: ph, unit: "", limit: `${phLo}–${phHi}`, ok: ph == null || (ph >= phLo && ph <= phHi), pct: ph != null ? (ph / 14) * 100 : 0 },
    { name: "Turbidity", v: turb, unit: "NTU", limit: `< ${turbMax}`, ok: turb == null || turb <= turbMax, pct: turb != null ? (turb / (turbMax * 1.25)) * 100 : 0 },
    { name: "Dissolved O₂", v: doVal, unit: "mg/L", limit: `> ${doMin}`, ok: doVal == null || doVal >= doMin, pct: doVal != null ? (doVal / 10) * 100 : 0 },
    { name: "COD", v: cod, unit: "mg/L", limit: `< ${codMax}`, ok: cod == null || cod <= codMax, pct: cod != null ? (cod / codMax) * 100 : 0 },
  ];
  return (
    <div className="h-full w-full flex flex-col justify-center gap-2.5 p-2.5">
      {rows.map((r) => {
        const col = r.v == null ? COL.neutral : !r.ok ? COL.bad : r.pct > 85 ? COL.warn : COL.ok;
        return (
          <div key={r.name} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">{r.name} <span className="text-[10px] text-muted-foreground">({r.limit})</span></span>
              <strong className="tabular-nums" style={{ color: col }}>{fmtNum(r.v, 1)} {r.unit}</strong>
            </div>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full" style={{ width: `${clamp(r.pct, 0, 100)}%`, background: col }} /></div>
          </div>
        );
      })}
    </div>
  );
}

// ── 8. Oil & Gas Wellhead Pressure Tree ───────────────────────────────────────
export function Wellhead(p: ProProps) {
  const tubing = valAt(p, 0, 1240), casing = valAt(p, 1, 680), choke = valAt(p, 2, 34), wc = valAt(p, 3, 18.4);
  const tWarn = n(p.c.tubingWarn, 1800)!;
  const tCol = tubing != null && tubing >= tWarn ? COL.warn : COL.ok;
  return (
    <div className="h-full w-full p-2">
      <svg viewBox="0 0 280 120" className="w-full h-full">
        <rect x={128} y={14} width={24} height={92} rx={4} fill={COL.track} stroke={COL.muted} />
        <rect x={106} y={32} width={68} height={11} rx={3} fill={COL.card} stroke={COL.muted} />
        <rect x={106} y={58} width={68} height={11} rx={3} fill={COL.card} stroke={COL.muted} />
        <circle cx={140} cy={37.5} r={3} fill={tCol} />
        <circle cx={140} cy={63.5} r={3} fill={COL.warn} />
        <text x={98} y={37} textAnchor="end" fontSize={8} fill={COL.muted}>Tubing</text>
        <text x={98} y={49} textAnchor="end" fontSize={10} fontWeight={700} fill={tCol}>{fmtNum(tubing, 0)} psi</text>
        <text x={98} y={76} textAnchor="end" fontSize={8} fill={COL.muted}>Casing</text>
        <text x={98} y={88} textAnchor="end" fontSize={10} fontWeight={700} fill={COL.warn}>{fmtNum(casing, 0)} psi</text>
        <text x={182} y={37} fontSize={8} fill={COL.muted}>Choke</text>
        <text x={182} y={49} fontSize={10} fontWeight={700} fill={COL.fg}>{fmtNum(choke, 0)} / 64"</text>
        <text x={182} y={76} fontSize={8} fill={COL.muted}>Water Cut</text>
        <text x={182} y={88} fontSize={10} fontWeight={700} fill={COL.primary}>{fmtNum(wc, 1)}%</text>
      </svg>
    </div>
  );
}

// ── 9. DMA Water Leak Monitor ─────────────────────────────────────────────────
export function DmaLeak(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 1, 22, 11, 24);
  const baseMnf = n(p.c.baseMnf, 12)!;
  const curMnf = isSample ? 19.4 : Math.min(...rows.map((r) => Number(r[keys[0]])).filter((v) => !isNaN(v)));
  const estLoss = Number.isFinite(curMnf) ? Math.max(0, curMnf - baseMnf) : 0;

  return (
    <div className="h-full w-full flex flex-col">
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.4} vertical={false} />
            <XAxis dataKey="t" {...AX} minTickGap={22} />
            <YAxis {...AX} />
            <Tooltip {...TIP} />
            <ReferenceLine y={baseMnf} stroke={COL.ok} strokeDasharray="3 3" label={{ value: `Base ${baseMnf}`, position: "insideBottomRight", fontSize: 9, fill: COL.ok }} />
            <Area type="monotone" dataKey={keys[0]} name="Flow (m³/h)" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.16} strokeWidth={2} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="flex items-center justify-between px-2 pb-1 text-[11px] shrink-0">
        <span>MNF: <strong className="tabular-nums text-red-500">{Number.isFinite(curMnf) ? fmtNum(curMnf, 1) : "—"} m³/h</strong></span>
        <span>Est. Loss: <strong className="tabular-nums text-amber-500">{fmtNum(estLoss, 1)} m³/h</strong></span>
      </div>
    </div>
  );
}

// ── 10. Indoor Air Quality (IAQ) ──────────────────────────────────────────────
export function IaqComfort(p: ProProps) {
  const co2 = valAt(p, 0, 642), pm = valAt(p, 1, 8.1), tvoc = valAt(p, 2, 112), temp = valAt(p, 3, 22.4);
  const co2Warn = n(p.c.co2Warn, 1000)!, pmWarn = n(p.c.pmWarn, 15)!;
  const penalties = (co2 != null && co2 >= co2Warn ? 25 : 0) + (pm != null && pm >= pmWarn ? 25 : 0);
  const score = clamp(96 - penalties, 0, 100);
  const col = score >= 80 ? COL.ok : score >= 60 ? COL.warn : COL.bad;

  return (
    <div className="h-full w-full flex flex-col justify-between p-3">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-wide" style={{ color: col }}>IAQ SCORE · {score >= 80 ? "EXCELLENT" : score >= 60 ? "MODERATE" : "POOR"}</span>
        <span className="text-lg font-bold tabular-nums" style={{ color: col }}>{score}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div><div className="text-[10px] text-muted-foreground">CO₂</div><div className="font-bold tabular-nums">{fmtNum(co2, 0)} <span className="text-[10px] font-normal text-muted-foreground">ppm</span></div></div>
        <div><div className="text-[10px] text-muted-foreground">PM2.5</div><div className="font-bold tabular-nums">{fmtNum(pm, 1)} <span className="text-[10px] font-normal text-muted-foreground">µg</span></div></div>
        <div><div className="text-[10px] text-muted-foreground">TVOC</div><div className="font-bold tabular-nums">{fmtNum(tvoc, 0)} <span className="text-[10px] font-normal text-muted-foreground">ppb</span></div></div>
        <div><div className="text-[10px] text-muted-foreground">TEMP</div><div className="font-bold tabular-nums">{fmtNum(temp, 1)} <span className="text-[10px] font-normal text-muted-foreground">°C</span></div></div>
      </div>
      <div className="h-2 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full pro-ease" style={{ width: `${score}%`, background: col }} /></div>
    </div>
  );
}

// ── 11. Fleet / Reefer Route Telemetry ────────────────────────────────────────
export function FleetReefer(p: ProProps) {
  const speed = valAt(p, 0, 68), temp = valAt(p, 1, -18.4), fuel = valAt(p, 2, 64), prog = valAt(p, 3, 62), door = valAt(p, 4, 0);
  const label = p.c.vehicleLabel || "Reefer #14";
  const tempMax = n(p.c.tempMax, -15)!;
  const tempCol = temp != null && temp > tempMax ? COL.bad : COL.ok;

  return (
    <div className="h-full w-full flex flex-col justify-between p-3 gap-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold truncate">{label}</span>
        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-500">{fmtNum(speed, 0)} km/h</span>
      </div>
      <div className="space-y-1">
        <div className="h-2 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-primary pro-ease" style={{ width: `${clamp(prog ?? 0, 0, 100)}%` }} /></div>
        <div className="flex justify-between text-[10px] text-muted-foreground"><span>Origin</span><span>{fmtNum(prog, 0)}% route</span><span>Destination</span></div>
      </div>
      <div className="grid grid-cols-3 gap-2 text-xs">
        <div><div className="text-[10px] text-muted-foreground">CARGO</div><div className="font-bold tabular-nums" style={{ color: tempCol }}>{fmtNum(temp, 1)}°C</div></div>
        <div><div className="text-[10px] text-muted-foreground">FUEL / SOC</div><div className="font-bold tabular-nums">{fmtNum(fuel, 0)}%</div></div>
        <div><div className="text-[10px] text-muted-foreground">DOOR</div><div className="font-bold" style={{ color: (door ?? 0) > 0 ? COL.bad : COL.ok }}>{(door ?? 0) > 0 ? "OPEN" : "Closed"}</div></div>
      </div>
    </div>
  );
}

// ── 12. Gateway / RF Signal Card ──────────────────────────────────────────────
export function RfSignal(p: ProProps) {
  const rssi = valAt(p, 0, -78), snr = valAt(p, 1, 9.5), loss = valAt(p, 2, 0.2), batt = valAt(p, 3, 3.62), rate = valAt(p, 4, 58);
  const bars = rssi == null ? 0 : rssi >= -70 ? 5 : rssi >= -85 ? 4 : rssi >= -95 ? 3 : rssi >= -105 ? 2 : 1;
  const barCol = bars >= 4 ? COL.ok : bars >= 3 ? COL.warn : COL.bad;

  return (
    <div className="h-full w-full flex items-center gap-4 p-3">
      <div className="flex flex-col items-center gap-1.5 shrink-0">
        <div className="flex items-end gap-1 h-12">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="w-2.5 rounded-sm" style={{ height: `${i * 20}%`, background: i <= bars ? barCol : COL.track }} />
          ))}
        </div>
        <span className="text-[10px] font-bold tabular-nums" style={{ color: barCol }}>{fmtNum(rssi, 0)} dBm</span>
      </div>
      <div className="flex-1 min-w-0 space-y-1 text-xs">
        <div className="flex justify-between"><span className="text-muted-foreground">SNR</span><strong className="tabular-nums">{fmtNum(snr, 1)} dB</strong></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Packet Loss</span><strong className="tabular-nums" style={{ color: (loss ?? 0) > 2 ? COL.bad : COL.ok }}>{fmtNum(loss, 1)}%</strong></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Battery</span><strong className="tabular-nums">{fmtNum(batt, 2)} V</strong></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Msg Rate</span><strong className="tabular-nums">{fmtNum(rate, 0)} /h</strong></div>
      </div>
    </div>
  );
}
