"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { isUuid, requireStaffCaller, staffFailure, writeStaffAudit, type StaffActionFailure } from "@/lib/auth/staff-action";

// Staff edits to cert_schedules (migration 016): the renewal-cycle and CEU
// rules per credential that drive renewal due dates, CEU compliance and the
// renewal reminders. ADMIN-GATED; replaces the browser-side INSERT / UPDATE and
// client-side audit inserts in components/admin/schedule-editor.tsx.
//
// The table itself only enforces NOT NULL + a UNIQUE credential_type, so the
// rules that keep the renewal / CEU math sane are enforced here (the editor
// repeats them only to give faster feedback):
//   • renewal cycle of at least 1 month,
//   • Ethics + Cultural Diversity hours not above the CEU total,
//   • one schedule per credential (compared case-insensitively, as
//     lib/schedules.ts findScheduleFor matches them).

export type ScheduleValues = {
  renewal_cycle_months: number;
  ceu_total_required: number;
  ceu_ethics_required: number;
  ceu_cultural_required: number;
  grace_period_days: number;
  notes: string | null;
};

type ScheduleResult = { ok: true; id: string } | StaffActionFailure;

const NUMERIC_FIELDS = [
  "renewal_cycle_months",
  "ceu_total_required",
  "ceu_ethics_required",
  "ceu_cultural_required",
  "grace_period_days",
] as const;

/** Upper bounds: far above any real rule, well inside a Postgres integer. */
const MAX: Record<(typeof NUMERIC_FIELDS)[number], number> = {
  renewal_cycle_months: 240,
  ceu_total_required: 1000,
  ceu_ethics_required: 1000,
  ceu_cultural_required: 1000,
  grace_period_days: 3650,
};

const LABEL: Record<(typeof NUMERIC_FIELDS)[number], string> = {
  renewal_cycle_months: "Renewal cycle",
  ceu_total_required: "CEU total",
  ceu_ethics_required: "Ethics hours",
  ceu_cultural_required: "Cultural Diversity hours",
  grace_period_days: "Grace period",
};

const MAX_NOTES = 1000;
const MAX_CREDENTIAL = 40;

const COLUMNS =
  "id,credential_type,renewal_cycle_months,ceu_total_required,ceu_ethics_required,ceu_cultural_required,grace_period_days,notes";

/** Validate + normalize the editable values, or say what is wrong with them. */
function parseValues(input: unknown): { ok: true; values: ScheduleValues } | StaffActionFailure {
  if (!input || typeof input !== "object") return staffFailure("bad_request");
  const raw = input as Record<string, unknown>;
  const values = {} as ScheduleValues;
  for (const field of NUMERIC_FIELDS) {
    const n = raw[field];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX[field]) {
      return staffFailure("invalid_number", `${LABEL[field]} must be a whole number from 0 to ${MAX[field]}.`);
    }
    values[field] = n;
  }
  if (raw.notes != null && typeof raw.notes !== "string") return staffFailure("bad_request");
  const notes = (typeof raw.notes === "string" ? raw.notes : "").trim();
  if (notes.length > MAX_NOTES) return staffFailure("notes_too_long", `Keep the notes under ${MAX_NOTES} characters.`);
  values.notes = notes || null;

  if (values.renewal_cycle_months < 1) {
    return staffFailure("invalid_cycle", "Renewal cycle must be at least 1 month.");
  }
  if (values.ceu_ethics_required + values.ceu_cultural_required > values.ceu_total_required) {
    return staffFailure("ceu_split_exceeds_total", "Ethics + Cultural Diversity hours cannot exceed the CEU total.");
  }
  return { ok: true, values };
}

function revalidateSchedules() {
  revalidatePath("/admin/schedules");
  revalidatePath("/admin/compliance");
  // Members read these rules on their dashboard, CEU tracker and renewals.
  revalidatePath("/account");
  revalidatePath("/account/ceus");
  revalidatePath("/account/renewals");
}

/**
 * Update one schedule row.
 *
 * @param seen the values the editor was showing when staff pressed Save. When
 *   given, the save is refused (`already_decided`) if the stored row no longer
 *   matches them, so two staff editing the same credential cannot silently
 *   overwrite each other. `credential_type` is not editable.
 */
