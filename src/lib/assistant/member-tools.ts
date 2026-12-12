import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantTool, ToolExecutor } from "./run";
import {
  computeCompliance,
  requirementClaim,
  requirementsFromSchedule,
  CEU_CATEGORIES as SHARED_CEU_CATEGORIES,
  CEU_HOURS_UNAVAILABLE_NOTE,
  CREDENTIALS_UNAVAILABLE_NOTE,
  REQUIREMENT_UNAVAILABLE_PLAN_NOTE,
  UNSET_REQUIREMENTS,
  type CeuLike,
  type RequirementClaim,
} from "@/lib/ceu-compliance";
import {
  CERT_SCHEDULE_SELECT,
  findScheduleFor,
  computeDueFromExpiration,
  type CertSchedule,
} from "@/lib/schedules";
import {
  buildMemberPlan,
  type AccountStatus,
  type PlanStep,
  type MemberPlanInput,
} from "@/lib/member-plan";

/**
 * MEMBER tool definitions + executors.
 *
 * SECURITY: every executor operates ONLY on the caller's own rows. We NEVER
 * accept a member_id/user_id argument from the model — we always use the
 * server-resolved `uid` (auth.uid()). All reads/writes go through the
 * RLS-scoped cookie client (`sb`, the anon-key server client), so the database
 * enforces ownership even if a tool tried to reach further. Members cannot
 * touch role/approval/email or another member's data.
 *
 * Writes (log_ceu, submit_name_change, submit_verification_request,
 * start_reciprocity, send_message_to_admin, update_my_profile) mirror the real
 * portal write paths (ceu-submit-form, portal-forms, profile-form) so the
 * assistant reuses the exact same tables/columns the manual UI uses.
 */

export interface MemberToolContext {
  /** RLS-scoped Supabase client bound to the caller's cookie session. */
  sb: SupabaseClient;
  /** The caller's auth user id — the ONLY identity member tools ever write. */
  uid: string;
}

const ALLOWED_PROFILE_FIELDS = ["name", "phone", "address", "city", "state", "zip"] as const;
// The allowed CE categories live in @/lib/ceu-compliance; re-exported here
// under the name this file already used so the tool schema cannot drift.
const CEU_CATEGORIES: readonly string[] = SHARED_CEU_CATEGORIES;

/** Profile fields the dashboard counts toward completeness (mirror account page). */
const PROFILE_COMPLETENESS_FIELDS = [
  "first_name",
  "last_name",
  "phone",
  "address_line1",
  "city",
  "state",
  "zip_code",
] as const;

/** Profile completeness 0–100, mirroring the dashboard's `completeness()`. */
function profileCompleteness(
  profile: Record<string, unknown> | null | undefined,
): number {
  if (!profile) return 0;
  const filled = PROFILE_COMPLETENESS_FIELDS.filter((f) => {
    const v = profile[f];
    return v != null && String(v).trim() !== "";
  }).length;
  return Math.round((filled / PROFILE_COMPLETENESS_FIELDS.length) * 100);
}

const PLAN_STATUS_LABEL: Record<PlanStep["status"], string> = {
  done: "Done",
  in_progress: "In progress",
  todo: "To do",
};

/**
 * WHAT THE MEMBER IS TOLD WHEN THE RECORD BEHIND THEIR PLAN DID NOT ANSWER.
 *
 * A plan is a list of statements about the member's own record, and each
 * statement has a read behind it: "Your profile is 0% complete" (profiles),
 * "Submit your certification application" (certifications), "You have 0
 * approved CEU hours on file" (ceu_records), "All required documents are on
 * file" (document_requests). On a failed read every one of them is a guess,
 * and the assistant speaks them in ABCAC's voice. There is no honest degraded
 * plan to print, so `create_my_plan` prints none.
 *
 * `cert_schedules` is the one exception and is NOT covered by this sentence:
 * an unreadable renewal requirement already has a truthful degraded form
 * (`ceuRequirementReadable: false`, #234), which keeps the rest of the plan.
 */
export const PLAN_RECORD_UNAVAILABLE_NOTE =
  "We could not read your certification record just now, so there are no next steps to show you. " +
  "Nothing on your account has changed. Try again in a minute, and tell the ABCAC office if it keeps happening.";

