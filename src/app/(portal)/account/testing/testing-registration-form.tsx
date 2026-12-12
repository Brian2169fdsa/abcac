"use client";

import { useRef, useState } from "react";
import { paymentsEnabled } from "@/lib/feature-flags";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Loader2, Paperclip, Save, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { checkoutErrorMessage, isSettledCheckoutError } from "@/lib/checkout-error-copy";
import { logAndMask } from "@/lib/member-safe-error";
import { MemberMessageError } from "@/lib/member-message-error";
import { ACCOMMODATION_OPTIONS, CREDENTIAL_OPTIONS, EXAM_OPTIONS, type TestingMode } from "@/lib/testing-requests";
import {
  TESTING_DRAFT_DOCUMENTS_NOT_CARRIED,
  TESTING_DRAFT_SAVED,
  draftHasAzbbheLetter,
  testingDraftDocumentPrefix,
  type TestingDraftDocument,
  type TestingDraftView,
} from "@/lib/testing-draft";
import { attachAzbbheLetter, attachTestingDocuments, createTestingRequest, type TestingRequestInput } from "./actions";
import {
  attachTestingDraftAzbbheLetter,
  attachTestingDraftDocuments,
  discardTestingRequestDraft,
  saveTestingRequestDraft,
} from "./draft-actions";

type ProfileDefaults = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  dateOfBirth: string;
};

const field = "h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/15";
const textarea = `${field} h-24 py-3`;

