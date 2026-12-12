"use client";

import { useState } from "react";
import { paymentsEnabled } from "@/lib/feature-flags";
import { getProductBySlug } from "@/lib/catalog";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";
import { UPLOAD_ACCEPT, buildMemberUploadPath, errorMessage, recordNotSavedMessage, validateUploadFile } from "@/lib/upload-files";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const labelCls = "mb-1.5 block text-sm font-semibold";

type BrowserSupabase = ReturnType<typeof createSupabaseBrowserClient>;

/**
 * Validate + upload a member file to a private bucket. The stored path is
 * `<uid>/<timestamp>_<sanitized name>` — never the raw file name.
 */
async function uploadMemberFile(supabase: BrowserSupabase, bucket: string, uid: string, file: File): Promise<string> {
  const invalid = validateUploadFile(file);
  if (invalid) throw new Error(invalid);
  const path = buildMemberUploadPath(uid, file.name);
  const { error } = await supabase.storage.from(bucket).upload(path, file);
  if (error) throw new Error(`Upload failed: ${errorMessage(error, "please try again")}`);
  return path;
}

/**
 * The record insert failed after the file reached storage: remove the orphaned
 * file where the bucket allows it (best effort) and say exactly what happened.
 */
async function recordFailedAfterUpload(supabase: BrowserSupabase, bucket: string, path: string | null, error: unknown): Promise<Error> {
  if (!path) return new Error(errorMessage(error, "Could not save. Please try again."));
  try { await supabase.storage.from(bucket).remove([path]); } catch { /* not every bucket lets a member delete */ }
  return new Error(recordNotSavedMessage(error));
}

function useInsert(table: string) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function run(buildRow: (userId: string) => Record<string, unknown>) {
    setError(null);
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return false; }
      const { error } = await supabase.from(table).insert(buildRow(user.id));
      if (error) throw error;
      setDone(true);
      router.refresh();
      return true;
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
      return false;
    } finally {
      setLoading(false);
    }
  }
  return { run, loading, error, done, setDone };
}

function Collapsible({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button onClick={() => setOpen(true)} variant="outline" size="sm">{label}</Button>;
  return <div className="rounded-xl border border-line bg-surface p-6">{children}</div>;
}

// ─── Employment (add + edit; member-writable employment_records) ───
export interface EmploymentRecord {
  id: string;
  employer_name: string | null;
  position_title: string | null;
  start_date: string | null;
  end_date: string | null;
  is_current: boolean | null;
}

// The shared add/edit fieldset. When `record` is present we UPDATE that row in
// place (CRUD edit); otherwise we INSERT a new employment record.
function EmploymentFields({ record, onSaved }: { record?: EmploymentRecord; onSaved?: () => void }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const current = g("current").checked;
    const payload = {
      employer_name: g("employer").value.trim(),
      position_title: g("position").value.trim(),
      start_date: g("start").value || null,
      end_date: current ? null : g("end").value || null,
      is_current: current,
    };
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }
      const q = record
        ? supabase.from("employment_records").update(payload).eq("id", record.id).eq("member_id", user.id)
        : supabase.from("employment_records").insert({ member_id: user.id, ...payload });
      const { error: err } = await q;
      if (err) throw err;
      if (!record) f.reset();
      router.refresh();
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h3>{record ? "Edit Employment Record" : "Add Employment Record"}</h3>
      <label className="block"><span className={labelCls}>Employer *</span><input name="employer" className={field} required defaultValue={record?.employer_name ?? ""} /></label>
      <label className="block"><span className={labelCls}>Position / Title *</span><input name="position" className={field} required defaultValue={record?.position_title ?? ""} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block"><span className={labelCls}>Start date</span><input name="start" type="date" className={field} defaultValue={record?.start_date ?? ""} /></label>
        <label className="block"><span className={labelCls}>End date</span><input name="end" type="date" className={field} defaultValue={record?.end_date ?? ""} /></label>
      </div>
      <label className="flex items-center gap-2 text-sm"><input name="current" type="checkbox" className="h-4 w-4" defaultChecked={record?.is_current ?? false} /> Currently employed here</label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : record ? "Save Changes" : "Add Record"}</Button>
    </form>
  );
}

