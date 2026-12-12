import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { AddEmploymentForm, EditEmploymentForm, DeleteEmploymentButton, AddSupervisionForm, EditSupervisionForm, DeleteSupervisionButton } from "@/components/portal-forms";
import { SectionCard } from "@/components/account/section-card";
import { DataTable } from "@/components/account/data-table";
import { StatusChip } from "@/components/account/status-chip";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_READ_ERROR } from "@/lib/member-safe-error";
import { formatDate as fmt } from "@/lib/format";

export const metadata = { title: "Experience & Credentials" };
export const dynamic = "force-dynamic";

/**
 * What a member reads when the supervision recorded FOR them could not be
 * loaded. Section-specific on purpose: MEMBER_READ_ERROR speaks about a saved
 * packet, and "You are not currently recorded as a supervisee." is a claim
 * about their record that this read did not establish.
 */
const SUPERVISEE_LOAD_ERROR =
  "The supervision an ABCAC supervisor has recorded for you could not be loaded just now, so " +
  "none is listed here. That is not a statement that there is none on file — refresh this page " +
  "in a moment, and contact ABCAC if it keeps happening.";

/** Profile fields joined in via `supervisor:supervisor_id(...)`. */
interface SupervisorProfile {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

/** A supervision_records row, optionally with the supervisor profile join. */
interface SupervisionRecord {
  id: string;
  supervisee_name: string | null;
  supervisee_credential: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string | null;
  supervisor?: SupervisorProfile | null;
}

export default async function ExperiencePage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const uid = __authUserId;

  // Supervision the member RECEIVES (they are the linked supervisee). The
  // try/catch is kept for a genuine transport throw — a query error does not
  // throw at all — but it was never the guard: `if (!error)` consulted the
  // error and then dropped it, so a failed read left this list empty, logged
  // NOTHING, and made the whole "Supervision You Receive" section disappear
  // (it renders only when the list is non-empty). A member who is supervised
  // saw a page with no sign that the record exists, and nobody could tell from
  // the server log that the read had failed. Bound and surfaced below.
  let supervisedBy: SupervisionRecord[] = [];
  let supervisedByError: string | null = null;
  try {
    const { data, error } = await supabase
      .from("supervision_records")
      .select("*, supervisor:supervisor_id(first_name,last_name,email)")
      .eq("supervisee_member_id", uid)
      .order("start_date", { ascending: false });
    if (error) {
      supervisedByError = logAndMask(
        "account/experience:supervision_records:supervisee",
        error,
        MEMBER_READ_ERROR,
      );
    } else {
      supervisedBy = (data as SupervisionRecord[] | null) ?? [];
    }
  } catch (err) {
    supervisedByError = logAndMask(
      "account/experience:supervision_records:supervisee",
      err,
      MEMBER_READ_ERROR,
    );
  }

  const [{ data: emp, error: empError }, { data: sup, error: supError }] = await Promise.all([
    supabase.from("employment_records").select("*").eq("member_id", uid).order("start_date", { ascending: false }),
    supabase.from("supervision_records").select("*").eq("supervisor_id", uid).order("start_date", { ascending: false }),
  ]);

  // A failed read rendered "No employment records yet. Add your work history to
  // support your application." — which tells a member who entered their history
  // years ago that it is gone, and invites them to type it again as duplicates.
  //
  // ONE ERROR PER TABLE, because the two tables make two separate claims.
  // These were a single `empError || supError` flag, so a failed supervision
  // read also told a member with no employment history that their employment
  // records could not be loaded — a refusal to say a true thing, which sends
  // them to ABCAC about a table that answered perfectly well. Refusing to make
  // a true statement is as much a bug as making a false one.
  const employmentError = empError
    ? logAndMask("account/experience:employment_records", empError, MEMBER_READ_ERROR)
    : null;
  const supervisionError = supError
    ? logAndMask("account/experience:supervision_records", supError, MEMBER_READ_ERROR)
    : null;
  /** One banner at the top when ANY of the three reads did not answer. */
  const loadError = employmentError ?? supervisionError ?? supervisedByError;

