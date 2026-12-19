import { useMemo, useState } from "react";
import { Search, LayoutGrid, X, ChevronDown, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { WIDGET_CATEGORIES } from "./registry";
import { ESSENTIAL_WIDGET_TYPES, INDUSTRY_CATEGORY_NAMES } from "./pro/telemetry/defs";

type LibraryTab = "essentials" | "industry" | "all";

export function WidgetPanel({ onClose }: { onClose?: () => void }) {
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<LibraryTab>("essentials");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const cats = useMemo(() => {
    const query = q.trim().toLowerCase();
    const scoped = query
      ? WIDGET_CATEGORIES
      : tab === "essentials"
        ? WIDGET_CATEGORIES
            .map((c) => ({ ...c, items: c.items.filter((i) => ESSENTIAL_WIDGET_TYPES.has(i.type)) }))
            .filter((c) => c.items.length > 0)
        : tab === "industry"
          ? WIDGET_CATEGORIES.filter((c) => INDUSTRY_CATEGORY_NAMES.has(c.name))
          : WIDGET_CATEGORIES;

    if (!query) return scoped;
    return scoped
      .map((c) => ({
        ...c,
        items: c.items.filter(
          (i) => i.label.toLowerCase().includes(query) || c.name.toLowerCase().includes(query),
        ),
      }))
      .filter((c) => c.items.length > 0);
  }, [q, tab]);

  const toggleCat = (name: string) =>
    setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }));

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-border space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <LayoutGrid className="w-4 h-4 text-primary" /> Widget Library
          </div>
          {onClose && (
            <button onClick={onClose} title="Close" className="text-muted-foreground hover:text-foreground">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search widgets or industry…" className="pl-7 h-8 text-sm" />
        </div>
        {!q.trim() && (
          <div className="grid grid-cols-3 gap-1 rounded-md bg-muted/60 p-0.5 text-[11px]">
            {([["essentials", "Essentials"], ["industry", "Industry"], ["all", "All"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={cn(
                  "py-1 rounded font-medium transition-colors",
                  tab === key
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex-1 overflow-auto p-3 space-y-3">
        {cats.map((c) => {
          const isCollapsed = !q.trim() && !!collapsed[c.name];
          return (
            <div key={c.name}>
              <button
                type="button"
                onClick={() => toggleCat(c.name)}
                className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground mb-1.5"
              >
                <span className="truncate">{c.name} ({c.items.length})</span>
                {isCollapsed ? <ChevronRight className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
              </button>
              {!isCollapsed && (
                <div className="grid grid-cols-2 gap-1.5">
                  {c.items.map((it) => (
                    <div
                      key={it.type}
                      draggable
                      onDragStart={(e) => { e.dataTransfer.setData("widget-type", it.type); e.dataTransfer.effectAllowed = "copy"; }}
                      className="flex items-center gap-1.5 px-2 py-1.5 rounded-md border border-border bg-card hover:border-primary hover:bg-primary/5 cursor-grab active:cursor-grabbing text-xs"
                      title={`Drag "${it.label}" onto the canvas`}
                    >
                      <it.icon className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span className="truncate">{it.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {cats.length === 0 && <p className="text-xs text-muted-foreground text-center py-6">No widgets match.</p>}
      </div>
      <p className="p-2 text-[11px] text-muted-foreground border-t border-border">Drag any widget onto the canvas.</p>
    </div>
  );
}