/**
 * Render the ordered plan steps as a clear numbered text summary for the model:
 * title, what to do, due date (when the step has one), and status.
 */
export function formatPlanSteps(steps: PlanStep[]): string {
  if (steps.length === 0) {
    return "You're all caught up — there are no outstanding steps on your certification plan right now.";
  }
  const lines = steps.map((s, i) => {
    const parts = [`${i + 1}. ${s.title} — ${s.detail}`];
    if (s.dueDate) parts.push(`Due: ${s.dueDate}.`);
    parts.push(`Status: ${PLAN_STATUS_LABEL[s.status]}.`);
    return parts.join(" ");
  });
  return `Your personalized certification plan:\n${lines.join("\n")}`;
}

export function getMemberTools(): AssistantTool[] {
  return [
    {
      name: "get_my_overview",
      description:
        "Get the signed-in member's own account snapshot: profile basics, account status, and their certifications with status and expiration. Use this first when the member asks broadly about their account.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_ceu_status",
      description:
        "Get the member's CEU renewal compliance per active credential: approved total hours, ethics and cultural hours, and how many more hours are remaining toward the requirement.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_renewals",
      description:
        "Get the member's upcoming credential renewal due dates, days until due, and whether any credential is in a grace period or lapsed.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_documents",
      description: "List the member's uploaded documents with type, file name, and review status.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_invoices",
      description: "List the member's invoices with description, amount, and paid/unpaid status.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_messages",
      description: "List the member's inbox messages from ABCAC (subject, read/unread, date).",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "get_my_requests",
      description:
        "List the member's submitted requests across name-change, verification, and reciprocity, with their statuses.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "create_my_plan",
      description:
        "Read-only. Build the member a personalized, ordered, step-by-step plan toward certification / renewal from their OWN data (profile completeness, account/application stage, requested documents, CEU shortfall, credential expiration). Returns a numbered checklist with what to do, due dates where they apply, and each step's status. Does NOT write or submit anything.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "log_ceu",
      description:
        "Log a new CEU record for the member (status starts as pending review). Confirm course, provider, hours, category, and completion date with the member before calling.",
      input_schema: {
        type: "object",
        properties: {
          course: { type: "string", description: "Course / workshop name." },
          provider: { type: "string", description: "CEU provider." },
          hours: { type: "number", description: "Number of CEU hours." },
          category: {
            type: "string",
            enum: CEU_CATEGORIES,
            description: "CEU category.",
          },
          date: { type: "string", description: "Completion date (YYYY-MM-DD)." },
        },
        required: ["course", "provider", "hours", "category", "date"],
      },
    },
    {
      name: "submit_name_change",
      description:
        "Submit a legal name change request for the member (pending review). Confirm the new legal name first.",
      input_schema: {
        type: "object",
        properties: {
          new_name: { type: "string", description: "The member's new legal name." },
          note: {
            type: "string",
            description: "Reason for the change (e.g. Marriage, Divorce, Court Order, Other).",
          },
        },
        required: ["new_name"],
      },
    },
    {
      name: "submit_verification_request",
      description:
        "Submit a certification verification request on the member's behalf (pending review). Used to verify the member's own credential to a third party.",
      input_schema: {
        type: "object",
        properties: {
          purpose: { type: "string", description: "Purpose, e.g. 'Employer verification'." },
          recipient_name: { type: "string", description: "Who should receive the verification." },
          recipient_email: { type: "string", description: "Recipient email (optional)." },
          notes: { type: "string", description: "Any additional notes (optional)." },
        },
        required: ["purpose", "recipient_name"],
      },
    },
    {
      name: "start_reciprocity",
      description:
        "Start an IC&RC reciprocity request for the member. Direction 'out_of_az' (transfer out, $150 fee billed separately) or 'into_az' (inbound notice, no fee).",
      input_schema: {
        type: "object",
        properties: {
          direction: {
            type: "string",
            enum: ["out_of_az", "into_az"],
            description: "Transfer direction.",
          },
          credential: { type: "string", description: "Credential being transferred (optional)." },
          destination: {
            type: "string",
            description:
              "For out_of_az: the destination board. For into_az: the origin board (optional).",
          },
          board_email: {
            type: "string",
            description:
              "For out_of_az: the destination board's email (required). For into_az: origin board email (optional).",
          },
          reason: { type: "string", description: "Reason / notes (optional)." },
        },
        required: ["direction"],
      },
    },
    {
      name: "send_message_to_admin",
      description:
        "Send a message from the member to ABCAC admin. Confirm the subject and body with the member first.",
      input_schema: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Message subject." },
          body: { type: "string", description: "Message body." },
        },
        required: ["subject", "body"],
      },
    },
    {
      name: "update_my_profile",
      description:
        "Update allowed fields on the member's own profile. Only name, phone, address, city, state, and zip may be changed — never email, role, or status.",
      input_schema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Full legal name (split into first/last)." },
          phone: { type: "string" },
          address: { type: "string", description: "Street / mailing address line." },
          city: { type: "string" },
          state: { type: "string" },
          zip: { type: "string" },
        },
      },
    },
  ];
}

