// One open Checkout Session per record.
//
// A member can start checkout for the same application, invoice or request
// more than once: two browser tabs, the back button, a second click after
// "Cancel". Each start used to create a NEW Stripe Checkout Session, and every
// one of them stayed payable for 24 hours — so the same fee could be charged
// twice. Before a checkout route creates a session it asks here what already
// exists for the record:
//
//   reuse        an open session for the same product and amount: send the
//                member back to it (no second session is created);
//   in_progress  a session that was completed (the card was charged, or a bank
//                payment is still clearing) but whose webhook has not been
//                processed yet: refuse — paying again would double-charge;
//   none         nothing open: sessions that expired are closed here, and an
//                open session for a DIFFERENT choice (another fee option, a
//                changed amount) is expired at Stripe so it can no longer be
//                paid, then the caller creates the new one.
//
// Every failure in here is swallowed and reported as "none": this is a
// safeguard, and it must never stop a member from paying.

import type Stripe from "stripe";

type Row = { id: string; product_slug: string | null; stripe_session_id: string | null };

export type OpenCheckout =
  | { kind: "none" }
  | { kind: "reuse"; url: string; sessionId: string; submissionId: string }
  | { kind: "in_progress"; sessionId: string };

interface AdminLike {
  from(table: string): any;
}

export interface OpenCheckoutQuery {
  memberId: string;
  linkedRecordType: string;
  linkedRecordId: string;
  /** Catalog slug ("invoice" for an admin-issued invoice) the new checkout is for. */
  productSlug: string;
  /** Total the new checkout would charge, when the caller knows it (an invoice's amount). */
  amountCents?: number;
  /** Metadata the existing session must carry to count as "the same" (e.g. sync_months). */
  metadata?: Record<string, string>;
}

function isMissing(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "resource_missing";
}

async function closeSubmission(admin: AdminLike, id: string) {
  try {
    await admin.from("payment_submissions").update({ status: "cancelled" }).eq("id", id).eq("status", "checkout_created");
  } catch {
    /* best effort */
  }
}

export async function resolveOpenCheckout(admin: AdminLike, stripe: Stripe, query: OpenCheckoutQuery): Promise<OpenCheckout> {
  let rows: Row[] = [];
  try {
    const { data, error } = await admin.from("payment_submissions")
      .select("id,product_slug,stripe_session_id")
      .eq("member_id", query.memberId)
      .eq("linked_record_type", query.linkedRecordType)
      .eq("linked_record_id", query.linkedRecordId)
      .eq("status", "checkout_created")
      .order("created_at", { ascending: false })
      .limit(5);
    if (error || !Array.isArray(data)) return { kind: "none" };
    rows = data as Row[];
  } catch {
    return { kind: "none" };
  }

  let reuse: OpenCheckout | null = null;
  for (const row of rows) {
    if (!row.stripe_session_id) continue;
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(row.stripe_session_id);
    } catch (err) {
      // A session the current key cannot see (test-mode id, deleted) can never be paid.
      if (isMissing(err)) await closeSubmission(admin, row.id);
      continue;
    }

    if (session.status === "complete") return { kind: "in_progress", sessionId: session.id };
    if (session.status === "expired") {
      await closeSubmission(admin, row.id);
      continue;
    }
    if (session.status !== "open") continue;

    const sameProduct = row.product_slug === query.productSlug;
    const sameAmount = query.amountCents === undefined || session.amount_total === query.amountCents;
    const sameMetadata = Object.entries(query.metadata ?? {}).every(([key, value]) => (session.metadata?.[key] ?? "") === value);
    if (!reuse && sameProduct && sameAmount && sameMetadata && session.url) {
      reuse = { kind: "reuse", url: session.url, sessionId: session.id, submissionId: row.id };
      continue;
    }
    // A different choice, or an older duplicate: make sure it can no longer be paid.
    try {
      await stripe.checkout.sessions.expire(session.id);
      await closeSubmission(admin, row.id);
    } catch {
      /* still open at Stripe — the webhook's duplicate-payment alert is the backstop */
    }
  }
  return reuse ?? { kind: "none" };
}

/** The 409 body both checkout routes answer with while an earlier payment is still being confirmed. */
export const PAYMENT_IN_PROGRESS_BODY = {
  error: "payment_in_progress",
  message:
    "A payment for this was just submitted and is still being confirmed. You do not need to pay again — refresh this page in a minute to see it.",
} as const;
