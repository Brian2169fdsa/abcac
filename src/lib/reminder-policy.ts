// ABCAC — reminder SEND policy (pure logic, no I/O).
//
// Why this module exists
// ─────────────────────────────────────────────────────────────────────────────
// In February 2026 an automated reminder run put 122 emails into about 25
// mailboxes over three days — roughly five each. Production holds 260
// certifications across 288 member profiles, so the same run today reaches
// real certificate holders. The reminder engine is only safe to leave switched
// on if three things are true of every single send, decided BEFORE anything
// goes out:
//
//   1. ONCE ONLY, per person per event. Owned by reminder_log: the runner
//      claims `dedupe_key` (UNIQUE, migration 028) before it delivers, and
//      every key embeds the id of a row belonging to exactly one member. A
//      re-run, a second run the same day, or a retry fails the claim and
//      delivers nothing. This module keeps that guard honest by giving dry runs
//      their OWN namespaced key, so recording what a dry run would have sent
//      can never consume the real send's key.
//
//   2. NO REAL ADDRESS BY DEFAULT. `dry_run` is the default mode and the mode
//      an unrecognized REMINDER_SEND_MODE falls back to: it writes no email and
//      no portal message, only a reminder_log row saying what it would have
//      done. `test` delivers solely to addresses listed explicitly in
//      REMINDER_TEST_RECIPIENTS, and downgrades itself to `dry_run` when that
//      list is empty. Only REMINDER_SEND_MODE=live reaches members.
//
//   3. A CAP. A bug stops at a known number of deliveries per 24 hours
//      (REMINDER_DAILY_CAP, default 25) instead of mailing the whole roster.
//      The cap is checked before the claim, so a capped run sends nothing and
//      burns no dedupe keys — the reminders it did not reach are still due
//      tomorrow.
//
// Nothing here reads a database or sends anything; src/lib/reminders-runner.ts
// does the I/O and asks this module what it is allowed to do.

/** How a reminder run is allowed to deliver. */
export type ReminderSendMode = "dry_run" | "test" | "live";

/** Deliveries allowed per rolling 24 hours when the mode delivers at all. */
export const DEFAULT_DAILY_CAP = 25;

/** Dry-run reminder_log rows are claimed under this prefix. */
export const DRY_RUN_KEY_PREFIX = "dryrun:";

/** The 30-day / 7-day / day-of renewal windows, as member-facing words. */
export const RENEWAL_WINDOW_COPY = "30 days before, 7 days before, and on the day";

export interface ReminderSendConfig {
  mode: ReminderSendMode;
  /** Lowercased addresses `test` mode may reach. Empty in every other mode. */
  allowlist: string[];
  dailyCap: number;
  /** Whether RESEND_API_KEY is set — without it sendEmail() is a no-op. */
  emailConfigured: boolean;
  /** Set when the requested mode was downgraded, e.g. test with no allowlist. */
  downgradedFrom?: ReminderSendMode;
}

