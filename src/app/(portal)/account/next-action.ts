/**
 * THE ONE THING TO DO NEXT — pure helper for the "Start here" card at the top
 * of the account dashboard (src/app/(portal)/account/page.tsx). No I/O.
 *
 * The dashboard already lists everything open under "Your Next Steps". This
 * picks the single most pressing item from the same facts, so a member who
 * signs in to do one thing sees it — with a button that goes straight there —
 * before anything else. Returns null when nothing is waiting on the member.
 *
 * Order, most pressing first:
 *   1. a document ABCAC asked for            (staff are waiting on the member)
 *   2. something ABCAC sent back             (a CEU entry, document or application)
 *   3. an unread message from ABCAC
 *   4. an exam request saved but not paid
 *   5. an unpaid invoice
 *   6. an application saved as a draft
 *   7. an expired credential                 (former holder, no renewal filed)
 *   8. a credential due for renewal soon
 *   9. application approved, no credential or exam request yet  (register for the exam)
 *      no credential, application or exam request yet           (start an application)
 *  10. CEU hours still short
 *  11. an incomplete profile
 *
 * An application already with ABCAC is not an action: the member is waiting,
 * and "Your Next Steps" says so.
 */
import { certificationHubHref } from "@/components/portal/certification-links";
import type { MemberStanding } from "./dashboard-standing";

export interface NextAction {
  kind:
    | "documents" | "sent_back" | "messages" | "pay_exam" | "pay_invoice"
    | "finish_application" | "reinstate" | "renew" | "exam" | "apply" | "ceus" | "profile";
  title: string;
  detail: string;
  href: string;
  /** Button text. */
  cta: string;
}

export interface NextActionInput {
  standing: MemberStanding;
  /** Open document requests from ABCAC. */
  openDocumentRequests?: number;
  /** Items staff decided against (buildDecisionActionItems), most relevant first. */
  sentBack?: readonly { title: string; detail: string; href: string; cta?: string }[];
  unreadMessages?: number;
  examsAwaitingPayment?: number;
  unpaidInvoices?: { count: number; totalCents: number };
  /** True when the member has an exam pre-registration on file (not cancelled). */
  hasExamRequest?: boolean;
  /** Status of the latest initial / renewal application, if any. */
  certApplicationStatus?: string | null;
  /** Active credentials inside the renewal window (or its grace period), soonest first. */
  expiring?: readonly { cert_type?: string | null }[];
  /** Hours still needed; only counted for a holder of an active credential. */
  ceuHoursRemaining?: number;
  /** 0–100. */
  profileCompleteness?: number;
  /** Whether card payment in the portal is switched on. */
  onlinePaymentsOpen?: boolean;
}

const APP_WITH_ABCAC = ["submitted", "in_review", "under_review", "pending_payment"];

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
function plural(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? one : many;
}

