/**
 * Core, Pump/Rotating, and Analytics telemetry widgets (11 types).
 * Uses existing ProProps, series helpers, and theme CSS variables so every
 * widget works identically in light/dark mode and degrades cleanly when unbound.
 */
import { Fragment, useMemo } from "react";
import {
  ResponsiveContainer, ComposedChart, Area, Line, BarChart, Bar, Cell,
  XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine, ReferenceArea, Legend,
} from "recharts";
import {
  type ProProps, COL, n, clamp, valuesOf, lastOf, mean, fmtNum, useData,
  nameOf, colorOf, thresholdColor, Empty, useTween,
} from "../common";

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
  labelStyle: { color: "hsl(var(--muted-foreground))" },
} as const;
const AX = { tick: { fontSize: 9 }, stroke: "hsl(var(--muted-foreground))" } as const;

function valAt(p: ProProps, idx: number, fallback: number | null): number | null {
  if (!p.bound) return fallback;
  return lastOf(p.rows, `s${idx}`);
}

// ── 1. Dual-Axis Comparison Chart ─────────────────────────────────────────────
export function DualAxis(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 2, 5.2, 1.4, 32);
  const k0 = keys[0];
  const rightKeys = keys.slice(1);
  const leftLabel = p.meta[k0]?.label || (isSample ? "Discharge Pressure" : "Left Axis");
  const leftUnit = p.meta[k0]?.unit || (isSample ? "bar" : "");
  const rightUnit = p.meta[rightKeys[0]]?.unit || (isSample ? "A" : "");
  const chartRows = useMemo(() => {
    if (!isSample) return rows;
    return rows.map((r, i) => ({
      ...r,
      s1: Number((18 + 3.2 * Math.cos(i / 3.5) + 0.8 * Math.sin(i * 1.1)).toFixed(2)),
    }));
  }, [rows, isSample]);

  return (
    <div className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={chartRows} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.45} vertical={false} />
          <XAxis dataKey="t" {...AX} minTickGap={24} />
          <YAxis yAxisId="left" {...AX} domain={["auto", "auto"]} unit={leftUnit ? ` ${leftUnit}` : ""} />
          <YAxis yAxisId="right" orientation="right" {...AX} domain={["auto", "auto"]} unit={rightUnit ? ` ${rightUnit}` : ""} />
          <Tooltip {...TIP} />
          <Legend verticalAlign="bottom" height={18} iconSize={9} wrapperStyle={{ fontSize: 10 }} />
          <Area
            yAxisId="left" type="monotone" dataKey={k0} name={leftLabel}
            stroke={colorOf(p, k0, 0)} fill={colorOf(p, k0, 0)} fillOpacity={0.14}
            strokeWidth={2} dot={false} connectNulls isAnimationActive={false}
          />
          {rightKeys.map((k, i) => (
            <Line
              key={k} yAxisId="right" type="monotone" dataKey={k}
              name={p.meta[k]?.label || (isSample ? "Motor Current" : `Series ${i + 2}`)}
              stroke={colorOf(p, k, i + 1)} strokeWidth={2} strokeDasharray={i === 0 ? "4 2" : undefined}
              dot={false} connectNulls isAnimationActive={false}
            />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── 2. Distribution Histogram + P50/P95 ───────────────────────────────────────
export function Histogram(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 1, 415, 6.5, 120);
  const binCount = clamp(Math.round(n(p.c.bins, 12)!), 4, 30);
  const limit = n(p.c.limit, isSample ? 424 : null);

  const stats = useMemo(() => {
    const vals = valuesOf(rows, keys[0]).map((x) => x.v).sort((a, b) => a - b);
    if (!vals.length) return null;
    const min = vals[0], max = vals[vals.length - 1];
    const span = max - min || 1;
    const step = span / binCount;
    const bins = Array.from({ length: binCount }, (_, i) => {
      const lo = min + i * step;
      const hi = lo + step;
      return { label: fmtNum((lo + hi) / 2, span >= 20 ? 0 : 1), mid: (lo + hi) / 2, count: 0 };
    });
    for (const v of vals) {
      const idx = clamp(Math.floor((v - min) / step), 0, binCount - 1);
      bins[idx].count++;
    }
    const p50 = vals[Math.floor(vals.length * 0.5)];
    const p95 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.95))];
    return { bins, p50, p95 };
  }, [rows, keys, binCount]);

  if (!stats) return <Empty>No data in selected range</Empty>;
  return (
    <div className="h-full w-full flex flex-col">
      <div className="flex items-center gap-3 px-2 pt-1 text-[10px] text-muted-foreground shrink-0">
        <span>P50 <strong className="text-emerald-500 tabular-nums">{fmtNum(stats.p50)}</strong></span>
        <span>P95 <strong className="text-amber-500 tabular-nums">{fmtNum(stats.p95)}</strong></span>
        {limit != null && <span>Limit <strong className="text-red-500 tabular-nums">{fmtNum(limit)}</strong></span>}
      </div>
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={stats.bins} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.45} vertical={false} />
            <XAxis dataKey="label" {...AX} minTickGap={16} />
            <YAxis {...AX} allowDecimals={false} />
            <Tooltip {...TIP} />
            <Bar dataKey="count" name="Readings" radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {stats.bins.map((b, i) => (
                <Cell key={i} fill={limit != null && b.mid > limit ? COL.bad : COL.primary} fillOpacity={0.82} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ── 3. Correlation Heatmap ────────────────────────────────────────────────────
function pearson(xs: number[], ys: number[]): number {
  const len = Math.min(xs.length, ys.length);
  if (len < 3) return 0;
  const mx = mean(xs.slice(0, len)), my = mean(ys.slice(0, len));
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < len; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den ? clamp(num / den, -1, 1) : 0;
}

export function CorrMatrix(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 4, 50, 15, 36);
  const useKeys = keys.slice(0, 6);
  const labels = useKeys.map((k, i) => (isSample ? ["RPM", "Flow", "Amps", "Vib"][i % 4] : nameOf(p, k, i)));

  const matrix = useMemo(() => {
    const series = useKeys.map((k) => rows.map((r) => Number(r[k])).filter((v) => !isNaN(v)));
    return useKeys.map((_, r) => useKeys.map((__, c) => (r === c ? 1 : pearson(series[r], series[c]))));
  }, [rows, useKeys]);

  const cellBg = (v: number) =>
    v >= 0 ? `rgba(59,130,246,${(0.12 + Math.abs(v) * 0.72).toFixed(2)})`
           : `rgba(239,68,68,${(0.12 + Math.abs(v) * 0.72).toFixed(2)})`;

  return (
    <div className="h-full w-full overflow-auto p-1 flex items-center justify-center">
      <div className="grid gap-1 text-[10px] w-full max-w-full" style={{ gridTemplateColumns: `64px repeat(${useKeys.length}, minmax(36px, 1fr))` }}>
        <div />
        {labels.map((l, i) => <div key={i} className="text-center text-muted-foreground truncate font-medium px-0.5">{l}</div>)}
        {matrix.map((row, r) => (
          <Fragment key={`row-${r}`}>
            <div className="text-right pr-1.5 text-muted-foreground truncate self-center font-medium">{labels[r]}</div>
            {row.map((v, c) => (
              <div
                key={`c-${r}-${c}`}
                className="rounded px-1 py-2 text-center tabular-nums font-semibold"
                style={{ background: cellBg(v), color: Math.abs(v) > 0.45 ? "#fff" : COL.fg }}
                title={`${labels[r]} vs ${labels[c]}: ${v.toFixed(2)}`}
              >
                {v.toFixed(2)}
              </div>
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

// ── 4. 3-Axis Vibration Compass ───────────────────────────────────────────────
export function VibCompass(p: ProProps) {
  const axial = valAt(p, 0, 2.76);
  const horiz = valAt(p, 1, 3.37);
  const vert = valAt(p, 2, 2.93);
  const good = n(p.c.good, 2.8)!, warn = n(p.c.warn, 4.5)!, crit = n(p.c.crit, 7.1)!;
  const maxR = Math.max(crit * 1.15, axial ?? 0, horiz ?? 0, vert ?? 0, 1);
  const toR = (v: number | null) => v == null ? 0 : clamp((v / maxR) * 46, 0, 46);

  const rv = toR(vert), rh = toR(horiz), ra = toR(axial);
  const pt = (deg: number, r: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [r * Math.cos(rad), r * Math.sin(rad)];
  };
  const [vx, vy] = pt(0, rv);
  const [hx, hy] = pt(120, rh);
  const [ax, ay] = pt(240, ra);
  const worst = Math.max(axial ?? 0, horiz ?? 0, vert ?? 0);
  const zoneCol = worst >= crit ? COL.bad : worst >= warn ? COL.warn : worst >= good ? "#facc15" : COL.ok;
  const zoneTxt = worst >= crit ? "Zone D · Danger" : worst >= warn ? "Zone C · Alert" : worst >= good ? "Zone B · Watch" : "Zone A · Good";

  return (
    <div className="h-full w-full flex items-center justify-center gap-3 px-2">
      <svg viewBox="-56 -56 112 112" className="h-full max-h-[150px] aspect-square shrink-0">
        <circle r={46} fill={COL.bad} fillOpacity={0.10} stroke={COL.bad} strokeOpacity={0.4} strokeWidth={0.8} />
        <circle r={toR(warn)} fill={COL.warn} fillOpacity={0.10} stroke={COL.warn} strokeOpacity={0.45} strokeWidth={0.8} />
        <circle r={toR(good)} fill={COL.ok} fillOpacity={0.12} stroke={COL.ok} strokeOpacity={0.5} strokeWidth={0.8} />
        {[0, 120, 240].map((d) => {
          const [x, y] = pt(d, 46);
          return <line key={d} x1={0} y1={0} x2={x} y2={y} stroke={COL.border} strokeWidth={0.8} />;
        })}
        <polygon points={`${vx},${vy} ${hx},${hy} ${ax},${ay}`} fill={COL.primary} fillOpacity={0.28} stroke={COL.primary} strokeWidth={1.8} />
        <circle cx={vx} cy={vy} r={2.8} fill="#38bdf8" />
        <circle cx={hx} cy={hy} r={2.8} fill={COL.warn} />
        <circle cx={ax} cy={ay} r={2.8} fill={COL.ok} />
        <text x={0} y={-49} textAnchor="middle" fontSize={7} fill={COL.muted}>V</text>
        <text x={46} y={28} fontSize={7} fill={COL.muted}>H</text>
        <text x={-46} y={28} textAnchor="end" fontSize={7} fill={COL.muted}>A</text>
      </svg>
      <div className="space-y-1.5 text-xs min-w-[100px]">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">RMS (mm/s)</p>
        <div className="flex justify-between gap-2"><span className="text-muted-foreground">Axial</span><strong className="tabular-nums">{fmtNum(axial)}</strong></div>
        <div className="flex justify-between gap-2"><span className="text-muted-foreground">Horiz.</span><strong className="tabular-nums">{fmtNum(horiz)}</strong></div>
        <div className="flex justify-between gap-2"><span className="text-muted-foreground">Vertical</span><strong className="tabular-nums">{fmtNum(vert)}</strong></div>
        <div className="mt-1 px-2 py-0.5 rounded text-[10px] font-semibold text-center border" style={{ color: zoneCol, borderColor: `${zoneCol}55`, background: `${zoneCol}18` }}>
          {zoneTxt}
        </div>
      </div>
    </div>
  );
}

// ── 5. Bearing Health (DE vs NDE) ─────────────────────────────────────────────
export function BearingHealth(p: ProProps) {
  const tw = n(p.c.tempWarn, 70)!, tc = n(p.c.tempCrit, 80)!, kw = n(p.c.kurtWarn, 5)!;
  const ends = [
    { name: "Drive End (DE)", temp: valAt(p, 0, 58.2), crest: valAt(p, 1, 3.12), kurt: valAt(p, 2, 3.84) },
    { name: "Non-Drive End (NDE)", temp: valAt(p, 3, 74.6), crest: valAt(p, 4, 4.54), kurt: valAt(p, 5, 7.39) },
  ];
  return (
    <div className="h-full w-full grid grid-cols-2 gap-2 p-1.5">
      {ends.map((e) => {
        const tCol = thresholdColor(e.temp, tw, tc, COL.ok);
        const bad = tCol === COL.bad || (e.kurt != null && e.kurt >= kw * 1.3);
        const watch = !bad && (tCol === COL.warn || (e.kurt != null && e.kurt >= kw));
        const col = bad ? COL.bad : watch ? COL.warn : COL.ok;
        return (
          <div key={e.name} className="rounded-lg border p-2.5 flex flex-col justify-between bg-card" style={{ borderColor: `${col}66` }}>
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide truncate" style={{ color: col }}>{e.name}</span>
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: col }} />
            </div>
            <div className="text-xl font-bold tabular-nums my-1">
              {fmtNum(e.temp, 1)}<span className="text-xs font-normal text-muted-foreground ml-1">°C</span>
            </div>
            <div className="space-y-0.5 text-[11px]">
              <div className="flex justify-between"><span className="text-muted-foreground">Crest Factor</span><strong className="tabular-nums">{fmtNum(e.crest, 2)}</strong></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Kurtosis</span><strong className="tabular-nums" style={{ color: e.kurt != null && e.kurt >= kw ? col : undefined }}>{fmtNum(e.kurt, 2)}</strong></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── 6. 3-Phase Balance & Power Factor ─────────────────────────────────────────
export function PhaseBalance(p: ProProps) {
  const r = valAt(p, 0, 18.6), y = valAt(p, 1, 19.1), b = valAt(p, 2, 18.2), pf = valAt(p, 3, 0.94);
  const imbWarn = n(p.c.imbWarn, 5)!, pfTarget = n(p.c.pfTarget, 0.95)!;
  const vals = [r, y, b].filter((v): v is number => v != null);
  const avg = vals.length ? mean(vals) : 0;
  const imb = avg > 0 && vals.length === 3 ? (Math.max(...vals.map((v) => Math.abs(v - avg))) / avg) * 100 : null;
  const maxV = Math.max(...vals, 1) * 1.15;
  const pfFrac = pf == null ? 0 : clamp(pf, 0, 1);
  const pfCol = pf == null ? COL.neutral : pf >= pfTarget ? COL.ok : pf >= pfTarget - 0.08 ? COL.warn : COL.bad;
  const rows = [
    { lbl: "R", v: r, col: "#ef4444" },
    { lbl: "Y", v: y, col: "#f59e0b" },
    { lbl: "B", v: b, col: "#3b82f6" },
  ];

  return (
    <div className="h-full w-full flex items-center gap-3 p-2">
      <div className="flex-1 min-w-0 space-y-2">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">3-Phase Balance</p>
        {rows.map((ph) => (
          <div key={ph.lbl} className="flex items-center gap-2 text-xs">
            <span className="w-3 font-bold" style={{ color: ph.col }}>{ph.lbl}</span>
            <div className="flex-1 h-2.5 rounded-full bg-muted overflow-hidden">
              <div className="h-full rounded-full pro-ease" style={{ width: `${ph.v != null ? clamp((ph.v / maxV) * 100, 0, 100) : 0}%`, background: ph.col }} />
            </div>
            <span className="w-10 text-right tabular-nums text-[11px]">{fmtNum(ph.v, 1)}</span>
          </div>
        ))}
        <p className="text-[11px]" style={{ color: imb != null && imb >= imbWarn ? COL.warn : COL.ok }}>
          Imbalance: <strong>{imb != null ? `${imb.toFixed(1)}%` : "—"}</strong>
        </p>
      </div>
      <div className="w-24 shrink-0 flex flex-col items-center">
        <svg viewBox="-40 -36 80 54" className="w-full">
          <path d="M-30,6 A30,30 0 0,1 30,6" fill="none" stroke={COL.track} strokeWidth={7} strokeLinecap="round" />
          <path d="M-30,6 A30,30 0 0,1 30,6" fill="none" stroke={pfCol} strokeWidth={7} strokeLinecap="round" strokeDasharray={`${(pfFrac * 94.2).toFixed(1)} 95`} />
          <text x={0} y={2} textAnchor="middle" fontSize={13} fontWeight={700} fill={COL.fg}>{fmtNum(pf, 2)}</text>
          <text x={0} y={13} textAnchor="middle" fontSize={6.5} fill={COL.muted}>POWER FACTOR</text>
        </svg>
      </div>
    </div>
  );
}

// ── 7. Asset Summary Banner ───────────────────────────────────────────────────
export function AssetHero(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 4, 42, 12, 12);
  const label = p.c.assetLabel || (isSample ? "Cooling Pump #1" : p.meta[keys[0]]?.label || "Monitored Asset");
  const lastTs = p.bound && rows.length ? rows[rows.length - 1]?.ts : Date.now() - 8000;
  const staleSec = n(p.c.staleSec, 120)!;
  const ageSec = lastTs ? Math.max(0, Math.round((Date.now() - Number(lastTs)) / 1000)) : null;
  const online = isSample || (ageSec != null && ageSec <= staleSec);
  const health = online ? 92 : 48;
  const statusCol = online ? COL.ok : COL.warn;
  const kpiKeys = keys.slice(0, 4);
  const sampleNames = ["Power", "Flow", "Speed", "Vib"];
  const sampleUnits = ["kW", "m³/h", "rpm", "mm/s"];
  const sampleVals = [11.4, 122.6, 1458, 3.03];

  return (
    <div className="h-full w-full flex flex-wrap items-center justify-between gap-3 px-3 py-2">
      <div className="flex items-center gap-3 min-w-0">
        <svg viewBox="0 0 48 48" className="w-11 h-11 shrink-0">
          <circle cx={24} cy={24} r={19} fill="none" stroke={COL.track} strokeWidth={5} />
          <circle cx={24} cy={24} r={19} fill="none" stroke={statusCol} strokeWidth={5} strokeDasharray={`${(health / 100) * 119.4} 120`} strokeLinecap="round" transform="rotate(-90 24 24)" />
          <text x={24} y={28} textAnchor="middle" fontSize={12} fontWeight={700} fill={COL.fg}>{health}</text>
        </svg>
        <div className="min-w-0">
          <div className="text-sm font-bold truncate">{label}</div>
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-semibold" style={{ color: statusCol }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusCol }} />
              {online ? "ONLINE" : "DELAYED"}
            </span>
            <span>{ageSec != null ? `Updated ${ageSec}s ago` : "No readings yet"}</span>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {kpiKeys.map((k, i) => (
          <div key={k} className="text-right min-w-[60px]">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground truncate max-w-[90px]">
              {isSample ? sampleNames[i] : nameOf(p, k, i)}
            </div>
            <div className="text-sm font-bold tabular-nums">
              {fmtNum(isSample ? sampleVals[i] : lastOf(rows, k), 1)}
              <span className="text-[10px] font-normal text-muted-foreground ml-0.5">{isSample ? sampleUnits[i] : (p.meta[k]?.unit ?? "")}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 8. Uptime / SLA Ribbon ────────────────────────────────────────────────────
export function UptimeRibbon(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 1, 50, 22, 60);
  const segCount = clamp(Math.round(n(p.c.segments, 30)!), 10, 60);
  const runAbove = n(p.c.runAbove, 0)!, warn = n(p.c.warn), crit = n(p.c.crit);
  const vals = valuesOf(rows, keys[0]).map((x) => x.v);

  const segs = useMemo(() => {
    if (isSample) {
      return Array.from({ length: segCount }, (_, i) => (i === 11 ? "crit" : i === 12 || i === 22 ? "warn" : i === 18 ? "off" : "ok"));
    }
    if (!vals.length) return [];
    const per = Math.max(1, Math.ceil(vals.length / segCount));
    const out: string[] = [];
    for (let i = 0; i < segCount; i++) {
      const slice = vals.slice(Math.floor((i * vals.length) / segCount), Math.max(Math.floor(((i + 1) * vals.length) / segCount), Math.floor((i * vals.length) / segCount) + per));
      if (!slice.length) { out.push("off"); continue; }
      const peak = Math.max(...slice);
      if (crit != null && peak >= crit) out.push("crit");
      else if (warn != null && peak >= warn) out.push("warn");
      else if (peak <= runAbove) out.push("off");
      else out.push("ok");
    }
    return out;
  }, [vals, segCount, isSample, runAbove, warn, crit]);

  if (!segs.length) return <Empty>No data in selected range</Empty>;
  const okCount = segs.filter((s) => s === "ok" || s === "warn").length;
  const pct = (okCount / segs.length) * 100;
  const colorMap: Record<string, string> = { ok: COL.ok, warn: COL.warn, crit: COL.bad, off: COL.neutral };

  return (
    <div className="h-full w-full flex flex-col justify-center px-2.5 gap-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold truncate">{nameOf(p, keys[0], 0)}</span>
        <span className="font-bold tabular-nums" style={{ color: pct >= 98 ? COL.ok : pct >= 90 ? COL.warn : COL.bad }}>
          {pct.toFixed(1)}% uptime
        </span>
      </div>
      <div className="flex gap-1 h-7">
        {segs.map((s, i) => (
          <div key={i} className="flex-1 rounded-sm" style={{ background: colorMap[s] }} title={`Segment ${i + 1}: ${s}`} />
        ))}
      </div>
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        <span>Start of range</span>
        <span className="flex items-center gap-2">
          <span>Online {segs.filter((s) => s === "ok").length}</span>
          <span>Warn {segs.filter((s) => s === "warn").length}</span>
          <span>Alarm {segs.filter((s) => s === "crit").length}</span>
          <span>Off {segs.filter((s) => s === "off").length}</span>
        </span>
        <span>Now</span>
      </div>
    </div>
  );
}

// ── 9. Top-N Asset Leaderboard ────────────────────────────────────────────────
export function Leaderboard(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 4, 40, 20, 10);
  const warn = n(p.c.warn), crit = n(p.c.crit);
  const asc = p.c.order === "asc";
  const items = useMemo(() => {
    const raw = isSample
      ? [
          { name: "Pump P-104", v: 6.8, unit: "mm/s" },
          { name: "Pump P-101", v: 4.2, unit: "mm/s" },
          { name: "Blower B-02", v: 3.1, unit: "mm/s" },
          { name: "Fan F-07", v: 1.9, unit: "mm/s" },
        ]
      : keys.map((k, i) => ({ name: nameOf(p, k, i), v: lastOf(rows, k) ?? 0, unit: p.meta[k]?.unit ?? "" }));
    return raw.sort((a, b) => (asc ? a.v - b.v : b.v - a.v));
  }, [rows, keys, isSample, asc, p]);
  const max = Math.max(...items.map((x) => Math.abs(x.v)), 1);

  return (
    <div className="h-full w-full overflow-auto p-2 space-y-2">
      {items.map((it, i) => {
        const col = isSample
          ? [COL.bad, COL.warn, COL.primary, COL.ok][i % 4]
          : thresholdColor(it.v, warn, crit, COL.primary);
        return (
          <div key={it.name + i} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="truncate"><strong className="text-muted-foreground mr-1.5">#{i + 1}</strong>{it.name}</span>
              <strong className="tabular-nums shrink-0" style={{ color: col }}>
                {fmtNum(it.v, 1)}{it.unit ? ` ${it.unit}` : ""}
              </strong>
            </div>
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div className="h-full rounded-full pro-ease" style={{ width: `${clamp((Math.abs(it.v) / max) * 100, 2, 100)}%`, background: col }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── 10. Threshold Exceedance Strip ────────────────────────────────────────────
export function Exceedance(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 1, 62, 18, 40);
  const warn = n(p.c.warn, 70)!, crit = n(p.c.crit, 85)!;
  const stats = useMemo(() => {
    const pts = valuesOf(rows, keys[0]);
    let warnPts = 0, critPts = 0, trips = 0, inExc = false;
    for (const pt of pts) {
      if (pt.v >= crit) critPts++;
      else if (pt.v >= warn) warnPts++;
      if (pt.v >= warn && !inExc) { trips++; inExc = true; }
      else if (pt.v < warn) inExc = false;
    }
    return { warnPts, critPts, trips };
  }, [rows, keys, warn, crit]);

  return (
    <div className="h-full w-full flex flex-col gap-1.5">
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 10, right: 10, left: -14, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={COL.border} opacity={0.45} vertical={false} />
            <XAxis dataKey="t" {...AX} minTickGap={24} />
            <YAxis {...AX} domain={["auto", "auto"]} />
            <Tooltip {...TIP} />
            <ReferenceArea y1={warn} y2={crit} fill={COL.warn} fillOpacity={0.12} ifOverflow="extendDomain" />
            <ReferenceLine y={warn} stroke={COL.warn} strokeDasharray="3 3" />
            <ReferenceLine y={crit} stroke={COL.bad} strokeDasharray="3 3" />
            <Line type="monotone" dataKey={keys[0]} name={nameOf(p, keys[0], 0)} stroke={COL.primary} strokeWidth={2} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="grid grid-cols-3 gap-1.5 px-1 pb-1 text-center shrink-0">
        <div className="rounded bg-muted/60 py-1"><div className="text-[9px] text-muted-foreground">EXCURSIONS</div><div className="text-xs font-bold tabular-nums">{stats.trips}</div></div>
        <div className="rounded bg-amber-500/10 py-1"><div className="text-[9px] text-amber-500">WARN PTS</div><div className="text-xs font-bold tabular-nums text-amber-500">{stats.warnPts}</div></div>
        <div className="rounded bg-red-500/10 py-1"><div className="text-[9px] text-red-500">CRIT PTS</div><div className="text-xs font-bold tabular-nums text-red-500">{stats.critPts}</div></div>
      </div>
      {isSample ? null : null}
    </div>
  );
}

// ── 11. Sankey Energy / Flow Split ────────────────────────────────────────────
export function SankeyFlow(p: ProProps) {
  const { rows, keys, isSample } = useData(p, 4, 120, 15, 5);
  const total = useTween(isSample ? 420 : lastOf(rows, keys[0]) ?? 0) ?? 0;
  const branches = isSample
    ? [
        { name: "Pumps", v: 180, col: "#10b981" },
        { name: "HVAC", v: 130, col: "#3b82f6" },
        { name: "Compressors", v: 75, col: "#f59e0b" },
        { name: "Lighting", v: 35, col: "#8b5cf6" },
      ]
    : keys.slice(1, 6).map((k, i) => ({
        name: nameOf(p, k, i + 1),
        v: Math.max(0, lastOf(rows, k) ?? 0),
        col: colorOf(p, k, i + 1),
      }));
  const sumBranches = Math.max(branches.reduce((s, b) => s + b.v, 0), 1);
  const scaleTotal = Math.max(total, sumBranches, 1);

  let ySrc = 16;
  let yDst = 16;
  const H = 88;
  const paths = branches.map((b) => {
    const h = Math.max(4, (b.v / scaleTotal) * H);
    const y0 = ySrc + h / 2;
    const y1 = yDst + h / 2;
    ySrc += h + 1;
    yDst += h + 4;
    return { ...b, h, y0, y1, rectY: yDst - h - 4 };
  });

  return (
    <div className="h-full w-full p-1">
      <svg viewBox="0 0 280 120" className="w-full h-full">
        <rect x={16} y={16} width={14} height={H} rx={2} fill={COL.primary} />
        <text x={16} y={11} fontSize={8} fill={COL.muted} fontWeight={600}>
          Total: {fmtNum(total, 0)} {p.meta[keys[0]]?.unit ?? (isSample ? "kW" : "")}
        </text>
        {paths.map((b, i) => (
          <g key={i}>
            <path d={`M30,${b.y0} C115,${b.y0} 115,${b.y1} 200,${b.y1}`} fill="none" stroke={b.col} strokeOpacity={0.35} strokeWidth={b.h} />
            <rect x={200} y={b.rectY} width={10} height={b.h} rx={2} fill={b.col} />
            <text x={215} y={b.y1 + 2.5} fontSize={7.5} fill={COL.fg}>
              {b.name} ({fmtNum(b.v, 0)})
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
