import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { NotificationSettings, type AlertPrefs } from "@/components/notification-settings";
import { DirectoryListingSettings } from "@/components/directory-listing-settings";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { reminderChannelBadge, reminderPromise, reminderSendConfig } from "@/lib/reminder-policy";

export const metadata = { title: "Account Settings" };
export const dynamic = "force-dynamic";

const DEFAULT_PREFS: AlertPrefs = {
  renewal_reminders: true,
  ceu_deadline_alerts: true,
  abcac_announcements: true,
  icrc_updates: false,
};

export default async function SettingsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();

  const [
    { data: profile, error: profileError },
    { data: prefs, error: prefsError },
  ] = await Promise.all([
    supabase.from("profiles").select("email, directory_opt_out").eq("id", __authUserId).maybeSingle(),
    supabase.from("notification_preferences").select("*").eq("member_id", __authUserId).maybeSingle(),
  ]);
  // These two reads decide what the member is shown about CHOICES THEY HAVE
  // ALREADY MADE. A dropped error rendered the defaults: "listed in the public
  // directory" to a member who opted out, and all four alerts on. A member who
  // then saves the form writes those defaults back over their real settings.
  // Say the settings could not be read and let the forms say so.
  const loadError =
    profileError || prefsError
      ? logAndMask(
          "account/settings:load",
          profileError ?? prefsError,
          MEMBER_LOAD_ERROR,
        )
      : null;

  const profileRow = profile as { email?: string | null; directory_opt_out?: boolean | null } | null;
  const email = profileRow?.email ?? null;
  const directoryOptOut = profileRow?.directory_opt_out ?? false;

  const prefsData: AlertPrefs = prefs
    ? {
        renewal_reminders: prefs.renewal_reminders ?? true,
        ceu_deadline_alerts: prefs.ceu_deadline_alerts ?? true,
        abcac_announcements: prefs.abcac_announcements ?? true,
        icrc_updates: prefs.icrc_updates ?? false,
      }
    : DEFAULT_PREFS;

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Account Settings"
        intro="Confirm your login email, control which alerts and reminders ABCAC sends you, and request account help."
      />
      <Section compact>
        <div className="space-y-6">
          {loadError && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
              {loadError} The controls below are showing ABCAC&apos;s defaults, not your saved
              choices, so do not save them until this page loads — refresh in a moment.
            </div>
          )}
          <DirectoryListingSettings optOut={directoryOptOut} />
          <NotificationSettings
            email={email}
            prefs={prefsData}
            reminderPromise={reminderPromise(reminderSendConfig())}
            reminderBadge={reminderChannelBadge(reminderSendConfig())}
          />
        </div>
      </Section>
    </>
  );
}
