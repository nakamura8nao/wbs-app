// 推移ページ（/trends）の共有ロジック。ページ・API・ビューから使う純粋モジュール（DB アクセスは trends-query.ts）。
//
// 表は日付が増え続けるので、施策名（increased_items / decreased_items の JSON）込みの行は
// 直近 TABLE_PAGE_DAYS 日だけ読み、「もっと見る」で TABLE_PAGE_DAYS 日ずつ足す。
// グラフとサマリーは数字だけの軽い行を全期間読む。

import type { DailyStatRow, IncreaseKind, StatsScope } from "@/lib/daily-stats";
import { isPastRequirement, isReleased, STATS_SCOPES } from "@/lib/daily-stats";
import { placementOf, type Placement } from "@/lib/constants";
import { addDays, weekStartOf } from "@/lib/weeks";

// 表を一度に出す日数（初期表示と「もっと見る」1回ぶん）
export const TABLE_PAGE_DAYS = 30;

export type TrendMetric = {
  total: number; // その日終わりの未完了数
  published: number; // その日（定期スナップショット〜翌日の定期）に完了した数
  increase: number; // その日に増えた数
  isBaseline: boolean; // 旧集計の名残。今の集計では常に false
  publishedTitles: string[]; // 完了した施策名（ホバーで出す。軽い行では空）
  increasedItems: { title: string; kind: IncreaseKind }[]; // 増えた施策名と区分（新規／流入。軽い行では空）
};

export type TrendRow = {
  date: string; // YYYY-MM-DD
  backlog: TrendMetric | null; // 全案件の集計。無い日は null（バックフィル前など）
  requirement: TrendMetric | null; // 要求定義の集計
};

export type TrendRowsByScope = Record<StatsScope, TrendRow[]>;

// 数字だけの列（グラフ・サマリー用。全期間読む）
export const TREND_LIGHT_COLUMNS = "scope, stat_date, total, published, increase, is_baseline";
// 施策名込み（表用。直近だけ読む）
export const TREND_FULL_COLUMNS = `${TREND_LIGHT_COLUMNS}, increased_items, decreased_items`;

// 集計行 → 推移ページの1指標。items が無い（軽い行）ときは空配列
export function toMetric(r: DailyStatRow): TrendMetric {
  return {
    total: r.total,
    published: r.published,
    increase: r.increase,
    isBaseline: r.is_baseline,
    // 完了した施策＝減少のうち published（置き場所そのままで完了になった）
    publishedTitles: (r.decreased_items ?? [])
      .filter((it) => it.reason === "published")
      .map((it) => it.title),
    increasedItems: (r.increased_items ?? []).map((it) => ({ title: it.title, kind: it.kind })),
  };
}

// 全案件と要求定義の集計行を、スコープごとに日付でつき合わせて日付昇順に並べる
export function buildRowsByScope(backlogRows: unknown[], requirementRows: unknown[]): TrendRowsByScope {
  const byScope = new Map<StatsScope, Map<string, TrendRow>>(
    STATS_SCOPES.map((s) => [s.value, new Map()])
  );
  const put = (raw: unknown, key: "backlog" | "requirement") => {
    const r = raw as DailyStatRow;
    const scope = (r.scope ?? "all") as StatsScope;
    const dates = byScope.get(scope);
    if (!dates) return;
    const row = dates.get(r.stat_date) ?? { date: r.stat_date, backlog: null, requirement: null };
    row[key] = toMetric(r);
    dates.set(r.stat_date, row);
  };
  for (const r of backlogRows) put(r, "backlog");
  for (const r of requirementRows) put(r, "requirement");

  return Object.fromEntries(
    [...byScope].map(([scope, dates]) => [
      scope,
      [...dates.values()].sort((a, b) => a.date.localeCompare(b.date)),
    ])
  ) as TrendRowsByScope;
}

// YYYY-MM-DD の days 日前
export function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

// 「もっと見る」API（/api/trends）の応答
export type TrendsPageResponse = {
  rows: TrendRowsByScope; // 追加ぶん（日付昇順）
  from: string; // 読んだ範囲（from 以上 before 未満）
  before: string;
};

// ── 週の予定（表の下に 今週・先週・来週 の順で出す一覧） ─────────────────────────────
// 完了予定＝公開目安が今週の施策、要求定義完了予定＝要求定義期日が今週の施策。
// 済んだものも消さずに「済」を付けて残す（週の途中で、予定どおり進んだかを見るため）。

export type WeekPlanSource = {
  id: string;
  title: string;
  status: string;
  track: string;
  is_petit_improvement: boolean;
  is_ab_test: boolean;
  target_date: string | null;
  target_date_tentative: boolean;
  requirement_due_date: string | null;
  director?: { display_name: string } | { display_name: string }[] | null;
  engineer?: { display_name: string } | { display_name: string }[] | null;
};

export type WeekPlanItem = {
  id: string;
  title: string;
  date: string; // 予定日（公開目安 or 要求定義期日）
  tentative: boolean; // 公開目安が仮
  status: string;
  placement: Placement;
  director: string | null;
  engineer: string | null;
  done: boolean; // もう済んだ（完了 / 要求定義より先へ進んだ）
};

export type WeekPlan = {
  today: string;
  weekStart: string; // 月曜
  weekEnd: string; // 日曜
  release: WeekPlanItem[]; // 今週の完了予定
  requirement: WeekPlanItem[]; // 今週の要求定義完了予定
  // 予定には入っていないが、その週に済んだもの（date は済んだ日）。attachUnplannedDone で埋める
  releaseExtra: WeekPlanItem[];
  requirementExtra: WeekPlanItem[];
};

