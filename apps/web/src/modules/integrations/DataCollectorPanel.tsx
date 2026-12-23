/**
 * Data Collector (Option B — on-demand raw-data validation) and
 * Flow Builder (Option A — embedded Node-RED canvas or setup guide).
 */
import { useRef, useState } from "react";
import {
  Activity, Cpu, Database, ExternalLink, Globe, Play, Radio, ShieldCheck, Terminal, Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useCurrentUser } from "@/contexts/UserContext";
import { PageHead, Notice, Pill, send } from "./shared";

const FLOW_BUILDER_URL = String(import.meta.env.VITE_FLOW_BUILDER_URL ?? "").trim();

type ProbeType = "modbus" | "sql" | "rest" | "tcp";

interface ProbeResponse {
  ok: boolean;
  type: string;
  latencyMs?: number;
  records?: number;
  error?: string;
  detectedKeys?: string[];
  preview?: unknown[];
}

const PROBE_MODES: { id: ProbeType; label: string; icon: React.ElementType; desc: string }[] = [
  { id: "modbus", label: "Modbus TCP", icon: Cpu, desc: "Read holding/input registers from a PLC, meter, or drive." },
  { id: "sql", label: "PostgreSQL", icon: Database, desc: "Validate a read-only SELECT query against an external database." },
  { id: "rest", label: "REST / HTTP JSON", icon: Globe, desc: "Fetch a JSON snapshot from any API or gateway endpoint." },
  { id: "tcp", label: "Raw TCP/IP", icon: Radio, desc: "Open a short 3s socket snapshot (up to 4 KB) and close immediately." },
];

