"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { issueCertification } from "@/app/(admin)/admin/members/[id]/cert-actions";
import { searchMembers } from "@/app/(admin)/admin/members/member-search-actions";
import { businessToday } from "@/lib/admin-reports";
import { addMonths } from "@/lib/schedules";

const field =
  "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const CREDENTIALS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS", "PRA"] as const;

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXT = ["pdf", "jpg", "jpeg", "png"];

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to issue certifications.",
  bad_request: "Check the form and try again.",
};

/**
 * An approved INITIAL application with no certificate issued for it yet.
 * Approved renewals are not offered here: they extend the existing credential
 * on the Renewals page.
 */
export interface PendingIssuance {
  id: string;
  certType: string;
  appType: string;
  reviewedAt: string | null;
}

/** A notice about the `issueFor` link when its application cannot be issued here. */
export interface IssueForNotice {
  text: string;
  href?: string;
  linkLabel?: string;
}

/**
 * The credential's renewal cycle from cert_schedules, or null when it has no
 * usable schedule. There is no default: without a schedule staff enter the
 * expiration date themselves.
 */
function cycleMonthsFor(scheduleMonths: Record<string, number>, certType: string): number | null {
  const key = certType.trim().toLowerCase();
  const found = Object.entries(scheduleMonths).find(([type]) => type.trim().toLowerCase() === key)?.[1];
  return typeof found === "number" && Number.isInteger(found) && found > 0 ? found : null;
}

/** Issue date (today, Arizona) and the schedule-based expiration ("" without a schedule). */
function prefillDates(scheduleMonths: Record<string, number>, certType: string): { issued: string; expiration: string } {
  const issued = businessToday();
  const months = cycleMonthsFor(scheduleMonths, certType);
  return { issued, expiration: months === null ? "" : addMonths(issued, months) };
}

/**
 * Issue a certification through the issueCertification server action
 * (staff-gated, validated and audited there).
 *
 * On a member page pass `defaultMemberId` (+ that member in `members` for the
 * label): the member is fixed. Without it the form shows a search-by-name/email
 * lookup (searchMembers) instead of loading every profile into a dropdown.
 *
 * `issueFor` (the member page's `?issueFor=<applicationId>` link from the
 * Applications pages) preselects that approved application: the credential,
 * the issue date and — when the credential has a cert_schedules row — the
 * expiration date are filled in.
 */