// 先週・今週・来週の3週ぶん
export type WeekPlans = { prev: WeekPlan; current: WeekPlan; next: WeekPlan };

export function buildWeekPlans(projects: WeekPlanSource[], today: string): WeekPlans {
  return {
    prev: buildWeekPlan(projects, today, -1),
    current: buildWeekPlan(projects, today, 0),
    next: buildWeekPlan(projects, today, 1),
  };
}

// 日本時間の今日（YYYY-MM-DD）
export function todayJst(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// 予定が済んだかどうか。完了予定＝ステータスが完了か ABテスト中（isReleased）、要求定義完了予定＝要求定義より先へ進んだ。
// 画面でステータスを変えた直後の付け直しにも使う
export type WeekPlanKind = "release" | "requirement";

// 予定の行に出す担当者。
//   完了予定        : 「ディレクター名/エンジニア名」。片方だけ未設定なら — を入れ、両方未設定なら出さない
//   要求定義完了予定: ディレクター名だけ
export function weekPlanPeople(
  it: Pick<WeekPlanItem, "director" | "engineer">,
  kind: WeekPlanKind
): string | null {
  if (kind === "requirement") return it.director;
  if (!it.director && !it.engineer) return null;
  return `${it.director ?? "—"}/${it.engineer ?? "—"}`;
}

export function isWeekPlanDone(kind: WeekPlanKind, status: string): boolean {
  return kind === "release" ? isReleased(status) : isPastRequirement(status);
}

// weekOffset: 0＝今週、-1＝先週、1＝来週
export function buildWeekPlan(projects: WeekPlanSource[], today: string, weekOffset = 0): WeekPlan {
  const weekStart = addDays(weekStartOf(today), weekOffset * 7);
  const weekEnd = addDays(weekStart, 6);
  const inWeek = (d: string | null): d is string => d !== null && d >= weekStart && d <= weekEnd;
  const item = (p: WeekPlanSource, date: string, tentative: boolean, done: boolean): WeekPlanItem => {
    const director = Array.isArray(p.director) ? p.director[0] : p.director;
    const engineer = Array.isArray(p.engineer) ? p.engineer[0] : p.engineer;
    return {
      id: p.id,
      title: p.title,
      date,
      tentative,
      status: p.status,
      placement: placementOf(p),
      director: director?.display_name ?? null,
      engineer: engineer?.display_name ?? null,
      done,
    };
  };
  const byDate = (a: WeekPlanItem, b: WeekPlanItem) =>
    a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "ja");

  return {
    today,
    weekStart,
    weekEnd,
    release: projects
      .filter((p) => inWeek(p.target_date))
      .map((p) => item(p, p.target_date!, p.target_date_tentative, isWeekPlanDone("release", p.status)))
      .sort(byDate),
    requirement: projects
      .filter((p) => inWeek(p.requirement_due_date))
      .map((p) => item(p, p.requirement_due_date!, false, isWeekPlanDone("requirement", p.status)))
      .sort(byDate),
    releaseExtra: [],
    requirementExtra: [],
  };
}

// 日次集計の「その日に済んだ施策」。date は集計の日付（1日の区切りは daily-stats.ts の「1日の区切り」）
export type DoneEvent = { id: string; date: string };

// 予定には入っていないが、その週に済んだ施策を各週に足す。
//   done     : 日次集計から拾った「済んだ日」（完了＝backlog の published、要求定義完了＝requirement の published）
//   projects : その施策のいまの状態（名前・担当・ステータス）
// いまは済んでいないもの（済んだあとで戻したもの）と、削除された施策は出さない。同じ施策が複数日にあれば最後の日。
export function attachUnplannedDone(
  plans: WeekPlans,
  done: Record<WeekPlanKind, DoneEvent[]>,
  projects: WeekPlanSource[]
): WeekPlans {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const extrasOf = (plan: WeekPlan, kind: WeekPlanKind): WeekPlanItem[] => {
    const planned = new Set(plan[kind].map((it) => it.id));
    const lastDate = new Map<string, string>();
    for (const e of done[kind]) {
      if (e.date < plan.weekStart || e.date > plan.weekEnd || planned.has(e.id)) continue;
      const cur = lastDate.get(e.id);
      if (!cur || e.date > cur) lastDate.set(e.id, e.date);
    }
    const items: WeekPlanItem[] = [];
    for (const [id, date] of lastDate) {
      const p = byId.get(id);
      if (!p || !isWeekPlanDone(kind, p.status)) continue;
      const director = Array.isArray(p.director) ? p.director[0] : p.director;
      const engineer = Array.isArray(p.engineer) ? p.engineer[0] : p.engineer;
      items.push({
        id,
        title: p.title,
        date,
        tentative: false,
        status: p.status,
        placement: placementOf(p),
        director: director?.display_name ?? null,
        engineer: engineer?.display_name ?? null,
        done: true,
      });
    }
    return items.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "ja"));
  };
  const withExtras = (plan: WeekPlan): WeekPlan => ({
    ...plan,
    releaseExtra: extrasOf(plan, "release"),
    requirementExtra: extrasOf(plan, "requirement"),
  });
  return { prev: withExtras(plans.prev), current: withExtras(plans.current), next: withExtras(plans.next) };
}