export function DataCollectorTab() {
  const { toast } = useToast();
  const { canAction } = useCurrentUser();
  const canProbe = canAction("manage_brokers", "brokers", "write");

  const [type, setType] = useState<ProbeType>("modbus");
  const [host, setHost] = useState("192.168.1.40");
  const [port, setPort] = useState("502");
  const [unitId, setUnitId] = useState("1");
  const [regAddr, setRegAddr] = useState("0");
  const [regName, setRegName] = useState("speed");
  const [regType, setRegType] = useState("uint16");
  const [url, setUrl] = useState("https://example.com/api/readings");
  const [sqlConn, setSqlConn] = useState("");
  const [sqlQuery, setSqlQuery] = useState("SELECT now() AS ts, 1 AS health_check");
  const [tcpSend, setTcpSend] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProbeResponse | null>(null);
  const reqSeqRef = useRef(0);

  function switchType(next: ProbeType) {
    reqSeqRef.current += 1;
    setType(next);
    setResult(null);
    setBusy(false);
    if (next !== "sql") setSqlConn("");
  }

  async function runProbe() {
    if (busy || !canProbe) return;
    if (type === "modbus" || type === "tcp") {
      const p = Number(port);
      if (!host.trim() || !Number.isInteger(p) || p < 1 || p > 65535) {
        toast({ title: "Invalid target", description: "Enter a valid host and integer port (1–65535).", variant: "destructive" });
        return;
      }
      if (type === "tcp" && tcpSend.length > 512) {
        toast({ title: "Command too long", description: "TCP send payload must be 512 characters or fewer.", variant: "destructive" });
        return;
      }
      if (type === "modbus") {
        const u = Number(unitId);
        const addr = Number(regAddr);
        if (!Number.isInteger(u) || u < 0 || u > 255 || !Number.isInteger(addr) || addr < 0 || addr > 65535) {
          toast({ title: "Invalid Modbus parameters", description: "Unit ID must be 0–255 and register address 0–65535.", variant: "destructive" });
          return;
        }
      }
    } else if (type === "rest") {
      try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("scheme");
      } catch {
        toast({ title: "Invalid URL", description: "Enter a valid http:// or https:// URL.", variant: "destructive" });
        return;
      }
    } else if (type === "sql") {
      if (!sqlConn.trim() || !sqlQuery.trim()) {
        toast({ title: "Missing SQL fields", description: "Enter both a PostgreSQL connection string and a SELECT query.", variant: "destructive" });
        return;
      }
    }

    const seq = ++reqSeqRef.current;
    setBusy(true);
    setResult(null);
    try {
      const config: Record<string, any> =
        type === "modbus"
          ? {
              host: host.trim(),
              port: Number(port),
              unitId: Number(unitId),
              deviceId: "probe-device",
              registers: [{ name: regName.trim() || "reg0", address: Number(regAddr), function: "holding", type: regType }],
            }
          : type === "sql"
            ? { query: sqlQuery, deviceId: "probe-db" }
            : type === "rest"
              ? { method: "GET", url: url.trim(), authType: "none", deviceId: "probe-rest" }
              : { host: host.trim(), port: Number(port), send: tcpSend };

      const out = await send<ProbeResponse>("POST", "/api/integration/connectors/probe", {
        type,
        config,
        secret: type === "sql" ? sqlConn : undefined,
      });
      if (seq !== reqSeqRef.current) return;
      setResult(out);
    } catch (err: any) {
      if (seq !== reqSeqRef.current) return;
      toast({ title: "Probe failed", description: err?.message ?? String(err), variant: "destructive" });
    } finally {
      if (seq === reqSeqRef.current) setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHead
        icon={Activity}
        title="Data Collector (Instant Raw Validation)"
        subtitle="Test any machine or protocol on-demand without holding COM ports or PLC sockets open. Use Flow Builder (Node-RED) for continuous polling, custom JS, buffering, and ingest."
      />
      <Notice>
        On-demand snapshot only: every probe opens a connection, reads one sample, and closes immediately so it never collides with Node-RED or an Edge Collector.
        For local hardware protocols (<strong>RS232 / RS485, Modbus RTU, CAN Bus, OPC-UA, MSSQL</strong>), install the <strong>Flow Builder</strong> edge node (<code className="font-mono text-xs">tools/node-red-contrib-datahub</code>).
      </Notice>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {PROBE_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => switchType(m.id)}
            className={`text-left rounded-lg border p-3 transition-colors ${type === m.id ? "border-primary bg-primary/10" : "border-border bg-card hover:border-primary/50"}`}
          >
            <div className="flex items-center gap-2 font-medium text-sm">
              <m.icon className="w-4 h-4 text-primary shrink-0" /> {m.label}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1 leading-snug">{m.desc}</p>
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        {(type === "modbus" || type === "tcp") && (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <Label className="text-xs">Host / IP Address</Label>
              <Input className="h-8 text-xs font-mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.40" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Port</Label>
              <Input className="h-8 text-xs font-mono" type="number" value={port} onChange={(e) => setPort(e.target.value)} />
            </div>
            {type === "modbus" && (
              <div className="space-y-1">
                <Label className="text-xs">Unit / Slave ID</Label>
                <Input className="h-8 text-xs font-mono" type="number" value={unitId} onChange={(e) => setUnitId(e.target.value)} />
              </div>
            )}
          </div>
        )}

        {type === "modbus" && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1"><Label className="text-xs">Metric Name</Label><Input className="h-8 text-xs" value={regName} onChange={(e) => setRegName(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Register Address</Label><Input className="h-8 text-xs font-mono" type="number" value={regAddr} onChange={(e) => setRegAddr(e.target.value)} /></div>
            <div className="space-y-1">
              <Label className="text-xs">Data Type</Label>
              <select value={regType} onChange={(e) => setRegType(e.target.value)} className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs">
                {["uint16", "int16", "uint32", "int32", "float32"].map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </div>
          </div>
        )}

        {type === "tcp" && (
          <div className="space-y-1">
            <Label className="text-xs">Optional Command Bytes to Send (max 512 chars)</Label>
            <Input className="h-8 text-xs font-mono" maxLength={512} value={tcpSend} onChange={(e) => setTcpSend(e.target.value)} placeholder="READ\r\n" />
          </div>
        )}

        {type === "rest" && (
          <div className="space-y-1">
            <Label className="text-xs">Endpoint URL</Label>
            <Input className="h-8 text-xs font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/latest" />
          </div>
        )}

        {type === "sql" && (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">PostgreSQL Connection String (never stored)</Label>
              <Input className="h-8 text-xs font-mono" type="password" autoComplete="new-password" value={sqlConn} onChange={(e) => setSqlConn(e.target.value)} placeholder="postgres://reader:pass@10.0.0.20:5432/plant" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Read-only SELECT Query</Label>
              <Textarea rows={3} className="text-xs font-mono" value={sqlQuery} onChange={(e) => setSqlQuery(e.target.value)} />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-muted-foreground">
            {canProbe ? "Connection is closed automatically after one sample." : "Requires manage_brokers permission to run probes."}
          </span>
          <Button size="sm" disabled={busy || !canProbe} onClick={() => void runProbe()}>
            <Play className="w-3.5 h-3.5 mr-1.5" /> {busy ? "Reading…" : "Test & Read Snapshot"}
          </Button>
        </div>
      </div>

      {result && (
        <div className="rounded-lg border border-border bg-card p-4 space-y-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <Pill tone={result.ok ? "green" : "red"}>{result.ok ? "Connected" : "Failed"}</Pill>
            {result.latencyMs != null && <span className="text-muted-foreground">{result.latencyMs} ms</span>}
            {result.records != null && <span className="text-muted-foreground">{result.records} record(s)</span>}
          </div>
          {result.error && <p className="text-red-500">{result.error}</p>}
          {result.detectedKeys && result.detectedKeys.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              <span className="text-muted-foreground mr-1">Detected keys:</span>
              {result.detectedKeys.map((k) => <code key={k} className="px-1.5 py-0.5 rounded bg-muted font-mono text-[11px]">{k}</code>)}
            </div>
          )}
          {result.preview && (
            <pre className="rounded bg-muted/40 border border-border p-3 font-mono text-[11px] overflow-auto max-h-64 whitespace-pre-wrap">
              {JSON.stringify(result.preview, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function parseSafeFlowBuilderUrl(raw: string): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    // Never embed a same-origin URL with allow-scripts + allow-same-origin.
    if (typeof window !== "undefined" && parsed.origin === window.location.origin) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function FlowBuilderTab() {
  const safeUrl = parseSafeFlowBuilderUrl(FLOW_BUILDER_URL);

  return (
    <div className="space-y-4">
      <PageHead
        icon={Workflow}
        title="Flow Builder (Node-RED Integration)"
        subtitle="Use Node-RED for continuous polling, custom JavaScript normalization, and multi-protocol engineering, then send data through the single DataHub Ingest node."
        actions={safeUrl && (
          <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-border hover:bg-accent">
            Open in New Tab <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      />

      {safeUrl ? (
        <div className="rounded-lg border border-border overflow-hidden bg-card">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/30 text-xs text-muted-foreground">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            Embedded Flow Builder: <code className="font-mono">{safeUrl}</code> (ensure Node-RED <code>adminAuth</code> is enabled)
          </div>
          <iframe
            src={safeUrl}
            title="Embedded Node-RED Flow Builder"
            className="w-full h-[72vh] border-0 bg-background"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-lg border border-border bg-card p-4 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Terminal className="w-4 h-4 text-primary" /> 1. Install the Custom DataHub Ingest Node
            </div>
            <p className="text-muted-foreground leading-relaxed">
              Replace all manual <code className="font-mono">Buffer</code>, <code className="font-mono">Set/Get</code>, <code className="font-mono">remove</code>, and <code className="font-mono">delay 1s</code> retry loops in Node-RED with one node that provides automatic <strong>disk-backed buffering</strong>, <strong>sequential exponential backoff</strong>, and <strong>deviceId tagging</strong>:
            </p>
            <pre className="rounded-md bg-muted border border-border p-3 font-mono text-[11px] overflow-x-auto">{`cd ~/.node-red
npm install <path-to-nexus-iot>/tools/node-red-contrib-datahub
# restart Node-RED`}</pre>
            <p className="text-muted-foreground">
              Then drag <strong>DataHub Ingest</strong> from the palette, paste your project&apos;s unified <code className="font-mono">/api/ingest/e/&lt;token&gt;/payload</code> URL, and set <code className="font-mono">deviceId</code> once.
            </p>
          </div>
          <div className="rounded-lg border border-border bg-card p-4 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Workflow className="w-4 h-4 text-primary" /> 2. Optionally Embed Node-RED Right Here
            </div>
            <p className="text-muted-foreground leading-relaxed">
              To display your Node-RED editor directly inside this tab, set <code className="font-mono">VITE_FLOW_BUILDER_URL</code> in your build/dev environment:
            </p>
            <pre className="rounded-md bg-muted border border-border p-3 font-mono text-[11px] overflow-x-auto">{`VITE_FLOW_BUILDER_URL=http://localhost:1880`}</pre>
            <p className="text-muted-foreground">
              <strong>Security reminder:</strong> In production, run Node-RED in a separate isolated container behind your reverse proxy with <code className="font-mono">adminAuth</code> enabled and restrict access to Admin / Engineer roles.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/** Standalone page wrappers for direct Integration Hub sidebar links. */
export function DataCollectorPage() {
  return <div className="p-6 space-y-4"><DataCollectorTab /></div>;
}

export function FlowBuilderPage() {
  return <div className="p-6 space-y-4"><FlowBuilderTab /></div>;
}
