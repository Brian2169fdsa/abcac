/* ───────────────────────────────────────────────────────────────────────────
 * APPLICATION SIGNER INVITATIONS — the decisions behind withdraw and re-send.
 *
 * A member invites a supervisor or employer to sign one form of their
 * application packet; the signer gets /sign/application/<token> by email, and
 * that page finds their request ONLY by the sha256 of the token
 * (src/app/sign/application/[token]/page.tsx: `.eq("token_hash", …)`, then
 * `notFound()`). So a token whose hash never reached the row is a dead 404 for
 * the signer and an invitation the member believes is live.
 *
 * Two supabase-js facts made both actions lie about that:
 *
 *  1. A FAILED QUERY RESOLVES. `const { data } = await sb.from(…).select(…)`
 *     throws nothing and discards the error, so an unreachable database,
 *     a timeout or an RLS change all arrive as `data: null` — which the
 *     actions reported as "Signer request not found." The member was told
 *     their invitation does not exist.
 *
 *  2. AN UPDATE THAT MATCHES ZERO ROWS RETURNS NO ERROR. `error === null` is
 *     not proof that a row changed; the rows the statement returns are. The
 *     re-send minted a new token, "stored" its hash against an id that matched
 *     nothing, and emailed the signer a link that can never validate.
 *
 * The copy and the decisions live here rather than in the "use server" action
 * module, which may export only async functions.
 * ─────────────────────────────────────────────────────────────────────────── */

/** The read of the member's own invitation failed — not the same as "no such invitation". */
export const SIGNER_REQUEST_UNREADABLE =
  "We could not look up that signer invitation just now, so nothing has been changed or re-sent. "
  + "Refresh this page in a moment and try again — your invitation and your packet are both still there.";

/** The read succeeded and found nothing on this account. */
export const SIGNER_REQUEST_NOT_FOUND = "That signer invitation is not on your application.";

/* ── THE SIGNER'S OWN PAGE ──────────────────────────────────────────────────
 * The two sentences above are written to the MEMBER, who owns the invitation
 * and can try again from their portal. The signer is a supervisor or employer
 * who has only an emailed link, cannot retry anything, and has no account —
 * so they need their own words. Telling them "your invitation is not on your
 * application" would be meaningless, and a 404 (what this page did) tells them
 * the invitation does not exist, which is the one thing that is NOT known when
 * the read failed.
 */

/** /sign/application/<token> could not read the request. NOT "no such token". */
export const SIGNER_PAGE_UNREADABLE_TITLE = "We could not open this request just now";
export const SIGNER_PAGE_UNREADABLE_BODY =
  "There is nothing wrong with your link. Something on our side could not be reached, so please "
  + "refresh this page in a moment. If it keeps happening, contact ABCAC and we will sort it out.";

/**
 * The token resolved to a request whose form this build does not have.
 *
 * A separate state from both of the above: the row was read, so the link is
 * genuine, but `getFormDefinition` returned nothing for its `form_key`. That is
 * a fault on our side, not an expired or fake link, and the signer must not be
 * sent away believing their invitation was withdrawn.
 */
export const SIGNER_PAGE_FORM_MISSING_TITLE = "This form is not available right now";
export const SIGNER_PAGE_FORM_MISSING_BODY =
  "Your link is valid, but we could not load the form it points to. Please contact ABCAC so we can "
  + "send you a working link — you do not need to do anything else.";

/** Signed sections are final: neither withdrawing nor re-inviting may touch them. */
export const SIGNER_ALREADY_SIGNED = "This signer has already submitted their section.";

/** The withdraw wrote nothing and we cannot say the row is gone — so it may still be live. */
export const SIGNER_REVOKE_NOT_SAVED =
  "We could not withdraw that invitation just now, so treat it as still live. "
  + "Please try again, and contact ABCAC if it keeps happening.";