export function AddEmploymentForm() {
  return (
    <Collapsible label="+ Add Employment">
      <EmploymentFields />
    </Collapsible>
  );
}

// Inline edit for an existing employment row (used on the Experience page).
export function EditEmploymentForm({ record }: { record: EmploymentRecord }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Edit</Button>;
  return (
    <div className="rounded-xl border border-line bg-surface p-6">
      <EmploymentFields record={record} onSaved={() => setOpen(false)} />
    </div>
  );
}

export function DeleteEmploymentButton({ id }: { id: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  async function onDelete() {
    if (!confirm("Delete this employment record? This cannot be undone.")) return;
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { error } = await supabase.from("employment_records").delete().eq("id", id).eq("member_id", user.id);
      if (error) { alert(error.message); return; }
      router.refresh();
    } finally {
      setLoading(false);
    }
  }
  return (
    <Button size="sm" variant="ghost" onClick={onDelete} disabled={loading} className="text-red-600 hover:text-red-700">
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Delete"}
    </Button>
  );
}

// ─── Other certification (with optional supporting-document upload) ───
export function AddOtherCertForm() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const file = (f.elements.namedItem("doc") as HTMLInputElement).files?.[0];
    const invalid = file ? validateUploadFile(file) : null;
    if (invalid) { setError(invalid); return; }
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }

      let docPath: string | null = null;
      if (file) docPath = await uploadMemberFile(supabase, "member-documents", user.id, file);

      const { error: insErr } = await supabase.from("other_certifications").insert({
        member_id: user.id,
        credential_title: g("title").value.trim(),
        credential_number: g("number").value.trim() || null,
        issuing_board: g("board").value.trim(),
        issued_date: g("issued").value || null,
        expiration_date: g("expires").value || null,
        doc_path: docPath,
      });
      if (insErr) throw await recordFailedAfterUpload(supabase, "member-documents", docPath, insErr);
      f.reset();
      setSaved(docPath ? "Certification added and your supporting document was uploaded." : "Certification added.");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Collapsible label="+ Add Certification">
      <form onSubmit={onSubmit} className="space-y-4">
        <h3>Add Other Certification</h3>
        <label className="block"><span className={labelCls}>Credential title *</span><input name="title" className={field} required /></label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className={labelCls}>Credential number</span><input name="number" className={field} /></label>
          <label className="block"><span className={labelCls}>Issuing board *</span><input name="board" className={field} required /></label>
          <label className="block"><span className={labelCls}>Issued</span><input name="issued" type="date" className={field} /></label>
          <label className="block"><span className={labelCls}>Expires</span><input name="expires" type="date" className={field} /></label>
        </div>
        <label className="block"><span className={labelCls}>Supporting document (PDF/JPG/PNG, max 10MB)</span>
          <input name="doc" type="file" accept={UPLOAD_ACCEPT} className="text-sm" />
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {saved && <p role="status" className="rounded-lg border border-success/40 bg-success/5 px-3 py-2 text-sm text-success">{saved}</p>}
        <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Add Certification"}</Button>
      </form>
    </Collapsible>
  );
}

