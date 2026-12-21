import { useQuery } from "@tanstack/react-query"
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Box,
  Boxes,
  ChevronRight,
  Container,
  Cpu,
  Database,
  Flame,
  HardDrive,
  LayoutDashboard,
  MemoryStick,
  Network,
  Server,
  ShieldAlert,
  ShieldCheck,
  Waypoints,
} from "lucide-react"
import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { Heatmap, type HeatmapRow } from "@/components/charts/Heatmap"
import { KpiCard } from "@/components/charts/KpiCard"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorState } from "@/components/ui/error-state"
import { Meter, SplitMeter } from "@/components/ui/meter"
import { PageHeader } from "@/components/ui/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusDot } from "@/components/ui/status-dot"
import { Hint } from "@/components/ui/tooltip"
import { api, type AlertInstance, type FleetOverviewConn } from "@/lib/api"
import { summarizeFleet, useScopedInventory, utilizationTone } from "@/lib/fleet"
import { useLocale } from "@/lib/i18n"
import { cn, formatAlertValue, formatBytes, formatPercentFine, formatRelativeTime, guestUrl } from "@/lib/utils"

/**
 * Fleet Overview — the landing page of the centralized manager. Aggregated
 * KPIs across every connected Proxmox cluster/server first, then a sortable
 * per-connection comparison (with poll latency), a health matrix, and a
 * fleet-signals panel (guest mix, HA coverage, storage by type), so an admin
 * sees the whole estate at a glance and can drill into any single host.
 */

type SortKey = "name" | "nodes" | "vms" | "lxcs" | "cpu" | "memory" | "storage" | "alerts" | "latency"

const toneClass = {
  ok: "text-[var(--status-ok)]",
  warn: "text-[var(--status-warn)]",
  error: "text-[var(--status-error)]",
} as const

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
]

/** Latency tone for the poll round-trip column — generous thresholds because
 * remote sites over WAN links are the normal case here. */
function latencyTone(ms: number): "ok" | "warn" | "error" {
  if (ms >= 800) return "error"
  if (ms >= 300) return "warn"
  return "ok"
}

const ALERT_METRIC_LABELS = new Map<string, [string, string]>([
  ["node_cpu", ["Node CPU", "노드 CPU"]],
  ["node_mem", ["Node memory", "노드 메모리"]],
  ["node_disk", ["Node disk", "노드 디스크"]],
  ["guest_cpu", ["Guest CPU", "게스트 CPU"]],
  ["guest_mem", ["Guest memory", "게스트 메모리"]],
  ["storage_usage", ["Storage pool", "스토리지 풀"]],
])

