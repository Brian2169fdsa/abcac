"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";

export interface AlertPrefs {
  renewal_reminders: boolean;
  ceu_deadline_alerts: boolean;
  abcac_announcements: boolean;
  icrc_updates: boolean;
}

const TOGGLES: {
  key: keyof AlertPrefs;
  label: string;
  /** Fixed copy. The two reminder toggles use the resolved promise instead. */
  help?: string;
  /** Fixed channel. The two reminder toggles use the resolved badge instead. */
  badge?: string;
}[] = [
  // The reminder toggles carry no fixed copy: what the engine actually sends
  // depends on its send mode and on whether email is configured, and a member
  // must not be promised an email that cannot leave the building.
  {
    key: "renewal_reminders",
    label: "Renewal reminders",
  },
  {
    key: "ceu_deadline_alerts",
    label: "CEU deadline alerts",
  },
  {
    key: "abcac_announcements",
    label: "ABCAC announcements",
    help: "Receive general announcements and news that ABCAC staff broadcast to members. Turn this off to stop receiving these broadcasts (in your Messages inbox and by email).",
    badge: "Email + Messages",
  },
  {
    key: "icrc_updates",
    label: "IC&RC updates",
    help: "Receive broadcasts about IC&RC reciprocity and credentialing. Turn this off to stop receiving these updates (in your Messages inbox and by email).",
    badge: "Email + Messages",
  },
];

export function NotificationSettings({
  email,
  prefs,
  reminderPromise,
  reminderBadge,
}: {
  email: string | null;
  prefs: AlertPrefs;
  /**
   * What the reminder engine will actually do, resolved on the server from
   * src/lib/reminder-policy.ts. The page used to promise "email alerts at 90,
   * 60 and 30 days" whatever the engine was set to; now the promise is whatever
   * is true — the schedule is a month before, a week before, and on the day.
   */
  reminderPromise: string;
  /** The channel that promise actually uses ("Email + Messages", "Messages", …). */
  reminderBadge: string;
}) {
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  function flash(m: string) {
    setMsg(m);
    setErr(null);
    setTimeout(() => setMsg(null), 3500);
  }

  async function savePrefs(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    const f = e.currentTarget;
    const ck = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).checked;
    setSavingPrefs(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setErr("Session expired — please sign in again.");
        return;
      }
      const { error } = await supabase.from("notification_preferences").upsert(
        {
          member_id: user.id,
          renewal_reminders: ck("renewal_reminders"),
          ceu_deadline_alerts: ck("ceu_deadline_alerts"),
          abcac_announcements: ck("abcac_announcements"),
          icrc_updates: ck("icrc_updates"),
        },
        { onConflict: "member_id" },
      );
      if (error) {
        setErr("Could not save preferences. Please try again.");
        return;
      }
      flash("Notification preferences saved.");
    } finally {
      setSavingPrefs(false);
    }
  }

  const field =
    "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
  const toggle = "flex items-start justify-between gap-4 border-b border-line py-4 last:border-0";
  const dangerBtn =
    "inline-flex h-9 items-center justify-center rounded-lg px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

  return (
    <div className="space-y-6">
      {msg && (
        <div className="rounded-lg border border-success/40 bg-success/5 px-4 py-2 text-sm text-success">{msg}</div>
      )}
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700">{err}</div>
      )}

      {/* Login credentials */}
      <div className="rounded-xl border border-line bg-surface p-6">
        <h3 className="mb-1">Login credentials</h3>
        <p className="mb-4 text-sm text-muted">
          Your login email is managed by ABCAC sign-in and cannot be edited here — to change it,
          contact ABCAC staff or use the “Send a message” option on the Messages page. To update your legal name,
          use the <strong>Name Change Request</strong> flow on the Profile page (changes require review and supporting
          documentation — names are not free-edited here).
        </p>
        <label className="block max-w-md">
          <span className="mb-1.5 block text-sm font-semibold">Email (login)</span>
          <input className={field} value={email ?? ""} disabled aria-readonly />
        </label>
      </div>

      {/* Alert preferences */}
      <form onSubmit={savePrefs} className="rounded-xl border border-line bg-surface p-6">
        <h3 className="mb-1">Alerts &amp; notifications</h3>
        <p className="mb-2 text-sm text-muted">
          Choose which alerts you receive. Every toggle here actively controls what we send you — turning one
          off stops the matching scheduled reminder or staff broadcast.
        </p>
        {TOGGLES.map((t) => (
          <div key={t.key} className={toggle}>
            <span className="flex-1">
              <span className="block text-sm font-semibold">
                {t.label}
                {(t.badge ?? reminderBadge) && (
                  <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand">
                    {t.badge ?? reminderBadge}
                  </span>
                )}
              </span>
              <span className="mt-0.5 block text-xs text-muted">{t.help ?? reminderPromise}</span>
            </span>
            <input
              type="checkbox"
              name={t.key}
              defaultChecked={prefs[t.key]}
              className="mt-1 h-4 w-4 flex-shrink-0"
            />
          </div>
        ))}
        <Button type="submit" disabled={savingPrefs} className="mt-4">
          {savingPrefs ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Save Preferences"}
        </Button>
      </form>

      {/* Deactivation / help — plain language, not "danger zone". */}
      <div className="rounded-xl border border-red-300 bg-red-50 p-6">
        <h3 className="mb-1 text-red-700">Deactivate your account or get help</h3>
        <p className="mb-4 text-sm text-muted">
          Deactivating your account will not cancel your certifications. For account issues, contact ABCAC at{" "}
          <strong>abcac@abcac.org</strong> or <strong>480-980-1770</strong>. We will confirm the request before any
          action is taken — accounts are never deleted automatically.
        </p>
        <div className="flex flex-wrap gap-3">
          <a
            href="mailto:abcac@abcac.org?subject=Account%20Deactivation%20Request"
            className={`${dangerBtn} bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-600`}
          >
            Request Account Deactivation
          </a>
          <a
            href="mailto:abcac@abcac.org?subject=Member%20Portal%20Help%20Request"
            className={`${dangerBtn} border border-red-300 bg-transparent text-red-700 hover:bg-red-100 focus-visible:ring-red-600`}
          >
            Contact ABCAC for Help
          </a>
        </div>
      </div>
    </div>
  );
}