export async function updateCertSchedule(
  id: string,
  input: ScheduleValues,
  seen?: ScheduleValues | null,
): Promise<ScheduleResult> {
  if (!isUuid(id)) return staffFailure("bad_request");
  const parsed = parseValues(input);
  if (!parsed.ok) return parsed;
  const values = parsed.values;
  if (seen != null && typeof seen !== "object") return staffFailure("bad_request");

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;

  const admin = createSupabaseAdminClient();
  const { data: current, error: loadError } = await admin
    .from("cert_schedules")
    .select(COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (loadError) return staffFailure("load_failed", `Could not load the schedule: ${loadError.message}`);
  if (!current) return staffFailure("not_found");
  const row = current as unknown as ScheduleValues & { id: string; credential_type: string };

  const stale = staffFailure(
    "already_decided",
    `The ${row.credential_type} schedule was changed by someone else while you were editing. The page has been refreshed — review the current values and save again.`,
  );
  if (seen) {
    const differs =
      NUMERIC_FIELDS.some((f) => row[f] !== seen[f]) ||
      (row.notes ?? "").trim() !== (typeof seen.notes === "string" ? seen.notes : "").trim();
    if (differs) return stale;
  }

  // Compare-and-set on the numeric rules just read.
  let write = admin.from("cert_schedules").update(values).eq("id", id);
  for (const f of NUMERIC_FIELDS) write = write.eq(f, row[f]);
  const { data: changed, error } = await write.select("id");
  if (error) return staffFailure("update_failed", `Failed: ${error.message}`);
  if (!changed || changed.length === 0) return stale;

  const previous: Record<string, unknown> = {};
  for (const f of NUMERIC_FIELDS) previous[f] = row[f];
  previous.notes = row.notes ?? null;
  await writeStaffAudit(admin, {
    adminId: caller.userId,
    action: "cert_schedule_updated",
    targetTable: "cert_schedules",
    targetId: id,
    details: { credential_type: row.credential_type, ...values, previous },
  });

  revalidateSchedules();
  return { ok: true, id };
}

/** Add a schedule for a credential that does not have one yet. */
export async function createCertSchedule(credentialType: string, input: ScheduleValues): Promise<ScheduleResult> {
  if (typeof credentialType !== "string") return staffFailure("bad_request");
  const credential = credentialType.trim();
  if (!credential) return staffFailure("credential_required", "Enter a credential type.");
  if (credential.length > MAX_CREDENTIAL) {
    return staffFailure("credential_too_long", `Keep the credential type under ${MAX_CREDENTIAL} characters.`);
  }
  const parsed = parseValues(input);
  if (!parsed.ok) return parsed;

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;

  const duplicate = staffFailure("duplicate_credential", `${credential} already has a schedule — edit its row above.`);

  const admin = createSupabaseAdminClient();
  // The UNIQUE constraint is case-sensitive ("cac" vs "CAC"); the lookups that
  // use these rows are not, so compare the way they do.
  const { data: existing, error: loadError } = await admin.from("cert_schedules").select("credential_type");
  if (loadError) return staffFailure("load_failed", `Could not check existing schedules: ${loadError.message}`);
  const key = credential.toLowerCase();
  const taken = ((existing as { credential_type: string | null }[] | null) ?? []).some(
    (s) => (s.credential_type ?? "").trim().toLowerCase() === key,
  );
  if (taken) return duplicate;

  const insert = { credential_type: credential, ...parsed.values };
  const { data: created, error } = await admin.from("cert_schedules").insert(insert).select("id").single();
  if (error) {
    // 23505 = unique_violation: a colleague added the same credential just now.
    if ((error as { code?: string }).code === "23505") return duplicate;
    return staffFailure("insert_failed", `Failed: ${error.message}`);
  }
  const newId = (created as { id?: string } | null)?.id ?? null;

  await writeStaffAudit(admin, {
    adminId: caller.userId,
    action: "cert_schedule_created",
    targetTable: "cert_schedules",
    targetId: newId,
    details: insert,
  });

  revalidateSchedules();
  return { ok: true, id: newId ?? "" };
}