/** Split REMINDER_TEST_RECIPIENTS into normalized addresses. */
export function parseTestRecipients(raw: string | undefined | null): string[] {
  return (raw ?? "")
    .split(/[,;\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.includes("@"));
}

/** Parse REMINDER_DAILY_CAP; anything unusable falls back to the default. */
export function parseDailyCap(raw: string | undefined | null): number {
  if (raw === undefined || raw === null || raw.trim() === "") return DEFAULT_DAILY_CAP;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_DAILY_CAP;
  return Math.floor(value);
}

/**
 * Read the send policy from the environment. Fails safe: live sending happens
 * only when REMINDER_SEND_MODE is exactly "live", and `test` with nothing to
 * send to becomes `dry_run` rather than a mode that could reach anyone.
 */
export function reminderSendConfig(
  env: Record<string, string | undefined> = process.env,
): ReminderSendConfig {
  const allowlist = parseTestRecipients(env.REMINDER_TEST_RECIPIENTS);
  const requested = (env.REMINDER_SEND_MODE ?? "").trim().toLowerCase();
  const dailyCap = parseDailyCap(env.REMINDER_DAILY_CAP);
  const emailConfigured = Boolean((env.RESEND_API_KEY ?? "").trim());

  if (requested === "live") {
    return { mode: "live", allowlist: [], dailyCap, emailConfigured };
  }
  if (requested === "test") {
    return allowlist.length > 0
      ? { mode: "test", allowlist, dailyCap, emailConfigured }
      : { mode: "dry_run", allowlist: [], dailyCap, emailConfigured, downgradedFrom: "test" };
  }
  return {
    mode: "dry_run",
    allowlist: [],
    dailyCap,
    emailConfigured,
    ...(requested && requested !== "dry_run" ? { downgradedFrom: "dry_run" as const } : {}),
  };
}

export type ReminderDeliveryAction =
  /** Deliver it: claim the real key, write the portal message, email if there is an address. */
  | "send"
  /** Deliver nothing; record under the dry-run key what would have been sent. */
  | "record_only"
  /** The cap is spent — stop this run without claiming anything else. */
  | "stop";

export interface ReminderDeliveryPlan {
  action: ReminderDeliveryAction;
  /** The address to email, or null to email no one. */
  emailTo: string | null;
  /** Whether to write the in-portal message. */
  portal: boolean;
  /** Value for reminder_log.mode. */
  logMode: ReminderSendMode;
  /** The key to claim in reminder_log. */
  dedupeKey: string;
  /** Machine-readable why, for logs and the run summary. */
  reason:
    | "live"
    | "test_allowlisted"
    | "dry_run_mode"
    | "test_recipient_not_allowlisted"
    | "daily_cap_reached";
}

export interface ReminderDeliveryInput {
  config: ReminderSendConfig;
  /** The member's address, or null when the profile has none. */
  email: string | null;
  /** The reminder's stable dedupe key from computeReminders(). */
  dedupeKey: string;
  /** Reminders already delivered in the cap window (mode <> 'dry_run'). */
  deliveredInWindow: number;
}

/**
 * Decide what happens to ONE reminder. The runner calls this before it claims
 * the dedupe key, so every answer here is a decision taken before anything is
 * written or sent.
 */
export function planDelivery(input: ReminderDeliveryInput): ReminderDeliveryPlan {
  const { config, dedupeKey } = input;
  const email = (input.email ?? "").trim().toLowerCase() || null;
  const recordOnly = (
    reason: ReminderDeliveryPlan["reason"],
  ): ReminderDeliveryPlan => ({
    action: "record_only",
    emailTo: null,
    portal: false,
    logMode: "dry_run",
    dedupeKey: `${DRY_RUN_KEY_PREFIX}${dedupeKey}`,
    reason,
  });

  if (config.mode === "dry_run") return recordOnly("dry_run_mode");

  // Cap first: a spent cap stops the run before any key is claimed.
  if (input.deliveredInWindow >= config.dailyCap) {
    return {
      action: "stop",
      emailTo: null,
      portal: false,
      logMode: config.mode,
      dedupeKey,
      reason: "daily_cap_reached",
    };
  }

  if (config.mode === "test") {
    if (!email || !config.allowlist.includes(email)) {
      return recordOnly("test_recipient_not_allowlisted");
    }
    return { action: "send", emailTo: email, portal: true, logMode: "test", dedupeKey, reason: "test_allowlisted" };
  }

  // live
  return { action: "send", emailTo: email, portal: true, logMode: "live", dedupeKey, reason: "live" };
}

/** True when a reminder run can reach a member of the public roster. */
export function remindersAreLive(config: ReminderSendConfig): boolean {
  return config.mode === "live";
}

/** One line for staff: what the next reminder run will actually do. */
export function describeReminderDelivery(config: ReminderSendConfig): string {
  const cap = `cap ${config.dailyCap} per 24h`;
  if (config.mode === "live") {
    return config.emailConfigured
      ? `Live — members receive portal messages and emails (${cap}).`
      : `Live — members receive portal messages; email is not configured (RESEND_API_KEY unset), so no email is sent (${cap}).`;
  }
  if (config.mode === "test") {
    return `Test — only ${config.allowlist.length} allowlisted test address(es) can be reached; everyone else is recorded as a dry run (${cap}).`;
  }
  const why = config.downgradedFrom === "test" ? " (test mode has no allowlisted addresses)" : "";
  return `Dry run${why} — nothing is sent to anyone; each due reminder is recorded in reminder_log as mode 'dry_run' (${cap}).`;
}

/**
 * The channel badge next to the reminder toggles. It names what the engine can
 * actually reach, so a member is never shown "Email" while email is off.
 */
export function reminderChannelBadge(config: ReminderSendConfig): string {
  if (config.mode !== "live") return "Not sending yet";
  return config.emailConfigured ? "Email + Messages" : "Messages";
}

/**
 * The member-facing promise for the renewal/CEU reminder toggles, worded from
 * what the system will actually do. A member is never told we email them while
 * email cannot leave the building.
 */
export function reminderPromise(config: ReminderSendConfig): string {
  if (config.mode === "live" && config.emailConfigured) {
    return `Email and portal alerts ${RENEWAL_WINDOW_COPY} your certification expires.`;
  }
  if (config.mode === "live") {
    return `Portal alerts ${RENEWAL_WINDOW_COPY} your certification expires. Email delivery is not switched on yet, so these arrive in your portal Messages and notifications.`;
  }
  return `Automated reminders are not switched on yet, so ABCAC is not sending these automatically. Your renewal date is always on your Renewals page — please keep an eye on it.`;
}

/** What one run actually did, for staff (the admin "run reminders now" note). */
export function describeReminderRun(summary: {
  mode: ReminderSendMode;
  remindersSent: number;
  emailsSent: number;
  recordedOnly: number;
  capped: boolean;
}): string {
  if (summary.capped && summary.remindersSent === 0) {
    return "Nothing was sent — the daily reminder cap is already spent, or the cap could not be checked. Try again later.";
  }
  if (summary.mode === "dry_run") {
    return summary.recordedOnly === 0
      ? "Nothing is due right now. (Reminders are in dry-run mode — nothing would have been sent.)"
      : `Dry-run mode: nothing was sent. ${summary.recordedOnly} reminder(s) are due and were recorded in the reminder log.`;
  }
  if (summary.mode === "test") {
    return `Test mode: ${summary.remindersSent} reminder(s) delivered to allowlisted test addresses, ${summary.recordedOnly} recorded without sending.`;
  }
  const tail = summary.capped ? " The daily cap stopped the run before the rest." : "";
  return `${summary.remindersSent} reminder(s) delivered, ${summary.emailsSent} email(s) sent.${tail}`;
}
