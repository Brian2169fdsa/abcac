import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantTool, ToolExecutor } from "./run";
import {
  computeCompliance,
  governingCredential,
  requirementClaim,
  requirementsFromSchedule,
  REQUIREMENT_UNAVAILABLE_PLANNING_NOTE,
  type CeuLike,
  type ComplianceResult,
  type RequirementClaim,
} from "@/lib/ceu-compliance";
import {
  CERT_SCHEDULE_SELECT,
  findScheduleFor,
  computeDueFromExpiration,
  addDays,
  daysBetween,
  type CertSchedule,
} from "@/lib/schedules";

/**
 * ADMIN planning / drafting tools (WP — gap planning).
 *
 * These extend the admin assistant so it can HELP PLAN rather than only answer
 * or act. Every tool here is strictly READ-ONLY or DRAFT-ONLY:
 *
 *   • summarize_member_status — reads the member's certs/CEUs/application/docs
 *     via the passed admin client and returns a structured status the model can
 *     narrate. No writes.
 *   • create_plan — derives an ORDERED list of steps with suggested due dates
 *     from the member's REAL data (cert expiration, CEU shortfall, missing
 *     docs). Returns a plan object only; it NEVER writes a row.
 *   • draft_message — composes a member-addressed message body from a brief and
 *     returns the draft text ONLY. It NEVER inserts into `messages`; a human
 *     admin sends it manually (via the existing send_message_to_member tool,
 *     after they have reviewed and approved the wording).
 *
 * The data-shaping logic lives in PURE functions (they take plain data in) so
 * they are unit-testable without a database. The executors are thin wrappers
 * that fetch real rows through the RLS-aware/service client and delegate to the
 * pure helpers. Mirrors the read pattern in admin-tools.ts get_member_overview.
 */

export interface PlanningToolContext {
  /** RLS-scoped cookie client — reads (the route already gated admin access). */
  sb: SupabaseClient;
  /** Service-role client — mirrors how admin reads/writes use `admin`. */
  admin: SupabaseClient;
}

// ── Plain data shapes the pure helpers operate on ──────────────────────────

export interface CertRow {
  cert_type: string | null;
  cert_number?: string | null;
  status: string | null;
  expiration_date: string | null;
  ic_rc_level?: string | null;
}

export interface DocRow {
  document_type: string | null;
  status: string | null;
}

export interface ApplicationRow {
  app_type: string | null;
  cert_type: string | null;
  status: string | null;
  submitted_at?: string | null;
}

export type PlanGoal = "initial certification" | "renewal";

export interface PlanStep {
  /** 1-based execution order. */
  order: number;
  /** Short, human-readable step title. */
  title: string;
  /** What the member must do / what is outstanding. */
  detail: string;
  /** Suggested due date (yyyy-mm-dd) the admin can adjust. Null when N/A. */
  due_date: string | null;
  /** Coarse category for grouping in the UI. */
  category: "application" | "documents" | "ceu" | "renewal" | "exam";
}

