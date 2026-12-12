"use server";

// Member privacy control for the public directory (migration 035).
//
// A member toggles whether their active credential is publicly listed in the
// /directory + self-verifiable at /verify. Auth-bound: we read the signed-in
// user and update ONLY their own profiles row (id = user.id). RLS
// ("members_own_profile") enforces the same scoping at the DB layer, so this is
// safe even though we pass the id explicitly. Revalidate the account area so the
// settings page reflects the new state.

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask } from "@/lib/member-safe-error";
import {
  writeChangedNothing,
  DIRECTORY_PREFERENCE_SAVE_ERROR,
  DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
} from "@/lib/write-outcome";

export async function updateDirectoryListing(
  optOut: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };

  // Ask for the row back. A PostgREST UPDATE that matches no row is NOT an
  // error, so `error === null` alone returned { ok: true } and the member read
  // "You have opted out of the public directory." for a write that stored
  // nothing — and then stayed listed in /directory and self-verifiable at
  // /verify, which is the privacy promise this control exists to keep.
  const { data: updated, error } = await sb
    .from("profiles")
    .update({ directory_opt_out: optOut })
    .eq("id", user.id)
    .select("id")
    .maybeSingle();

  // CLAUDE.md: a member never reads Postgres text. `error.message` went back
  // across this boundary raw; the detail now reaches the server log only.
  if (error) {
    return {
      ok: false,
      error: logAndMask("account/settings:directory-opt-out", error, DIRECTORY_PREFERENCE_SAVE_ERROR),
    };
  }
  if (writeChangedNothing(updated)) {
    return {
      ok: false,
      error: logAndMask(
        "account/settings:directory-opt-out",
        "update matched no profiles row",
        DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
      ),
    };
  }

  revalidatePath("/account/settings");
  return { ok: true };
}
