#!/usr/bin/env node
// One-time setup: create live Stripe Products/Prices for every catalog
// product that doesn't have one yet, write the results into
// src/data/stripe-price-map.live.json, and create the live webhook endpoint
// this app needs (checkout.session.completed/async_payment_succeeded/expired/
// async_payment_failed, invoice.paid, invoice.payment_failed, charge.refunded,
// charge.dispute.created/closed, customer.subscription.deleted) pointed at
// /api/stripe/webhook.
//
// This CANNOT be run from the Claude Code sandbox — that session's network
// policy blocks api.stripe.com. Run it yourself, anywhere with real internet
// access (your laptop, a GitHub Action, etc.):
//
//   STRIPE_SECRET_KEY=rk_live_... SITE_URL=https://<your live site host> node scripts/setup-stripe-live.mjs
//
// SITE_URL is required (no default): it is the host Stripe will send payment
// events to. The script exits without creating anything when it is missing.
//
// It is safe to re-run: products/prices already present in the live map are
// skipped, and it reuses an existing webhook endpoint for the same URL
// instead of creating a duplicate (though it cannot print that endpoint's
// signing secret again — only a fresh one prints its secret).

import { readFileSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import Stripe from "stripe";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("Set STRIPE_SECRET_KEY (rk_live_... or sk_live_...) in the environment first.");
  process.exit(1);
}
if (!key.includes("_live_")) {
  console.error("This key is not a live key (expected rk_live_... or sk_live_...). Refusing to run — use the Dashboard for test mode, or pass a live key on purpose.");
  process.exit(1);
}
// No default host on purpose: the webhook must point at the host the app is
// really served from, which is an owner decision made in the environment.
const rawSiteUrl = (process.env.SITE_URL ?? "").trim();
if (!rawSiteUrl) {
  console.error(
    "Set SITE_URL to the address the live site is served from (for example SITE_URL=https://your-site.example).\n" +
      "It decides where Stripe sends payment events: <SITE_URL>/api/stripe/webhook. Nothing was created.",
  );
  process.exit(1);
}
let siteUrl;
try {
  const parsed = new URL(rawSiteUrl);
  if (parsed.protocol !== "https:") throw new Error("not https");
  siteUrl = parsed.origin;
} catch {
  console.error(`SITE_URL must be a full https address such as https://your-site.example (got "${rawSiteUrl}"). Nothing was created.`);
  process.exit(1);
}

const stripe = new Stripe(key, { apiVersion: "2024-06-20" });

const catalogPath = join(root, "src/data/products.json");
const liveMapPath = join(root, "src/data/stripe-price-map.live.json");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
const liveMap = JSON.parse(readFileSync(liveMapPath, "utf8"));

console.log(`Loaded ${catalog.products.length} catalog products; ${Object.keys(liveMap).length} already mapped live.\n`);

for (const product of catalog.products) {
  if (liveMap[product.slug]) {
    console.log(`skip  ${product.slug} — already mapped to ${liveMap[product.slug]}`);
    continue;
  }
  const isRecurring = typeof product.billing === "string";
  const interval = isRecurring && product.billing.toLowerCase().includes("year") ? "year" : "month";

  const created = await stripe.products.create({
    name: product.name,
    metadata: { slug: product.slug, category: product.category },
  });

  const price = await stripe.prices.create({
    product: created.id,
    currency: catalog.currency || "usd",
    unit_amount: Math.round(product.price * 100),
    ...(isRecurring ? { recurring: { interval } } : {}),
  });

  liveMap[product.slug] = price.id;
  console.log(`create ${product.slug} — product ${created.id}, price ${price.id} ($${product.price}${isRecurring ? `/${interval}` : ""})`);
}

writeFileSync(liveMapPath, JSON.stringify(liveMap, null, 2) + "\n");
console.log(`\nWrote ${liveMapPath}`);

// ── Webhook endpoint ────────────────────────────────────────────────────────
const webhookUrl = `${siteUrl}/api/stripe/webhook`;
const neededEvents = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
  "checkout.session.async_payment_failed",
  "invoice.paid",
  "invoice.payment_failed",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
  "customer.subscription.deleted",
];

const existing = await stripe.webhookEndpoints.list({ limit: 100 });
const match = existing.data.find((e) => e.url === webhookUrl);

if (match) {
  console.log(`\nA webhook endpoint for ${webhookUrl} already exists (${match.id}).`);
  console.log("Its signing secret can't be retrieved again — if you don't already have it saved,");
  console.log("delete and recreate this endpoint in the Stripe Dashboard, or roll its secret there.");
  // An endpoint created before the refund / dispute / subscription events were
  // handled is not subscribed to them. Add the missing ones (the signing secret
  // is unchanged). "*" already receives everything.
  const subscribed = match.enabled_events ?? [];
  const missing = subscribed.includes("*") ? [] : neededEvents.filter((e) => !subscribed.includes(e));
  if (missing.length > 0) {
    await stripe.webhookEndpoints.update(match.id, { enabled_events: [...subscribed, ...missing] });
    console.log(`Subscribed it to ${missing.length} missing event type(s): ${missing.join(", ")}`);
  } else {
    console.log("It is already subscribed to every event type this app handles.");
  }
} else {
  const endpoint = await stripe.webhookEndpoints.create({
    url: webhookUrl,
    enabled_events: neededEvents,
  });
  console.log(`\nCreated webhook endpoint ${endpoint.id} for ${webhookUrl}`);
  console.log("STRIPE_WEBHOOK_SECRET (save this now — Stripe will not show it again):");
  console.log(endpoint.secret);
}

console.log("\nNext: add STRIPE_SECRET_KEY, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, and STRIPE_WEBHOOK_SECRET");
console.log("to the Vercel project's Environment Variables, then redeploy.");
