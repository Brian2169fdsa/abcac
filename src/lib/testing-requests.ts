export const EXAM_OPTIONS = [
  { value: "ADC", label: "ADC — Alcohol and Drug Counselor · LACT (formerly LSAT) · ABCAC CAC / CADAC", credentials: "CAC / CADAC" },
  { value: "AADC", label: "AADC — Advanced Alcohol and Drug Counselor · LAAC / LIAC (formerly LASAC / LISAC) · ABCAC AADC", credentials: "AADC / LAAC / LIAC" },
  { value: "CS", label: "CS — Clinical Supervisor · ABCAC CCS", credentials: "CCS" },
  { value: "CCJP", label: "CCJP — Criminal Justice Professional · ABCAC CCJP", credentials: "CCJP" },
  { value: "PR", label: "PR — Peer Recovery · ABCAC CPRS", credentials: "CPRS" },
  { value: "PS", label: "PS — Prevention Specialist · ABCAC CPS", credentials: "CPS" },
] as const;

/** Specific accommodations from the original ABCAC pre-registration form.
 *  Special accommodations must be approved in advance. */
export const ACCOMMODATION_OPTIONS = [
  "Adjustable Table Height",
  "Allowed to Turn On/Off Lights in Separate Room",
  "Allowed to Walk and/or Stretch",
  "Candidate Supplied Glucose Meter",
  "Candidate Supplied Multiple Glasses",
  "Candidate Supplied Sugar Drink",
  "Candidate's Magnifying Glass",
  "Extended Scheduled Breaks",
  "Extended Time",
  "Flexible Breaks",
  "Language Interpreter",
  "Reader Required",
  "Separate Room",
  "Sign Language Interpreter",
  "Special Chair",
] as const;

export const CREDENTIAL_OPTIONS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS"] as const;
export type TestingMode = "in_person" | "remote";

export const TESTING_PRODUCT_BY_MODE: Record<TestingMode, string> = {
  in_person: "testing-for-licensure-with-azbbhe",
  remote: "testing-for-licensure-with-azbbhe-remote-proctored-exam",
};

/**
 * The second line item a testing checkout adds when the candidate also wants
 * the ABCAC credential — the same slug /api/stripe/checkout pushes onto
 * `line_items` for `seeks_abcac_credential`.
 */
export const TESTING_CREDENTIAL_PRODUCT =
  "certification-certification-only-fee-already-passed-icrc-exam";

/**
 * What the member is about to be charged for one exam registration, in cents.
 *
 * Read from the catalog (src/data/products.json) — the SAME source of truth
 * /api/stripe/checkout resolves its Stripe price ids from — because
 * /account/testing/checkout used to hard-type the figures ("$225 / $275, plus
 * $150"). A price change in the catalog would have left the member reading one
 * total on the page and being charged another at Stripe, and the page has no
 * way to know it had gone stale.
 *
 * Returns null when a slug is not in the catalog, so the page can decline to
 * quote a total rather than quote a wrong one. (Checkout refuses such a
 * product with `price_not_found` anyway.)
 */
export function testingCheckoutTotalCents(
  mode: TestingMode,
  seeksAbcacCredential: boolean,
  priceOf: (slug: string) => number | undefined,
): number | null {
  const exam = priceOf(TESTING_PRODUCT_BY_MODE[mode]);
  if (typeof exam !== "number" || !Number.isFinite(exam)) return null;
  let dollars = exam;
  if (seeksAbcacCredential) {
    const credential = priceOf(TESTING_CREDENTIAL_PRODUCT);
    if (typeof credential !== "number" || !Number.isFinite(credential)) return null;
    dollars += credential;
  }
  return Math.round(dollars * 100);
}

export const TESTING_STATUS_LABELS: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  paid: "Ready for ABCAC review",
  processing: "ABCAC is pre-registering you",
  pre_registered: "Pre-registration complete",
  on_hold: "More information needed",
  cancelled: "Cancelled",
};

