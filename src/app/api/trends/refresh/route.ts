import { createClient as createServiceClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { takeSnapshotAndUpdateStats } from "@/lib/snapshot-run";

// 画面からの手動更新。今の状態でスナップショットを撮り、推移（日次集計）の今日の行を更新する。
// ログインユーザーの cookie で認証し、書き込みは service_role で行う（集計テーブルは RLS で select のみ許可のため）。
//
//   POST /api/trends/refresh   body: { label?: string }
export const maxDuration = 60;

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let label = "";
  try {
    const body = (await request.json()) as { label?: unknown };
    if (typeof body.label === "string") label = body.label.trim().slice(0, 100);
  } catch {
    // body なしでもよい
  }

  const service = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const result = await takeSnapshotAndUpdateStats(service, {
    label: (date) => label || `${date} 手動更新`,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }
  return NextResponse.json(result);
}