// ─── Clinical supervision (keyed on supervisor_id) ───
//
// Optionally links the supervisee to their ABCAC member profile by email so the
// supervised member can SEE the record and the admin can show it in both
// directions (migration 023). The link is resolved server-side via the
// find_member_id_by_email RPC, which exposes only the matched id (or NULL for
// off-platform supervisees — those still record fine via the free-text name).
export function AddSupervisionForm() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNote(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const end = g("end").value;
    const supEmail = g("supEmail").value.trim();
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }

      // Resolve an ABCAC member id from the supervisee's email, if provided.
      let superviseeMemberId: string | null = null;
      if (supEmail) {
        const { data: matchId } = await supabase.rpc("find_member_id_by_email", { p_email: supEmail });
        superviseeMemberId = (matchId as string | null) ?? null;
        if (!superviseeMemberId) {
          setNote("No ABCAC member found for that email — saved as an off-platform supervisee. They won't see this record in their portal.");
        }
      }

      const { error: insErr } = await supabase.from("supervision_records").insert({
        supervisor_id: user.id,
        supervisee_name: g("name").value.trim(),
        supervisee_credential: g("cred").value.trim() || null,
        supervisee_member_id: superviseeMemberId,
        start_date: g("start").value || null,
        end_date: end || null,
        status: end ? "completed" : "active",
      });
      if (insErr) throw insErr;
      f.reset();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Collapsible label="+ Add Supervision Record">
      <form onSubmit={onSubmit} className="space-y-4">
        <h3>Add Supervision Record</h3>
        <label className="block"><span className={labelCls}>Supervisee name *</span><input name="name" className={field} required /></label>
        <label className="block"><span className={labelCls}>Supervisee credential</span><input name="cred" className={field} placeholder="e.g. CAC applicant" /></label>
        <label className="block">
          <span className={labelCls}>Supervisee ABCAC member email</span>
          <input name="supEmail" type="email" className={field} placeholder="optional — links them so they can see this record" />
          <span className="mt-1 block text-xs text-muted">If your supervisee is an ABCAC member, enter their account email to link the record to them.</span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className={labelCls}>Start date</span><input name="start" type="date" className={field} /></label>
          <label className="block"><span className={labelCls}>End date</span><input name="end" type="date" className={field} /></label>
        </div>
        {note && <p className="text-sm text-amber-700">{note}</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Add Record"}</Button>
      </form>
    </Collapsible>
  );
}

export interface SupervisionRecordForEdit {
  id: string;
  supervisee_name: string | null;
  supervisee_credential: string | null;
  start_date: string | null;
  end_date: string | null;
}

// Inline edit for a supervision record the member provides (supervisor_id = them).
// Does not touch supervisee_member_id — that link is only resolved at creation.
export function EditSupervisionForm({ record }: { record: SupervisionRecordForEdit }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const end = g("end").value;
    const payload = {
      supervisee_name: g("name").value.trim(),
      supervisee_credential: g("cred").value.trim() || null,
      start_date: g("start").value || null,
      end_date: end || null,
      status: end ? "completed" : "active",
    };
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }
      const { error: updErr } = await supabase.from("supervision_records").update(payload).eq("id", record.id).eq("supervisor_id", user.id);
      if (updErr) throw updErr;
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Edit</Button>;
  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-line bg-surface p-6">
      <h3>Edit Supervision Record</h3>
      <label className="block"><span className={labelCls}>Supervisee name *</span><input name="name" className={field} required defaultValue={record.supervisee_name ?? ""} /></label>
      <label className="block"><span className={labelCls}>Supervisee credential</span><input name="cred" className={field} placeholder="e.g. CAC applicant" defaultValue={record.supervisee_credential ?? ""} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block"><span className={labelCls}>Start date</span><input name="start" type="date" className={field} defaultValue={record.start_date ?? ""} /></label>
        <label className="block"><span className={labelCls}>End date</span><input name="end" type="date" className={field} defaultValue={record.end_date ?? ""} /></label>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Save Changes"}</Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}

export function DeleteSupervisionButton({ id }: { id: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  async function onDelete() {
    if (!confirm("Delete this supervision record? This cannot be undone.")) return;
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { error } = await supabase.from("supervision_records").delete().eq("id", id).eq("supervisor_id", user.id);
      if (error) { alert(error.message); return; }
      router.refresh();
    } finally {
      setLoading(false);
    }
  }
  return (
    <Button size="sm" variant="ghost" onClick={onDelete} disabled={loading} className="text-red-600 hover:text-red-700">
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Delete"}
    </Button>
  );
}