export function testingStatusLabel(status: string) {
  return TESTING_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

export function isExamCode(value: string) {
  return EXAM_OPTIONS.some((option) => option.value === value);
}

export function isCredentialLevel(value: string) {
  return CREDENTIAL_OPTIONS.includes(value as (typeof CREDENTIAL_OPTIONS)[number]);
}

export function isTestingMode(value: string): value is TestingMode {
  return value === "in_person" || value === "remote";
}

export type ExamResult = "pass" | "fail";

export function isExamResult(value: string): value is ExamResult {
  return value === "pass" || value === "fail";
}

/**
 * The four stages a member follows on /account/testing, in order. A member
 * should never have to read an internal status name (or guess what
 * "processing" means for them), so each stage carries the plain label and one
 * sentence of what happens next.
 */
export const MEMBER_TESTING_STAGES = ["Awaiting payment", "Paid", "Processing", "Pre-registered"] as const;

export type MemberTestingStatus = {
  /** One of MEMBER_TESTING_STAGES for a live request, or the end-state label. */
  label: (typeof MEMBER_TESTING_STAGES)[number] | "More information needed" | "Cancelled";
  /** 1-4 position in MEMBER_TESTING_STAGES, or null for an off-track request. */
  step: number | null;
  detail: string;
};

const MEMBER_TESTING_STATUS: Record<string, MemberTestingStatus> = {
  awaiting_payment: {
    label: "Awaiting payment",
    step: 1,
    detail: "Your request is saved. Complete payment to send it to the ABCAC testing team.",
  },
  paid: {
    label: "Paid",
    step: 2,
    detail: "ABCAC received your payment. Your request is in the queue for SMT pre-registration.",
  },
  processing: {
    label: "Processing",
    step: 3,
    detail: "The ABCAC testing team is pre-registering you with Schroeder Measurement Technologies (SMT).",
  },
  pre_registered: {
    label: "Pre-registered",
    step: 4,
    detail: "ABCAC pre-registered you with SMT. Watch for an SMT email with instructions to schedule your exam.",
  },
  on_hold: {
    label: "More information needed",
    step: null,
    detail: "ABCAC needs more information before completing your SMT pre-registration.",
  },
  cancelled: {
    label: "Cancelled",
    step: null,
    detail: "This exam registration request was cancelled.",
  },
};

/** Member-facing stage for a testing_requests.status value. */
export function memberTestingStatus(status: string): MemberTestingStatus {
  return (
    MEMBER_TESTING_STATUS[status] ?? {
      label: "More information needed",
      step: null,
      detail: "Contact ABCAC for the current status of this exam registration.",
    }
  );
}

/** The fields the staff payment / AZBBHE gates below read off a request row. */
export type TestingRequestGateFields = {
  status?: string | null;
  payment_status?: string | null;
  azbbhe_approved?: boolean | null;
  azbbhe_reference?: string | null;
  azbbhe_letter_path?: string | null;
  azbbhe_verified_at?: string | null;
};

export type GateResult = { ok: true } | { ok: false; reason: string };

/**
 * Staff may not start processing or pre-register an unpaid request — doing so
 * would hand SMT a candidate ABCAC has not been paid for. `on_hold` and
 * `cancelled` stay available on an unpaid request so staff can still ask for
 * information or close it out.
 */
export function examPaymentGate(request: TestingRequestGateFields): GateResult {
  // A refund is checked before "paid" because a refunded request keeps its paid
  // status value — the money has gone back and the candidate must not go to SMT.
  if (request.payment_status === "refunded") {
    return { ok: false, reason: "This request was refunded. It cannot be processed or pre-registered." };
  }
  if (request.payment_status === "paid" || request.status === "paid") return { ok: true };
  return { ok: false, reason: "Payment is still pending. A request can only be processed once it is paid." };
}

/**
 * An AZBBHE-approved candidate is testing for Arizona licensure, so ABCAC must
 * hold the approval-to-test letter and the AZBBHE applicant or license number,
 * and a staff member must have confirmed both, before the candidate goes to
 * SMT. A candidate testing for ABCAC certification only is not gated.
 */
export function azbbheApprovalGate(request: TestingRequestGateFields): GateResult {
  if (!request.azbbhe_approved) return { ok: true };
  if (!request.azbbhe_reference?.trim()) {
    return { ok: false, reason: "No AZBBHE applicant or license number on this request." };
  }
  if (!request.azbbhe_letter_path?.trim()) {
    return { ok: false, reason: "The AZBBHE approval-to-test letter has not been uploaded." };
  }
  if (!request.azbbhe_verified_at) {
    return { ok: false, reason: "Confirm the AZBBHE approval letter and number before pre-registering." };
  }
  return { ok: true };
}

/** Gate for "Start processing": paid only. */
export function canStartExamProcessing(request: TestingRequestGateFields): GateResult {
  return examPaymentGate(request);
}

/** Gate for "Mark pre-registered & notify": paid, and AZBBHE approval confirmed. */
export function canMarkExamPreRegistered(request: TestingRequestGateFields): GateResult {
  const paid = examPaymentGate(request);
  if (!paid.ok) return paid;
  return azbbheApprovalGate(request);
}

/** Gate for the staff "Confirm AZBBHE approval" button. */
export function canConfirmAzbbheApproval(request: TestingRequestGateFields): GateResult {
  if (!request.azbbhe_approved) {
    return { ok: false, reason: "This candidate is not testing under an AZBBHE approval." };
  }
  if (!request.azbbhe_reference?.trim()) {
    return { ok: false, reason: "No AZBBHE applicant or license number on this request." };
  }
  if (!request.azbbhe_letter_path?.trim()) {
    return { ok: false, reason: "The AZBBHE approval-to-test letter has not been uploaded." };
  }
  return { ok: true };
}

/* ───────────────────────────────────────────────────────────────────────────
 * RESUMING PAYMENT ON A SAVED REGISTRATION
 *
 * /account/testing/checkout is reached from "Complete payment" on a saved
 * request. It used to answer every unhappy case with one bare
 * `redirect("/account/testing")`, which cannot say anything — and a dropped
 * read error is one of those cases, because supabase-js RESOLVES a failed
 * query: `const { data } = await …` leaves `data` null and throws nothing. The
 * member was therefore bounced, with no explanation, onto a page whose main
 * offer is a NEW pre-registration form. Filling that in is a second
 * testing_requests row and a second $225-$275 exam fee.
 *
 * So the page renders a sentence instead, and these three cases are different
 * sentences: a read that failed, a reference that is not on the account, and a
 * registration that is simply not awaiting payment.
 * ─────────────────────────────────────────────────────────────────────────── */

export type TestingCheckoutState =
  | { kind: "payable" }
  | { kind: "unreadable" | "missing" | "not_payable"; heading: string; body: string };

/** What the resume-payment page should show for one read of one request. */
export function testingCheckoutState(input: {
  /** True when the testing_requests read returned an error of any kind. */
  readFailed: boolean;
  /** The row, or null when the read found nothing. */
  request: { status?: string | null } | null;
}): TestingCheckoutState {
  // Order matters: a failed read also has no row, and "we could not ask" must
  // never be reported as "you have no such registration".
  if (input.readFailed) {
    return {
      kind: "unreadable",
      heading: "We could not open this exam registration",
      body:
        "Your saved registration could not be read just now, so payment cannot be started from this page. "
        + "Nothing you saved has been lost. Refresh in a moment and use Complete payment again — "
        + "do not register again, because a second registration is a second exam fee.",
    };
  }
  if (!input.request) {
    return {
      kind: "missing",
      heading: "That exam registration is not on your account",
      body:
        "No saved exam registration with that reference belongs to this account. "
        + "Open Exam Registration to see the registrations you have saved.",
    };
  }
  if (input.request.status !== "awaiting_payment") {
    const stage = memberTestingStatus(String(input.request.status ?? ""));
    return {
      kind: "not_payable",
      heading: "This exam registration is not awaiting payment",
      body: `${stage.detail} There is nothing to pay here, and paying again would charge you a second exam fee.`,
    };
  }
  return { kind: "payable" };
}

/* ───────────────────────────────────────────────────────────────────────────
 * ONE EXAM SEAT, ONE SAVED REQUEST
 *
 * Every submit of the pre-registration form inserted a row, so a resubmit —
 * after a Stripe redirect the member backed out of, or after the "your request
 * was saved" error the form itself prints — left two `awaiting_payment` rows
 * for one exam, each with its own live "Complete payment" button.
 * /api/stripe/checkout guards each ROW independently (testing_request_not_payable,
 * already_paid), so one row can never be paid twice; what it cannot see is that
 * the two rows are the same seat, and a member who pays both is charged twice
 * for one exam.
 *
 * The guard is therefore deliberately narrow: the same member, the same exam,
 * the same testing mode, the SAME TESTER, still awaiting payment, and saved
 * recently. Registering a different exam, a different mode, or a second
 * candidate (a supervisor paying for two people) matches nothing and is never
 * refused — and the member is pointed at the saved row rather than told "no".
 * ─────────────────────────────────────────────────────────────────────────── */

/** How long a saved, unpaid registration stands in for an identical new one. */
export const DUPLICATE_TESTING_REQUEST_WINDOW_MINUTES = 12 * 60;

export type ExistingTestingRequest = {
  id: string;
  exam_code?: string | null;
  testing_mode?: string | null;
  tester_email?: string | null;
  status?: string | null;
  created_at?: string | null;
};

/**
 * The member's own saved, unpaid registration for this exact seat, if there is
 * one. A row with no usable `created_at` is NOT treated as a duplicate: this
 * guard exists to stop a second charge, and it must never be the reason a
 * member cannot register at all.
 */
export function findDuplicateTestingRequest(
  existing: ExistingTestingRequest[] | null | undefined,
  candidate: { examCode: string; testingMode: string; testerEmail: string },
  now: Date = new Date(),
): ExistingTestingRequest | null {
  const windowMs = DUPLICATE_TESTING_REQUEST_WINDOW_MINUTES * 60 * 1000;
  const tester = candidate.testerEmail.trim().toLowerCase();
  // Anything that is not a list of rows is "no duplicate found": this guard
  // exists to stop a second charge and must never be the reason a member cannot
  // register at all.
  for (const row of Array.isArray(existing) ? existing : []) {
    if (row.status !== "awaiting_payment") continue;
    if (row.exam_code !== candidate.examCode) continue;
    if (row.testing_mode !== candidate.testingMode) continue;
    if ((row.tester_email ?? "").trim().toLowerCase() !== tester) continue;
    const created = row.created_at ? Date.parse(row.created_at) : NaN;
    if (!Number.isFinite(created)) continue;
    const age = now.getTime() - created;
    if (age < -60 * 1000 || age > windowMs) continue;
    return row;
  }
  return null;
}

/** What the member reads when their submit matched a saved, unpaid request. */
export function duplicateTestingRequestMessage(examCode: string, mode: string): string {
  const modeLabel = mode === "remote" ? "remote-proctored" : "in-person";
  return (
    `You already have a saved ${examCode} ${modeLabel} registration for this candidate that is awaiting payment. `
    + "Resume payment on that one instead of registering again — a second registration is a second exam fee. "
    + "If this is for a different exam, a different testing mode or a different candidate, change that field and submit again."
  );
}

/**
 * What the member reads when an upload could not be recorded on the request.
 *
 * It points at ABCAC rather than at a control, deliberately: the member side of
 * the portal has no re-attach button on a saved registration (the upload lives
 * on the registration form), and staff DO have one —
 * attachAzbbheLetterForStaff exists for exactly this, a letter ABCAC holds
 * outside the portal or an upload that failed to save. Telling the member to
 * try again somewhere that does not exist would push them back to the form,
 * which is a new registration and a second fee.
 */
export const TESTING_ATTACHMENT_NOT_SAVED =
  "Your file was uploaded but could not be attached to this exam registration, so ABCAC cannot see it yet. "
  + "Do not start a new registration — contact ABCAC and staff will attach it to the registration you already have.";