export interface MemberStatusSummary {
  member_id: string;
  /**
   * THE TABLES WHOSE READ DID NOT ANSWER. Always present, `[]` when every read
   * answered.
   *
   * supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing
   * thrown), so `gather()`'s `?? []` used to turn each failure into an empty
   * table and this summary stated the emptiness as fact: no active
   * credentials, no open applications, no documents on file — about a member
   * whose record the staff assistant simply could not read. Every field below
   * whose read failed is null here, and null is never a stand-in for a figure.
   */
  unreadable: string[];
  /** Null when `profiles` did not answer — never the "Member" placeholder. */
  name: string | null;
  account_status: string | null;
  cert_status: string | null;
  active_credentials: Array<{
    credential: string | null;
    cert_number: string | null;
    expiration_date: string | null;
  }> | null;
  pending_credentials: number | null;
  open_applications: Array<{ type: string | null; cert: string | null; status: string | null }> | null;
  documents: { total: number; pending: number; approved: number; rejected: number } | null;
  ceu: Pick<
    ComplianceResult,
    "totalApproved" | "remaining" | "ethicsRemaining" | "culturalRemaining" | "compliant" | "status"
  > | null;
  /**
   * WHETHER THE `ceu` FIGURES ABOVE MAY BE READ AS FACTS.
   *
   * `remaining: null` with `status: "unknown"` is what an unpublished
   * requirement looks like AND what an unreadable `cert_schedules` looks like
   * (supabase-js resolves a failed query with `data: null`, so the schedule
   * list arrives empty either way). A model handed only those two fields
   * narrates the first reading, which is a claim about ABCAC's configuration
   * that nothing here checked. The claim is a separate field rather than a
   * sentence inside one, because a tool result is parsed, not read: see
   * `requirementClaim` in lib/ceu-compliance, whose "unavailable" outranks the
   * other three for this reason.
   */
  ceu_requirement_claim: RequirementClaim;
}

export interface MemberPlan {
  member_id: string;
  goal: PlanGoal;
  /** Date the plan was computed against (yyyy-mm-dd). */
  as_of: string;
  steps: PlanStep[];
  /**
   * Which claim about the CEU requirement this plan is entitled to make, on a
   * renewal plan (an initial-certification plan reads no requirement at all,
   * so the field is absent there rather than guessed).
   *
   * "unavailable" is the read failure, and it is a FIELD rather than wording
   * inside `steps[].detail` so that the model cannot take the absence of CEU
   * steps for a member who has nothing left to do: on a failed read every
   * shortfall is null, which is byte-identical to a member in the clear.
   */
  ceu_requirement_claim?: RequirementClaim;
  /** A short flat note when no steps are needed (e.g. already compliant). */
  note?: string;
  /** IMPORTANT: this is a DRAFT plan; nothing was written to the database. */
  draft_only: true;
}

// Documents a complete initial-certification packet typically needs. Used only
// to flag what is MISSING — we never invent data the member already supplied.
const REQUIRED_INITIAL_DOCS = [
  "application",
  "transcript",
  "supervision",
  "background_check",
] as const;

const DEFAULT_STEP_SPACING_DAYS = 30;

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Pure: classify a member's document set into counts by status. */
/**
 * WHAT THE STAFF ASSISTANT SAYS WHEN THE RECORD BEHIND A PLAN DID NOT ANSWER.
 *
 * A plan is a list of steps asserted about one member — documents still
 * needed, hours still to earn, an application still to submit — and each step
 * has a read behind it. On a failed read every step is a guess, and
 * `draft_message` puts the guesses in a letter over ABCAC's signature. There
 * is no honest degraded plan, so neither tool builds one.
 *
 * `cert_schedules` is NOT covered by this: #234 gave an unreadable renewal
 * requirement a truthful form that keeps the rest of the plan, and both tools
 * keep using it.
 */
export const PLANNER_RECORD_UNAVAILABLE_NOTE =
  "ABCAC's record for this member could not be read just now, so no plan was built and nothing was changed. " +
  "Try again in a minute; if it keeps happening, the portal's database read is failing and the office should be told.";

export function summarizeDocuments(
  docs: DocRow[],
): NonNullable<MemberStatusSummary["documents"]> {
  const total = docs.length;
  const by = (s: string) => docs.filter((d) => (d.status ?? "").toLowerCase() === s).length;
  return { total, pending: by("pending"), approved: by("approved"), rejected: by("rejected") };
}

/**
 * Pure: which of the expected initial-certification documents are not yet on
 * file in an approved/pending state. Case-insensitive substring match against
 * the member's document_type values. Returns the missing requirement keys.
 */
