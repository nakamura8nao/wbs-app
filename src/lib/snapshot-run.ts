import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ALL_STATS_TARGETS,
  computeDailyStats,
  conflictKeyOf,
  dayStatToRow,
  type RawSnapshot,
} from "@/lib/daily-stats";

// 今の全施策をスナップショットに保存し、続けて日次集計（*_daily_stats）の今日の行を更新する。
// 毎朝の cron（/api/snapshot）と、画面からの手動更新（/api/trends/refresh）の両方がこれを呼ぶ。
// 集計テーブルは service_role でしか書けないので、supabase は service_role のクライアントを渡すこと。
//
// 同じ日に何度呼んでもよい。その日の行は「最後に撮ったスナップショット」と「前の日の最後のスナップショット」の差になる。

export type SnapshotRunResult =
  | { ok: true; date: string }
  | { ok: false; error: string };

// 日本時間の今日（YYYY-MM-DD）。サーバーは UTC で動くので、朝 9 時より前の手動更新が前日扱いにならないようにずらす。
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
  const createdAt = new Date().toISOString();

  const { error: insertError } = await supabase.from("snapshots").insert({
    snapshot_date: dateStr,
    label: opts.label(dateStr),
    data: snapshotData,
  });
  if (insertError) return { ok: false, error: `スナップショットの保存に失敗: ${insertError.message}` };

  // 今日の行は「前の日の最後のスナップショット」との差で出す。
  // 今日ぶんは手元の snapshotData をそのまま使う（同じ日に何度撮っても、いま撮ったものが最新）。
  // snapshots.data は重いので、読むのは前の日の1件だけ。
  const { data: prevSnaps, error: prevError } = await supabase
    .from("snapshots")
    .select("snapshot_date, created_at, data")
    .lt("snapshot_date", dateStr)
    .order("snapshot_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1);
  if (prevError) return { ok: false, error: `前日のスナップショットの取得に失敗: ${prevError.message}` };

  const window: RawSnapshot[] = [
    ...((prevSnaps ?? []) as RawSnapshot[]),
    { snapshot_date: dateStr, created_at: createdAt, data: snapshotData } as RawSnapshot,
  ];

  for (const target of ALL_STATS_TARGETS) {
    const stats = computeDailyStats(window, target);
    const todayStat = stats.find((s) => s.date === dateStr);
    if (!todayStat) continue;
    const { error: upsertError } = await supabase.from(target.table).upsert(
      { ...dayStatToRow(todayStat, target), updated_at: new Date().toISOString() },
      { onConflict: conflictKeyOf(target) }
    );
    if (upsertError) return { ok: false, error: `集計の保存に失敗（${target.table}）: ${upsertError.message}` };
  }

  return { ok: true, date: dateStr };
}
