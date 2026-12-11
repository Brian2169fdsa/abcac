import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/request-origin";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

// Opens the Stripe billing portal for the signed-in member to manage their
// Recurring products such as annual provider subscriptions.
export async function GET(req: Request) {
  const siteUrl = requestOrigin(req);

  if (!isStripeConfigured) {
    return NextResponse.redirect(new URL("/account", siteUrl));
  }

  const supabase = createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) {
    return NextResponse.redirect(new URL("/login?next=/account", siteUrl));
  }

  try {
    // Prefer the stored Stripe customer id to avoid a potentially ambiguous
    // email-based lookup (a member could share an email across test/live modes).
    let customerId: string | null = null;

    const { data: profile } = await supabase
      .from("profiles")
      .select("stripe_customer_id")
      .eq("id", user.id)
      .maybeSingle();

    const storedCustomerId: string | null = profile?.stripe_customer_id ?? null;
    customerId = storedCustomerId;

    if (!customerId) {
      // Fall back to the email-based lookup for members who checked out before
      // the stripe_customer_id column was added.
      const customers = await stripe.customers.list({ email: user.email, limit: 1 });
      customerId = customers.data[0]?.id ?? null;
    }

    if (!customerId) {
      return NextResponse.redirect(new URL("/account", siteUrl));
    }

    const openPortal = (customer: string) =>
      stripe.billingPortal.sessions.create({ customer, return_url: `${siteUrl}/account/invoices` });

    let session;
    try {
      session = await openPortal(customerId);
    } catch (err) {
      // The stored id can be a Stripe test-mode customer (or one deleted in
      // Stripe) that the current key cannot see. Try the member's email once.
      const e = err as { code?: string; param?: string } | null;
      if (!storedCustomerId || e?.code !== "resource_missing" || e?.param !== "customer") throw err;
      const customers = await stripe.customers.list({ email: user.email, limit: 1 });
      const fallbackId = customers.data[0]?.id;
      if (!fallbackId || fallbackId === storedCustomerId) throw err;
      session = await openPortal(fallbackId);
    }
    return NextResponse.redirect(session.url);
  } catch (err) {
    console.error("billing portal error", err);
    return NextResponse.redirect(new URL("/account", siteUrl));
  }
}