export function getMemberExecutors(ctx: MemberToolContext): Record<string, ToolExecutor> {
  const { sb, uid } = ctx;

  /**
   * The per-credential renewal rules, WITH whether the read failed.
   *
   * It used to be `const { data } = await …`, which discards the `error`
   * supabase-js RESOLVES with — so an unreadable `cert_schedules` came back as
   * an empty list, indistinguishable from a credential ABCAC has genuinely not
   * scheduled. `create_my_plan` then had the assistant tell the member, out
   * loud, that ABCAC had not published their renewal requirement. The error is
   * bound here so the one caller that states the difference can.
   */
  async function fetchSchedules(): Promise<{
    schedules: CertSchedule[];
    readFailed: boolean;
  }> {
    try {
      const { data, error } = await sb
        .from("cert_schedules")
        .select(CERT_SCHEDULE_SELECT);
      if (error) {
        console.error("[assistant/member-tools] cert_schedules read failed:", error);
        return { schedules: [], readFailed: true };
      }
      return { schedules: (data as CertSchedule[]) ?? [], readFailed: false };
    } catch (err) {
      console.error("[assistant/member-tools] cert_schedules read threw:", err);
      return { schedules: [], readFailed: true };
    }
  }

  /**
   * The tables whose read DID NOT ANSWER, logged once each on the way past.
   *
   * Every caller below used to write `?? []` or `?? null` over a dropped error.
   * supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing
   * thrown — postgrest-js only throws under `throwOnError`, which this repo
   * never sets), so each failure arrived looking exactly like an empty record
   * and the member-facing assistant stated the emptiness as fact.
   *
   * The signal is a machine-readable list rather than a sentence, for the same
   * reason `get_my_ceu_status` uses one: a tool result is parsed by a model
   * that will narrate whatever the data implies, and prose alongside the data
   * does not stop it. `unreadable` is ALWAYS present — `[]` when every read
   * answered — because a missing key can be overlooked while an array that is
   * sometimes non-empty cannot be mistaken for data.
   *
   * console.error, not logAndMask: there is no member-facing page here to hand
   * a masked sentence back to, and the Postgres detail must never reach the
   * tool result, which the model would read out.
   */
  function reportUnreadable(
    reads: ReadonlyArray<readonly [table: string, error: unknown]>,
  ): string[] {
    const unreadable: string[] = [];
    for (const [table, error] of reads) {
      if (!error) continue;
      console.error(`[assistant/member-tools] ${table} read failed:`, error);
      unreadable.push(table);
    }
    return unreadable;
  }

  return {
    /**
     * THE MEMBER'S OWN RECORD, WITH WHICH OF ITS TWO READS ANSWERED.
     *
     * Both reads dropped their error, so a failed `profiles` read came back as
     * `profile: null` — the shape of a member with no profile row — and a
     * failed `certifications` read as `[]`, the shape of a member who holds
     * nothing. The assistant then said so to a member whose profile is
     * complete and who holds two credentials.
     *
     * Each field is null here only when nothing could be read; `unreadable`
     * says which. A field is NEVER an empty stand-in for a read that failed.
     */
    async get_my_overview() {
      const [profileRead, certRead] = await Promise.all([
        sb
          .from("profiles")
          .select(
            "first_name,last_name,email,phone,city,state,zip_code,cert_status,account_status",
          )
          .eq("id", uid)
          .maybeSingle(),
        sb
          .from("certifications")
          .select("cert_type,cert_number,status,expiration_date,ic_rc_level")
          .eq("member_id", uid),
      ]);
      const unreadable = reportUnreadable([
        ["profiles", profileRead.error],
        ["certifications", certRead.error],
      ]);
      return JSON.stringify({
        unreadable,
        profile: profileRead.error ? null : profileRead.data ?? null,
        certifications: certRead.error ? null : certRead.data ?? [],
      });
    },

    /**
     * CEU STATUS — WITH WHICH OF ITS THREE READS ACTUALLY ANSWERED.
     *
     * All three used to drop their error, and each one then produced a
     * confident falsehood for the model to speak (supabase-js resolves a
     * failed query with `data: null`, so nothing threw and `?? []` made every
     * failure look like an empty table):
     *   • `certifications` → `activeCerts.length === 0` → "No active
     *     credential on file", said to a member who may hold two, together
     *     with ABCAC's 40/3/3 counselor schedule as their denominator;
     *   • `ceu_records`    → 0 approved hours, said to a member holding dozens;
     *   • `cert_schedules` → the `readFailed` flag #234 added to
     *     fetchSchedules() was destructured away at this one call site.
     *
     * THE SHAPE. The signal is two machine-readable fields rather than a
     * sentence in `note`, because a tool result is parsed by a model that will
     * narrate whatever the numbers imply and a note is just more prose
     * alongside them:
     *   • `unreadable` — the tables whose read did not answer, ALWAYS present
     *     and `[]` when every read did. A missing key can be overlooked; an
     *     empty array that is sometimes non-empty cannot be mistaken for data.
     *   • `requirement_claim` — the shared four-value verdict from
     *     lib/ceu-compliance. "unavailable" whenever `unreadable` is non-empty,
     *     which is that helper's own rule ("True when ANY read the claim
     *     depends on reported an error"): hours are half of "how many more do
     *     I need", so an unreadable `ceu_records` leaves the requirement just
     *     as unscoreable as an unreadable `cert_schedules`.
     * `compliance` is then null exactly when the hours behind it are unknown —
     * never a zero that reads as "you have logged nothing".
     */
    async get_my_ceu_status() {
      const [ceuRead, certRead, scheduleRead] = await Promise.all([
        sb.from("ceu_records").select("hours,category,status").eq("member_id", uid),
        sb
          .from("certifications")
          .select("cert_type,status,expiration_date")
          .eq("member_id", uid),
        fetchSchedules(),
      ]);
      const { data: ceus, error: ceuError } = ceuRead;
      const { data: certs, error: certError } = certRead;
      // console.error, not logAndMask: there is no member-facing page here to
      // hand a masked sentence back to, and the sentence this tool returns is
      // one of the named refusals in lib/ceu-compliance. The Postgres detail
      // goes to the server log only — never into the tool result, which the
      // model would read out. Same as fetchSchedules() above.
      if (ceuError) {
        console.error("[assistant/member-tools] ceu_records read failed:", ceuError);
      }
      if (certError) {
        console.error("[assistant/member-tools] certifications read failed:", certError);
      }

      const unreadable: string[] = [];
      if (ceuError) unreadable.push("ceu_records");
      if (certError) unreadable.push("certifications");
      if (scheduleRead.readFailed) unreadable.push("cert_schedules");

      const records = (ceus as CeuLike[]) ?? [];

      if (unreadable.length > 0) {
        const claim: RequirementClaim = "unavailable";
        return JSON.stringify({
          requirement_claim: claim,
          unreadable,
          // The member's own hours are still facts when `ceu_records` answered;
          // measured against UNSET_REQUIREMENTS, because the requirement is
          // not one of them. Null when they are not facts at all.
          compliance: ceuError ? null : computeCompliance(records, UNSET_REQUIREMENTS),
          note: [
            certError ? CREDENTIALS_UNAVAILABLE_NOTE : null,
            ceuError ? CEU_HOURS_UNAVAILABLE_NOTE : null,
            certError || scheduleRead.readFailed ? REQUIREMENT_UNAVAILABLE_PLAN_NOTE : null,
          ]
            .filter(Boolean)
            .join(" "),
        });
      }

      const { schedules } = scheduleRead;
      const activeCerts = (certs ?? []).filter(
        (c: { status: string | null }) => c.status === "active",
      );
      if (activeCerts.length === 0) {
        // READ, AND GENUINELY EMPTY. The sentence below is true of this member
        // and stays exactly as it was.
        const claim: RequirementClaim = "no-credential";
        const compliance = computeCompliance(records);
        return JSON.stringify({
          requirement_claim: claim,
          unreadable,
          note:
            "No active credential on file, so there is no cert_schedules row to read. " +
            "Figures below are ABCAC's general counselor schedule (40/3/3), not this member's requirement.",
          compliance,
        });
      }
      const perCredential = activeCerts.map(
        (c: { cert_type: string | null }) => {
          const schedule = findScheduleFor(schedules, c.cert_type);
          const compliance = computeCompliance(records, requirementsFromSchedule(schedule));
          return {
            credential: c.cert_type,
            // "unpublished" vs "published" per credential, so a figure ABCAC
            // has not set is not inferred from a null; the credential is
            // active by construction and every read answered to get here.
            requirement_claim: requirementClaim({
              readFailed: false,
              standing: "active",
              status: compliance.status,
            }),
            compliance,
          };
        },
      );
      return JSON.stringify({ unreadable, perCredential });
    },

    async get_my_renewals() {
      const [certRead, scheduleRead] = await Promise.all([
        sb
          .from("certifications")
          .select("cert_type,cert_number,status,expiration_date")
          .eq("member_id", uid),
        fetchSchedules(),
      ]);
      const unreadable = reportUnreadable([["certifications", certRead.error]]);
      // fetchSchedules() has logged its own error already; only the name is
      // added here. A credential list that answered is still worth returning
      // without the schedule: `next_due_date` then falls back to the raw
      // expiration date, which `unreadable` marks as not the scheduled figure.
      if (scheduleRead.readFailed) unreadable.push("cert_schedules");
      if (certRead.error) {
        // `renewals: []` here read as "nothing is due" — said to a member
        // holding two active credentials whose renewal window may be open.
        return JSON.stringify({ unreadable, renewals: null });
      }
      const { schedules } = scheduleRead;
      const rows = (certRead.data ?? [])
        .filter((c: { status: string | null }) => c.status === "active")
        .map(
          (c: {
            cert_type: string | null;
            cert_number: string | null;
            expiration_date: string | null;
          }) => {
            const schedule = findScheduleFor(schedules, c.cert_type);
            if (schedule && c.expiration_date) {
              const due = computeDueFromExpiration(schedule, c.expiration_date);
              return {
                credential: c.cert_type,
                cert_number: c.cert_number,
                next_due_date: due.nextDueDate,
                days_until_due: due.daysUntilDue,
                tier: due.tier,
                in_grace_period: due.inGracePeriod,
                lapsed: due.lapsed,
              };
            }
            return {
              credential: c.cert_type,
              cert_number: c.cert_number,
              next_due_date: c.expiration_date,
              days_until_due: c.expiration_date
                ? Math.ceil(
                    (new Date(c.expiration_date).getTime() - Date.now()) / 86_400_000,
                  )
                : null,
            };
          },
        );
      return JSON.stringify({ unreadable, renewals: rows });
    },

    // The three list reads below all wrote `?? []` over a dropped error, and
    // "you have no documents on file", "you have no invoices" and "you have no
    // messages" are each a statement the assistant then made on a read that
    // never answered. The list is null when the read failed — an absent list
    // cannot be narrated as an empty one — and `[]` only when the table
    // answered and the member genuinely has none.
    async get_my_documents() {
      const { data, error } = await sb
        .from("documents")
        .select("document_type,file_name,status,uploaded_at")
        .eq("member_id", uid)
        .order("uploaded_at", { ascending: false });
      const unreadable = reportUnreadable([["documents", error]]);
      return JSON.stringify({ unreadable, documents: error ? null : data ?? [] });
    },

    async get_my_invoices() {
      const { data, error } = await sb
        .from("invoices")
        .select("invoice_number,description,amount_cents,status,created_at,paid_at")
        .eq("member_id", uid)
        .order("created_at", { ascending: false });
      const unreadable = reportUnreadable([["invoices", error]]);
      // Money owed is the worst of the three to get wrong in either direction:
      // "you owe nothing" to a member with an unpaid invoice, or an invoice
      // invented for one who has none.
      return JSON.stringify({ unreadable, invoices: error ? null : data ?? [] });
    },

    async get_my_messages() {
      const { data, error } = await sb
        .from("messages")
        .select("subject,body,from_name,is_read,created_at")
        .eq("member_id", uid)
        .order("created_at", { ascending: false })
        .limit(25);
      const unreadable = reportUnreadable([["messages", error]]);
      return JSON.stringify({ unreadable, messages: error ? null : data ?? [] });
    },

    /**
     * The member's own requests. All three reads dropped their error, so a
     * member who had asked for a name change and was waiting on it could be
     * told the request did not exist — the one answer that would make them
     * submit it twice.
     *
     * Each list is independent: one unreadable table does not null the two
     * that answered.
     */
    async get_my_requests() {
      const [nameRead, verificationRead, reciprocityRead] = await Promise.all([
        sb
          .from("name_change_requests")
          .select("new_name,reason,status,submitted_at")
          .eq("member_id", uid),
        sb
          .from("verification_requests")
          .select("purpose,recipient_name,status,submitted_at")
          .eq("member_id", uid),
        sb
          .from("reciprocity_requests")
          .select("direction,credential,destination,status,submitted_at")
          .eq("member_id", uid),
      ]);
      const unreadable = reportUnreadable([
        ["name_change_requests", nameRead.error],
        ["verification_requests", verificationRead.error],
        ["reciprocity_requests", reciprocityRead.error],
      ]);
      return JSON.stringify({
        unreadable,
        name_change_requests: nameRead.error ? null : nameRead.data ?? [],
        verification_requests: verificationRead.error ? null : verificationRead.data ?? [],
        reciprocity_requests: reciprocityRead.error ? null : reciprocityRead.data ?? [],
      });
    },

    async create_my_plan() {
      // Read the member's OWN rows only — RLS scopes every select to auth.uid().
      const [profileRead, certRead, ceuRead, appRead, docCountRead, scheduleRead] =
        await Promise.all([
        sb
          .from("profiles")
          .select(
            "first_name,last_name,phone,address_line1,city,state,zip_code",
          )
          .eq("id", uid)
          .maybeSingle(),
        sb
          .from("certifications")
          .select("cert_type,status,expiration_date")
          .eq("member_id", uid),
        sb.from("ceu_records").select("hours,category,status").eq("member_id", uid),
        sb
          .from("applications")
          .select("status,submitted_at")
          .eq("member_id", uid)
          .order("submitted_at", { ascending: false }),
        sb
          .from("document_requests")
          .select("*", { count: "exact", head: true })
          .eq("member_id", uid)
          .eq("status", "open"),
        fetchSchedules(),
      ]);

      // THE FOUR RECORD READS, AND WHY THIS ONE REFUSES INSTEAD OF DEGRADING.
      //
      // `cert_schedules` is deliberately absent from this list: #234 gave an
      // unreadable requirement a truthful form of its own that keeps the rest
      // of the plan, and the suite pins it. The five below back statements with
      // no such form — a count query is the sharpest case, because supabase-js
      // returns `count: null` WITH an error and `?? 0` then printed "All
      // required documents are on file" to a member ABCAC is waiting on.
      const unreadable = reportUnreadable([
        ["profiles", profileRead.error],
        ["certifications", certRead.error],
        ["ceu_records", ceuRead.error],
        ["applications", appRead.error],
        ["document_requests", docCountRead.error],
      ]);
      if (unreadable.length > 0) {
        return JSON.stringify({
          plan_unavailable: true,
          unreadable,
          note: PLAN_RECORD_UNAVAILABLE_NOTE,
        });
      }

      const { data: profile } = profileRead;
      const { data: certs } = certRead;
      const { data: ceus } = ceuRead;
      const { data: apps } = appRead;
      const { count: openDocCount } = docCountRead;
      const { schedules, readFailed: requirementReadFailed } = scheduleRead;

      const certifications = (certs ?? []) as Array<{
        cert_type: string | null;
        status: string | null;
        expiration_date: string | null;
      }>;
      const records = (ceus as CeuLike[]) ?? [];
      const applications = (apps ?? []) as Array<{ status: string | null }>;

      const activeCerts = certifications.filter((c) => c.status === "active");
      // CEU compliance against the soonest-expiring active credential's schedule
      // (same primary-cert logic the dashboard uses), else the 40/3/3 default.
      const primaryCert = activeCerts
        .slice()
        .sort((a, b) => {
          const aD = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
          const bD = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
          return aD - bD;
        })[0];
      const primarySchedule = findScheduleFor(schedules, primaryCert?.cert_type);
      const ceuCompliance = computeCompliance(
        records,
        requirementsFromSchedule(primarySchedule),
      );

      // Schedule-aware next-due date per cert (mirrors the dashboard's planCerts).
      const planCerts = certifications.map((c) => {
        const sched = findScheduleFor(schedules, c.cert_type);
        const nextDue =
          sched && c.expiration_date
            ? computeDueFromExpiration(sched, c.expiration_date).nextDueDate
            : c.expiration_date ?? null;
        return { cert_type: c.cert_type, status: c.status, expiration_date: nextDue };
      });

      const latestApp = applications[0];
      const accountStatus: AccountStatus =
        activeCerts.length > 0
          ? "active"
          : ((latestApp?.status as AccountStatus | undefined) ?? "none");

      const input: MemberPlanInput = {
        profileCompleteness: profileCompleteness(profile),
        accountStatus,
        certifications: planCerts,
        ceuCompliance,
        // A chatbot saying "ABCAC has not published the renewal requirement for
        // your credential yet" because a table was unreadable is the same false
        // statement the pages make, spoken rather than printed — and with no
        // banner beside it to contradict it.
        ceuRequirementReadable: !requirementReadFailed,
        missingDocuments: openDocCount ?? 0,
      };

      return formatPlanSteps(buildMemberPlan(input));
    },

    async log_ceu(input) {
      const hours = Number(input.hours);
      if (!input.course || !input.provider || !input.category || !input.date || !(hours > 0)) {
        throw new Error("Missing or invalid CEU fields (course, provider, hours, category, date).");
      }
      const { error } = await sb.from("ceu_records").insert({
        member_id: uid,
        course_name: String(input.course),
        provider: String(input.provider),
        hours,
        category: String(input.category),
        completion_date: String(input.date),
        status: "pending",
      });
      if (error) throw new Error(error.message);
      return `Logged CEU "${String(input.course)}" (${hours} hrs, ${String(input.category)}) — pending review.`;
    },

    async submit_name_change(input) {
      if (!input.new_name) throw new Error("new_name is required.");
      // THE NAME ON RECORD IS PART OF THE REQUEST, NOT DECORATION.
      //
      // This read dropped its error, so a failed read fell through to the
      // `|| "Member"` fallback and the request was filed claiming the member's
      // current legal name is "Member". Staff review a name change by reading
      // `current_name` against the new one, and approving it writes the new
      // name onto the profile — so a request filed with the wrong before-name
      // is reviewed on a false premise. Refuse to file it instead.
      const { data: profile, error: profileError } = await sb
        .from("profiles")
        .select("first_name,last_name")
        .eq("id", uid)
        .maybeSingle();
      if (profileError) {
        console.error("[assistant/member-tools] profiles read failed:", profileError);
        throw new Error(
          "We could not read the name currently on your record, so we have not submitted the request. " +
            "Nothing has changed. Try again in a minute, and tell the ABCAC office if it keeps happening.",
        );
      }
      const currentName =
        [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Member";
      const { error } = await sb.from("name_change_requests").insert({
        member_id: uid,
        current_name: currentName,
        new_name: String(input.new_name),
        reason: input.note ? String(input.note) : "Other",
        status: "pending",
      });
      if (error) throw new Error(error.message);
      return `Submitted name change request to "${String(input.new_name)}" — pending review.`;
    },

    async submit_verification_request(input) {
      if (!input.purpose || !input.recipient_name) {
        throw new Error("purpose and recipient_name are required.");
      }
      const { error } = await sb.from("verification_requests").insert({
        member_id: uid,
        purpose: String(input.purpose),
        recipient_name: String(input.recipient_name),
        recipient_email: input.recipient_email ? String(input.recipient_email) : null,
        notes: input.notes ? String(input.notes) : null,
        status: "pending",
      });
      if (error) throw new Error(error.message);
      return `Submitted verification request for "${String(input.purpose)}" — pending review.`;
    },

    async start_reciprocity(input) {
      const direction = String(input.direction ?? "");
      if (direction !== "out_of_az" && direction !== "into_az") {
        throw new Error("direction must be 'out_of_az' or 'into_az'.");
      }
      const isOut = direction === "out_of_az";
      if (isOut && !input.board_email) {
        throw new Error("Destination board email is required for an out-of-Arizona transfer.");
      }
      const row: Record<string, unknown> = {
        member_id: uid,
        direction,
        credential: input.credential ? String(input.credential) : null,
        destination: input.destination ? String(input.destination) : null,
        reason: input.reason ? String(input.reason) : null,
        status: "pending",
      };
      if (isOut) {
        row.destination_board_email = input.board_email ? String(input.board_email) : null;
        row.fee_cents = 15000;
        row.payment_status = "unpaid";
      } else {
        row.origin_board = input.destination ? String(input.destination) : null;
        row.origin_board_email = input.board_email ? String(input.board_email) : null;
        row.fee_cents = 0;
        row.payment_status = "none";
      }
      const { error } = await sb.from("reciprocity_requests").insert(row);
      if (error) throw new Error(error.message);
      return isOut
        ? "Started an out-of-Arizona reciprocity request — a $150 transfer fee applies and ABCAC will follow up on payment."
        : "Started an inbound (into-Arizona) reciprocity notice — no fee is due.";
    },

    async send_message_to_admin(input) {
      if (!input.subject || !input.body) throw new Error("subject and body are required.");
      // The 014 guard trigger pins member_id/sender_role/is_read/from_name for
      // non-admin callers, so this is attributed to the member regardless.
      const { error } = await sb.from("messages").insert({
        member_id: uid,
        sender_role: "member",
        subject: String(input.subject),
        body: String(input.body),
        is_read: false,
      });
      if (error) throw new Error(error.message);
      return `Sent your message "${String(input.subject)}" to ABCAC.`;
    },

    async update_my_profile(input) {
      const patch: Record<string, unknown> = {};
      const provided = ALLOWED_PROFILE_FIELDS.filter((f) => input[f] !== undefined);
      if (provided.length === 0) {
        throw new Error("Provide at least one of: name, phone, address, city, state, zip.");
      }
      if (input.name !== undefined) {
        // Once an account is approved the legal name is pinned by the DB guard
        // (036) — the write would "succeed" and change nothing. Route the member
        // to the reviewed name-change request instead of pretending it worked.
        // FAILS CLOSED. The read dropped its error, and a failed read left
        // `me` null — the same shape as an unapproved account — so the gate did
        // not fire, the write went ahead, the 036 trigger silently kept the old
        // name, and the member was told "Updated your profile (name)". That is
        // the exact outcome the comment above exists to prevent, so an
        // unreadable `account_status` takes the locked branch rather than the
        // open one. Thrown before the patch is written, so no field is half
        // applied.
        const { data: me, error: meError } = await sb
          .from("profiles")
          .select("account_status")
          .eq("id", uid)
          .maybeSingle();
        if (meError) {
          console.error("[assistant/member-tools] profiles read failed:", meError);
          throw new Error(
            "We could not check whether your legal name is locked, so nothing has been changed. " +
              "Try again in a minute. If you need your name corrected, submit a Name Change Request " +
              "(Requests → Name Change) with supporting ID and ABCAC staff will update it.",
          );
        }
        if ((me as { account_status?: string | null } | null)?.account_status === "approved") {
          throw new Error(
            "Your legal name is locked on an approved account. Submit a Name Change Request (Requests → Name Change) with supporting ID and ABCAC staff will update it.",
          );
        }
        const parts = String(input.name).trim().split(/\s+/);
        patch.first_name = parts.shift() ?? "";
        patch.last_name = parts.join(" ") || patch.first_name;
      }
      if (input.phone !== undefined) patch.phone = String(input.phone);
      if (input.address !== undefined) patch.address_line1 = String(input.address);
      if (input.city !== undefined) patch.city = String(input.city);
      if (input.state !== undefined) patch.state = String(input.state);
      if (input.zip !== undefined) patch.zip_code = String(input.zip);
      // The 009 guard_profile_update trigger forbids role/approval columns for
      // non-admins, so this can only ever touch the safe fields above.
      const { error } = await sb.from("profiles").update(patch).eq("id", uid);
      if (error) throw new Error(error.message);
      return `Updated your profile (${provided.join(", ")}).`;
    },
  };
}
