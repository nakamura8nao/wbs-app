import type { SupabaseClient } from "@supabase/supabase-js";
import type { DecreaseItem } from "@/lib/daily-stats";
import {
  attachUnplannedDone,
  buildRowsByScope,
  buildWeekPlans,
  todayJst,
  TREND_FULL_COLUMNS,
  TREND_LIGHT_COLUMNS,
  type DoneEvent,
  type TrendRowsByScope,
  type WeekPlans,
  type WeekPlanSource,
} from "@/lib/trends";

// 推移ページの集計行の読み込み。ログインユーザーのクライアント（RLS で select のみ）で呼ぶ。

const TABLES = ["backlog_daily_stats", "requirement_daily_stats"] as const;

// 数字だけの行を全期間（グラフ・サマリー用）
export async function fetchTrendRowsLight(supabase: SupabaseClient): Promise<TrendRowsByScope> {
  const [backlog, requirement] = await Promise.all(
    TABLES.map((t) =>
      supabase.from(t).select(TREND_LIGHT_COLUMNS).order("stat_date", { ascending: true })
    )
  );
  return buildRowsByScope(backlog.data ?? [], requirement.data ?? []);
}

// 施策名込みの行を日付範囲で（表用）。from 以上 before 未満。before を省くと上限なし
export async function fetchTrendRowsFull(
  supabase: SupabaseClient,
  range: { from: string; before?: string }
): Promise<TrendRowsByScope> {
  const [backlog, requirement] = await Promise.all(
    TABLES.map((t) => {
      let q = supabase.from(t).select(TREND_FULL_COLUMNS).gte("stat_date", range.from);
      if (range.before) q = q.lt("stat_date", range.before);
      return q.order("stat_date", { ascending: true });
    })
  );
  return buildRowsByScope(backlog.data ?? [], requirement.data ?? []);
}

const WEEK_PLAN_PROJECT_COLUMNS =
  "id, title, status, track, is_petit_improvement, is_ab_test, target_date, target_date_tentative, requirement_due_date, director:members!projects_director_id_fkey(display_name), engineer:members!projects_engineer_id_fkey(display_name)";

// 先週〜来週（各 月〜日・日本時間）に公開目安か要求定義期日がある施策。表の下の「今週・先週・来週の予定」用。
// あわせて、予定には入っていないがその週に済んだ施策を日次集計から拾って足す。
export async function fetchWeekPlans(supabase: SupabaseClient): Promise<WeekPlans> {
  const empty = buildWeekPlans([], todayJst());
  const from = empty.prev.weekStart;
  const to = empty.next.weekEnd;

  // 済んだ日は日次集計の「全体」の行から拾う（完了＝backlog、要求定義完了＝requirement）
  const doneQuery = (table: (typeof TABLES)[number]) =>
    supabase
      .from(table)
      .select("stat_date, decreased_items")
      .eq("scope", "all")
      .gte("stat_date", from)
      .lte("stat_date", to);

  const [planned, backlogDone, requirementDone] = await Promise.all([
    supabase
      .from("projects")
      .select(WEEK_PLAN_PROJECT_COLUMNS)
      .or(
        `and(target_date.gte.${from},target_date.lte.${to}),and(requirement_due_date.gte.${from},requirement_due_date.lte.${to})`
      ),
    doneQuery("backlog_daily_stats"),
    doneQuery("requirement_daily_stats"),
  ]);
  const plannedProjects = (planned.data ?? []) as unknown as WeekPlanSource[];
  const plans = buildWeekPlans(plannedProjects, empty.current.today);

  type DoneRow = { stat_date: string; decreased_items: DecreaseItem[] | null };
  const eventsOf = (rows: unknown): DoneEvent[] =>
    ((rows ?? []) as DoneRow[]).flatMap((r) =>
      (r.decreased_items ?? [])
        .filter((it) => it.reason === "published")
        .map((it) => ({ id: it.id, date: r.stat_date }))
    );
  const done = { release: eventsOf(backlogDone.data), requirement: eventsOf(requirementDone.data) };

  // 予定の一覧に無い施策は、いまの状態を別に読む
  const known = new Map(plannedProjects.map((p) => [p.id, p]));
  const missing = [...new Set([...done.release, ...done.requirement].map((e) => e.id))].filter(
    (id) => !known.has(id)
  );
  if (missing.length > 0) {
    const { data } = await supabase.from("projects").select(WEEK_PLAN_PROJECT_COLUMNS).in("id", missing);
    for (const p of (data ?? []) as unknown as WeekPlanSource[]) known.set(p.id, p);
  }

  return attachUnplannedDone(plans, done, [...known.values()]);
}