// ─── Requests ───
function SuccessNote({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-success/40 bg-success/5 p-4 text-sm text-success">{children}</div>;
}

export function NameChangeForm({ currentName }: { currentName: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | "with_doc" | "no_doc">(null);
  if (done) return <SuccessNote>Name change request submitted{done === "with_doc" ? " and your supporting document was uploaded" : ""}. Review takes 5–7 business days.</SuccessNote>;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const file = (f.elements.namedItem("doc") as HTMLInputElement).files?.[0];
    const invalid = file ? validateUploadFile(file) : null;
    if (invalid) { setError(invalid); return; }
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }

      let docPath: string | null = null;
      if (file) docPath = await uploadMemberFile(supabase, "name-change-docs", user.id, file);

      const { error: insErr } = await supabase.from("name_change_requests").insert({
        member_id: user.id, current_name: currentName, new_name: g("newname").value.trim(),
        reason: g("reason").value, doc_path: docPath, status: "pending",
      });
      if (insErr) throw await recordFailedAfterUpload(supabase, "name-change-docs", docPath, insErr);
      setDone(docPath ? "with_doc" : "no_doc");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setLoading(false);
    }
  }
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block"><span className={labelCls}>Current legal name</span><input className={field} value={currentName} disabled /></label>
      <label className="block"><span className={labelCls}>New legal name *</span><input name="newname" className={field} required /></label>
      <label className="block"><span className={labelCls}>Reason *</span>
        <select name="reason" className={field} defaultValue="" required>
          <option value="" disabled>— Select —</option>
          <option>Marriage</option><option>Divorce</option><option>Court Order</option><option>Other</option>
        </select>
      </label>
      <label className="block"><span className={labelCls}>Supporting ID / document (PDF/JPG/PNG, max 10MB)</span>
        <input name="doc" type="file" accept={UPLOAD_ACCEPT} className="text-sm" />
        <span className="mt-1 block text-xs text-muted">e.g. marriage certificate, court order, or government photo ID.</span>
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Submit Request"}</Button>
    </form>
  );
}

// A selectable certification. `certId` is set only for ISSUED credentials
// (rows in public.certifications); member-recorded "other" credentials have a
// null certId and are captured by label/notes instead (cert_id FKs certifications).
export interface VerifyCertOption { value: string; label: string; certId: string | null }

export function VerificationForm({ certOptions = [] }: { certOptions?: VerifyCertOption[] }) {
  const { run, loading, error, done } = useInsert("verification_requests");
  if (done) return <SuccessNote>Verification request submitted successfully. ABCAC staff review it, then email the result to your recipient (when you gave an email address) and to you. The request and its letter appear in the list below.</SuccessNote>;
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const sel = (f.elements.namedItem("cert") as HTMLSelectElement)?.value || "";
    const picked = certOptions.find((o) => o.value === sel);
    const notes = g("notes").value.trim();
    // If the member chose an "other" credential (no cert_id), record which one in notes.
    const composedNotes = [picked && !picked.certId ? `Certification: ${picked.label}` : null, notes || null]
      .filter(Boolean).join(" — ") || null;
    await run((uid) => ({
      member_id: uid, purpose: g("purpose").value.trim(), recipient_name: g("recipient").value.trim(),
      recipient_email: g("email").value.trim() || null, notes: composedNotes,
      cert_id: picked?.certId ?? null, status: "pending",
    }));
  }
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block"><span className={labelCls}>Certification to verify{certOptions.length > 0 ? " *" : ""}</span>
        <select name="cert" className={field} defaultValue="" required={certOptions.length > 0} disabled={certOptions.length === 0}>
          <option value="" disabled>{certOptions.length === 0 ? "No certifications on file" : "— Select —"}</option>
          {certOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <label className="block"><span className={labelCls}>Purpose *</span><input name="purpose" className={field} required placeholder="e.g. Employer verification" /></label>
      <label className="block"><span className={labelCls}>Recipient name *</span><input name="recipient" className={field} required /></label>
      <label className="block"><span className={labelCls}>Recipient email</span><input name="email" type="email" className={field} /></label>
      <label className="block"><span className={labelCls}>Notes</span><input name="notes" className={field} /></label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Submit Request"}</Button>
    </form>
  );
}