export function IssueCertForm({
  members = [],
  defaultMemberId,
  pendingApplications = [],
  scheduleMonths = {},
  issueFor = null,
  issueForNotice = null,
}: {
  /** Labels for known members; only needed with `defaultMemberId`. */
  members?: { id: string; label: string }[];
  /** The member page's member: fixes the recipient and hides the lookup. */
  defaultMemberId?: string;
  /** Approved INITIAL applications for this member still awaiting a certificate. */
  pendingApplications?: PendingIssuance[];
  /** credential_type -> renewal_cycle_months, from cert_schedules. No entry = no default expiration. */
  scheduleMonths?: Record<string, number>;
  /** Application id from `?issueFor=`; preselected when it is in `pendingApplications`. */
  issueFor?: string | null;
  /** Shown when `issueFor` names an application that cannot be issued here. */
  issueForNotice?: IssueForNotice | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  // Preselect the application named in the URL (member page only).
  const preselected = issueFor ? pendingApplications.find((app) => app.id === issueFor) ?? null : null;
  const [initialDates] = useState(() => (preselected ? prefillDates(scheduleMonths, preselected.certType) : { issued: "", expiration: "" }));
  const [sourceApplicationId, setSourceApplicationId] = useState<string | null>(preselected?.id ?? null);
  const [credential, setCredential] = useState(preselected?.certType ?? "");
  const [issuedDate, setIssuedDate] = useState(initialDates.issued);
  const [expirationDate, setExpirationDate] = useState(initialDates.expiration);

  // Member lookup (only when no member comes from the page).
  const fixedMember = defaultMemberId
    ? members.find((m) => m.id === defaultMemberId) ?? { id: defaultMemberId, label: "This member" }
    : null;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ id: string; label: string }[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);

  async function runSearch() {
    setSearchNote(null);
    setSearching(true);
    try {
      const res = await searchMembers(query);
      if (!res.ok) {
        setResults([]);
        setSelectedMemberId("");
        setSearchNote(res.message ?? ERRORS[res.error] ?? "Search failed: " + res.error);
        return;
      }
      setResults(res.members);
      setSelectedMemberId(res.members.length === 1 ? res.members[0].id : "");
      setSearchNote(
        res.members.length === 0
          ? "No members match that search."
          : res.members.length >= 20
            ? "Showing the first 20 matches. Add more of the name or email to narrow it."
            : null,
      );
    } catch {
      setSearchNote("Search failed. Check your connection and try again.");
    } finally {
      setSearching(false);
    }
  }

  function quickIssue(app: PendingIssuance) {
    const dates = prefillDates(scheduleMonths, app.certType);
    setSourceApplicationId(app.id);
    setCredential(app.certType);
    setIssuedDate(dates.issued);
    setExpirationDate(dates.expiration);
    setMsg(null);
  }

  // Choosing a different credential by hand drops the link to the application.
  function onCredentialChange(next: string) {
    setCredential(next);
    const linked = pendingApplications.find((app) => app.id === sourceApplicationId);
    if (linked && linked.certType !== next) setSourceApplicationId(null);
  }

  const noSchedule = Boolean(credential) && cycleMonthsFor(scheduleMonths, credential) === null;
  // The application's credential may not be one of the standard options.
  const credentialOptions: string[] = credential && !(CREDENTIALS as readonly string[]).includes(credential) ? [credential, ...CREDENTIALS] : [...CREDENTIALS];

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMsg(null);
    setIsError(false);

    const f = e.currentTarget;
    const memberId = fixedMember ? fixedMember.id : selectedMemberId;
    const certNumber = (f.elements.namedItem("cert_number") as HTMLInputElement).value.trim();
    const icRcLevel = (f.elements.namedItem("ic_rc_level") as HTMLInputElement).value.trim();
    const file = (f.elements.namedItem("certificate_file") as HTMLInputElement).files?.[0];

    if (!memberId || !credential) {
      setMsg("Select a member and a credential.");
      setIsError(true);
      return;
    }
    if (!expirationDate) {
      setMsg(
        noSchedule
          ? `Enter the expiration date. There is no renewal schedule for ${credential}, so it could not be filled in for you.`
          : "Enter the expiration date.",
      );
      setIsError(true);
      return;
    }

    if (file) {
      if (file.size > MAX_BYTES) {
        setMsg("Certificate file must be under 10MB.");
        setIsError(true);
        return;
      }
      if (!ALLOWED_EXT.includes((file.name.split(".").pop() || "").toLowerCase())) {
        setMsg("Certificate file must be a PDF, JPG, or PNG.");
        setIsError(true);
        return;
      }
    }

    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();

      // The file itself still goes browser -> storage (server actions cap the
      // request body at 1 MB; the bucket enforces size/type, migration 054). Only
      // the resulting PATH is sent to the action, which checks it is under this
      // member's certs/ folder before recording it.
      // Upload the physical certificate (optional) to the existing private
      // member-documents bucket under <member_id>/certs/... so the member-read
      // policy (keyed on the leading folder = their uid) can serve it back.
      let certificatePath: string | null = null;
      if (file) {
        const safeName = file.name.replace(/[^\w.\-]+/g, "_").slice(-150);
        certificatePath = `${memberId}/certs/${Date.now()}_${safeName}`;
        const { error: upErr } = await supabase.storage
          .from("member-documents")
          .upload(certificatePath, file, { upsert: false });
        if (upErr) {
          setMsg("Certificate file upload failed: " + upErr.message);
          setIsError(true);
          return;
        }
      }

      const res = await issueCertification(memberId, {
        credential,
        certNumber,
        icRcLevel,
        issuedDate,
        expirationDate,
        certificatePath,
        sourceApplicationId,
      });
      if (!res.ok) {
        setMsg(res.message ?? ERRORS[res.error] ?? "Failed: " + res.error);
        setIsError(true);
        return;
      }

      f.reset();
      setCredential("");
      setIssuedDate("");
      setExpirationDate("");
      setSourceApplicationId(null);
      setQuery("");
      setResults([]);
      setSelectedMemberId("");
      setSearchNote(null);
      setMsg(`${credential} certification issued successfully.`);
      setIsError(false);
      router.refresh();
    } catch {
      setMsg("The certification could not be issued. Check your connection and try again.");
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="max-w-2xl space-y-4 rounded-xl border border-line bg-surface p-6">
      {issueForNotice && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {issueForNotice.text}{" "}
          {issueForNotice.href && (
            <Link href={issueForNotice.href} className="font-semibold underline">{issueForNotice.linkLabel ?? "Open"}</Link>
          )}
        </p>
      )}
      {pendingApplications.length > 0 && (
        <div className="rounded-lg border border-brand/20 bg-brand/[0.04] p-4">
          <div className="mb-2 text-sm font-semibold text-ink">Approved — awaiting a certificate</div>
          <div className="flex flex-wrap gap-2">
            {pendingApplications.map((app) => (
              <button
                key={app.id}
                type="button"
                onClick={() => quickIssue(app)}
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  sourceApplicationId === app.id ? "border-brand bg-brand text-white" : "border-brand/30 bg-white text-brand hover:bg-brand/10"
                }`}
              >
                Issue {app.certType} (initial)
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted">Fills the credential and issue date below from that application, and the expiration date from the credential&apos;s renewal schedule. Add the certificate number, check the dates, then issue. Approved renewals are not listed here: approve them on the Renewals page.</p>
        </div>
      )}

      {fixedMember ? (
        <div>
          <span className="mb-1.5 block text-sm font-semibold">Member</span>
          <p className="rounded-lg border border-line bg-bg px-3 py-2.5 text-sm">{fixedMember.label}</p>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold">Find member</span>
            <span className="flex gap-2">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Enter searches; it must not submit the issue form.
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!searching) void runSearch();
                  }
                }}
                placeholder="Name or email"
                maxLength={100}
                className={field}
              />
              <Button type="button" variant="outline" onClick={runSearch} disabled={searching || query.trim().length < 2}>
                {searching ? "Searching…" : "Search"}
              </Button>
            </span>
          </label>
          {results.length > 0 && (
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold">Member</span>
              <select name="member" className={field} value={selectedMemberId} onChange={(e) => setSelectedMemberId(e.target.value)}>
                <option value="" disabled>— Select member —</option>
                {results.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>
          )}
          {searchNote && <p className="text-xs text-muted">{searchNote}</p>}
        </div>
      )}

      <label className="block">
        <span className="mb-1.5 block text-sm font-semibold">Credential</span>
        <select name="credential" className={field} value={credential} onChange={(e) => onCredentialChange(e.target.value)}>
          <option value="" disabled>— Select credential —</option>
          {credentialOptions.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Certificate Number</span>
          <input name="cert_number" className={field} placeholder="e.g. 123456" />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">IC&amp;RC Level <span className="font-normal text-muted">(optional)</span></span>
          <input name="ic_rc_level" className={field} placeholder="e.g. Level II" />
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Issued Date</span>
          <input name="issued_date" type="date" className={field} value={issuedDate} onChange={(e) => setIssuedDate(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Expiration Date</span>
          <input name="expiration_date" type="date" required className={field} value={expirationDate} onChange={(e) => setExpirationDate(e.target.value)} />
        </label>
      </div>
      {noSchedule && (
        <p className="text-xs text-amber-800">
          There is no renewal schedule for {credential} on the Cert Schedules page, so no expiration date is suggested. Enter it yourself.
        </p>
      )}

      <label className="block">
        <span className="mb-1.5 block text-sm font-semibold">
          Physical Certificate File <span className="font-normal text-muted">(optional — PDF/JPG/PNG, max 10MB)</span>
        </span>
        <input name="certificate_file" type="file" accept=".pdf,.jpg,.jpeg,.png" className="text-sm" />
        <span className="mt-1 block text-xs text-muted">If attached, the member can download it from their Certificate &amp; Wallet Card page.</span>
      </label>

      {msg && (
        <p role={isError ? "alert" : "status"} className={`text-sm ${isError ? "text-red-600" : "text-muted"}`}>{msg}</p>
      )}

      <Button type="submit" disabled={busy}>Issue Certification</Button>
    </form>
  );
}
