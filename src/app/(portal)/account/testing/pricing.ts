/**
 * EXAM PRE-REGISTRATION PRICES — read from the product catalog, never typed in.
 *
 * The amount a member is charged is decided by the checkout route from the
 * catalog products in TESTING_PRODUCT_BY_MODE (plus the certification-only fee
 * when a credential is requested). `expectedTestingAmountCents` is that same
 * rule, already shared with the staff offline-payment form — so every price the
 * exam pages print comes from here and always equals what checkout charges.
 */
import { expectedTestingAmountCents } from "@/lib/offline-payments";

export interface TestingFees {
  /** In-person exam, in cents (null if the catalog has no such product). */
  inPersonCents: number | null;
  /** Remote-proctored exam, in cents. */
  remoteCents: number | null;
  /** Extra charged when the member also applies for an ABCAC credential. */
  credentialAddOnCents: number | null;
}

/** The catalog fees the exam registration form quotes. */
export function testingFees(): TestingFees {
  const inPersonCents = expectedTestingAmountCents({ testing_mode: "in_person", seeks_abcac_credential: false });
  const remoteCents = expectedTestingAmountCents({ testing_mode: "remote", seeks_abcac_credential: false });
  const inPersonWithCredential = expectedTestingAmountCents({ testing_mode: "in_person", seeks_abcac_credential: true });
  const addOn =
    inPersonCents !== null && inPersonWithCredential !== null ? inPersonWithCredential - inPersonCents : null;
  return {
    inPersonCents,
    remoteCents,
    // 0 means the catalog has no certification-only product: quote nothing
    // rather than "$0".
    credentialAddOnCents: addOn !== null && addOn > 0 ? addOn : null,
  };
}

/** Total for one saved request, in cents — exactly what checkout will charge. Null when it cannot be priced. */
export function testingTotalCents(request: {
  testing_mode?: string | null;
  seeks_abcac_credential?: boolean | null;
}): number | null {
  return expectedTestingAmountCents(request);
}

/** "$225" for whole dollars, "$225.50" otherwise; null for an unknown amount. */
export function formatFee(cents: number | null | undefined): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0) return null;
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100);
}
