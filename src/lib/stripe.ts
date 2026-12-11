import Stripe from "stripe";
import { resolveStripeApiBase } from "@/lib/stripe-api-base";

// Server-only Stripe instance. Never import this into a client component.
const key = process.env.STRIPE_SECRET_KEY;

// Local test stand-in only: honoured solely for an sk_test_ key and a
// 127.0.0.1 / localhost address (see stripe-api-base.ts). Null everywhere else.
const localApiBase = resolveStripeApiBase(process.env.STRIPE_API_BASE_URL, key);

export const stripe = new Stripe(key ?? "", {
  apiVersion: "2024-06-20",
  appInfo: { name: "ABCAC Frontend" },
  ...(localApiBase ?? {}),
});

export const isStripeConfigured = Boolean(key);

// Publishable key for the browser (safe to expose).
export const STRIPE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "";
