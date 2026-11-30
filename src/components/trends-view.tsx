"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, Loader2, RefreshCw, TrendingUp } from "lucide-react";
import { Menu } from "@base-ui/react/menu";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { DAY_BOUNDARY_LABEL, STATS_SCOPES, type IncreaseKind, type StatsScope } from "@/lib/daily-stats";
import { groupByWeek, weekLabel } from "@/lib/weeks";
import {
  isWeekPlanDone,
  TABLE_PAGE_DAYS,
  weekPlanPeople,
  type TrendMetric,
  type TrendRow,
  type TrendRowsByScope,
  type TrendsPageResponse,
  type WeekPlans,
  type WeekPlanItem,
  type WeekPlanKind,
} from "@/lib/trends";
import { AB_STATUS_OPTIONS, STATUS_OPTIONS, placementShortLabel } from "@/lib/constants";
import { ScopeToggle } from "@/components/scope-toggle";
import { getHolidayName } from "@/lib/holidays";

const KIND_LABEL: Record<IncreaseKind, string> = { new: "新規", inflow: "流入" };

// 系列の色。案件全体＝sky、要求定義＝amber（要求定義ページの残数の色と同じ）
const SERIES = {
  backlog: { label: "未完了案件", color: "#0ea5e9", cellClass: "text-sky-600" },
  requirement: { label: "要求定義未完了", color: "#f59e0b", cellClass: "text-amber-600" },
} as const;

const mmdd = (date: string) => date.slice(5).replace("-", "/");

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

// 表の日付行に添える曜日と、土日祝かどうか（土日祝は行をグレーにする）
function dayInfo(date: string): { weekday: string; holiday: string | undefined; isOff: boolean } {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const holiday = getHolidayName(date);
  return { weekday: WEEKDAYS[dow], holiday, isOff: dow === 0 || dow === 6 || holiday !== undefined };
}

// 週次の1点。未完了数はその週の最後の日の値、完了数はその週の合計
type WeekPoint = {
  weekStart: string;
  partial: boolean; // 最新の週（集計途中）
  lastDate: string; // 未完了数を取った日
  backlogTotal: number | null;
  requirementTotal: number | null;
  backlogDone: number;
  requirementDone: number;
};

function toWeeks(rows: TrendRow[]): WeekPoint[] {
  return groupByWeek(rows).map((w) => {
    const last = [...w.rows].reverse().find((r) => r.backlog || r.requirement) ?? null;
    const sum = (pick: (r: TrendRow) => TrendMetric | null) =>
      w.rows.reduce((acc, r) => {
        const m = pick(r);
        return acc + (m && !m.isBaseline ? m.published : 0);
      }, 0);
    return {
      weekStart: w.weekStart,
      partial: w.partial,
      lastDate: last?.date ?? w.weekStart,
      backlogTotal: last?.backlog?.total ?? null,
      requirementTotal: last?.requirement?.total ?? null,
      backlogDone: sum((r) => r.backlog),
      requirementDone: sum((r) => r.requirement),
    };
  });
}

function monthAgo(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}

// 最新日まで横スクロールした状態で開く（折れ線・棒で共通）
function useScrollToEnd(dep: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [dep]);
  return ref;
}

function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-black/60">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5">
          <span
            className={cn("inline-block w-4", it.dashed ? "border-t-2 border-dashed" : "h-0.5 rounded")}
            style={it.dashed ? { borderColor: it.color } : { backgroundColor: it.color }}
          />
          {it.label}
        </span>
      ))}
    </div>
  );
}

function YAxis({ ticks, y, height, pad }: { ticks: number[]; y: (v: number) => number; height: number; pad: { top: number }; }) {
  const axisW = 32;
  return (
    <svg width={axisW} height={height} className="shrink-0 bg-white">
      {ticks.map((v, idx) => (
        <text key={idx} x={axisW - 6} y={y(v) + 3} textAnchor="end" className="fill-slate-400 text-[10px]">
          {Math.round(v)}
        </text>
      ))}
      <line x1={axisW - 1} y1={pad.top} x2={axisW - 1} y2={y(0)} stroke="#e2e8f0" strokeWidth={1} />
    </svg>
  );
}