export function missingInitialDocs(docs: DocRow[]): string[] {
  const present = docs
    .filter((d) => (d.status ?? "").toLowerCase() !== "rejected")
    .map((d) => (d.document_type ?? "").toLowerCase());
  return REQUIRED_INITIAL_DOCS.filter(
    (req) => !present.some((p) => p.includes(req.replace(/_/g, " ")) || p.includes(req)),
  );
}

/**
 * Pure: build an ORDERED plan toward a goal from already-fetched member data.
 *
 * No DB access — this is the unit-testable core of `create_plan`. The caller
 * fetches certs/CEUs/docs/applications/schedule and passes plain data in.
 *
 * Ordering rules:
 *  - "initial certification": application → missing documents → exam.
 *  - "renewal": CEU shortfall (total, then ethics, then cultural) → renewal
 *    paperwork due by the credential's expiration date.
 * Each step gets a suggested due date derived from REAL data where available
 * (credential expiration), otherwise spaced forward from `asOf`.
 */
export function buildPlan(args: {
  memberId: string;
  goal: PlanGoal;
  certs: CertRow[];
  ceus: CeuLike[];
  docs: DocRow[];
  applications: ApplicationRow[];
  schedule?: CertSchedule | null;
  /**
   * False when the caller's `cert_schedules` read REPORTED AN ERROR. Derived
   * from that error, never from the emptiness of the data — `schedule` is
   * null/undefined both for a credential ABCAC has not scheduled and for a
   * table nobody could read, and only the caller can tell the two apart.
   *
   * Defaults to TRUE, so a caller that does not pass it keeps the meaning it
   * had before. Mirrors `ceuRequirementReadable` on MemberPlanInput
   * (lib/member-plan.ts), which #234 added to the member-facing plan for the
   * same reason.
   */
  ceuRequirementReadable?: boolean;
  asOf?: string | Date;
}): MemberPlan {
  const { memberId, goal, certs, ceus, docs, applications, schedule } = args;
  const asOf = args.asOf ? new Date(typeof args.asOf === "string" ? `${args.asOf.slice(0, 10)}T00:00:00Z` : args.asOf) : new Date();
  const asOfIso = toIsoDate(asOf);
  const steps: PlanStep[] = [];
  // Set on the renewal path only; an initial-certification plan never reads a
  // CEU requirement, so it makes no claim about one.
  let claim: RequirementClaim | undefined;
  /** The read-failure step, kept by reference so the dating loops skip it. */
  let unavailableStep: PlanStep | undefined;

  // A monotonically spaced fallback due date for steps with no anchor date.
  let spacing = 0;
  const nextSpacedDue = (): string => {
    spacing += DEFAULT_STEP_SPACING_DAYS;
    return addDays(asOfIso, spacing);
  };

  if (goal === "initial certification") {
    const hasOpenApp = applications.some(
      (a) => (a.status ?? "").toLowerCase() !== "approved" && (a.status ?? "") !== "",
    );
    if (!hasOpenApp) {
      steps.push({
        order: 0,
        title: "Submit certification application",
        detail:
          "No active certification application is on file. Start the application for the desired credential.",
        due_date: nextSpacedDue(),
        category: "application",
      });
    }

    for (const missing of missingInitialDocs(docs)) {
      steps.push({
        order: 0,
        title: `Provide ${missing.replace(/_/g, " ")}`,
        detail: `Required supporting document "${missing.replace(/_/g, " ")}" is not yet on file (or was rejected).`,
        due_date: nextSpacedDue(),
        category: "documents",
      });
    }

    const pendingDocs = docs.filter((d) => (d.status ?? "").toLowerCase() === "pending").length;
    if (pendingDocs > 0) {
      steps.push({
        order: 0,
        title: "Await document review",
        detail: `${pendingDocs} submitted document(s) are pending ABCAC review.`,
        due_date: nextSpacedDue(),
        category: "documents",
      });
    }

    steps.push({
      order: 0,
      title: "Schedule and pass the IC&RC exam",
      detail:
        "Once the application and documents are accepted, schedule the IC&RC exam (in-person in Phoenix/Flagstaff or remote proctoring).",
      due_date: nextSpacedDue(),
      category: "exam",
    });
  } else {
    // renewal
    const records = ceus;
    const compliance = computeCompliance(records, requirementsFromSchedule(schedule ?? undefined));

    // WHICH OF THE TWO THINGS A MISSING FIGURE MEANS IS NOT SOMETHING THIS
    // FUNCTION CAN SEE. An unreadable `cert_schedules` and a credential ABCAC
    // has not scheduled both arrive as `schedule == null` → UNSET_REQUIREMENTS
    // → `unknownRequirements` full → the "not published" step below, which told
    // staff ABCAC's own configuration was missing and sent them to re-enter
    // figures that are probably already there. Only the caller's read knows
    // which it was; "unavailable" outranks the rest, as in requirementClaim().
    claim = requirementClaim({
      readFailed: args.ceuRequirementReadable === false,
      standing: governingCredential(certs).standing,
      status: compliance.status,
    });

    if (claim === "unavailable") {
      unavailableStep = {
        order: 0,
        title: "CEU requirement could not be read",
        // No figure of any kind: a read that did not answer scores nothing,
        // and the hours in this plan come from the same gather() call.
        detail: REQUIREMENT_UNAVAILABLE_PLANNING_NOTE,
        // Stays null below, where the other CEU steps are dated: a date on
        // this step would read as a deadline for work, and the only thing
        // outstanding is a read that has to be tried again.
        due_date: null,
        category: "ceu",
      };
      steps.push(unavailableStep);
    } else {
      if (compliance.remaining !== null && compliance.remaining > 0) {
        steps.push({
          order: 0,
          title: `Earn ${compliance.remaining} more CEU hour(s)`,
          detail: `${compliance.totalApproved} of ${compliance.requiredTotal} approved CEU hours on file. ${compliance.remaining} more needed for renewal.`,
          due_date: null,
          category: "ceu",
        });
      }
      if (compliance.ethicsRemaining !== null && compliance.ethicsRemaining > 0) {
        steps.push({
          order: 0,
          title: `Earn ${compliance.ethicsRemaining} more Ethics CEU hour(s)`,
          detail: `Ethics requirement is ${compliance.requiredEthics} hour(s); ${compliance.ethicsRemaining} still needed.`,
          due_date: null,
          category: "ceu",
        });
      }
      if (compliance.culturalRemaining !== null && compliance.culturalRemaining > 0) {
        steps.push({
          order: 0,
          title: `Earn ${compliance.culturalRemaining} more Cultural Diversity CEU hour(s)`,
          detail: `Cultural Diversity requirement is ${compliance.requiredCultural} hour(s); ${compliance.culturalRemaining} still needed.`,
          due_date: null,
          category: "ceu",
        });
      }

      // A requirement ABCAC has not published is not "nothing to do" — it is a
      // blocker the admin needs to see, so it becomes its own step. Reachable
      // only where the read ANSWERED and came back without a figure.
      if (compliance.unknownRequirements.length > 0) {
        steps.push({
          order: 0,
          title: "CEU requirement not published for this credential",
          detail: `ABCAC has not set the ${compliance.unknownRequirements.join(", ")} for this credential, so renewal readiness cannot be scored. ${compliance.totalApproved} approved hours are on file. Set the figures in Admin → Cert Schedules.`,
          due_date: null,
          category: "ceu",
        });
      }
    }

    // Anchor renewal paperwork to the active credential's expiration date.
    const activeCert = certs.find((c) => (c.status ?? "").toLowerCase() === "active" && c.expiration_date);
    let renewalDue: string | null = null;
    if (activeCert?.expiration_date) {
      const due = computeDueFromExpiration(
        { grace_period_days: schedule?.grace_period_days ?? 0 },
        activeCert.expiration_date,
        asOfIso,
      );
      renewalDue = due.nextDueDate;
    }

    // Back-date CEU step due dates so CEUs are finished before paperwork is due.
    if (renewalDue) {
      const ceuDue = daysBetween(asOfIso, renewalDue) > 30 ? addDays(renewalDue, -30) : asOfIso;
      for (const s of steps) {
        if (s.category === "ceu" && s !== unavailableStep) s.due_date = ceuDue;
      }
    } else {
      for (const s of steps) {
        if (s.category === "ceu" && s !== unavailableStep && s.due_date === null) {
          s.due_date = nextSpacedDue();
        }
      }
    }

    steps.push({
      order: 0,
      title: "Submit renewal before expiration",
      detail: activeCert?.cert_type
        ? `Renew the ${activeCert.cert_type} credential (expires ${activeCert.expiration_date ?? "unknown"}) and pay any renewal fee.`
        : "Submit the renewal application and pay any renewal fee.",
      due_date: renewalDue,
      category: "renewal",
    });
  }

  // Number the steps in their pushed order (already the intended sequence).
  steps.forEach((s, i) => (s.order = i + 1));

  const plan: MemberPlan = {
    member_id: memberId,
    goal,
    as_of: asOfIso,
    steps,
    draft_only: true,
  };
  if (claim) plan.ceu_requirement_claim = claim;
  // "CEU requirements appear satisfied" is a claim about the CEU requirement,
  // so it is gated on the same claim as the step above: on a failed read the
  // unavailable step is in `steps` and this cannot be reached anyway, but a
  // future step-shuffle must not be able to turn a fault into "satisfied".
  if (
    steps.length === 1 &&
    goal === "renewal" &&
    steps[0].category === "renewal" &&
    claim !== "unavailable"
  ) {
    plan.note =
      "CEU requirements appear satisfied; only the renewal submission remains before the credential expires.";
  }
  return plan;
}