export function OverviewPage() {
  const { language, t } = useLocale()
  const queryClient = useQueryClient()
  const { data: overview, isLoading, isError, refetch, isRefetching } = useQuery({
    queryKey: ["overview"],
    queryFn: () => api.get<FleetOverviewConn[]>("/overview"),
    refetchInterval: 15_000,
  })
  const totals = useMemo(() => summarizeFleet(overview), [overview])
  const clusterCount = t(`${totals.clusters} cluster${totals.clusters === 1 ? "" : "s"}`, `클러스터 ${totals.clusters}개`)
  const memoryLabel = t("Memory", "메모리")
  const storageLabel = t("Storage", "스토리지")
  const offlineLabel = t("offline", "오프라인")
  const [sortKey, setSortKey] = useState<SortKey>("cpu")
  const [sortDesc, setSortDesc] = useState(true)

  const sorted = useMemo(() => {
    const rows = [...totals.connections]
    const get = (c: FleetOverviewConn): string | number => {
      switch (sortKey) {
        case "name":
          return c.name.toLowerCase()
        case "nodes":
          return c.nodes.total
        case "vms":
          return c.vms.total + c.lxcs.total
        case "lxcs":
          return c.lxcs.total
        case "cpu":
          return c.cpu.pct
        case "memory":
          return c.memory.pct
        case "storage":
          return c.storage.pct
        case "alerts":
          return c.alerts.critical * 100 + c.alerts.warning
        case "latency":
          return c.latencyMs ?? Number.MAX_SAFE_INTEGER
      }
    }
    rows.sort((a, b) => {
      const va = get(a)
      const vb = get(b)
      if (typeof va === "string" || typeof vb === "string") {
        const cmp = String(va).localeCompare(String(vb))
        return sortDesc ? -cmp : cmp
      }
      return sortDesc ? vb - va : va - vb
    })
    return rows
  }, [totals.connections, sortKey, sortDesc])

  function sortButton(key: SortKey, label: string, align: "left" | "right" = "right") {
    const active = sortKey === key
    return (
      <button
        onClick={() => (active ? setSortDesc((d) => !d) : (setSortKey(key), setSortDesc(true)))}
        aria-label={t(
          `${label}: activate to sort${active ? (sortDesc ? ", currently descending" : ", currently ascending") : ""}`,
          `${label}: 선택하여 정렬${active ? (sortDesc ? ", 현재 내림차순" : ", 현재 오름차순") : ""}`,
        )}
        className={cn(
          "flex w-full items-center gap-1.5 uppercase transition-colors",
          align === "right" ? "justify-end" : "justify-start",
          active ? "text-[var(--text)]" : "text-[var(--text-muted)] hover:text-[var(--text)]",
        )}
      >
        {label}
        {active ? sortDesc ? <ArrowDown className="h-3 w-3 text-brand-500" /> : <ArrowUp className="h-3 w-3 text-brand-500" /> : <ArrowUpDown className="h-3 w-3 opacity-35" />}
      </button>
    )
  }

  function connectionStatus(c: FleetOverviewConn) {
    if (!c.online) return c.error ?? offlineLabel
    if (!c.cluster) return t("standalone", "독립 서버")
    return `${c.cluster.name} · ${c.cluster.quorate ? t("quorate", "쿼럼 충족") : t("NO QUORUM", "쿼럼 미충족")}`
  }

  function alertMetricLabel(metric: string) {
    const labels = ALERT_METRIC_LABELS.get(metric)
    return labels ? t(...labels) : metric
  }

  function checkedAt(iso: string) {
    const relative = formatRelativeTime(iso, language)
    return t(`checked ${relative}`, `확인 시각: ${relative}`)
  }

  // Health matrix: one row per connection, columns CPU/Memory/Storage.
  const healthRows: HeatmapRow[] = totals.connections.map((c) =>
    c.online
      ? { label: c.name, values: [c.cpu.pct, c.memory.pct, c.storage.pct] }
      : { label: c.name, values: [100, 100, 100] }, // offline = max alarm
  )

  // Storage-by-type rollup across every online connection, top 4 types shown.
  const storageByType = useMemo(() => {
    const byType = new Map<string, number>()
    for (const c of totals.online) {
      for (const [t, v] of Object.entries(c.storage.byType ?? {})) {
        if (typeof v === "number" && v > 0) byType.set(t, (byType.get(t) ?? 0) + v)
      }
    }
    const entries = [...byType.entries()].sort((a, b) => b[1] - a[1])
    const total = entries.reduce((s, [, v]) => s + v, 0)
    const segments = entries.slice(0, 4).map(([label, value], i) => ({ label, value, color: CHART_COLORS[i % CHART_COLORS.length] }))
    const rest = entries.slice(4).reduce((s, [, v]) => s + v, 0)
    if (rest > 0) segments.push({ label: t("other", "기타"), value: rest, color: "var(--text-faint)" })
    return { segments, total }
  }, [totals.online, t])

  const guestsTotal = totals.vms + totals.lxcs

  const alertTone = totals.alertsCritical > 0 ? "error" : totals.alertsWarning > 0 ? "warn" : "ok"

  // Hottest guests across the whole estate — reuses the shared 15s inventory
  // poll (same query key as the command palette and dashboard widgets), so
  // this adds no extra request.
  const { connections: invConnections, isLoading: invLoading } = useScopedInventory()
  const hotGuests = useMemo(
    () =>
      invConnections
        .flatMap((c) =>
          (c.resources ?? [])
            .filter((r) => (r.type === "qemu" || r.type === "lxc") && r.status === "running")
            .map((r) => ({
              id: r.id,
              name: r.name ?? `#${r.vmid}`,
              conn: c.name,
              connId: c.connectionId,
              vmid: r.vmid,
              isVm: r.type === "qemu",
              cpuPct: Math.min(100, (r.cpu ?? 0) * 100),
              memPct: r.maxmem ? Math.min(100, ((r.mem ?? 0) / r.maxmem) * 100) : 0,
            })),
        )
        .sort((a, b) => b.cpuPct - a.cpuPct || b.memPct - a.memPct)
        .slice(0, 5),
    [invConnections],
  )

  // Active alert instances — the same query the Alerts page uses, so the
  // overview shows what the alert rules are actually firing right now.
  const activeAlerts = useQuery({
    queryKey: ["alerts", "active"],
    queryFn: () => api.get<AlertInstance[]>("/alerts/?status=active"),
    refetchInterval: 30_000,
    retry: false,
  })
  const alerts = useMemo(
    () =>
      (activeAlerts.data ?? [])
        .slice()
        .sort((a, b) => (a.severity === "critical" ? 0 : 1) - (b.severity === "critical" ? 0 : 1))
        .slice(0, 4),
    [activeAlerts.data],
  )

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("Fleet Overview", "전체 현황")}
        description={t(
          `${totals.serversOnline}/${totals.serversTotal} Proxmox ${totals.serversTotal === 1 ? "server" : "servers"} online · ${clusterCount} · auto-refreshes every 15s`,
          `Proxmox 서버 ${totals.serversOnline}/${totals.serversTotal}대 온라인 · ${clusterCount} · 15초마다 자동 새로고침`,
        )}
        icon={Waypoints}
        onRefresh={() => {
          void queryClient.invalidateQueries({ queryKey: ["overview"] })
          void queryClient.invalidateQueries({ queryKey: ["inventory"] })
          void queryClient.invalidateQueries({ queryKey: ["alerts", "active"] })
        }}
        refreshing={isRefetching}
        actions={
          <Hint label={t("Build your own layout from these widgets", "위젯을 배치해 나만의 화면을 구성하세요")}>
            <Link to="/dashboard">
              <Button variant="secondary" size="sm" className="gap-2 shadow-xs">
                <LayoutDashboard className="h-4 w-4" /> {t("Custom dashboard", "맞춤 대시보드")}
              </Button>
            </Link>
          </Hint>
        }
      />

      {isError && <ErrorState title={t("Couldn't load the fleet overview", "전체 현황을 불러올 수 없습니다")} onRetry={refetch} />}

      {!isError && (
      <>
      {/* --- Global KPIs: two even rows of four on desktop — eight-across
              left every card too narrow for its own numbers. --- */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {isLoading ? (
          Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[92px]" />)
        ) : (
          <>
            <KpiCard label={t("Proxmox servers", "Proxmox 서버")} value={`${totals.serversOnline}`} sub={t(`of ${totals.serversTotal}`, `전체 ${totals.serversTotal}대`)} tone={totals.offline.length > 0 ? "warn" : "ok"} icon={Network} progress={totals.serversTotal ? (totals.serversOnline / totals.serversTotal) * 100 : 0} progressInvert />
            <KpiCard label={t("Nodes", "노드")} value={`${totals.nodesOnline}`} sub={t(`of ${totals.nodesTotal} · ${clusterCount}`, `전체 ${totals.nodesTotal}개 · ${clusterCount}`)} tone={totals.nodesOnline < totals.nodesTotal ? "warn" : "ok"} icon={Server} />
            <KpiCard label={t("Virtual machines", "가상 머신")} value={`${totals.vms}`} sub={t(`${totals.vmsRunning} running`, `${totals.vmsRunning}대 실행 중`)} icon={Boxes} />
            <KpiCard label={t("Containers", "컨테이너")} value={`${totals.lxcs}`} sub={t(`${totals.lxcsRunning} running`, `${totals.lxcsRunning}개 실행 중`)} icon={Container} />
            <KpiCard label="CPU" value={formatPercentFine(totals.cpuPct)} sub={t(`${totals.cores} cores`, `${totals.cores}코어`)} tone={utilizationTone(totals.cpuPct)} icon={Cpu} progress={totals.cpuPct} />
            <KpiCard label={memoryLabel} value={formatPercentFine(totals.memPct)} sub={`${formatBytes(totals.memUsed)} / ${formatBytes(totals.memTotal)}`} tone={utilizationTone(totals.memPct)} icon={MemoryStick} progress={totals.memPct} />
            <KpiCard label={storageLabel} value={formatPercentFine(totals.stoPct)} sub={`${formatBytes(totals.stoUsed)} / ${formatBytes(totals.stoTotal)}`} tone={utilizationTone(totals.stoPct)} icon={HardDrive} progress={totals.stoPct} />
            <KpiCard
              label={t("Alerts", "알림")}
              value={`${totals.alertsCritical + totals.alertsWarning}`}
              sub={t(`${totals.alertsCritical} critical · ${totals.alertsWarning} warn`, `심각 ${totals.alertsCritical}건 · 경고 ${totals.alertsWarning}건`)}
              tone={alertTone === "error" ? "error" : alertTone === "warn" ? "warn" : "ok"}
              icon={AlertTriangle}
            />
          </>
        )}
      </div>

      {/* --- Attention banner: anything unreachable, with why and when --- */}
      {!isLoading && totals.offline.length > 0 && (
        <div className="rounded-xl border border-[color-mix(in_oklab,var(--status-error)_35%,var(--border))] bg-[color-mix(in_oklab,var(--status-error)_8%,var(--bg-surface))] px-4.5 py-3.5 shadow-xs">
          <p className="flex items-center gap-2 text-sm font-medium text-[var(--status-error)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {t(
              `${totals.offline.length} connection${totals.offline.length === 1 ? "" : "s"} unreachable — the numbers above only cover what's online`,
              `접속 불가 연결 ${totals.offline.length}개 — 위 수치에는 온라인 연결만 포함됩니다`,
            )}
          </p>
          <ul className="mt-2 space-y-1">
            {totals.offline.map((c) => (
              <li key={c.connectionId} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-medium">{c.name}</span>
                <span className="font-mono text-[var(--text-muted)]">{c.host}:{c.port}</span>
                <span className="min-w-0 truncate text-[var(--status-error)]" data-tip={c.error}>{c.error ?? offlineLabel}</span>
                <span className="ml-auto shrink-0 text-[var(--text-faint)] tabular" data-tip={c.checkedAt}>{checkedAt(c.checkedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* --- Fleet resource bars: fleet total + per-connection breakdown --- */}
      <div className="grid gap-4 lg:grid-cols-3">
        <ResourceCard icon={Cpu} title="CPU" pct={totals.cpuPct} detail={t(`${totals.cores} physical cores`, `물리 코어 ${totals.cores}개`)} rows={totals.online.map((c) => ({ name: c.name, pct: c.cpu.pct, detail: `${c.cpu.usedCores.toFixed(1)} / ${c.cpu.cores}` }))} />
        <ResourceCard icon={MemoryStick} title={memoryLabel} pct={totals.memPct} detail={t(`${formatBytes(totals.memUsed)} of ${formatBytes(totals.memTotal)}`, `${formatBytes(totals.memTotal)} 중 ${formatBytes(totals.memUsed)} 사용`)} rows={totals.online.map((c) => ({ name: c.name, pct: c.memory.pct, detail: `${formatBytes(c.memory.used)} / ${formatBytes(c.memory.total)}` }))} />
        <ResourceCard icon={HardDrive} title={storageLabel} pct={totals.stoPct} detail={t(`${formatBytes(totals.stoUsed)} of ${formatBytes(totals.stoTotal)}`, `${formatBytes(totals.stoTotal)} 중 ${formatBytes(totals.stoUsed)} 사용`)} rows={totals.online.map((c) => ({ name: c.name, pct: c.storage.pct, detail: `${formatBytes(c.storage.used)} / ${formatBytes(c.storage.total)}` }))} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-3">
        {/* --- Per-connection comparison + guest/alert detail panels --- */}
        <div className="min-w-0 space-y-4 xl:col-span-2">
          <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--border)] bg-[var(--bg-muted)]/30 px-4.5 py-3">
              <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
                <Waypoints className="h-3.5 w-3.5 text-brand-500" /> {t("Cluster comparison", "클러스터 비교")}
              </p>
              <p className="text-[10px] text-[var(--text-faint)]">{t("Click a header to sort · nodes drill through to host detail", "열 제목을 클릭해 정렬 · 노드를 선택해 호스트 상세 보기")}</p>
            </div>
            {sorted.length === 0 && !isLoading ? (
              <EmptyState
                icon={Waypoints}
                title={t("No Proxmox connections yet", "아직 등록된 Proxmox 연결이 없습니다")}
                description={t("Add a host or cluster to see it compared here.", "호스트나 클러스터를 추가하면 여기에서 비교할 수 있습니다.")}
                className="rounded-none border-0"
                action={
                  <Link to="/connections">
                    <Button variant="secondary" size="sm" className="gap-2">
                      <ChevronRight className="h-3.5 w-3.5" /> {t("Add connection", "연결 추가")}
                    </Button>
                  </Link>
                }
              />
            ) : (
            <>
            {/* Below sm, a 9-column table only scrolls sideways with no way
                to see a row's numbers without dragging it into view — a
                stacked card per connection instead, matching the same
                data the table shows. */}
            <div className="space-y-2 p-3 sm:hidden">
              {sorted.map((c) => (
                <div key={c.connectionId} className="rounded-lg border border-[var(--border)] p-3 text-sm">
                  <div className="flex items-center gap-2">
                    <StatusDot status={c.online ? "ok" : "error"} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{c.name}</p>
                      <p className="truncate font-mono text-[10px] text-[var(--text-muted)]">{connectionStatus(c)}</p>
                    </div>
                    {c.online && (
                      <Link to={`/inventory?conn=${encodeURIComponent(c.connectionId)}`} aria-label={t(`Inventory for ${c.name}`, `${c.name} 인벤토리`)} className="shrink-0 text-[var(--text-muted)] hover:text-[var(--text)]">
                        <ChevronRight className="h-4 w-4" />
                      </Link>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                    <span>
                      <span className={c.nodes.online < c.nodes.total ? "text-[var(--status-warn)]" : undefined}>{c.nodes.online}</span>
                      {t(`/${c.nodes.total} nodes`, `/${c.nodes.total} 노드`)}
                    </span>
                    <span>{t(`${c.vms.total} VMs`, `VM ${c.vms.total}대`)}</span>
                    <span>{t(`${c.lxcs.total} CTs`, `CT ${c.lxcs.total}개`)}</span>
                    <span>
                      {c.alerts.critical > 0 ? (
                        <span className="font-medium text-[var(--status-error)]">{t(`${c.alerts.critical} critical`, `심각 ${c.alerts.critical}건`)}</span>
                      ) : c.alerts.warning > 0 ? (
                        <span className="text-[var(--status-warn)]">{t(`${c.alerts.warning} warning`, `경고 ${c.alerts.warning}건`)}</span>
                      ) : (
                        t("0 alerts", "알림 0건")
                      )}
                    </span>
                    {c.online && c.latencyMs !== undefined && <span className={toneClass[latencyTone(c.latencyMs)]}>{c.latencyMs} ms</span>}
                  </div>
                  {c.online && (
                    <div className="mt-2 space-y-1.5">
                      <Meter value={c.cpu.pct} size="md" showLabel label="CPU" />
                      <Meter value={c.memory.pct} size="md" showLabel label={memoryLabel} />
                      <Meter value={c.storage.pct} size="md" showLabel label={storageLabel} />
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="hidden overflow-x-auto sm:block">
              {/* min-w keeps the nine columns readable — below it the table
                  would crush its bar cells instead of scrolling. */}
              <table className="w-full min-w-[880px] text-sm">
                <thead className="border-b border-[var(--border)] bg-[var(--bg-muted)]/50">
                  <tr className="[&>th]:font-mono [&>th]:text-[11px] [&>th]:font-semibold [&>th]:uppercase [&>th]:tracking-wider [&>th]:text-[var(--text-muted)]">
                    <th className="px-4 py-2 text-left">{sortButton("name", t("Connection", "연결"), "left")}</th>
                    <th className="px-3 py-2 text-right">{sortButton("nodes", t("Nodes", "노드"))}</th>
                    <th className="px-3 py-2 text-right">{sortButton("vms", t("VMs", "VM"))}</th>
                    <th className="px-3 py-2 text-right">{sortButton("lxcs", t("CTs", "CT"))}</th>
                    <th className="w-36 px-3 py-2">{sortButton("cpu", "CPU")}</th>
                    <th className="w-36 px-3 py-2">{sortButton("memory", memoryLabel)}</th>
                    <th className="w-36 px-3 py-2">{sortButton("storage", storageLabel)}</th>
                    <th className="px-3 py-2 text-right">{sortButton("alerts", t("Alerts", "알림"))}</th>
                    <th className="px-3 py-2 text-right" data-tip={t("Round-trip time of the last fleet poll — orange at 300ms, red at 800ms", "최근 상태 조회의 왕복 시간 — 300ms부터 주황색, 800ms부터 빨간색")}>{sortButton("latency", t("Latency", "지연 시간"))}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((c) => (
                    <tr key={c.connectionId} className="border-b border-[var(--border)] last:border-0 hover:bg-[var(--bg-surface-hover)]">
                      <td className="max-w-52 px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <StatusDot status={c.online ? "ok" : "error"} />
                          <div className="min-w-0">
                            <p className="truncate font-medium">{c.name}</p>
                            <p className="truncate font-mono text-[10px] text-[var(--text-muted)]">{connectionStatus(c)}</p>
                          </div>
                          {c.online && (
                            <Link
                              to={`/inventory?conn=${encodeURIComponent(c.connectionId)}`}
                              aria-label={t(`Inventory for ${c.name}`, `${c.name} 인벤토리`)}
                              className="ml-auto shrink-0 text-[var(--text-muted)] hover:text-[var(--text)]"
                            >
                              <ChevronRight className="h-4 w-4" />
                            </Link>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular">
                        <span className={c.nodes.online < c.nodes.total ? "text-[var(--status-warn)]" : undefined}>{c.nodes.online}</span>
                        <span className="text-[var(--text-faint)]">/{c.nodes.total}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular">{c.vms.total}</td>
                      <td className="px-3 py-2.5 text-right tabular">{c.lxcs.total}</td>
                      <td className="px-3 py-2.5">{c.online ? <Meter value={c.cpu.pct} size="md" showLabel label="CPU" /> : <span className="text-xs text-[var(--text-faint)]">—</span>}</td>
                      <td className="px-3 py-2.5">{c.online ? <Meter value={c.memory.pct} size="md" showLabel label={memoryLabel} /> : <span className="text-xs text-[var(--text-faint)]">—</span>}</td>
                      <td className="px-3 py-2.5">{c.online ? <Meter value={c.storage.pct} size="md" showLabel label={storageLabel} /> : <span className="text-xs text-[var(--text-faint)]">—</span>}</td>
                      <td className="px-3 py-2.5 text-right tabular">
                        {c.alerts.critical > 0 ? (
                          <span className="font-medium text-[var(--status-error)]">{c.alerts.critical}</span>
                        ) : c.alerts.warning > 0 ? (
                          <span className="text-[var(--status-warn)]">{c.alerts.warning}</span>
                        ) : (
                          <span className="text-[var(--text-faint)]">0</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular" data-tip={t("Round-trip time of the last fleet poll", "최근 상태 조회의 왕복 시간")}>
                        {c.online && c.latencyMs !== undefined ? (
                          <span className={cn("text-xs", toneClass[latencyTone(c.latencyMs)])}>{c.latencyMs} ms</span>
                        ) : (
                          <span className="text-xs text-[var(--text-faint)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
            )}
          </div>

          {/* --- Hottest guests: the whole estate's busiest workloads, so the
                  column under the comparison table stays as tall as the
                  right rail instead of dead space. --- */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4.5 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
                <Flame className="h-3.5 w-3.5 text-brand-500" /> {t("Hottest guests", "부하가 높은 게스트")}
              </p>
              <p className="text-[10px] text-[var(--text-faint)]">{t("Busiest running guests across the fleet · live", "전체 연결에서 부하가 가장 높은 실행 중 게스트 · 실시간")}</p>
            </div>
            {invLoading ? (
              <Skeleton className="mt-3 h-24" />
            ) : hotGuests.length === 0 ? (
              <p className="py-5 text-center text-sm text-[var(--text-muted)]">{t("No running guests yet.", "실행 중인 게스트가 없습니다.")}</p>
            ) : (
              <ul className="mt-3 space-y-2.5">
                {hotGuests.map((g) => (
                  <li key={g.id} className="flex items-center gap-3 text-xs">
                    <span className="shrink-0 text-[var(--text-muted)]" data-tip={g.isVm ? t("Virtual machine", "가상 머신") : t("Container", "컨테이너")}>
                      {g.isVm ? <Box className="h-3.5 w-3.5" /> : <Container className="h-3.5 w-3.5" />}
                    </span>
                    {/* Name is the only flexible column: every other cell is a
                        fixed width, so the row shrinks by eliding the name
                        instead of pushing the page into horizontal scroll.
                        Clicking drills into the guest (deep link into
                        Inventory, detail dialog auto-opened). */}
                    <Link
                      to={guestUrl(g.connId, g.vmid, g.name)}
                      className="min-w-0 flex-1 truncate font-medium underline-offset-2 hover:text-[var(--text)] hover:underline"
                      data-tip={`${g.name} — ${g.conn}`}
                    >
                      {g.name}
                    </Link>
                    <span className="hidden w-28 shrink-0 truncate text-[10px] text-[var(--text-muted)] lg:block">{g.conn}</span>
                    <Meter value={g.cpuPct} size="md" showLabel label="CPU" className="w-32 shrink-0 sm:w-44" />
                    <span className="hidden w-16 shrink-0 text-right text-[10px] text-[var(--text-faint)] tabular sm:block" data-tip={t("Memory usage", "메모리 사용률")}>
                      {t("mem", "메모리")} {g.memPct.toFixed(0)}%
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* --- Active alerts: what the alert rules are firing right now --- */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4.5 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
                <ShieldAlert className={cn("h-3.5 w-3.5", alerts.length > 0 ? "text-[var(--status-warn)]" : "text-brand-500")} /> {t("Active alerts", "활성 알림")}
              </p>
              <Link to="/alerts" className="text-[10px] text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text)] hover:underline">
                {t("View all", "모두 보기")}
              </Link>
            </div>
            {activeAlerts.isLoading ? (
              <Skeleton className="mt-3 h-20" />
            ) : alerts.length === 0 ? (
              <p className="py-4 text-center text-sm text-[var(--text-muted)]">
                {t("No active alerts — every threshold is holding.", "활성 알림이 없습니다. 모든 지표가 정상 범위에 있습니다.")}
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {alerts.map((a) => (
                  <li key={a.id} className="flex items-center gap-2.5 text-xs">
                    <span
                      role="img"
                      className={cn("h-1.5 w-1.5 shrink-0 rounded-full", a.severity === "critical" ? "bg-[var(--status-error)]" : "bg-[var(--status-warn)]")}
                      aria-label={a.severity === "critical" ? t("critical", "심각") : a.severity === "warning" ? t("warning", "경고") : a.severity}
                    />
                    <span className="w-36 min-w-0 shrink-0 truncate font-medium" data-tip={a.resourceName}>{a.resourceName}</span>
                    <span className="hidden min-w-0 flex-1 truncate text-[10px] text-[var(--text-muted)] md:block">
                      {alertMetricLabel(a.metric)} · {a.connectionName}
                    </span>
                    <span className="ml-auto shrink-0 tabular text-[var(--text-muted)]" data-tip={t("Value vs threshold", "측정값과 임계값 비교")}>
                      {formatAlertValue(a.metric, a.value, a.threshold)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* --- Right rail: health matrix + fleet signals --- */}
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4.5 shadow-card">
            <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
              <Activity className="h-3.5 w-3.5 text-brand-500" /> {t("Fleet health matrix", "연결별 리소스 사용률")}
            </p>
            <p className="mb-3 mt-0.5 text-[10px] text-[var(--text-faint)]">{t("Utilization per connection — darker means hotter", "색이 진할수록 사용률이 높습니다")}</p>
            {isLoading ? (
              <Skeleton className="h-32" />
            ) : healthRows.length > 0 ? (
              <Heatmap rows={healthRows} columnLabels={["CPU", memoryLabel, storageLabel]} valueFormatter={(v) => `${v.toFixed(1)}%`} cellHeight={26} />
            ) : (
              <p className="pt-6 text-center text-sm text-[var(--text-muted)]">{t("Nothing to compare yet.", "아직 비교할 연결이 없습니다.")}</p>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4.5 shadow-card">
            <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
              <Boxes className="h-3.5 w-3.5 text-brand-500" /> {t("Fleet signals", "주요 지표")}
            </p>
            <p className="mt-0.5 text-[10px] text-[var(--text-faint)]">{t("Guest mix and storage shape across the whole estate", "전체 연결의 게스트 및 스토리지 구성")}</p>

            <div className="mt-3 space-y-4">
              <div>
                <p className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="text-[var(--text-muted)]">{t("Guests — running vs stopped", "게스트 상태 — 실행 중 및 중지")}</span>
                  <span className="tabular text-[var(--text-muted)]">
                    {t(`${totals.running} of ${guestsTotal} up`, `${guestsTotal}개 중 ${totals.running}개 실행 중`)}
                  </span>
                </p>
                <SplitMeter
                  total={guestsTotal}
                  segments={[
                    { label: t("running", "실행 중"), value: totals.running, color: "var(--status-ok)" },
                    { label: t("stopped", "중지됨"), value: totals.stopped, color: "var(--status-error)" },
                  ]}
                />
                <p className="mt-1.5 flex flex-wrap gap-x-3 text-[10px] text-[var(--text-muted)]">
                  <span>{t(`VM ${totals.vmsRunning}/${totals.vms} running`, `VM ${totals.vmsRunning}/${totals.vms}대 실행 중`)}</span>
                  <span>{t(`CT ${totals.lxcsRunning}/${totals.lxcs} running`, `CT ${totals.lxcsRunning}/${totals.lxcs}개 실행 중`)}</span>
                  <span>{t(`${totals.templates} template${totals.templates === 1 ? "" : "s"}`, `템플릿 ${totals.templates}개`)}</span>
                </p>
              </div>

              <div>
                <p className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="text-[var(--text-muted)]">{t("Storage by type", "유형별 스토리지")}</span>
                  <span className="tabular text-[var(--text-muted)]">{formatBytes(storageByType.total)}</span>
                </p>
                <SplitMeter total={storageByType.total} segments={storageByType.segments} formatValue={formatBytes} />
              </div>

              <div className="grid grid-cols-2 gap-2 border-t border-[var(--border)] pt-3 text-xs text-[var(--text-muted)]">
                <p className="flex items-center gap-2">
                  <ShieldCheck className={cn("h-3.5 w-3.5", totals.haGuests > 0 ? "text-[var(--status-ok)]" : undefined)} />
                  {t(`${totals.haGuests} HA-protected`, `HA 보호 ${totals.haGuests}개`)}
                </p>
                <p className="flex items-center gap-2">
                  <Server className="h-3.5 w-3.5" /> {t(`${totals.cores} cores`, `${totals.cores}코어`)}
                </p>
                <p className="flex items-center gap-2">
                  <Database className="h-3.5 w-3.5" /> {clusterCount}
                </p>
                <p className="flex items-center gap-2">
                  <AlertTriangle className={cn("h-3.5 w-3.5", totals.offline.length > 0 && "text-[var(--status-warn)]")} />
                  {t(`${totals.offline.length} unreachable`, `접속 불가 ${totals.offline.length}개`)}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
      </>
      )}
    </div>
  )
}

/** One resource family: fleet total on top, per-connection bars below. */
function ResourceCard({
  icon: Icon,
  title,
  pct,
  detail,
  rows,
}: {
  icon: typeof Cpu
  title: string
  pct: number
  detail: string
  rows: { name: string; pct: number; detail: string }[]
}) {
  const { t } = useLocale()
  const tone = utilizationTone(pct)
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4.5 shadow-card transition-colors duration-200 hover:border-[var(--border-strong)]">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-display text-xs font-semibold">
          <span className="flex h-5 w-5 items-center justify-center rounded-sm bg-[color-mix(in_oklab,var(--color-brand-500)_12%,transparent)] text-brand-500">
            <Icon className="h-3 w-3" />
          </span>
          {title}
        </p>
        <p className={cn("font-display text-lg font-semibold tabular", toneClass[tone])}>{pct.toFixed(1)}%</p>
      </div>
      <p className="mb-2.5 text-[10px] text-[var(--text-faint)] tabular">{detail}</p>
      <div className="space-y-1.5">
        {rows.length === 0 && <p className="text-xs text-[var(--text-muted)]">{t("No online connections.", "온라인 상태인 연결이 없습니다.")}</p>}
        {rows
          .slice()
          .sort((a, b) => b.pct - a.pct)
          .slice(0, 5)
          .map((r) => (
            <div key={r.name} className="flex items-center gap-2 text-xs">
              <span className="w-24 shrink-0 truncate text-[var(--text-muted)]" data-tip={r.name}>{r.name}</span>
              <Meter value={r.pct} size="md" showLabel label={t("Utilization", "사용률")} className="flex-1" />
              <span className="hidden w-28 shrink-0 text-right text-[10px] text-[var(--text-faint)] tabular sm:block lg:hidden xl:block">{r.detail}</span>
            </div>
          ))}
        {rows.length > 5 && (
          <Link to="/inventory" className="block text-[10px] text-[var(--text-faint)] underline-offset-2 hover:text-[var(--text)] hover:underline">
            {t(`+${rows.length - 5} more connections — see all in Inventory`, `외 ${rows.length - 5}개 연결 — 인벤토리에서 모두 보기`)}
          </Link>
        )}
      </div>
    </div>
  )
}