export function nextAction(input: NextActionInput): NextAction | null {
  const paymentsOpen = input.onlinePaymentsOpen !== false;
  const docs = Math.max(0, Math.trunc(input.openDocumentRequests ?? 0));
  if (docs > 0) {
    return {
      kind: "documents",
      title: `Upload the ${docs === 1 ? "document" : `${docs} documents`} ABCAC requested`,
      detail: "ABCAC staff are waiting on this before they can continue. The request and the upload form are on the Documents page.",
      href: "/account/documents",
      cta: plural(docs, "Upload document"),
    };
  }

  const sentBack = input.sentBack?.[0];
  if (sentBack) {
    return {
      kind: "sent_back",
      title: sentBack.title,
      detail: sentBack.detail,
      href: sentBack.href,
      cta: (sentBack.cta ?? "View").replace(/\s*→\s*$/, ""),
    };
  }

  const unread = Math.max(0, Math.trunc(input.unreadMessages ?? 0));
  if (unread > 0) {
    return {
      kind: "messages",
      title: `Read ${unread === 1 ? "your new message" : `your ${unread} new messages`} from ABCAC`,
      detail: "ABCAC staff wrote to you. Their message may say what happens next or what they need from you.",
      href: "/account/messages",
      cta: plural(unread, "Read message"),
    };
  }

  const exams = Math.max(0, Math.trunc(input.examsAwaitingPayment ?? 0));
  if (exams > 0) {
    return {
      kind: "pay_exam",
      title: exams === 1 ? "Pay for your exam registration" : `Pay for your ${exams} exam registrations`,
      detail: paymentsOpen
        ? "Your request is saved. ABCAC starts your pre-registration once the fee is paid."
        : "Your request is saved. Card payment in the portal is not open yet — Exam Registration shows the amount and how to pay by check or money order. ABCAC staff mark it paid and start your pre-registration.",
      href: "/account/testing",
      cta: paymentsOpen ? "Complete payment" : "See amount and how to pay",
    };
  }

  const invoices = Math.max(0, Math.trunc(input.unpaidInvoices?.count ?? 0));
  if (invoices > 0) {
    const total = Math.max(0, input.unpaidInvoices?.totalCents ?? 0);
    const owed = total > 0 ? ` — ${dollars(total)} due` : "";
    return {
      kind: "pay_invoice",
      title: `Pay your ${invoices === 1 ? "invoice" : `${invoices} invoices`}${owed}`,
      detail: paymentsOpen
        ? "Pay by card from Invoices & Receipts. Your receipt appears there as soon as the payment goes through."
        : "Card payment in the portal is not open yet — Invoices & Receipts shows each invoice and how to pay by check or money order. ABCAC staff mark it paid when it arrives.",
      href: "/account/invoices",
      cta: paymentsOpen ? plural(invoices, "Pay invoice") : "See invoice and how to pay",
    };
  }

  const appStatus = (input.certApplicationStatus ?? "").trim().toLowerCase();
  if (appStatus === "draft") {
    return {
      kind: "finish_application",
      title: "Finish and submit your application",
      detail: "You have a saved draft that has not been sent to ABCAC yet. Open it, finish the forms and submit.",
      href: "/account/applications",
      cta: "Continue application",
    };
  }
  const appWithAbcac = APP_WITH_ABCAC.includes(appStatus);

  if (input.standing === "lapsed" && !appWithAbcac) {
    return {
      kind: "reinstate",
      title: "Renew your expired certification",
      detail: "Your previous ABCAC credential has expired. Start a renewal to reinstate it — choose your credential and the recertification packet opens.",
      href: certificationHubHref("renewal"),
      cta: "Start renewal",
    };
  }

  const expiring = input.expiring ?? [];
  if (input.standing === "active" && expiring.length > 0 && !appWithAbcac) {
    const first = expiring[0]?.cert_type?.trim();
    return {
      kind: "renew",
      title: expiring.length === 1 ? `Renew your ${first || "credential"}` : `Renew your ${expiring.length} credentials`,
      detail:
        expiring.length === 1
          ? "It is due for renewal within 90 days. Start the recertification packet now to avoid a lapse."
          : "They are due for renewal within 90 days. Start a recertification packet for each to avoid a lapse.",
      href: expiring.length === 1 ? certificationHubHref("renewal", first) : "/account/renewals",
      cta: expiring.length === 1 ? "Start renewal" : "View renewals",
    };
  }

  // An approved application with no credential yet: the open step is the exam,
  // not a second application.
  if (input.standing === "none" && appStatus === "approved" && !input.hasExamRequest) {
    return {
      kind: "exam",
      title: "Your application is approved — request your exam",
      detail: "If you still need to take the IC&RC exam, request it from Exam Registration. If you have already passed, there is nothing more to do: ABCAC issues your credential and it appears under Certificate & Wallet Card.",
      href: "/account/testing",
      cta: "Go to Exam Registration",
    };
  }

  // Someone with an exam request on file may be testing for state licensure
  // only — do not push an ABCAC application at them.
  if (input.standing === "none" && !appWithAbcac && appStatus !== "approved" && !input.hasExamRequest) {
    return {
      kind: "apply",
      title: "Start your certification application",
      detail: "Choose the credential you are applying for. The forms, signatures, documents and fee all stay together in one application.",
      href: certificationHubHref("initial"),
      cta: "Start application",
    };
  }

  const hours = Math.max(0, input.ceuHoursRemaining ?? 0);
  if (input.standing === "active" && hours > 0) {
    return {
      kind: "ceus",
      title: `Log ${hours} more CEU ${plural(hours, "hour")}`,
      detail: "Add each course you complete. ABCAC staff review every entry, and approved hours count toward your renewal.",
      href: "/account/ceus",
      cta: "Log CEU hours",
    };
  }

  const profile = input.profileCompleteness ?? 100;
  if (profile < 100) {
    return {
      kind: "profile",
      title: "Complete your profile",
      detail: `Your profile is ${Math.round(profile)}% complete. Your contact details pre-fill the exam registration and payment forms, so a full profile saves retyping.`,
      href: "/account/profile",
      cta: "Finish profile",
    };
  }

  return null;
}