/**
 * Pure: compose a member-addressed message DRAFT from a short brief. Returns
 * the draft body text only — this NEVER sends or writes anything.
 */
export function composeDraftMessage(args: {
  memberName?: string | null;
  brief: string;
  steps?: PlanStep[];
}): string {
  const greeting = `Dear ${args.memberName?.trim() || "Member"},`;
  const lines: string[] = [greeting, ""];
  lines.push(args.brief.trim());
  if (args.steps && args.steps.length > 0) {
    lines.push("", "Your next steps:");
    for (const s of args.steps) {
      const when = s.due_date ? ` (suggested by ${s.due_date})` : "";
      lines.push(`${s.order}. ${s.title}${when} — ${s.detail}`);
    }
  }
  lines.push(
    "",
    "Please reach out to the ABCAC office at 480-980-1770 or abcac@abcac.org with any questions.",
    "",
    "Warm regards,",
    "The ABCAC Team",
  );
  return lines.join("\n");
}

// ── Tool definitions (admin surface) ───────────────────────────────────────

export function getPlanningTools(): AssistantTool[] {
  return [
    {
      name: "summarize_member_status",
      description:
        "Read-only. Gather a member's certifications, CEU compliance, open applications, and document review status by id, and return a structured status summary you can narrate. Does NOT change anything.",
      input_schema: {
        type: "object",
        properties: { member_id: { type: "string", description: "The member's profile id." } },
        required: ["member_id"],
      },
    },
    {
      name: "create_plan",
      description:
        "Planning only (NO writes). Build an ordered, dated action plan toward a goal for a member, derived from their real data: open application + missing documents for 'initial certification', or CEU shortfall + renewal-before-expiration for 'renewal'. Returns a draft plan object; present it to the admin as clear numbered steps with dates. Nothing is saved.",
      input_schema: {
        type: "object",
        properties: {
          member_id: { type: "string", description: "The member's profile id." },
          goal: {
            type: "string",
            enum: ["initial certification", "renewal"],
            description: "What the plan should achieve.",
          },
        },
        required: ["member_id", "goal"],
      },
    },
    {
      name: "draft_message",
      description:
        "Drafting only (NEVER sends). Compose a member-addressed message body from a short brief (optionally weaving in a plan's steps). Returns the draft text for the admin to review and edit. To actually deliver it, the admin uses send_message_to_member after approving the wording.",
      input_schema: {
        type: "object",
        properties: {
          member_id: { type: "string", description: "The member's profile id (used to address them by name)." },
          brief: { type: "string", description: "The core point the message should make, in plain language." },
          include_plan_goal: {
            type: "string",
            enum: ["initial certification", "renewal"],
            description: "Optional: if set, append the member's plan steps for this goal to the draft.",
          },
        },
        required: ["member_id", "brief"],
      },
    },
  ];
}