export function TestingRegistrationForm({ defaults, initialMode, draft = null, draftsEnabled = true }: { defaults: ProfileDefaults; initialMode: TestingMode; draft?: TestingDraftView | null; draftsEnabled?: boolean }) {
  // A restored draft wins over the profile defaults for every field it holds:
  // the draft IS what the member last typed, and silently preferring the
  // profile would overwrite a deliberate correction (a new address, the legal
  // name that matches their ID) with the stale value they had just fixed. A
  // field the draft left blank falls back to the profile, which is what an
  // untouched field would have shown anyway.
  const saved = draft?.details;
  const initial = {
    firstName: saved?.purchaserFirstName || defaults.firstName,
    lastName: saved?.purchaserLastName || defaults.lastName,
    email: saved?.purchaserEmail || defaults.email,
    phone: saved?.purchaserPhone || defaults.phone,
    address: saved?.purchaserAddress || defaults.address,
    dateOfBirth: saved?.purchaserDateOfBirth || defaults.dateOfBirth,
  };

  const [mode, setMode] = useState<TestingMode>(saved?.testingMode ?? initialMode);
  const [payingForOther, setPayingForOther] = useState(saved?.payingForOther ?? false);
  const [azbbheApproved, setAzbbheApproved] = useState(saved?.azbbheApproved ?? "");
  const [seeksCredential, setSeeksCredential] = useState(saved?.seeksAbcacCredential ?? false);
  const [accommodations, setAccommodations] = useState(saved?.accommodationsRequested ?? false);
  const [loading, setLoading] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The plain confirmation for a draft save or discard. Never set beside `error`. */
  const [notice, setNotice] = useState<string | null>(null);
  /** Set when the submit matched a registration already saved and unpaid. */
  const [resumeId, setResumeId] = useState<string | null>(null);
  // The draft this page is working on: null until the first save, then the row
  // every later save updates instead of inserting a second one.
  const [draftId, setDraftId] = useState<string | null>(draft?.id ?? null);
  // What ABCAC already holds for this draft. Tracked in state, not read off the
  // file inputs, because the inputs are empty after every reload while the
  // files are still there — and because they are CLEARED once attached, so a
  // second Save draft cannot upload the same file twice under a new path.
  const [attachedDocuments, setAttachedDocuments] = useState<TestingDraftDocument[]>(draft?.supportingDocuments ?? []);
  const [attachedLetter, setAttachedLetter] = useState<string | null>(draft?.azbbheLetterName ?? null);
  const hasStoredLetter = attachedLetter !== null || draftHasAzbbheLetter(draft);
  // `disabled={loading}` only takes effect on the next render, and a submit can
  // also be fired by the Enter key while one is in flight. This ref refuses the
  // second submit outright, so one seat cannot become two saved requests.
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const letterInput = useRef<HTMLInputElement>(null);
  const documentsInput = useRef<HTMLInputElement>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    // The form element is read synchronously: `event.currentTarget` is null
    // once this handler has awaited anything.
    try {
      await run(event.currentTarget);
    } finally {
      submitting.current = false;
    }
  }

  /**
   * The signed-in member, for the storage path an upload goes to.
   *
   * One function for both the draft path and the submit path, deliberately:
   * every upload below must land inside this member's own folder in the private
   * bucket, and that rule is easier to hold when it is written once. It is also
   * the file's only `auth.getUser()` call, which is what keeps the single
   * exemption in tests/member-silent-failures.test.ts pinned to one read.
   */
  async function currentUserId(supabase: ReturnType<typeof createSupabaseBrowserClient>) {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) throw new MemberMessageError("Your session expired. Sign in and resume payment from Exam Registration.");
    return auth.user.id;
  }

  /** The non-empty files currently selected in the two file inputs. */
  function selectedFiles(data: FormData) {
    const letter = data.getAll("azbbheLetter").filter((item): item is File => item instanceof File && item.size > 0)[0];
    const supporting = data.getAll("supportingDocuments").filter((item): item is File => item instanceof File && item.size > 0);
    return { letter, supporting };
  }

  /**
   * Save what has been typed so far.
   *
   * Nothing here validates the registration — that is the point of a draft, and
   * the submit path still applies every rule unchanged. The only refusals are
   * the file size and count limits, which belong to the storage bucket and to
   * the column, and so cannot be deferred to submit time.
   */
  async function saveDraft() {
    if (savingDraft || loading) return;
    const form = formRef.current;
    if (!form) return;
    setSavingDraft(true);
    setError(null);
    setNotice(null);
    setResumeId(null);
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "");
    const { letter, supporting } = selectedFiles(data);
    if (letter && letter.size > 10 * 1024 * 1024) { setError("The AZBBHE approval letter must be under 10MB."); setSavingDraft(false); return; }

    const result = await saveTestingRequestDraft({
      purchaserFirstName: value("purchaserFirstName"), purchaserLastName: value("purchaserLastName"), purchaserEmail: value("purchaserEmail"),
      purchaserPhone: value("purchaserPhone"), purchaserAddress: value("purchaserAddress"), purchaserDateOfBirth: value("purchaserDateOfBirth"),
      examCode: value("examCode"), testingMode: mode, testingLocation: value("testingLocation"),
      seeksAbcacCredential: seeksCredential, credentialLevel: value("credentialLevel"),
      azbbheApproved, azbbheReference: value("azbbheReference"), payingForOther,
      testerFirstName: value("testerFirstName"), testerLastName: value("testerLastName"), testerEmail: value("testerEmail"),
      testerAddress: value("testerAddress"), testerDateOfBirth: value("testerDateOfBirth"),
      accommodationsRequested: accommodations, accommodationsDetail: data.getAll("accommodationsDetail").map(String),
    });
    // The action separates "the write failed" from "the write matched no row"
    // and reports neither as saved. Nothing the member typed is touched either
    // way, so the page is left exactly as it is.
    if (!result.ok) { setError(result.error); setSavingDraft(false); return; }
    setDraftId(result.id);

    try {
      if (attachedDocuments.length + supporting.length > 10) throw new MemberMessageError("Upload no more than 10 supporting files.");
      if (supporting.some((file) => file.size > 10 * 1024 * 1024)) throw new MemberMessageError("Each supporting file must be under 10MB.");
      if (letter || supporting.length) {
        const supabase = createSupabaseBrowserClient();
        const memberId = await currentUserId(supabase);
        const prefix = testingDraftDocumentPrefix(memberId, result.id);
        if (letter) {
          const safeName = letter.name.replace(/[^a-zA-Z0-9._-]/g, "-");
          const path = `${prefix}azbbhe-${crypto.randomUUID()}-${safeName}`;
          const { error: draftLetterError } = await supabase.storage.from("member-documents").upload(path, letter);
          if (draftLetterError) throw draftLetterError;
          const letterAttached = await attachTestingDraftAzbbheLetter(result.id, { name: letter.name, path });
          if (!letterAttached.ok) throw new MemberMessageError(letterAttached.error ?? "Could not attach your AZBBHE approval letter to your draft.");
          setAttachedLetter(letter.name);
          // Cleared because it is now attached: leaving it selected would upload
          // the same file again on the next Save draft, under a new path.
          if (letterInput.current) letterInput.current.value = "";
        }
        if (supporting.length) {
          const stored: TestingDraftDocument[] = [];
          for (const file of supporting) {
            const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
            const path = `${prefix}${crypto.randomUUID()}-${safeName}`;
            const { error: draftUploadError } = await supabase.storage.from("member-documents").upload(path, file);
            if (draftUploadError) throw draftUploadError;
            stored.push({ name: file.name, path });
          }
          const attached = await attachTestingDraftDocuments(result.id, stored);
          if (!attached.ok) throw new MemberMessageError(attached.error ?? "Could not attach your supporting documents to your draft.");
          setAttachedDocuments((existing) => [...existing, ...stored].slice(0, 10));
          if (documentsInput.current) documentsInput.current.value = "";
        }
      }
      setNotice(TESTING_DRAFT_SAVED);
    } catch (draftError) {
      // The draft itself IS saved — that write returned its row above — so the
      // sentence says so rather than reading as "nothing was kept". A Supabase
      // Storage failure arrives here as a provider error object whose text must
      // not reach the screen; logAndMask puts it in the browser console, and
      // only copy marked MemberMessageError is shown verbatim.
      setError(
        draftError instanceof MemberMessageError
          ? draftError.message
          : logAndMask(
              "account/testing:draft_upload",
              draftError,
              "Your draft was saved, but we could not attach your files to it. Everything you typed is kept — try attaching the files again before you submit.",
            ),
      );
    }
    setSavingDraft(false);
  }

  async function discardDraft() {
    if (savingDraft || loading) return;
    setSavingDraft(true);
    setError(null);
    setNotice(null);
    const result = await discardTestingRequestDraft();
    if (!result.ok) { setError(result.error ?? "We could not discard your draft just now."); setSavingDraft(false); return; }
    // Reloading is what makes the confirmation true: the form is rebuilt by a
    // page that now reads no draft, so every field really is blank. The page
    // prints the confirmation on arrival — setting it here would be setting
    // state this component is about to be navigated away from.
    window.location.href = "/account/testing?discarded=1";
  }

  async function run(form: HTMLFormElement) {
    setLoading(true);
    setError(null);
    setNotice(null);
    setResumeId(null);
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "");
    const input: TestingRequestInput = {
      purchaserFirstName: value("purchaserFirstName"), purchaserLastName: value("purchaserLastName"), purchaserEmail: value("purchaserEmail"),
      purchaserPhone: value("purchaserPhone"), purchaserAddress: value("purchaserAddress"), purchaserDateOfBirth: value("purchaserDateOfBirth"),
      examCode: value("examCode"), testingMode: mode, testingLocation: value("testingLocation"), seeksAbcacCredential: seeksCredential,
      credentialLevel: value("credentialLevel"), azbbheApproved: azbbheApproved === "yes",
      azbbheReference: value("azbbheReference"), payingForOther,
      testerFirstName: value("testerFirstName"), testerLastName: value("testerLastName"), testerEmail: value("testerEmail"),
      testerAddress: value("testerAddress"), testerDateOfBirth: value("testerDateOfBirth"), accommodationsRequested: accommodations,
      accommodationsDetail: data.getAll("accommodationsDetail").map(String),
      // Only set when a draft was actually restored, so a submit that never
      // involved one does not make the server read the drafts table at all.
      draftId,
    };
    // AZBBHE licensure candidates must hand ABCAC the evidence up front: staff
    // cannot pre-register them with SMT until the letter and number are on the
    // request and confirmed.
    const azbbheLetter = data.getAll("azbbheLetter").filter((item): item is File => item instanceof File && item.size > 0)[0];
    if (azbbheApproved === "yes") {
      if (!input.azbbheReference?.trim()) { setError("Enter your AZBBHE applicant or license number."); setLoading(false); return; }
      // `hasStoredLetter`, not the file input alone: the input is empty after
      // every reload, so asking it by itself would refuse a member whose letter
      // ABCAC is already holding on their draft and tell them to upload the
      // thing they have already uploaded.
      if (!azbbheLetter && !hasStoredLetter) { setError("Upload your AZBBHE approval-to-test letter."); setLoading(false); return; }
    }
    if (azbbheLetter && azbbheLetter.size > 10 * 1024 * 1024) { setError("The AZBBHE approval letter must be under 10MB."); setLoading(false); return; }

    const result = await createTestingRequest(input);
    if (!result.ok) { setError(result.error); setResumeId(result.duplicateId ?? null); setLoading(false); return; }
    // The registration exists and is payable from here on, so every remaining
    // failure is about an attachment and gets its own sentence — each of which
    // keeps the member OFF this form, because filling it in again is a second
    // registration and a second exam fee.
    if (result.draftCarryFailed) { setError(TESTING_DRAFT_DOCUMENTS_NOT_CARRIED); setLoading(false); return; }
    try {
      const supportingFiles = data.getAll("supportingDocuments").filter((item): item is File => item instanceof File && item.size > 0);
      if (attachedDocuments.length + supportingFiles.length > 10) throw new MemberMessageError("Upload no more than 10 supporting files.");
      if (supportingFiles.some((file) => file.size > 10 * 1024 * 1024)) throw new MemberMessageError("Each supporting file must be under 10MB.");
      if (azbbheLetter || supportingFiles.length) {
        const supabase = createSupabaseBrowserClient();
        const memberId = await currentUserId(supabase);
        if (azbbheLetter) {
          const safeName = azbbheLetter.name.replace(/[^a-zA-Z0-9._-]/g, "-");
          const path = `${memberId}/testing/${result.id}/azbbhe-${crypto.randomUUID()}-${safeName}`;
          const { error: letterError } = await supabase.storage.from("member-documents").upload(path, azbbheLetter);
          if (letterError) throw letterError;
          const letterAttached = await attachAzbbheLetter(result.id, { name: azbbheLetter.name, path });
          if (!letterAttached.ok) throw new MemberMessageError(letterAttached.error ?? "Could not attach your AZBBHE approval letter.");
        }
        const uploaded: { name: string; path: string }[] = [];
        for (const file of supportingFiles) {
          const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
          const path = `${memberId}/testing/${result.id}/${crypto.randomUUID()}-${safeName}`;
          const { error: uploadError } = await supabase.storage.from("member-documents").upload(path, file);
          if (uploadError) throw uploadError;
          uploaded.push({ name: file.name, path });
        }
        if (uploaded.length) {
          // Additive on the server: the files carried over from the draft stay
          // on the registration alongside these.
          const attached = await attachTestingDocuments(result.id, uploaded);
          if (!attached.ok) throw new MemberMessageError(attached.error ?? "Could not attach supporting documents.");
        }
      }
      if (!paymentsEnabled) {
        // Payments paused for launch: the request is saved as awaiting_payment and
        // resumable from Exam Registration once online payment opens.
        window.location.href = "/account/testing?saved=1";
        return;
      }
      const response = await fetch("/api/stripe/checkout", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ testingRequestId: result.id }),
      });
      const checkout = await response.json().catch(() => ({}));
      if (!response.ok || !checkout.url) {
        // The route answers with a machine code (`already_paid`,
        // `price_not_found`, `workflow_required`, …). It is for this client,
        // never for the member, and the shared helper is what the other three
        // pay buttons use. Resuming is the right advice for most codes but
        // NOT for a record the guard just refused as settled: pointing a
        // member back at the button there invites the second charge.
        const settled = isSettledCheckoutError(checkout.error);
        setError(
          checkoutErrorMessage(checkout.error, {
            alreadyPaid:
              "This exam registration has already been paid. Open Exam Registration to see its status.",
            fallback:
              "Your request was saved, but payment could not start. Open Exam Registration from your portal to try again.",
          }) + (settled ? "" : " Your request was saved; you can resume from Exam Registration."),
        );
        setLoading(false);
        return;
      }
      window.location.href = checkout.url;
    } catch (checkoutError) {
      // A Supabase Storage failure lands here as a provider error object, and
      // its text must not reach the screen — logAndMask puts it in the browser
      // console instead. Only copy we marked as ours is shown verbatim.
      setError(
        checkoutError instanceof MemberMessageError
          ? `${checkoutError.message} Your request was saved; you can resume from Exam Registration.`
          : logAndMask(
              "account/testing:registration_upload",
              checkoutError,
              "Your request was saved, but we could not finish attaching your files or start payment. Open Exam Registration from your portal to try again.",
            ),
      );
      setLoading(false);
    }
  }

  const busy = loading || savingDraft;

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-8">
      <section className="rounded-3xl border border-line bg-surface p-6 shadow-sm sm:p-8">
        <div className="flex items-start gap-4"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand"><ShieldCheck className="h-5 w-5" /></span><div><h2 className="text-2xl">Your information</h2><p className="mt-1 text-sm text-muted">Use the legal information that matches your government-issued identification.</p></div></div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-sm font-semibold">First name<input required name="purchaserFirstName" defaultValue={initial.firstName} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold">Last name<input required name="purchaserLastName" defaultValue={initial.lastName} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold">Email<input required type="email" name="purchaserEmail" defaultValue={initial.email} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold">Phone<input required type="tel" name="purchaserPhone" defaultValue={initial.phone} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold">Date of birth<input required type="date" name="purchaserDateOfBirth" defaultValue={initial.dateOfBirth} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold sm:col-span-2 lg:col-span-3">Address matching your ID<textarea required name="purchaserAddress" defaultValue={initial.address} className={`mt-2 ${textarea}`} /></label>
        </div>
      </section>

      <section className="rounded-3xl border border-line bg-surface p-6 shadow-sm sm:p-8">
        <h2 className="text-2xl">Exam selection</h2><p className="mt-1 text-sm text-muted">ABCAC uses this information to pre-register the tester with SMT.</p>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <label className="text-sm font-semibold">IC&amp;RC exam<select required name="examCode" defaultValue={saved?.examCode ?? ""} className={`mt-2 ${field}`}><option value="">Select an exam</option>{EXAM_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <label className="text-sm font-semibold">AZBBHE authorization<select required name="azbbheApproved" value={azbbheApproved} onChange={(event) => setAzbbheApproved(event.target.value)} className={`mt-2 ${field}`}><option value="">Select one</option><option value="yes">Yes, AZBBHE approved me to test</option><option value="no">No / testing for ABCAC certification</option></select></label>
        </div>
        {azbbheApproved === "yes" && <div className="mt-5 grid gap-5 rounded-2xl border border-line bg-bg p-4 sm:grid-cols-2">
          <p className="text-sm text-muted sm:col-span-2">ABCAC confirms your AZBBHE approval before pre-registering you with SMT, so both of these are required.</p>
          <label className="text-sm font-semibold">AZBBHE applicant or license number<input required name="azbbheReference" defaultValue={saved?.azbbheReference ?? ""} className={`mt-2 ${field}`} /></label>
          <label className="text-sm font-semibold">AZBBHE approval-to-test letter<input ref={letterInput} required={!hasStoredLetter} type="file" name="azbbheLetter" accept=".pdf,.jpg,.jpeg,.png" className="mt-2 block w-full rounded-xl border border-dashed border-line bg-surface p-3 text-sm font-normal" />{attachedLetter ? <span className="mt-2 flex items-center gap-2 text-xs font-normal text-brand"><Paperclip className="h-3.5 w-3.5" /> {attachedLetter} is attached to your draft. Choose a file only to replace it.</span> : <span className="mt-2 block text-xs font-normal text-muted">PDF, JPG, or PNG under 10MB. Stored privately and visible only to you and ABCAC staff.</span>}</label>
        </div>}
        <fieldset className="mt-6"><legend className="text-sm font-semibold">Testing mode</legend><div className="mt-2 grid gap-3 sm:grid-cols-2">{([['in_person','In-person exam · $225'],['remote','Remote-proctored exam · $275']] as const).map(([value,label]) => <label key={value} className={`cursor-pointer rounded-2xl border p-4 transition ${mode === value ? 'border-brand bg-brand/[0.05]' : 'border-line'}`}><input type="radio" className="mr-2 accent-brand" checked={mode === value} onChange={() => setMode(value)} /> <span className="font-semibold">{label}</span></label>)}</div></fieldset>
        {mode === "in_person" && <label className="mt-5 block text-sm font-semibold">Preferred testing city or area<input required name="testingLocation" defaultValue={saved?.testingLocation ?? ""} placeholder="Phoenix, Flagstaff, or another preferred area" className={`mt-2 ${field}`} /></label>}
        <label className="mt-6 flex items-start gap-3 rounded-2xl border border-line bg-bg p-4"><input type="checkbox" className="mt-1 accent-brand" checked={seeksCredential} onChange={(event) => setSeeksCredential(event.target.checked)} /><span><strong>Also apply for an ABCAC professional credential</strong><span className="mt-1 block text-sm text-muted">Adds the $150 certification-only processing fee to checkout. Certification approval remains subject to all requirements.</span></span></label>
        {seeksCredential && <label className="mt-4 block text-sm font-semibold">Credential sought<select required name="credentialLevel" defaultValue={saved?.credentialLevel ?? ""} className={`mt-2 ${field}`}><option value="">Select a credential</option>{CREDENTIAL_OPTIONS.map((item) => <option key={item}>{item}</option>)}</select></label>}
      </section>

      <section className="rounded-3xl border border-line bg-surface p-6 shadow-sm sm:p-8">
        <h2 className="text-2xl">Tester and accommodations</h2>
        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-line bg-bg p-4"><input type="checkbox" className="mt-1 accent-brand" checked={payingForOther} onChange={(event) => setPayingForOther(event.target.checked)} /><span><strong>I am paying for someone else</strong><span className="mt-1 block text-sm text-muted">Enter the tester’s information exactly as it appears on their ID.</span></span></label>
        {payingForOther && <div className="mt-5 grid gap-5 sm:grid-cols-2"><label className="text-sm font-semibold">Tester first name<input required name="testerFirstName" defaultValue={saved?.testerFirstName ?? ""} className={`mt-2 ${field}`} /></label><label className="text-sm font-semibold">Tester last name<input required name="testerLastName" defaultValue={saved?.testerLastName ?? ""} className={`mt-2 ${field}`} /></label><label className="text-sm font-semibold">Tester email<input required type="email" name="testerEmail" defaultValue={saved?.testerEmail ?? ""} className={`mt-2 ${field}`} /></label><label className="text-sm font-semibold">Tester date of birth<input required type="date" name="testerDateOfBirth" defaultValue={saved?.testerDateOfBirth ?? ""} className={`mt-2 ${field}`} /></label><label className="text-sm font-semibold sm:col-span-2">Tester address<textarea required name="testerAddress" defaultValue={saved?.testerAddress ?? ""} className={`mt-2 ${textarea}`} /></label></div>}
        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-line bg-bg p-4"><input type="checkbox" className="mt-1 accent-brand" checked={accommodations} onChange={(event) => setAccommodations(event.target.checked)} /><span><strong>Special testing accommodations are requested</strong><span className="mt-1 block text-sm text-muted">The accommodations packet and supporting documentation must be submitted before ABCAC completes pre-registration.</span></span></label>
        {accommodations && <fieldset className="mt-4 rounded-2xl border border-line bg-bg p-4"><legend className="px-1 text-sm font-semibold">Select the accommodations you need <span className="font-normal text-muted">(approved in advance)</span></legend><div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{ACCOMMODATION_OPTIONS.map((option) => <label key={option} className="flex items-start gap-2 text-sm"><input type="checkbox" name="accommodationsDetail" value={option} defaultChecked={saved?.accommodationsDetail.includes(option) ?? false} className="mt-0.5 accent-brand" /> {option}</label>)}</div></fieldset>}
        {accommodations && <div className="mt-4 flex flex-wrap gap-3"><Link href="/account/forms?workflow=testing%3Aaccommodations" className="inline-flex items-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white">Complete digitally <ArrowRight className="h-4 w-4" /></Link><a href="/forms/library/testing-special-accommodations.pdf" download className="inline-flex items-center rounded-xl border border-brand px-4 py-2.5 text-sm font-semibold text-brand">Download paper form</a></div>}
        <label className="mt-6 block text-sm font-semibold">Supporting documents <span className="font-normal text-muted">(optional)</span><input ref={documentsInput} type="file" name="supportingDocuments" multiple accept=".pdf,.jpg,.jpeg,.png" className="mt-2 block w-full rounded-xl border border-dashed border-line bg-bg p-4 text-sm font-normal" /><span className="mt-2 block text-xs font-normal text-muted">Upload up to 10 PDF, JPG, or PNG files. Each file must be under 10MB.</span></label>
        {attachedDocuments.length > 0 && <div className="mt-4 rounded-2xl border border-line bg-bg p-4"><p className="text-sm font-semibold">Attached to your draft</p><ul className="mt-2 space-y-1">{attachedDocuments.map((document) => <li key={document.path} className="flex items-center gap-2 text-sm text-muted"><Paperclip className="h-3.5 w-3.5 shrink-0 text-brand" /> {document.name}</li>)}</ul><p className="mt-2 text-xs text-muted">These stay attached when you submit. Choose more files above to add to them.</p></div>}
      </section>

      <div className="rounded-3xl bg-info p-6 text-white sm:p-8"><div className="sm:flex sm:items-center sm:justify-between sm:gap-8"><div><h2 className="text-2xl text-white">Submit and pay securely</h2><p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/75">Your request is saved before Stripe checkout. Payment moves it into the ABCAC staff queue for SMT pre-registration.</p><div role="alert" aria-live="assertive">{error && <p className="mt-3 font-semibold text-red-200">{error}</p>}{error && resumeId && <p className="mt-2"><Link href={`/account/testing/checkout?id=${resumeId}`} className="font-semibold text-white underline">Resume payment on the registration you already saved</Link></p>}</div><div role="status" aria-live="polite">{!error && notice && <p className="mt-3 font-semibold text-white">{notice}</p>}</div></div><Button type="submit" disabled={busy} size="lg" className="mt-5 w-full shrink-0 bg-white text-info hover:bg-white/90 sm:mt-0 sm:w-auto">{loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <>{paymentsEnabled ? "Save & Continue to Payment" : "Save Exam Request"} <CheckCircle2 className="h-4 w-4" /></>}</Button></div>
        {/* Save draft is a plain button, never a submit: it must work on a form
            the member has barely started, and a submit would be stopped by the
            browser's own `required` validation before this code could run. */}
        {draftsEnabled && <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-white/20 pt-6"><Button type="button" onClick={saveDraft} disabled={busy} variant="outline" className="border-white/60 bg-transparent text-white hover:bg-white/10">{savingDraft ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Save className="h-4 w-4" /> Save draft</>}</Button>{draftId && <Button type="button" onClick={discardDraft} disabled={busy} variant="ghost" className="text-white/80 hover:bg-white/10 hover:text-white"><Trash2 className="h-4 w-4" /> Discard draft</Button>}<p className="text-sm text-white/75">Saving a draft submits nothing to ABCAC and charges nothing.</p></div>}
      </div>
    </form>
  );
}