  function supervisorName(s: SupervisionRecord): string {
    const sup = s.supervisor;
    if (sup) {
      const n = [sup.first_name, sup.last_name].filter(Boolean).join(" ");
      return n || sup.email || "Your supervisor";
    }
    return "Your supervisor";
  }

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Experience & Credentials" intro="Record your work history and any clinical supervision you provide. Certifications from other organizations now live on the Certificate & Wallet Card page." />

      {loadError && (
        <Section compact>
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} Where a section below says your records could not be loaded, it is
            empty for that reason and not because you have none — do not re-enter them.
          </div>
        </Section>
      )}

      <Section compact title="Employment History">
        <SectionCard title="Employment records" action={<AddEmploymentForm />}>
          <DataTable
            head={["Employer", "Position", "Start", "End", ""]}
            rows={(emp ?? []).map((e) => [
              e.employer_name, e.position_title, fmt(e.start_date), e.is_current ? "Present" : fmt(e.end_date),
              <div key="actions" className="flex flex-wrap gap-1">
                <EditEmploymentForm record={{ id: e.id, employer_name: e.employer_name, position_title: e.position_title, start_date: e.start_date, end_date: e.end_date, is_current: e.is_current }} />
                <DeleteEmploymentButton id={e.id} />
              </div>,
            ])}
            empty={
              employmentError
                ? "Your employment records could not be loaded just now, so none are listed here."
                : "No employment records yet. Add your work history to support your application."
            }
          />
        </SectionCard>
      </Section>

      <Section compact id="supervision" title="Clinical Supervision">
        <SectionCard
          title="Supervision you provide"
          description="If you hold or are pursuing the CCS credential, record the supervision you provide here."
          action={<AddSupervisionForm />}
        >
          <DataTable
            head={["Supervisee", "Credential", "Start", "End", "Status", ""]}
            rows={((sup ?? []) as SupervisionRecord[]).map((s) => [
              s.supervisee_name,
              s.supervisee_credential,
              fmt(s.start_date),
              s.end_date ? fmt(s.end_date) : "Present",
              s.status ? <StatusChip status={s.status} /> : "—",
              <div key="actions" className="flex flex-wrap gap-1">
                <EditSupervisionForm record={{ id: s.id, supervisee_name: s.supervisee_name, supervisee_credential: s.supervisee_credential, start_date: s.start_date, end_date: s.end_date }} />
                <DeleteSupervisionButton id={s.id} />
              </div>,
            ])}
            empty={
              supervisionError
                ? "Your supervision records could not be loaded just now, so none are listed here."
                : "No supervision records yet."
            }
          />
        </SectionCard>
      </Section>

      {/* Shown when there is something to show OR when the read that would have
          found it failed. Gating on `length > 0` alone is what made a failed
          read invisible: the section simply was not there, which reads to a
          supervised member exactly like having no record. */}
      {(supervisedBy.length > 0 || supervisedByError) && (
        <Section compact title="Supervision You Receive">
          <SectionCard
            title="Supervision you receive"
            description="Supervision records where an ABCAC supervisor has linked you as their supervisee."
          >
            {supervisedByError ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
                {SUPERVISEE_LOAD_ERROR}
              </div>
            ) : (
              <DataTable
                head={["Supervised by", "Your credential", "Start", "End", "Status"]}
                rows={supervisedBy.map((s) => [
                  supervisorName(s),
                  s.supervisee_credential,
                  fmt(s.start_date),
                  s.end_date ? fmt(s.end_date) : "Present",
                  s.status ? <StatusChip status={s.status} /> : "—",
                ])}
                empty="You are not currently recorded as a supervisee."
              />
            )}
          </SectionCard>
        </Section>
      )}
    </>
  );
}