// 未完了数の折れ線（週次。各週の最後の日の値。案件全体と要求定義を同じ軸に重ねる）
function RemainingChart({ weeks }: { weeks: WeekPoint[] }) {
  const ref = useScrollToEnd(weeks.length);
  if (weeks.length === 0) return null;

  const pad = { top: 16, right: 16, bottom: 28, left: 16 };
  const stepX = 48;
  const innerW = Math.max((weeks.length - 1) * stepX, stepX);
  const innerH = 140;
  const width = pad.left + innerW + pad.right;
  const height = pad.top + innerH + pad.bottom;
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.backlogTotal ?? 0, w.requirementTotal ?? 0)));
  const x = (i: number) => pad.left + (weeks.length === 1 ? innerW / 2 : (i / (weeks.length - 1)) * innerW);
  const y = (v: number) => pad.top + innerH - (v / max) * innerH;
  const ticks = [0, max / 2, max];
  const line = (pick: (w: WeekPoint) => number | null) =>
    weeks
      .map((w, i) => {
        const v = pick(w);
        return v === null ? null : `${x(i)},${y(v)}`;
      })
      .filter((p): p is string => p !== null)
      .join(" ");

  return (
    <div>
      <Legend items={[SERIES.backlog, SERIES.requirement]} />
      <div className="flex">
        <YAxis ticks={ticks} y={y} height={height} pad={pad} />
        <div ref={ref} className="min-w-0 flex-1 overflow-x-auto">
          <svg width={width} height={height}>
            {ticks.map((v, idx) => (
              <line key={idx} x1={0} y1={y(v)} x2={width} y2={y(v)} stroke="#e2e8f0" strokeWidth={1} />
            ))}
            <polyline points={line((w) => w.backlogTotal)} fill="none" stroke={SERIES.backlog.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            <polyline points={line((w) => w.requirementTotal)} fill="none" stroke={SERIES.requirement.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {weeks.map((w, i) => (
              <g key={w.weekStart}>
                <title>{`${weekLabel(w.weekStart)}週（${mmdd(w.lastDate)}時点${w.partial ? "・集計中" : ""}）  未完了 ${w.backlogTotal ?? "—"} / 要求定義未完了 ${w.requirementTotal ?? "—"}`}</title>
                <rect x={x(i) - stepX / 2} y={pad.top} width={stepX} height={innerH} fill="transparent" />
                {w.backlogTotal !== null && <circle cx={x(i)} cy={y(w.backlogTotal)} r={3} fill={SERIES.backlog.color} fillOpacity={w.partial ? 0.5 : 1} />}
                {w.requirementTotal !== null && <circle cx={x(i)} cy={y(w.requirementTotal)} r={3} fill={SERIES.requirement.color} fillOpacity={w.partial ? 0.5 : 1} />}
                <text x={x(i)} y={height - 8} textAnchor="middle" className="fill-slate-400 text-[10px]">
                  {weekLabel(w.weekStart)}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

// 週別の完了数の棒（案件全体の完了と要求定義完了を週ごとに並べる。最新の週は集計途中なので薄く）
function CompletedChart({ weeks }: { weeks: WeekPoint[] }) {
  const ref = useScrollToEnd(weeks.length);
  if (weeks.length === 0) return null;

  const pad = { top: 18, right: 12, bottom: 28, left: 12 };
  const stepX = 48;
  const barW = 14;
  const innerH = 120;
  const width = pad.left + weeks.length * stepX + pad.right;
  const height = pad.top + innerH + pad.bottom;
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.backlogDone, w.requirementDone)));
  const y = (v: number) => pad.top + innerH - (v / max) * innerH;
  const ticks = [0, max / 2, max];
  const bar = (i: number, slot: 0 | 1, v: number, color: string, partial: boolean) => {
    const x = pad.left + i * stepX + (stepX - barW * 2 - 2) / 2 + slot * (barW + 2);
    return (
      <>
        {v > 0 && <rect x={x} y={y(v)} width={barW} height={pad.top + innerH - y(v)} rx={3} fill={color} fillOpacity={partial ? 0.4 : 0.85} />}
        <text x={x + barW / 2} y={y(v) - 4} textAnchor="middle" className={cn("text-[10px]", v > 0 ? "fill-slate-600" : "fill-slate-300")}>
          {v}
        </text>
      </>
    );
  };

  return (
    <div>
      <Legend items={[{ label: "完了（全案件）", color: SERIES.backlog.color }, { label: "要求定義完了", color: SERIES.requirement.color }]} />
      <div className="flex">
        <YAxis ticks={ticks} y={y} height={height} pad={pad} />
        <div ref={ref} className="min-w-0 flex-1 overflow-x-auto">
          <svg width={width} height={height}>
            {ticks.map((v, idx) => (
              <line key={idx} x1={0} y1={y(v)} x2={width} y2={y(v)} stroke="#e2e8f0" strokeWidth={1} />
            ))}
            {weeks.map((w, i) => (
              <g key={w.weekStart}>
                <title>{`${weekLabel(w.weekStart)}週${w.partial ? "（集計中）" : ""}  完了 ${w.backlogDone} / 要求定義完了 ${w.requirementDone}`}</title>
                <rect x={pad.left + i * stepX} y={pad.top} width={stepX} height={innerH} fill="transparent" />
                {bar(i, 0, w.backlogDone, SERIES.backlog.color, w.partial)}
                {bar(i, 1, w.requirementDone, SERIES.requirement.color, w.partial)}
                <text x={pad.left + i * stepX + stepX / 2} y={height - 8} textAnchor="middle" className="fill-slate-400 text-[10px]">
                  {weekLabel(w.weekStart)}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

function SummaryCard({ label, value, accent, sub }: { label: string; value: string; accent: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
      <div className="text-[11px] text-white/50">{label}</div>
      <div className={cn("mt-0.5 text-2xl font-semibold tabular-nums", accent)}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-white/40">{sub}</div>}
    </div>
  );
}

// その日（10:30 の定期スナップショット〜翌日の定期）の数。集計の無い日は — を出す。
// 1件以上あればホバー（キーボードではフォーカス）で、どの施策かを吹き出しで出す。
function DeltaCell({ m, pick, tone }: { m: TrendMetric | null; pick: "published" | "increase"; tone: "good" | "bad" }) {
  if (!m || m.isBaseline) return <td className="px-3 py-2 text-right text-black/25">—</td>;
  const v = m[pick];
  const items: { title: string; tag?: string }[] =
    pick === "published"
      ? m.publishedTitles.map((title) => ({ title }))
      : m.increasedItems.map((it) => ({ title: it.title, tag: KIND_LABEL[it.kind] }));
  const colorClass = v === 0 ? "text-black/25" : tone === "good" ? "text-emerald-600" : "text-rose-500";
  if (items.length === 0) {
    // ホバーのあるセルはボタンに px-1 が付くので、無いセルも同じ幅の余白を入れて数字の位置を揃える
    return (
      <td className={cn("px-3 py-2 text-right tabular-nums", colorClass)}>
        <span className="inline-block px-1">{v}</span>
      </td>
    );
  }
  return (
    <td className={cn("px-3 py-2 text-right tabular-nums", colorClass)}>
      <span className="group relative inline-block">
        <button
          type="button"
          className="cursor-help rounded px-1 underline decoration-dotted underline-offset-4 hover:bg-black/5 focus:bg-black/5 focus:outline-none"
          aria-label={`${pick === "published" ? "完了した" : "増えた"}施策 ${items.length}件を表示`}
        >
          {v}
        </button>
        <div
          role="tooltip"
          className="pointer-events-none invisible absolute right-0 top-full z-10 mt-1 w-72 rounded-lg border border-black/10 bg-white p-2 text-left text-xs font-normal normal-nums text-black/80 opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
        >
          <div className="mb-1 text-[11px] text-black/50">
            {pick === "published" ? "この日に完了した施策" : "この日に増えた施策"}
          </div>
          <ul className="max-h-56 space-y-1 overflow-y-auto">
            {items.map((it, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <span className="shrink-0 text-black/40" aria-hidden="true">・</span>
                {it.tag && (
                  <span className="shrink-0 rounded bg-rose-50 px-1 py-0.5 text-[10px] text-rose-600">{it.tag}</span>
                )}
                <span className="break-words">{it.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </span>
    </td>
  );
}

// 予定の行のステータス。押すと選択肢が開き、選ぶとその場で施策のステータスを書き換える
function StatusMenu({
  status,
  options,
  saving,
  onChange,
  className,
  children,
}: {
  status: string;
  options: readonly string[];
  saving: boolean;
  onChange: (status: string) => void;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        disabled={saving}
        title="ステータスを変更"
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] outline-none transition-opacity hover:opacity-75 focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-50",
          className
        )}
      >
        {children}
        {saving ? <Loader2 size={10} className="animate-spin" /> : <ChevronDown size={10} />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-[60]">
          <Menu.Popup
            className="min-w-[120px] overflow-y-auto overscroll-contain rounded-lg bg-white py-1 shadow-lg ring-1 ring-black/10"
            style={{ maxHeight: "min(24rem, var(--available-height))" }}
          >
            {options.map((opt) => (
              <Menu.Item
                key={opt}
                className={cn(
                  "cursor-default select-none px-3 py-1.5 text-xs text-slate-700 outline-none data-highlighted:bg-gray-100 data-highlighted:text-slate-900",
                  opt === status && "bg-gray-50 font-semibold"
                )}
                onClick={() => {
                  if (opt !== status) onChange(opt);
                }}
              >
                {opt}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

// ある週の予定の1かたまり（完了予定 / 要求定義完了予定）。済んだ施策は「済」を付けて薄くする
function WeekPlanList({
  week,
  kind,
  title,
  dateLabel,
  items,
  extraItems,
  extraTitle,
  today,
  accentClass,
  savingIds,
  onStatusChange,
}: {
  week: string; // 今週 / 先週 / 来週
  kind: WeekPlanKind; // 担当者の出し方が変わる（完了予定＝ディレクター/エンジニア、要求定義＝ディレクターのみ）
  title: string;
  dateLabel: string;
  items: WeekPlanItem[];
  // 予定には入っていないが、その週に済んだもの（日付は済んだ日）。渡さなければ欄ごと出さない
  extraItems?: WeekPlanItem[];
  extraTitle: string; // 完了 / 要求定義完了
  today: string;
  accentClass: string;
  savingIds: ReadonlySet<string>;
  onStatusChange: (id: string, status: string) => void;
}) {
  const doneCount = items.filter((it) => it.done).length;
  const row = (it: WeekPlanItem) => {
    const day = dayInfo(it.date);
    const overdue = !it.done && it.date < today;
    return (
      <li key={it.id} className="flex items-start gap-2 py-1.5">
        <span className={cn("w-16 shrink-0 tabular-nums", overdue ? "font-medium text-rose-500" : "text-black/55")}>
          {mmdd(it.date)}
          <span className="ml-0.5 text-[11px]">({day.weekday})</span>
        </span>
        <Link
          href={`/projects/${it.id}`}
          className={cn("min-w-0 flex-1 break-words underline-offset-2 hover:underline", it.done ? "text-black/40" : "text-foreground")}
        >
          {it.title}
          {it.tentative && <span className="ml-1 text-[11px] text-black/40">（仮）</span>}
        </Link>
        {weekPlanPeople(it, kind) && (
          <span className="shrink-0 text-[11px] text-black/45" title={kind === "release" ? "ディレクター/エンジニア" : "ディレクター"}>
            {weekPlanPeople(it, kind)}
          </span>
        )}
        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
          {placementShortLabel(it.placement)}
        </span>
        <StatusMenu
          status={it.status}
          options={it.placement === "ab" ? AB_STATUS_OPTIONS : STATUS_OPTIONS}
          saving={savingIds.has(it.id)}
          onChange={(v) => onStatusChange(it.id, v)}
          className={it.done ? "bg-emerald-50 text-emerald-700" : overdue ? "bg-rose-50 text-rose-600" : "bg-slate-100 text-slate-600"}
        >
          {it.done ? `済・${it.status}` : it.status}
        </StatusMenu>
      </li>
    );
  };
  return (
    <div className="min-w-0 flex-1 p-4">
      <div className="mb-2 flex items-baseline gap-2 text-xs">
        <span className={cn("font-medium", accentClass)}>{week}の{title}</span>
        <span className="tabular-nums text-black/50">
          {items.length}件{items.length > 0 && `（うち済 ${doneCount}）`}
        </span>
        <span className="text-[11px] text-black/40">{dateLabel}が{week}の施策</span>
      </div>
      {items.length === 0 ? (
        <div className="py-3 text-xs text-black/35">{week}の予定はありません</div>
      ) : (
        <ul className="divide-y divide-black/5 text-sm">{items.map(row)}</ul>
      )}
      {extraItems && (
        <div className="mt-3 border-t border-dashed border-black/10 pt-3">
          <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs">
            <span className="font-medium text-black/60">予定外で{week}に{extraTitle}</span>
            <span className="tabular-nums text-black/50">{extraItems.length}件</span>
            <span className="text-[11px] text-black/40">
              {dateLabel}が{week}ではない施策。日付は済んだ日（定期記録・手動更新の時点まで）
            </span>
          </div>
          {extraItems.length === 0 ? (
            <div className="py-2 text-xs text-black/35">ありません</div>
          ) : (
            <ul className="divide-y divide-black/5 text-sm">{extraItems.map(row)}</ul>
          )}
        </div>
      )}
    </div>
  );
}

export function TrendsView({
  rowsByScope,
  initialTableRowsByScope,
  initialTableFrom,
  weekPlans,
}: {
  // 数字だけの全期間（グラフ・サマリー用）
  rowsByScope: TrendRowsByScope;
  // 施策名込みの直近ぶん（表用）。「もっと見る」で /api/trends から古い日を足していく
  initialTableRowsByScope: TrendRowsByScope;
  // 表に読み込み済みの最古の日付（これより前が未読）。null は全期間読み込み済み
  initialTableFrom: string | null;
  // 今週（月〜日）に公開目安・要求定義期日がある施策。表の下に出す
  weekPlans: WeekPlans;
}) {
  const [scope, setScope] = useState<StatsScope>("all");
  const rows = useMemo(() => rowsByScope[scope] ?? [], [rowsByScope, scope]);
  const scopeLabel = STATS_SCOPES.find((s) => s.value === scope)?.label ?? "全体";

  // 表の行（全スコープぶん。日付は全スコープ共通なので読み込み位置は1つで持つ）
  const [tableRowsByScope, setTableRowsByScope] = useState(initialTableRowsByScope);
  const [tableFrom, setTableFrom] = useState(initialTableFrom);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const firstDate = rowsByScope.all[0]?.date ?? null;
  const hasMore = tableFrom !== null && firstDate !== null && firstDate < tableFrom;

  const loadMore = async () => {
    if (!tableFrom || loadingMore) return;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/trends?before=${tableFrom}&days=${TABLE_PAGE_DAYS}`);
      if (!res.ok) throw new Error(`読み込みに失敗しました（${res.status}）`);
      const body = (await res.json()) as TrendsPageResponse;
      setTableRowsByScope((prev) => {
        const next = { ...prev };
        for (const s of STATS_SCOPES) {
          // 古い日付を手前に足す（API は昇順で返す）
          next[s.value] = [...(body.rows[s.value] ?? []), ...(prev[s.value] ?? [])];
        }
        return next;
      });
      setTableFrom(body.from);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMore(false);
    }
  };

  // 手動更新。今の状態でスナップショットを撮り、今日の行を作り直してから読み直す
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshNow = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetch("/api/trends/refresh", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `更新に失敗しました（${res.status}）`);
      }
      window.location.reload();
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : "更新に失敗しました");
      setRefreshing(false);
    }
  };

  // 現在値と直近1か月（最新日の1か月前の翌日〜最新日）の完了数
  const summary = useMemo(() => {
    const latest = rows[rows.length - 1];
    if (!latest) return null;
    const since = monthAgo(latest.date);
    const window = rows.filter((r) => r.date > since);
    const sum = (pick: (r: TrendRow) => TrendMetric | null) =>
      window.reduce((acc, r) => {
        const m = pick(r);
        return acc + (m && !m.isBaseline ? m.published : 0);
      }, 0);
    return {
      backlogTotal: latest.backlog?.total,
      requirementTotal: latest.requirement?.total,
      backlogDone: sum((r) => r.backlog),
      requirementDone: sum((r) => r.requirement),
      period: `${mmdd(window[0]?.date ?? latest.date)}〜${mmdd(latest.date)}`,
    };
  }, [rows]);

  // 表は新しい日が上
  const desc = useMemo(() => [...(tableRowsByScope[scope] ?? [])].reverse(), [tableRowsByScope, scope]);
  const weeks = useMemo(() => toWeeks(rows), [rows]);
  // 予定の表の中で変えたステータス。読み込み時の値に上書きして見せる（同じ施策が複数の枠に出ても揃う）
  const [statusOverrides, setStatusOverrides] = useState<Record<string, string>>({});
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());
  const changeStatus = async (id: string, status: string) => {
    setSavingIds((prev) => new Set(prev).add(id));
    const { error } = await createClient().from("projects").update({ status } as never).eq("id", id);
    setSavingIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (error) {
      console.error("ステータスの更新に失敗", { id, status, error });
      alert(`保存できませんでした: ${error.message}`);
      return;
    }
    setStatusOverrides((prev) => ({ ...prev, [id]: status }));
  };
  // 週の予定も上のトグル（全体／投資／改善／プチ改善）で絞る。今週の下に先週・来週を並べる
  const weekItems = (items: WeekPlanItem[], kind: WeekPlanKind) =>
    items
      .filter((it) => scope === "all" || it.placement === scope)
      .map((it) => {
        const status = statusOverrides[it.id];
        return status === undefined ? it : { ...it, status, done: isWeekPlanDone(kind, status) };
      });
  const weekSections = [
    { label: "今週", plan: weekPlans.current, showExtra: true, note: "今の施策の日付で出す（毎朝の集計ではなく開いた時点）。赤は日付を過ぎて未済。ステータスは押して変更できる" },
    { label: "先週", plan: weekPlans.prev, showExtra: true, note: "赤は済んでいないまま週を越したもの" },
    { label: "来週", plan: weekPlans.next, showExtra: false, note: "" },
  ];
  const thead = "border-b border-black/5 text-left text-[11px] font-medium text-black/60";

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp size={16} className="text-sky-400" />
          <h2 className="text-sm font-medium text-white">推移</h2>
          <span className="text-xs text-white/40">1 日は毎朝 {DAY_BOUNDARY_LABEL} の定期記録で区切る（それまでの変更は前日分）。今日の行は途中経過</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {refreshError && <span className="text-xs text-rose-300">{refreshError}</span>}
          <button
            onClick={refreshNow}
            disabled={refreshing}
            title="今の施策の状態でスナップショットを撮り、今日の行（朝の定期記録より前は前日の行）を更新する"
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-white/15 bg-white/10 px-2.5 text-xs text-white/80 transition-colors hover:bg-white/15 disabled:opacity-50"
          >
            {refreshing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {refreshing ? "更新中..." : "今の状態で更新"}
          </button>
          <ScopeToggle value={scope} onChange={setScope} />
        </div>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SummaryCard label={`未完了案件（${scopeLabel}）`} value={summary.backlogTotal === undefined ? "—" : `${summary.backlogTotal}`} accent="text-sky-300" sub="status が完了以外" />
          <SummaryCard label="直近1か月の完了" value={`${summary.backlogDone}`} accent="text-emerald-300" sub={summary.period} />
          <SummaryCard label={`要求定義未完了（${scopeLabel}）`} value={summary.requirementTotal === undefined ? "—" : `${summary.requirementTotal}`} accent="text-amber-300" sub="未着手・調査・要求定義" />
          <SummaryCard label="直近1か月の要求定義完了" value={`${summary.requirementDone}`} accent="text-emerald-300" sub={summary.period} />
        </div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-white/10 bg-white/5 py-16 text-center text-sm text-white/50">
          集計がまだありません。日次スナップショット後、または /api/backlog-stats/backfill と /api/requirement-stats/backfill の実行後にここに表示されます。
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-black/5 bg-white p-4">
            <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-xs">
              <span className="font-medium text-black/60">未完了数の推移（週次・月曜始まり）</span>
              <span className="text-[11px] text-black/40">各週の終わり（翌月曜 {DAY_BOUNDARY_LABEL} の定期記録）時点の件数。最新の週は集計途中</span>
            </div>
            <RemainingChart weeks={weeks} />
          </div>
          <div className="rounded-xl border border-black/5 bg-white p-4">
            <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-xs">
              <span className="font-medium text-black/60">週別の完了数（月曜始まり）</span>
              <span className="text-[11px] text-black/40">週内に完了した数の合計。月曜 {DAY_BOUNDARY_LABEL} までの完了は前の週に入る。最新の週は集計途中（薄い棒）</span>
            </div>
            <CompletedChart weeks={weeks} />
          </div>

          {/* 吹き出し（ホバーの施策名）が端の行で切れないよう overflow は隠さない */}
          <div className="rounded-xl border border-black/5 bg-white">
            <table className="w-full text-sm">
              <thead>
                <tr className={thead}>
                  <th rowSpan={2} className="px-3 py-2 align-bottom">日付</th>
                  <th colSpan={3} className="border-l border-black/5 px-3 pt-2 text-center text-sky-700">未完了案件</th>
                  <th colSpan={3} className="border-l border-black/5 px-3 pt-2 text-center text-amber-700">要求定義</th>
                </tr>
                <tr className={thead}>
                  <th className="w-24 border-l border-black/5 px-3 pb-2 text-right">未完了案件数</th>
                  <th className="w-28 px-3 pb-2 text-right font-normal">完了した数</th>
                  <th className="w-28 px-3 pb-2 text-right font-normal">増えた数</th>
                  <th className="w-24 border-l border-black/5 px-3 pb-2 text-right">未完了案件数</th>
                  <th className="w-28 px-3 pb-2 text-right font-normal">完了した数</th>
                  <th className="w-28 px-3 pb-2 text-right font-normal">増えた数</th>
                </tr>
              </thead>
              <tbody>
                {desc.map((r) => {
                  const day = dayInfo(r.date);
                  return (
                  <tr key={r.date} className={cn("border-b border-black/5", day.isOff && "bg-slate-100")}>
                    <td className="px-3 py-2 font-medium text-foreground" title={day.holiday}>
                      {r.date}
                      <span className="ml-1 text-black/45">({day.weekday})</span>
                      {(r.backlog?.isBaseline || r.requirement?.isBaseline) && (
                        <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-500">基準日</span>
                      )}
                    </td>
                    <td className={cn("border-l border-black/5 px-3 py-2 text-right font-semibold tabular-nums", SERIES.backlog.cellClass)}>
                      {r.backlog?.total ?? <span className="font-normal text-black/25">—</span>}
                    </td>
                    <DeltaCell m={r.backlog} pick="published" tone="good" />
                    <DeltaCell m={r.backlog} pick="increase" tone="bad" />
                    <td className={cn("border-l border-black/5 px-3 py-2 text-right font-semibold tabular-nums", SERIES.requirement.cellClass)}>
                      {r.requirement?.total ?? <span className="font-normal text-black/25">—</span>}
                    </td>
                    <DeltaCell m={r.requirement} pick="published" tone="good" />
                    <DeltaCell m={r.requirement} pick="increase" tone="bad" />
                  </tr>
                  );
                })}
              </tbody>
            </table>
            {/* 古い日付は TABLE_PAGE_DAYS 日ずつ足す（施策名込みの行は重いので最初は直近だけ） */}
            {(hasMore || loadError) && (
              <div className="flex items-center justify-center gap-3 border-t border-black/5 px-3 py-2">
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1 rounded-md border border-black/10 px-3 py-1 text-xs text-black/60 transition-colors hover:bg-black/5 disabled:opacity-50"
                >
                  {loadingMore ? <Loader2 size={13} className="animate-spin" /> : <ChevronDown size={13} />}
                  もっと見る（さらに{TABLE_PAGE_DAYS}日）
                </button>
                {loadError && <span className="text-xs text-rose-500">{loadError}</span>}
              </div>
            )}
          </div>

          {weekSections.map(({ label, plan, note, showExtra }) => (
            <div key={label} className="rounded-xl border border-black/5 bg-white">
              <div className="flex flex-wrap items-baseline gap-x-3 border-b border-black/5 px-4 py-2 text-xs">
                <span className="font-medium text-black/60">
                  {label}の予定（{mmdd(plan.weekStart)}〜{mmdd(plan.weekEnd)}・{scopeLabel}）
                </span>
                {note && <span className="text-[11px] text-black/40">{note}</span>}
              </div>
              <div className="flex flex-col divide-y divide-black/5 lg:flex-row lg:divide-x lg:divide-y-0">
                <WeekPlanList week={label} kind="release" title="完了予定" dateLabel="公開目安" items={weekItems(plan.release, "release")} extraItems={showExtra ? weekItems(plan.releaseExtra, "release") : undefined} extraTitle="完了" today={plan.today} accentClass="text-sky-700" savingIds={savingIds} onStatusChange={changeStatus} />
                <WeekPlanList week={label} kind="requirement" title="要求定義完了予定" dateLabel="要求定義期日" items={weekItems(plan.requirement, "requirement")} extraItems={showExtra ? weekItems(plan.requirementExtra, "requirement") : undefined} extraTitle="要求定義完了" today={plan.today} accentClass="text-amber-700" savingIds={savingIds} onStatusChange={changeStatus} />
              </div>
            </div>
          ))}

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-white/50">
            <span>どの施策が増減したかの明細:</span>
            <Link href="/requirement" className="underline-offset-2 hover:text-white/80 hover:underline">要求定義</Link>
            <Link href="/improvement" className="underline-offset-2 hover:text-white/80 hover:underline">改善</Link>
            <Link href="/petit-improvement" className="underline-offset-2 hover:text-white/80 hover:underline">プチ改善</Link>
          </div>
        </>
      )}
    </div>
  );
}
