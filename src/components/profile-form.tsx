"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { logAndMask } from "@/lib/member-safe-error";
import { writeChangedNothing, PROFILE_ROW_MISSING_ERROR } from "@/lib/write-outcome";
import { Button } from "@/components/ui/button";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

export interface ProfileData {
  first_name: string | null; middle_name?: string | null; last_name: string | null;
  email: string | null; phone: string | null;
  date_of_birth?: string | null; ssn_last4?: string | null;
  address_line1: string | null; city: string | null; state: string | null; zip_code: string | null;
}
export interface Prefs {
  renewal_reminders: boolean; ceu_deadline_alerts: boolean; abcac_announcements: boolean; icrc_updates: boolean;
}

export function ProfileForm({
  profile,
  namesLocked = false,
}: {
  profile: ProfileData;
  prefs?: Prefs;
  /** Approved accounts: legal name is pinned by the DB and changes go through a Name Change Request. */
  namesLocked?: boolean;
}) {
  const [savingInfo, setSavingInfo] = useState(false);
  const [savingPw, setSavingPw] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  function flash(m: string) {
    const error = /could not|required|must|do not match|expired|wrong/i.test(m);
    setMsg({ text: m, error });
    setTimeout(() => setMsg(null), 3500);
  }

  async function saveInfo(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget;
    const get = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim() || null;

    // Required-field validation (matches the static member portal).
    if (!namesLocked) {
      if (!get("first_name")) return flash("First name is required.");
      if (!get("last_name")) return flash("Last name is required.");
    }
    if (!get("phone")) return flash("Phone number is required.");

    // SSN last-4: accept only 4 digits; never log the value.
    const ssnRaw = get("ssn_last4");
    if (ssnRaw && !/^\d{4}$/.test(ssnRaw)) return flash("Last 4 of SSN must be exactly 4 digits.");

    setSavingInfo(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return flash("Your session has expired — please sign in again.");
      // Name columns are omitted for approved accounts: the guard trigger would
      // silently revert them, and the form must not claim otherwise.
      const nameFields = namesLocked
        ? {}
        : { first_name: get("first_name"), middle_name: get("middle_name"), last_name: get("last_name") };
      // Ask for the row back. An UPDATE that matches nothing is NOT an error in
      // PostgREST, so `error === null` alone said "Personal information saved."
      // for a write that changed not one column — the same zero-row case the
      // onboarding form already handles, for a member whose profiles row was
      // never created by the handle_new_user trigger.
      const { data: updated, error } = await supabase.from("profiles").update({
        ...nameFields,
        phone: get("phone"), date_of_birth: get("date_of_birth"), ssn_last4: ssnRaw,
        address_line1: get("address_line1"), city: get("city"), state: get("state"), zip_code: get("zip_code"),
      }).eq("id", user.id).select("id").maybeSingle();
      // The member gets one plain sentence; the real reason went nowhere before,
      // so a member reporting "it won't save" left staff nothing to look at.
      // Unlike onboarding, this form does not create the missing row: it writes
      // none of the columns a new profile needs (email, account_status), so it
      // says so and sends the member to a human instead of inventing a record.
      if (error) {
        flash(
          logAndMask(
            "account/profile:save",
            error,
            "Could not save your information. Your entries are still on this page — please try again.",
          ),
        );
      } else if (writeChangedNothing(updated)) {
        flash(logAndMask("account/profile:save", "update matched no profiles row", PROFILE_ROW_MISSING_ERROR));
      } else {
        flash("Personal information saved.");
      }
    } finally { setSavingInfo(false); }
  }

  async function savePw(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget;
    const pw = (f.elements.namedItem("pw") as HTMLInputElement).value;
    const pw2 = (f.elements.namedItem("pw2") as HTMLInputElement).value;
    if (pw.length < 8) return flash("Password must be at least 8 characters.");
    if (pw !== pw2) return flash("Passwords do not match.");
    setSavingPw(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.updateUser({ password: pw });
      flash(error ? "Could not update password." : "Password updated.");
      if (!error) f.reset();
    } finally { setSavingPw(false); }
  }

  const toggle = "flex items-center justify-between border-b border-line py-3 last:border-0";

  return (
    <div className="space-y-6">
      {msg && <div role="status" className={`rounded-lg border px-4 py-2 text-sm ${msg.error ? "border-red-300 bg-red-50 text-red-600" : "border-success/40 bg-success/5 text-success"}`}>{msg.text}</div>}

      <form onSubmit={saveInfo} className="rounded-xl border border-line bg-surface p-6">
        <h3 className="mb-4">Personal Information</h3>
        {namesLocked && (
          <p className="mb-4 rounded-lg border border-line bg-bg px-4 py-3 text-sm text-muted">
            Your legal name is locked because it appears on your ABCAC credential. To change it, submit a{" "}
            <a href="/account/requests#name-change" className="font-semibold text-brand">Name Change Request</a> with
            supporting ID and staff will update your record.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">First name {!namesLocked && <span className="text-red-600">*</span>}</span><input name="first_name" required={!namesLocked} disabled={namesLocked} className={field} defaultValue={profile.first_name ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Middle name</span><input name="middle_name" disabled={namesLocked} className={field} defaultValue={profile.middle_name ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Last name {!namesLocked && <span className="text-red-600">*</span>}</span><input name="last_name" required={!namesLocked} disabled={namesLocked} className={field} defaultValue={profile.last_name ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Email (login)</span><input className={field} value={profile.email ?? ""} disabled /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Phone <span className="text-red-600">*</span></span><input name="phone" type="tel" required className={field} defaultValue={profile.phone ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Date of birth</span><input name="date_of_birth" type="date" className={field} defaultValue={profile.date_of_birth ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Last 4 of SSN</span><input name="ssn_last4" inputMode="numeric" maxLength={4} pattern="\d{4}" autoComplete="off" className={field} defaultValue={profile.ssn_last4 ?? ""} placeholder="••••" /></label>
          <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Mailing address</span><input name="address_line1" className={field} defaultValue={profile.address_line1 ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">City</span><input name="city" className={field} defaultValue={profile.city ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">State</span><input name="state" className={field} defaultValue={profile.state ?? ""} /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">ZIP</span><input name="zip_code" className={field} defaultValue={profile.zip_code ?? ""} /></label>
        </div>
        <Button type="submit" disabled={savingInfo} className="mt-4">{savingInfo ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Save Information"}</Button>
      </form>

      <div className="rounded-xl border border-line bg-surface p-6">
        <h3 className="mb-2">Notification Preferences</h3>
        <p className="text-sm text-muted">Email and reminder preferences are managed in <a href="/account/settings" className="font-semibold text-brand">Account Settings</a>.</p>
      </div>

      <form onSubmit={savePw} className="rounded-xl border border-line bg-surface p-6">
        <h3 className="mb-4">Change Password</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">New password</span><input name="pw" type="password" className={field} autoComplete="new-password" /></label>
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Confirm password</span><input name="pw2" type="password" className={field} autoComplete="new-password" /></label>
        </div>
        <Button type="submit" disabled={savingPw} className="mt-4">{savingPw ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Update Password"}</Button>
      </form>
    </div>
  );
}