// IC&RC reciprocity — full OUT-of-Arizona and INTO-Arizona flows.
//
//  • Transfer OUT of Arizona (member-initiated): carries the IC&RC transfer fee
//    from the product catalog. We persist the request first (so admin always
//    sees it even if the member abandons payment), then start a credit-card-only
//    Stripe Checkout via the existing /api/stripe/checkout. We capture the
//    DESTINATION BOARD EMAIL so the admin can notify the receiving board on
//    approval. If online payment is off or unavailable, the request still
//    persists and the member sees the shared offline-payment notice.
//
//  • Transfer INTO Arizona (inbound notice): no fee. Creates an admin-visible
//    record (origin board + credential) and confirms to the member.
//
// The fee is never typed here: it is the catalog price of the same product the
// checkout route (/api/stripe/checkout) and the staff offline-payment recorder
// (src/lib/offline-payments.ts) charge for a reciprocity request.
const RECIPROCITY_SLUG = "icrc-reciprocity-transfer";
const RECIPROCITY_PRODUCT = getProductBySlug(RECIPROCITY_SLUG);
const RECIPROCITY_FEE_CENTS = RECIPROCITY_PRODUCT ? Math.round(RECIPROCITY_PRODUCT.price * 100) : null;
const RECIPROCITY_FEE_LABEL = RECIPROCITY_FEE_CENTS === null
  ? null
  : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: RECIPROCITY_FEE_CENTS % 100 === 0 ? 0 : 2 }).format(RECIPROCITY_FEE_CENTS / 100);
/** "$150 IC&RC transfer fee", or just "IC&RC transfer fee" if the catalog entry is missing. */
const RECIPROCITY_FEE_TEXT = RECIPROCITY_FEE_LABEL ? `${RECIPROCITY_FEE_LABEL} IC&RC transfer fee` : "IC&RC transfer fee";