/** The re-send wrote nothing, so no email went out and the signer's old link is untouched. */
export const SIGNER_RESEND_NOT_SENT =
  "We could not re-send that invitation just now. No new email has gone out and the signer's existing link is unchanged. "
  + "Please try again, and contact ABCAC if it keeps happening.";

/** The signer signed between the ownership read and the write — expected, not a fault. */
export const SIGNER_SIGNED_DURING_REVOKE =
  "This signer submitted their section while you were withdrawing the invitation, so there was nothing left to withdraw. "
  + "Refresh this page to see their signed section.";

/** As above, on the re-send path: nothing was minted and nothing was emailed. */
export const SIGNER_SIGNED_DURING_RESEND =
  "This signer submitted their section while you were re-sending the invitation, so no new invitation was sent. "
  + "Refresh this page to see their signed section.";

export const SIGNER_REVOKED_MESSAGE = "Signer invitation withdrawn.";

export type SignerRequestLookup<T> =
  | { kind: "ok"; status: string; request: T }
  | { kind: "unreadable" | "missing" | "signed"; error: string };

/**
 * What one ownership read of application_signer_requests means.
 *
 * Order matters: a failed read ALSO has no row, and "we could not ask" must
 * never be reported as "you have no such invitation". The "ok" case carries
 * the row back so a caller cannot reach the signer's name and email without
 * passing through these three refusals first.
 */
export function signerRequestLookup<T extends { status?: string | null }>(input: {
  /** True when the read returned an error of any kind — bind it, never drop it. */
  readFailed: boolean;
  /** The row, or null when the read genuinely found nothing. */
  request: T | null;
}): SignerRequestLookup<T> {
  if (input.readFailed) return { kind: "unreadable", error: SIGNER_REQUEST_UNREADABLE };
  if (!input.request) return { kind: "missing", error: SIGNER_REQUEST_NOT_FOUND };
  if (input.request.status === "signed") return { kind: "signed", error: SIGNER_ALREADY_SIGNED };
  return { kind: "ok", status: String(input.request.status ?? ""), request: input.request };
}

/**
 * How many rows a write actually matched, from whatever `.select(…)` returned.
 *
 * The two zero-row shapes differ and both must count as zero: a plain
 * `.select("id")` resolves `{ data: [] }` and `.select("id").maybeSingle()`
 * resolves `{ data: null }`. `[]` is truthy, so a bare `if (!data)` passes an
 * empty array straight through as success — which is the defect, not the fix.
 */
export function matchedRowCount(data: unknown): number {
  if (data === null || data === undefined) return 0;
  if (Array.isArray(data)) return data.length;
  return 1;
}

export type SignerWriteMiss = {
  /**
   * True when "no row matched" is the expected outcome of a status transition
   * rather than a fault, so it is reported with its own sentence and is not
   * logged as a database failure.
   */
  expected: boolean;
  error: string;
};

/**
 * What to tell the member when a withdraw or re-send matched no row.
 *
 * Both writes are scoped `.eq("id").eq("member_id").neq("status", "signed")`,
 * so a zero-row match has exactly one innocent cause: the signer submitted
 * their section in the gap between the ownership read and the write. Anything
 * else — a deleted row, an id that is not this member's, an RLS change — is a
 * fault, and the member must not be told the action succeeded either way.
 */
export function signerWriteMiss(input: {
  action: "revoke" | "resend";
  /** True when the re-read that would explain the miss failed as well. */
  recheckFailed: boolean;
  /** The row's status as re-read, when it could be read at all. */
  status?: string | null;
}): SignerWriteMiss {
  if (!input.recheckFailed && input.status === "signed") {
    return {
      expected: true,
      error: input.action === "revoke" ? SIGNER_SIGNED_DURING_REVOKE : SIGNER_SIGNED_DURING_RESEND,
    };
  }
  return {
    expected: false,
    error: input.action === "revoke" ? SIGNER_REVOKE_NOT_SAVED : SIGNER_RESEND_NOT_SENT,
  };
}
