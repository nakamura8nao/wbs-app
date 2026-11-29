import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ALL_STATS_TARGETS,
  computeDailyStats,
  conflictKeyOf,
  dayStatToRow,
  createStatDateAssigner,
  type RawSnapshot,
} from "@/lib/daily-stats";

// 今の全施策をスナップショットに保存し、続けて日次集計（*_daily_stats）の今日の行を更新する。
// 毎朝の cron（/api/snapshot）と、画面からの手動更新（/api/trends/refresh）の両方がこれを呼ぶ。
// 集計テーブルは service_role でしか書けないので、supabase は service_role のクライアントを渡すこと。
//
// 1日は毎朝 10:30（日本時間）の定期スナップショットで区切る（詳しくは daily-stats.ts の「1日の区切り」）。
// 同じ日に何度呼んでもよい。その日の行は「その日の定期スナップショット → 最後に撮ったスナップショット」の差になり、
// 翌日の定期実行で「→ 翌日の定期スナップショット」の差として確定する。

export type SnapshotRunResult =
  | { ok: true; date: string }
  | { ok: false; error: string };

// 日本時間の今日（YYYY-MM-DD）。スナップショットの snapshot_date に使う（サーバーは UTC で動くのでずらす）。
export function todayJst(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function takeSnapshotAndUpdateStats(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  opts: { label: (date: string) => string }
): Promise<SnapshotRunResult> {
  // 全施策 + フェーズを取得
  const { data: projects, error: projectsError } = await supabase
    .from("projects")
    .select(`
      *,
      director:members!projects_director_id_fkey(id, display_name, role),
      engineer:members!projects_engineer_id_fkey(id, display_name, role),
      designer:members!projects_designer_id_fkey(id, display_name, role)
    `)
    .order("priority", { ascending: true });
  if (projectsError) return { ok: false, error: `施策の取得に失敗: ${projectsError.message}` };

  const { data: phases, error: phasesError } = await supabase
    .from("phases")
    .select(`
      *,
      assignee:members!phases_assignee_id_fkey(id, display_name, role),
      dependencies:phase_dependencies!phase_dependencies_phase_id_fkey(depends_on_phase_id)
    `)
    .order("sort_order", { ascending: true });
  if (phasesError) return { ok: false, error: `フェーズの取得に失敗: ${phasesError.message}` };

  const snapshotData = (projects ?? []).map(
    (proj: { id: string; [k: string]: unknown }) => ({
      ...proj,
      phases: (phases ?? []).filter(
        (ph: { project_id: string; [k: string]: unknown }) =>
          ph.project_id === proj.id
      ),
    })
  );

  const dateStr = todayJst();

  const { data: inserted, error: insertError } = await supabase
    .from("snapshots")
    .insert({
      snapshot_date: dateStr,
      label: opts.label(dateStr),
      data: snapshotData,
    })
    .select("id, snapshot_date, created_at, label")
    .single();
  if (insertError || !inserted) {
    return { ok: false, error: `スナップショットの保存に失敗: ${insertError?.message ?? "行が返らない"}` };
  }
  const current: RawSnapshot = {
    snapshot_date: inserted.snapshot_date,
    created_at: inserted.created_at,
    label: inserted.label,
    data: snapshotData,
  };

  // 更新する行は2つ。
  //   - いま撮ったものが入る日（statDate）の行（途中経過）: その日の定期スナップショット → いま
  //   - その前の日の行（確定）                          : 前の日の定期 → statDate の定期
  // 必要なのは「statDate の最初」と「前の日の最初」の2件だけ。snapshots.data は重いので、
  // まず軽い列だけ見て2件を特定してから data を読む。
  const { data: metas, error: metaError } = await supabase
    .from("snapshots")
    .select("id, snapshot_date, created_at, label")
    .order("snapshot_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (metaError) return { ok: false, error: `スナップショット一覧の取得に失敗: ${metaError.message}` };

  type Meta = { id: string; snapshot_date: string; created_at: string; label: string | null };
  const assign = createStatDateAssigner();
  const firstOf = new Map<string, Meta>(); // 日 → その日の最初のスナップショット（1日の始まり）
  let statDate = inserted.snapshot_date as string; // いま撮ったものが入る日（その日の定期より前なら前日）
  for (const m of ((metas ?? []) as Meta[]).slice().reverse()) {
    const d = assign(m);
    if (!firstOf.has(d)) firstOf.set(d, m);
    if (m.id === inserted.id) statDate = d;
  }
  const prevStatDate = [...firstOf.keys()].filter((d) => d < statDate).sort().pop();
  const needIds = [firstOf.get(statDate)?.id, prevStatDate ? firstOf.get(prevStatDate)?.id : undefined].filter(
    (id): id is string => !!id && id !== inserted.id
  );

  let olderSnaps: RawSnapshot[] = [];
  if (needIds.length > 0) {
    const { data, error } = await supabase
      .from("snapshots")
      .select("snapshot_date, created_at, label, data")
      .in("id", needIds);
    if (error) return { ok: false, error: `比較元のスナップショットの取得に失敗: ${error.message}` };
    olderSnaps = (data ?? []) as RawSnapshot[];
  }

  const window: RawSnapshot[] = [...olderSnaps, current];
  const now = new Date().toISOString();

  for (const target of ALL_STATS_TARGETS) {
    const rows = computeDailyStats(window, target)
      .filter((st) => st.date === statDate || st.date === prevStatDate)
      .map((st) => ({ ...dayStatToRow(st, target), updated_at: now }));
    if (rows.length === 0) continue;
    const { error: upsertError } = await supabase
      .from(target.table)
      .upsert(rows, { onConflict: conflictKeyOf(target) });
    if (upsertError) return { ok: false, error: `集計の保存に失敗（${target.table}）: ${upsertError.message}` };
  }

  return { ok: true, date: statDate };
}