export function ReciprocityForm({ credentials = [] }: { /** Credentials on file, offered as suggestions (the field stays free text). */ credentials?: string[] } = {}) {
  const router = useRouter();
  const [direction, setDirection] = useState<"out_of_az" | "into_az">("out_of_az");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | "out_paid" | "out_invoice" | "into">(null);

  if (done === "into")
    return <SuccessNote>Inbound IC&RC reciprocity notice received. ABCAC has your request on file and will contact you within 5 business days. No fee is due for transfers into Arizona.</SuccessNote>;
  if (done === "out_invoice")
    return (
      <div className="space-y-3">
        <SuccessNote>Your outbound IC&RC reciprocity request was submitted. The {RECIPROCITY_FEE_TEXT} is still due. We’ll notify the destination board once your transfer is approved.</SuccessNote>
        <OfflinePaymentNotice />
      </div>
    );
  if (done === "out_paid")
    return <SuccessNote>Your outbound IC&RC reciprocity request was submitted. Redirecting you to pay the {RECIPROCITY_FEE_TEXT}…</SuccessNote>;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const isOut = direction === "out_of_az";
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }

      const row: Record<string, unknown> = {
        member_id: user.id,
        direction,
        credential: g("credential").value.trim() || null,
        destination: g("destination").value.trim() || null,
        reason: g("reason").value.trim() || null,
        status: "pending",
      };
      if (isOut) {
        row.destination_board_email = g("boardEmail").value.trim() || null;
        if (RECIPROCITY_FEE_CENTS !== null) row.fee_cents = RECIPROCITY_FEE_CENTS;
        row.payment_status = "unpaid";
      } else {
        row.origin_board = g("destination").value.trim() || null;
        row.origin_board_email = g("boardEmail").value.trim() || null;
        row.fee_cents = 0;
        row.payment_status = "none";
      }

      // Persist FIRST and read back the new row id so we can hand it to Stripe
      // Checkout. The id rides in the session metadata so the webhook can flip
      // payment_status='paid' on success — without it the fee never
      // reconciles (gap #5).
      const { data: inserted, error: insErr } = await supabase
        .from("reciprocity_requests")
        .insert(row)
        .select("id")
        .single();
      if (insErr) throw insErr;

      // INTO Arizona: no fee — confirm and we're done.
      if (!isOut) { setDone("into"); router.refresh(); return; }

      // OUT of Arizona: start the credit-card Stripe Checkout. Degrade
      // gracefully if payments aren't configured/seeded, or are paused for launch.
      if (!paymentsEnabled) { setDone("out_invoice"); router.refresh(); return; }
      try {
        const res = await fetch("/api/stripe/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: RECIPROCITY_SLUG, reciprocityRequestId: inserted?.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.url) { setDone("out_paid"); window.location.href = data.url as string; return; }
      } catch { /* fall through to invoice messaging */ }
      // Checkout unavailable — request is saved; show how to pay offline.
      setDone("out_invoice");
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "Could not save. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  const isOut = direction === "out_of_az";
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block"><span className={labelCls}>Direction *</span>
        <select
          name="direction"
          className={field}
          value={direction}
          onChange={(e) => setDirection(e.target.value as "out_of_az" | "into_az")}
        >
          <option value="out_of_az">Transfer OUT of Arizona ({RECIPROCITY_FEE_LABEL ? `${RECIPROCITY_FEE_LABEL} fee` : "fee applies"})</option>
          <option value="into_az">Transfer INTO Arizona (no fee)</option>
        </select>
      </label>
      <label className="block"><span className={labelCls}>Credential</span><input name="credential" className={field} placeholder="e.g. CADAC" list={credentials.length ? "reciprocity-credentials" : undefined} defaultValue={credentials.length === 1 ? credentials[0] : undefined} />
        {credentials.length > 0 && <datalist id="reciprocity-credentials">{credentials.map((c) => <option key={c} value={c} />)}</datalist>}
      </label>
      <label className="block">
        <span className={labelCls}>{isOut ? "Destination board (where you're transferring TO)" : "Origin board (where you're transferring FROM)"}</span>
        <input name="destination" className={field} placeholder="e.g. Texas Certification Board" />
      </label>
      <label className="block">
        <span className={labelCls}>{isOut ? "Destination board email *" : "Origin board email"}</span>
        <input name="boardEmail" type="email" className={field} required={isOut} placeholder="board contact email" />
        {isOut && <span className="mt-1 block text-xs text-muted">We’ll notify this board once ABCAC approves your transfer.</span>}
      </label>
      <label className="block"><span className={labelCls}>Reason / notes</span><input name="reason" className={field} /></label>
      {isOut
        ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">A <strong>{RECIPROCITY_FEE_TEXT}</strong> applies{paymentsEnabled ? " and is paid by credit card after you submit." : "."}</p>
            {!paymentsEnabled && <OfflinePaymentNotice compact />}
          </div>
        )
        : <p className="text-sm text-muted">Inbound transfers carry <strong>no fee</strong>. ABCAC will review your notice and follow up.</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={loading}>
        {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : isOut ? (paymentsEnabled ? `Submit & Pay${RECIPROCITY_FEE_LABEL ? ` ${RECIPROCITY_FEE_LABEL}` : ""}` : "Submit Transfer Request") : "Submit Inbound Notice"}
      </Button>
    </form>
  );
}