/**
 * The credentials' renewal rules, WITH whether the read failed.
 *
 * It used to be `const { data } = await …` inside a try/catch, which caught
 * nothing a query error can throw: supabase-js RESOLVES a failed query with
 * `{ data: null, error }` (postgrest-js only throws when `throwOnError` is set,
 * which this repo never sets), so `?? []` turned an unreadable table into an
 * empty one and the error was discarded unread. The catch is kept for a
 * genuine transport throw, but it cannot be the only guard.
 *
 * Logged with `console.error` rather than `logAndMask`: nothing here is on a
 * member's screen, so there is no member copy for logAndMask to return — the
 * sentence a caller shows comes from lib/ceu-compliance, and only the server
 * log gets the Postgres detail. Same shape and same reason as
 * `fetchSchedules()` in lib/assistant/member-tools.ts.
 */
async function fetchSchedules(
  client: SupabaseClient,
): Promise<{ schedules: CertSchedule[]; readFailed: boolean }> {
  try {
    const { data, error } = await client
      .from("cert_schedules")
      .select(CERT_SCHEDULE_SELECT);
    if (error) {
      console.error("[assistant/planning-tools] cert_schedules read failed:", error);
      return { schedules: [], readFailed: true };
    }
    return { schedules: (data as CertSchedule[]) ?? [], readFailed: false };
  } catch (err) {
    console.error("[assistant/planning-tools] cert_schedules read threw:", err);
    return { schedules: [], readFailed: true };
  }
}

