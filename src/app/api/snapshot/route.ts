import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { scheduledSnapshotLabel } from "@/lib/daily-stats";
import { takeSnapshotAndUpdateStats } from "@/lib/snapshot-run";

// Cron から呼ばれる API（毎日 1:30 UTC = 10:30 JST。vercel.json）。service_role key でRLSをバイパス。
// ここで撮る「定期」スナップショットが推移の1日の区切りになる（daily-stats.ts の「1日の区切り」）。
// CRON_SECRET で認証。
// スナップショットの保存と、プチ改善／改善／要求定義／推移の日次集計（作り置き）の更新までを行う。
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const result = await takeSnapshotAndUpdateStats(supabase, {
    label: scheduledSnapshotLabel,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }
  return NextResponse.json(result);
}
