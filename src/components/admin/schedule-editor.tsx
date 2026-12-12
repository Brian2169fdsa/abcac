"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";

const SAVE_FAILED = "That could not be saved. Please try again, and contact ABCAC if it keeps happening.";

const field =
  "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

export interface ScheduleRow {
  id: string;
  credential_type: string;
  renewal_cycle_months: number;
  /** null = ABCAC has not set this requirement yet (migration 066). */
  ceu_total_required: number | null;
  ceu_ethics_required: number | null;
  ceu_cultural_required: number | null;
  ceu_clinical_supervision_required: number | null;
  ceu_in_service_max: number | null;
  ceu_requirements_confirmed: boolean | null;
  grace_period_days: number;
  notes: string | null;
}

/** Default-shaped credentials so an admin can add a missing row in one click. */
const KNOWN_CREDENTIALS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPRS-A", "CPS"] as const;

/**
 * A blank CEU field means "ABCAC has not set this yet" and is stored as NULL,
 * which the portal renders as "not set". It is deliberately NOT read as 0 —
 * a member must never be told zero hours are required, or be scored compliant,
 * against a requirement nobody has published.
 */
function nullableNumFrom(form: HTMLFormElement, name: string): number | null {
  const raw = (form.elements.namedItem(name) as HTMLInputElement | null)?.value?.trim() ?? "";
  if (raw === "") return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function boolFrom(form: HTMLFormElement, name: string): boolean {
  return (form.elements.namedItem(name) as HTMLInputElement | null)?.checked === true;
}

function numFrom(form: HTMLFormElement, name: string, fallback: number): number {
  const raw = (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** One inline-editable row of the cert_schedules table. */
function ScheduleEditRow({ row }: { row: ScheduleRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMsg(null);
    setIsError(false);
    setBusy(true);
    const f = e.currentTarget;
    const patch = {
      renewal_cycle_months: numFrom(f, "renewal_cycle_months", row.renewal_cycle_months),
      ceu_total_required: nullableNumFrom(f, "ceu_total_required"),
      ceu_ethics_required: nullableNumFrom(f, "ceu_ethics_required"),
      ceu_cultural_required: nullableNumFrom(f, "ceu_cultural_required"),
      ceu_clinical_supervision_required: nullableNumFrom(f, "ceu_clinical_supervision_required"),
      ceu_in_service_max: nullableNumFrom(f, "ceu_in_service_max"),
      ceu_requirements_confirmed: boolFrom(f, "ceu_requirements_confirmed"),
      grace_period_days: numFrom(f, "grace_period_days", row.grace_period_days),
      notes: (f.elements.namedItem("notes") as HTMLInputElement).value.trim() || null,
    };
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase
        .from("cert_schedules")
        .update(patch)
        .eq("id", row.id);
      if (error) {
        setMsg(logAndMask("admin-schedule-editor", error, SAVE_FAILED));
        setIsError(true);
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "cert_schedule_updated",
          target_table: "cert_schedules",
          target_id: row.id,
          details: { credential_type: row.credential_type, ...patch },
        });
      } catch { /* best-effort */ }
      setMsg("Saved.");
      setIsError(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr className="border-b border-line last:border-0 align-top">
      <td className="px-4 py-3 font-semibold text-ink">{row.credential_type}</td>
      <td className="px-2 py-3">
        <form id={`sf-${row.id}`} onSubmit={onSubmit} className="contents" />
        <input form={`sf-${row.id}`} name="renewal_cycle_months" type="number" min={1}
          defaultValue={row.renewal_cycle_months} className={`${field} w-20`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="ceu_total_required" type="number" min={0}
          defaultValue={row.ceu_total_required ?? ""} placeholder="not set" className={`${field} w-20`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="ceu_ethics_required" type="number" min={0}
          defaultValue={row.ceu_ethics_required ?? ""} placeholder="not set" className={`${field} w-16`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="ceu_cultural_required" type="number" min={0}
          defaultValue={row.ceu_cultural_required ?? ""} placeholder="not set" className={`${field} w-16`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="ceu_clinical_supervision_required" type="number" min={0}
          defaultValue={row.ceu_clinical_supervision_required ?? ""} placeholder="not set" className={`${field} w-16`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="ceu_in_service_max" type="number" min={0}
          defaultValue={row.ceu_in_service_max ?? ""} placeholder="none" className={`${field} w-16`} />
      </td>
      <td className="px-2 py-3 text-center">
        <input form={`sf-${row.id}`} name="ceu_requirements_confirmed" type="checkbox"
          defaultChecked={row.ceu_requirements_confirmed !== false}
          aria-label={`${row.credential_type} CEU requirements confirmed by ABCAC`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="grace_period_days" type="number" min={0}
          defaultValue={row.grace_period_days} className={`${field} w-16`} />
      </td>
      <td className="px-2 py-3">
        <input form={`sf-${row.id}`} name="notes" defaultValue={row.notes ?? ""}
          className={`${field} min-w-[12rem]`} placeholder="notes" />
      </td>
      <td className="px-2 py-3">
        <Button form={`sf-${row.id}`} type="submit" size="sm" disabled={busy}>Save</Button>
        {msg && <p className={`mt-1 text-xs ${isError ? "text-destructive" : "text-muted"}`}>{msg}</p>}
      </td>
    </tr>
  );
}

/** Add-a-new-credential-schedule form. */
function AddScheduleForm({ existing }: { existing: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  const missing = KNOWN_CREDENTIALS.filter((c) => !existing.includes(c));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMsg(null);
    setIsError(false);
    const f = e.currentTarget;
    const credential = (f.elements.namedItem("credential_type") as HTMLInputElement).value.trim();
    if (!credential) {
      setMsg("Enter a credential type.");
      setIsError(true);
      return;
    }
    setBusy(true);
    // Blank CEU fields stay NULL: a new credential is "not set yet", not 40/3/3.
    const insert = {
      credential_type: credential,
      renewal_cycle_months: numFrom(f, "renewal_cycle_months", 24),
      ceu_total_required: nullableNumFrom(f, "ceu_total_required"),
      ceu_ethics_required: nullableNumFrom(f, "ceu_ethics_required"),
      ceu_cultural_required: nullableNumFrom(f, "ceu_cultural_required"),
      ceu_clinical_supervision_required: nullableNumFrom(f, "ceu_clinical_supervision_required"),
      ceu_in_service_max: nullableNumFrom(f, "ceu_in_service_max"),
      ceu_requirements_confirmed: boolFrom(f, "ceu_requirements_confirmed"),
      grace_period_days: numFrom(f, "grace_period_days", 0),
      notes: (f.elements.namedItem("notes") as HTMLInputElement).value.trim() || null,
    };
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase
        .from("cert_schedules")
        .insert(insert)
        .select("id")
        .single();
      if (error) {
        setMsg(logAndMask("admin-schedule-editor", error, SAVE_FAILED));
        setIsError(true);
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "cert_schedule_created",
          target_table: "cert_schedules",
          target_id: data?.id ?? null,
          details: insert,
        });
      } catch { /* best-effort */ }
      f.reset();
      setMsg(`${credential} schedule added.`);
      setIsError(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-line bg-surface p-6">
      <h2 className="font-display text-lg font-bold">Add a credential schedule</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Credential type</span>
          <input name="credential_type" className={field} list="known-credentials" placeholder="e.g. CAC" />
          <datalist id="known-credentials">
            {missing.map((c) => <option key={c} value={c} />)}
          </datalist>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Renewal cycle (months)</span>
          <input name="renewal_cycle_months" type="number" min={1} defaultValue={24} className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">CEU total required</span>
          <input name="ceu_total_required" type="number" min={0} placeholder="leave blank if not set" className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Ethics required</span>
          <input name="ceu_ethics_required" type="number" min={0} placeholder="leave blank if not set" className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Cultural Diversity required</span>
          <input name="ceu_cultural_required" type="number" min={0} placeholder="leave blank if not set" className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Clinical Supervision required</span>
          <input name="ceu_clinical_supervision_required" type="number" min={0} placeholder="0 if not required" className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">In-Service maximum</span>
          <input name="ceu_in_service_max" type="number" min={0} placeholder="blank = no ceiling" className={field} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Grace period (days)</span>
          <input name="grace_period_days" type="number" min={0} defaultValue={0} className={field} />
        </label>
      </div>
      <label className="block">
        <span className="mb-1.5 block text-sm font-semibold">Notes <span className="font-normal text-muted">(optional)</span></span>
        <input name="notes" className={field} placeholder="Short description of this credential's rules" />
      </label>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input name="ceu_requirements_confirmed" type="checkbox" />
        These hours are confirmed by ABCAC
        <span className="font-normal text-muted">
          (leave unchecked while they are a placeholder — the portal then labels them provisional)
        </span>
      </label>
      {msg && <p className={`text-sm ${isError ? "text-destructive" : "text-muted"}`}>{msg}</p>}
      <Button type="submit" disabled={busy}>Add schedule</Button>
    </form>
  );
}

function ScheduleEditorControl({ schedules }: { schedules: ScheduleRow[] }) {
  const existing = schedules.map((s) => s.credential_type);
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        These rows ARE the CEU requirement. The admin Compliance screen, each member&rsquo;s CEU
        tracker and the renewals page all read them, so a figure changed here changes everywhere —
        no code change. Leave a field blank where ABCAC has not set the requirement: blank is stored
        as &ldquo;not set&rdquo;, which is shown to the member as such and never scored as met.
        Un-tick <strong>Confirmed</strong> while a number is still a placeholder.
      </p>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-4 py-3">Credential</th>
              <th className="px-2 py-3">Cycle (mo)</th>
              <th className="px-2 py-3">CEU total</th>
              <th className="px-2 py-3">Ethics</th>
              <th className="px-2 py-3">Cultural</th>
              <th className="px-2 py-3">Clin. Sup.</th>
              <th className="px-2 py-3">In-Svc max</th>
              <th className="px-2 py-3">Confirmed</th>
              <th className="px-2 py-3">Grace (d)</th>
              <th className="px-2 py-3">Notes</th>
              <th className="px-2 py-3">Action</th>
            </tr>
          </thead>
          <tbody>
            {schedules.length === 0 ? (
              <tr><td colSpan={11} className="px-4 py-8 text-center text-muted">No cert schedules yet. Add one below.</td></tr>
            ) : (
              schedules.map((row) => <ScheduleEditRow key={row.id} row={row} />)
            )}
          </tbody>
        </table>
      </div>
      <AddScheduleForm existing={existing} />
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so ScheduleEditorControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function ScheduleEditor(props: React.ComponentProps<typeof ScheduleEditorControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Editing schedules" />;
  return <ScheduleEditorControl {...props} />;
}