export function getPlanningExecutors(ctx: PlanningToolContext): Record<string, ToolExecutor> {
  const { sb } = ctx;

  /**
   * THE MEMBER'S RECORD, WITH WHICH OF ITS SIX READS ANSWERED.
   *
   * Five of the six dropped their error. supabase-js RESOLVES a failed query,
   * so `?? []` made every failure look like an empty table and all three tools
   * below spoke the emptiness: the summary reported no credentials and no
   * documents, `create_plan` built a plan of steps the member may already have
   * completed, and `draft_message` put both over ABCAC's signature addressed
   * to the member.
   *
   * `unreadable` names the tables that did not answer. `cert_schedules` is
   * reported separately, through `scheduleReadFailed`, because #234 gave it a
   * truthful degraded form of its own that the callers keep.
   */
  async function gather(memberId: string) {
    const [profileRead, certRead, ceuRead, docRead, appRead, scheduleRead] =
      await Promise.all([
      sb.from("profiles").select("first_name,last_name,account_status,cert_status").eq("id", memberId).maybeSingle(),
      sb.from("certifications").select("cert_type,cert_number,status,expiration_date,ic_rc_level").eq("member_id", memberId),
      sb.from("ceu_records").select("hours,category,status").eq("member_id", memberId),
      sb.from("documents").select("document_type,status").eq("member_id", memberId),
      sb.from("applications").select("app_type,cert_type,status,submitted_at").eq("member_id", memberId),
      fetchSchedules(sb),
    ]);
    // console.error, not logAndMask: these tools answer the STAFF assistant and
    // there is no member-facing page here. The Postgres text must not reach a
    // tool result either way — the model would read it out to whoever asked.
    const unreadable: string[] = [];
    for (const [table, error] of [
      ["profiles", profileRead.error],
      ["certifications", certRead.error],
      ["ceu_records", ceuRead.error],
      ["documents", docRead.error],
      ["applications", appRead.error],
    ] as const) {
      if (!error) continue;
      console.error(`[assistant/planning-tools] ${table} read failed:`, error);
      unreadable.push(table);
    }
    return {
      unreadable,
      profileReadFailed: Boolean(profileRead.error),
      profile: profileRead.error ? null : profileRead.data ?? null,
      certsReadFailed: Boolean(certRead.error),
      certs: (certRead.data as CertRow[]) ?? [],
      ceusReadFailed: Boolean(ceuRead.error),
      ceus: (ceuRead.data as CeuLike[]) ?? [],
      docsReadFailed: Boolean(docRead.error),
      docs: (docRead.data as DocRow[]) ?? [],
      applicationsReadFailed: Boolean(appRead.error),
      applications: (appRead.data as ApplicationRow[]) ?? [],
      schedules: scheduleRead.schedules ?? [],
      /** True when the `cert_schedules` read reported an error. */
      scheduleReadFailed: scheduleRead.readFailed,
    };
  }

  function nameOf(profile: { first_name?: string | null; last_name?: string | null } | null): string {
    return [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Member";
  }

  return {
    async summarize_member_status(input) {
      const memberId = String(input.member_id ?? "");
      if (!memberId) throw new Error("member_id is required.");
      const record = await gather(memberId);
      const { certs, ceus, docs, applications, schedules, scheduleReadFailed } = record;

      const activeCert = certs.find((c) => (c.status ?? "").toLowerCase() === "active");
      const schedule = findScheduleFor(schedules, activeCert?.cert_type);
      const compliance = computeCompliance(ceus, requirementsFromSchedule(schedule));

      const summary: MemberStatusSummary = {
        member_id: memberId,
        unreadable: record.unreadable,
        // Each field below is null exactly when its own read failed. A table
        // that answered is still reported, so one unreadable table does not
        // blank a record the rest of which was read.
        name: record.profileReadFailed ? null : nameOf(record.profile),
        account_status: record.profileReadFailed ? null : record.profile?.account_status ?? null,
        cert_status: record.profileReadFailed ? null : record.profile?.cert_status ?? null,
        active_credentials: record.certsReadFailed
          ? null
          : certs
              .filter((c) => (c.status ?? "").toLowerCase() === "active")
              .map((c) => ({
                credential: c.cert_type,
                cert_number: c.cert_number ?? null,
                expiration_date: c.expiration_date,
              })),
        pending_credentials: record.certsReadFailed
          ? null
          : certs.filter((c) => (c.status ?? "").toLowerCase() === "pending").length,
        open_applications: record.applicationsReadFailed
          ? null
          : applications
              .filter((a) => (a.status ?? "").toLowerCase() !== "approved")
              .map((a) => ({ type: a.app_type, cert: a.cert_type, status: a.status })),
        documents: record.docsReadFailed ? null : summarizeDocuments(docs),
        // The hours are half of "how far along is this member", so an
        // unreadable `ceu_records` leaves nothing here to score. An unreadable
        // `certifications` takes the denominator with it: the schedule is found
        // from the member's own active credential.
        ceu:
          record.ceusReadFailed || record.certsReadFailed
            ? null
            : {
                totalApproved: compliance.totalApproved,
                remaining: compliance.remaining,
                ethicsRemaining: compliance.ethicsRemaining,
                culturalRemaining: compliance.culturalRemaining,
                compliant: compliance.compliant,
                status: compliance.status,
              },
        // Says whether the `ceu` block above is a score, a requirement ABCAC
        // has not set, or a read that never answered. Without it the three are
        // one shape.
        ceu_requirement_claim: requirementClaim({
          // "unavailable" whenever ANY read the claim rests on failed — the
          // helper's own rule. The credential list decides which schedule row
          // applies and the hours decide the shortfall, so either one missing
          // leaves the requirement unscoreable, not merely unpublished.
          readFailed: scheduleReadFailed || record.ceusReadFailed || record.certsReadFailed,
          standing: governingCredential(certs).standing,
          status: compliance.status,
        }),
      };
      return JSON.stringify(summary);
    },

    async create_plan(input) {
      const memberId = String(input.member_id ?? "");
      const goal = String(input.goal ?? "") as PlanGoal;
      if (!memberId) throw new Error("member_id is required.");
      if (goal !== "initial certification" && goal !== "renewal") {
        throw new Error("goal must be 'initial certification' or 'renewal'.");
      }
      const record = await gather(memberId);
      const { certs, ceus, docs, applications, schedules, scheduleReadFailed } = record;
      // Every step of the plan rests on one of these four. `profiles` is not
      // among them — the plan names no field of it — so an unreadable profile
      // does not stop a plan that is otherwise sound.
      const planBlockers = record.unreadable.filter((table) => table !== "profiles");
      if (planBlockers.length > 0) {
        return JSON.stringify({
          plan_unavailable: true,
          unreadable: planBlockers,
          note: PLANNER_RECORD_UNAVAILABLE_NOTE,
        });
      }
      const activeCert = certs.find((c) => (c.status ?? "").toLowerCase() === "active");
      const schedule = findScheduleFor(schedules, activeCert?.cert_type) ?? null;

      const plan = buildPlan({
        memberId,
        goal,
        certs,
        ceus,
        docs,
        applications,
        schedule,
        ceuRequirementReadable: !scheduleReadFailed,
      });
      return JSON.stringify(plan);
    },

    async draft_message(input) {
      const memberId = String(input.member_id ?? "");
      const brief = String(input.brief ?? "").trim();
      if (!memberId) throw new Error("member_id is required.");
      if (!brief) throw new Error("brief is required.");

      const record = await gather(memberId);
      const { profile, certs, ceus, docs, applications, schedules, scheduleReadFailed } = record;

      // THIS DRAFT IS ADDRESSED TO THE MEMBER, over ABCAC's signature.
      //
      // An unreadable `profiles` meant `nameOf(null)` — the letter opened "Dear
      // Member" and stated the rest as ABCAC's own account of their file. Any
      // unreadable table behind a requested plan is worse: the letter would
      // tell them to do work they may already have done, or omit work they owe.
      const goalRaw = input.include_plan_goal ? String(input.include_plan_goal) : "";
      const wantsPlan = goalRaw === "initial certification" || goalRaw === "renewal";
      const blockers = wantsPlan
        ? record.unreadable
        : record.unreadable.filter((table) => table === "profiles");
      if (blockers.length > 0) {
        return JSON.stringify({
          draft_only: true,
          draft_unavailable: true,
          unreadable: blockers,
          note: PLANNER_RECORD_UNAVAILABLE_NOTE,
        });
      }

      let steps: PlanStep[] | undefined;
      if (wantsPlan) {
        const activeCert = certs.find((c) => (c.status ?? "").toLowerCase() === "active");
        const schedule = findScheduleFor(schedules, activeCert?.cert_type) ?? null;
        steps = buildPlan({
          memberId,
          goal: goalRaw,
          certs,
          ceus,
          docs,
          applications,
          schedule,
          // This draft is addressed to the MEMBER. A step blaming ABCAC for a
          // requirement it has in fact published would go out over ABCAC's own
          // signature.
          ceuRequirementReadable: !scheduleReadFailed,
        }).steps;
      }

      const draft = composeDraftMessage({ memberName: nameOf(profile), brief, steps });
      // DRAFT ONLY — return the text; the admin sends it manually after review.
      return JSON.stringify({ draft_only: true, draft });
    },
  };
}
