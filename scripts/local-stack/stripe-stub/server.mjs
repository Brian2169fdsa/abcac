#!/usr/bin/env node
/**
 * LOCAL STAND-IN FOR STRIPE — test use only. It never contacts Stripe.
 *
 *   node scripts/local-stack/stripe-stub/server.mjs
 *
 * What it is: a small HTTP server that answers the handful of Stripe REST calls the
 * portal makes, serves a fake hosted-checkout page, and POSTs webhook events to the
 * app signed with the real `Stripe-Signature` scheme (stripe.webhooks.generateTestHeaderString).
 *
 * Environment:
 *   STRIPE_STUB_PORT         port to listen on (127.0.0.1 only)          default 4242
 *   STRIPE_STUB_APP_URL      the app that receives webhooks              default http://localhost:3300
 *   STRIPE_STUB_SECRET_KEY   the only secret key it accepts              default sk_test_local_stub
 *   STRIPE_STUB_WEBHOOK_SECRET  signing secret (STRIPE_WEBHOOK_SECRET of the app)   default whsec_local_stub
 *
 * REST calls implemented (enumerated from src/, see docs/ship/15-payments-test.md):
 *   POST /v1/checkout/sessions                 checkout + invoice-checkout routes
 *   GET  /v1/checkout/sessions/:id             /checkout/success, checkout routes (open-session reuse)
 *   GET  /v1/checkout/sessions?payment_intent=|subscription=    webhook (refund / dispute lookup)
 *   POST /v1/checkout/sessions/:id/expire      checkout routes (replacing an open session)
 *   GET  /v1/checkout/sessions/:id/line_items  (for tests)
 *   GET  /v1/payment_intents/:id, /v1/charges/:id, /v1/invoices/:id     webhook lookups
 *   GET  /v1/customers?email=                  billing-portal route
 *   POST /v1/billing_portal/sessions           billing-portal route
 * Anything else under /v1 answers 404 the way Stripe does, and is logged so a test can
 * notice the app calling something the stand-in does not model.
 *
 * Hosted checkout page:  GET /pay/:sessionId   (Pay / Cancel / Card declined / Pay later (async))
 * Test control:          /__control/*          (see the bottom of this file)
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Stripe = require("stripe");

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

const PORT = Number(process.env.STRIPE_STUB_PORT || 4242);
const APP_URL = (process.env.STRIPE_STUB_APP_URL || "http://localhost:3300").replace(/\/+$/, "");
const SECRET_KEY = process.env.STRIPE_STUB_SECRET_KEY || "sk_test_local_stub";
const WEBHOOK_SECRET = process.env.STRIPE_STUB_WEBHOOK_SECRET || "whsec_local_stub";
const SELF = `http://127.0.0.1:${PORT}`;
const API_VERSION = "2024-06-20";

// The stand-in only ever delivers webhooks to this machine.
{
  const host = new URL(APP_URL).hostname;
  if (!["localhost", "127.0.0.1"].includes(host)) {
    console.error(`REFUSING TO RUN: STRIPE_STUB_APP_URL (${APP_URL}) is not a local address.`);
    process.exit(2);
  }
  if (!SECRET_KEY.startsWith("sk_test_")) {
    console.error("REFUSING TO RUN: the stand-in only accepts an sk_test_ key.");
    process.exit(2);
  }
}

const signer = new Stripe(SECRET_KEY, { apiVersion: API_VERSION });

// ── Catalog: the price ids the app may send, and what each one costs ─────────
const catalog = JSON.parse(readFileSync(resolve(root, "src/data/products.json"), "utf8"));
const testPriceMap = JSON.parse(readFileSync(resolve(root, "src/data/stripe-price-map.test.json"), "utf8"));
/** price id → { id, slug, unit_amount, currency, recurring, product_name } */
const PRICES = new Map();
for (const product of catalog.products) {
  const id = testPriceMap[product.slug];
  if (!id) continue;
  const recurring = typeof product.billing === "string"
    ? { interval: product.billing.toLowerCase().includes("year") ? "year" : "month", interval_count: 1 }
    : null;
  PRICES.set(id, {
    id, slug: product.slug, unit_amount: Math.round(product.price * 100), currency: (catalog.currency || "usd").toLowerCase(),
    recurring, product_name: product.name,
  });
}

// ── State (in memory; gone when the process stops) ───────────────────────────
const sessions = new Map();
const lineItems = new Map();       // session id → line items
const customers = new Map();
const paymentIntents = new Map();
const charges = new Map();
const invoices = new Map();
const subscriptions = new Map();
const disputes = new Map();
const events = new Map();          // event id → { event, payload }
const deliveries = [];             // { event_id, type, status, body, at, note }
const requestLog = [];             // every /v1 request: { method, path, status, params, error }

const now = () => Math.floor(Date.now() / 1000);
const id = (prefix, n = 12) => `${prefix}_${randomBytes(n).toString("hex")}`;

// ── Stripe-style errors ──────────────────────────────────────────────────────
class StripeError extends Error {
  constructor(status, type, message, extra = {}) {
    super(message);
    this.status = status;
    this.body = { error: { type, message, ...extra } };
  }
}
const invalid = (message, param, code) =>
  new StripeError(400, "invalid_request_error", message, { ...(param ? { param } : {}), ...(code ? { code } : {}) });
const missing = (what, value, param) =>
  new StripeError(404, "invalid_request_error", `No such ${what}: '${value}'`, { code: "resource_missing", param });

// ── Form decoding: a[b][0][c]=1 → { a: { b: [ { c: "1" } ] } } ───────────────
function decodeForm(text) {
  const out = {};
  for (const [rawKey, value] of new URLSearchParams(text)) {
    const path = [];
    const head = rawKey.match(/^[^[\]]+/);
    if (!head) throw invalid(`Invalid parameter name: ${rawKey}`);
    path.push(head[0]);
    const rest = rawKey.slice(head[0].length);
    const parts = rest.match(/\[[^\]]*\]/g) ?? [];
    if (parts.join("") !== rest) throw invalid(`Invalid parameter name: ${rawKey}`);
    for (const part of parts) path.push(part.slice(1, -1));
    let node = out;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i];
      if (node[key] === undefined) node[key] = {};
      if (typeof node[key] !== "object") throw invalid(`Invalid parameter name: ${rawKey}`);
      node = node[key];
    }
    node[path[path.length - 1]] = value;
  }
  return arrays(out);
}
/** Objects whose keys are 0..n become arrays (Stripe's indexed-array encoding). */
function arrays(node) {
  if (node === null || typeof node !== "object") return node;
  const keys = Object.keys(node);
  for (const key of keys) node[key] = arrays(node[key]);
  if (keys.length && keys.every((key, index) => key === String(index))) return keys.map((key) => node[key]);
  return node;
}

function isAbsoluteHttpUrl(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    // Stripe substitutes {CHECKOUT_SESSION_ID} itself; braces are legal in the template.
    const url = new URL(value.replace("{CHECKOUT_SESSION_ID}", "cs_test_template"));
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
const isInteger = (value) => typeof value === "string" && /^-?\d+$/.test(value);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Stripe's metadata rules: ≤ 50 keys, key ≤ 40 chars, value ≤ 500 chars, flat strings. Empty values unset the key. */
function validateMetadata(metadata, param) {
  if (metadata === undefined) return {};
  if (metadata === "") return {};
  if (typeof metadata !== "object" || Array.isArray(metadata)) throw invalid(`Invalid hash`, param);
  const keys = Object.keys(metadata);
  if (keys.length > 50) {
    throw invalid(`Metadata can have up to 50 keys, but you provided ${keys.length}.`, param);
  }
  const stored = {};
  for (const key of keys) {
    const value = metadata[key];
    if (key.length > 40) throw invalid(`Metadata keys can have up to 40 characters, but one of yours had ${key.length}: '${key.slice(0, 40)}…'`, param);
    if (/[[\]]/.test(key)) throw invalid(`Metadata keys cannot contain square brackets`, param);
    if (typeof value !== "string") throw invalid(`Metadata values must be strings (${key} is nested)`, `${param}[${key}]`);
    if (value.length > 500) {
      throw invalid(`Metadata values can have up to 500 characters, but you passed in a value that is ${value.length} characters. Invalid value: ${value.slice(0, 30)}…`, param);
    }
    if (value !== "") stored[key] = value;
  }
  return stored;
}

const SESSION_CREATE_PARAMS = new Set([
  "mode", "line_items", "success_url", "cancel_url", "customer", "customer_email", "customer_creation",
  "client_reference_id", "metadata", "subscription_data", "payment_intent_data", "expires_at", "expand",
  "allow_promotion_codes", "billing_address_collection", "locale", "payment_method_types", "ui_mode",
]);

function createCheckoutSession(params) {
  for (const key of Object.keys(params)) {
    if (!SESSION_CREATE_PARAMS.has(key)) {
      throw invalid(`Received unknown parameter: ${key}`, key, "parameter_unknown");
    }
  }
  const mode = params.mode;
  if (!mode) throw invalid("Missing required param: mode.", "mode", "parameter_missing");
  if (!["payment", "subscription", "setup"].includes(mode)) throw invalid(`Invalid mode: must be one of payment, setup, or subscription`, "mode");
  if (mode === "setup") throw invalid("The stand-in does not model setup mode (the app never uses it).", "mode");

  if (!params.success_url) throw invalid("Missing required param: success_url.", "success_url", "parameter_missing");
  if (!isAbsoluteHttpUrl(params.success_url)) throw invalid(`Not a valid URL`, "success_url", "url_invalid");
  if (params.cancel_url !== undefined && !isAbsoluteHttpUrl(params.cancel_url)) throw invalid(`Not a valid URL`, "cancel_url", "url_invalid");
  if (String(params.success_url).length > 5000) throw invalid("success_url is too long", "success_url");

  const items = params.line_items;
  if (!Array.isArray(items) || items.length === 0) {
    throw invalid("Missing required param: line_items.", "line_items", "parameter_missing");
  }
  if (items.length > 100) throw invalid("line_items can have at most 100 entries", "line_items");

  let total = 0;
  let currency = null;
  let recurringCount = 0;
  const stored = [];
  items.forEach((item, index) => {
    const at = `line_items[${index}]`;
    if (!item || typeof item !== "object") throw invalid("Invalid object", at);
    if (item.price && item.price_data) throw invalid("You may only specify one of these parameters: price, price_data.", at);
    if (!item.price && !item.price_data) throw invalid("Missing required param: line_items[0][price] or price_data.", `${at}[price]`, "parameter_missing");
    if (item.quantity === undefined) throw invalid(`Quantity is required. Add \`quantity\` to \`${at}\``, `${at}[quantity]`);
    if (!isInteger(item.quantity)) throw invalid("Invalid integer: " + item.quantity, `${at}[quantity]`);
    const quantity = Number(item.quantity);
    if (quantity < 1) throw invalid("This value must be greater than or equal to 1.", `${at}[quantity]`);
    if (quantity > 999999) throw invalid("This value must be less than or equal to 999999.", `${at}[quantity]`);

    let unitAmount, itemCurrency, description, priceObject;
    if (item.price) {
      const price = PRICES.get(item.price);
      if (!price) throw missing("price", item.price, `${at}[price]`);
      unitAmount = price.unit_amount;
      itemCurrency = price.currency;
      description = price.product_name;
      if (price.recurring) recurringCount += 1;
      priceObject = { id: price.id, object: "price", currency: price.currency, unit_amount: price.unit_amount, recurring: price.recurring, type: price.recurring ? "recurring" : "one_time", metadata: { slug: price.slug } };
    } else {
      const data = item.price_data;
      if (!data.currency) throw invalid("Missing required param: currency.", `${at}[price_data][currency]`, "parameter_missing");
      if (!/^[a-z]{3}$/.test(data.currency)) throw invalid(`Invalid currency: ${data.currency}`, `${at}[price_data][currency]`);
      if (data.unit_amount === undefined) throw invalid("Missing required param: unit_amount.", `${at}[price_data][unit_amount]`, "parameter_missing");
      if (!isInteger(data.unit_amount)) throw invalid("Invalid integer: " + data.unit_amount, `${at}[price_data][unit_amount]`);
      if (Number(data.unit_amount) < 0) throw invalid("Invalid non-negative integer", `${at}[price_data][unit_amount]`);
      if (data.product && data.product_data) throw invalid("You may only specify one of these parameters: product, product_data.", `${at}[price_data]`);
      if (!data.product_data) throw invalid("Missing required param: product_data.", `${at}[price_data][product_data]`, "parameter_missing");
      const name = data.product_data.name;
      if (typeof name !== "string" || !name) throw invalid("Missing required param: name.", `${at}[price_data][product_data][name]`, "parameter_missing");
      if (name.length > 250) throw invalid("Invalid string: name is too long; must be at most 250 characters", `${at}[price_data][product_data][name]`);
      if (data.product_data.description === "") {
        throw invalid("You passed an empty string for 'line_items[0][price_data][product_data][description]'. We assume empty values are an attempt to unset a parameter; however 'description' cannot be unset.", `${at}[price_data][product_data][description]`, "parameter_invalid_empty");
      }
      validateMetadata(data.product_data.metadata, `${at}[price_data][product_data][metadata]`);
      unitAmount = Number(data.unit_amount);
      itemCurrency = data.currency;
      description = name;
      if (data.recurring) recurringCount += 1;
      priceObject = { id: id("price"), object: "price", currency: data.currency, unit_amount: unitAmount, recurring: data.recurring ?? null, type: data.recurring ? "recurring" : "one_time", metadata: {} };
    }
    if (currency && currency !== itemCurrency) throw invalid("All line items must use the same currency.", at);
    currency = itemCurrency;
    total += unitAmount * quantity;
    stored.push({ id: id("li"), object: "item", description, quantity, amount_subtotal: unitAmount * quantity, amount_total: unitAmount * quantity, currency: itemCurrency, price: priceObject });
  });

  if (mode === "payment" && recurringCount > 0) {
    throw invalid("You specified `payment` mode but passed a recurring price. Either switch to `subscription` mode or use only one-time prices.", "line_items");
  }
  if (mode === "subscription" && recurringCount === 0) {
    throw invalid("You must provide at least one recurring price in `subscription` mode when using prices.", "line_items");
  }
  if (currency === "usd" && total < 50) {
    throw invalid("The Checkout Session's total amount due must add up to at least $0.50 usd", undefined, "amount_too_small");
  }
  if (total > 99999999) throw invalid("The Checkout Session's total amount must be no more than $999,999.99 usd", undefined, "amount_too_large");

  if (params.customer && params.customer_email) {
    throw invalid("You may only specify one of these parameters: customer, customer_email.", "customer_email");
  }
  if (params.customer_creation !== undefined) {
    if (!["always", "if_required"].includes(params.customer_creation)) throw invalid("Invalid customer_creation: must be one of always or if_required", "customer_creation");
    if (mode !== "payment") throw invalid("`customer_creation` can only be used in `payment` mode.", "customer_creation");
    if (params.customer) throw invalid("`customer_creation` cannot be used together with `customer`.", "customer_creation");
  }
  if (params.customer !== undefined) {
    if (!params.customer) throw invalid("You passed an empty string for 'customer'.", "customer", "parameter_invalid_empty");
    if (!customers.has(params.customer)) throw missing("customer", params.customer, "customer");
  }
  if (params.customer_email !== undefined && !EMAIL.test(params.customer_email)) {
    throw invalid(`Invalid email address: ${params.customer_email}`, "customer_email", "email_invalid");
  }
  if (params.client_reference_id !== undefined) {
    if (params.client_reference_id === "") throw invalid("You passed an empty string for 'client_reference_id'.", "client_reference_id", "parameter_invalid_empty");
    if (params.client_reference_id.length > 200) throw invalid("client_reference_id must be at most 200 characters", "client_reference_id");
  }
  const metadata = validateMetadata(params.metadata, "metadata");
  let subscriptionMetadata = {};
  if (params.subscription_data !== undefined) {
    if (mode !== "subscription") throw invalid("You can not pass `subscription_data` in `payment` mode.", "subscription_data");
    subscriptionMetadata = validateMetadata(params.subscription_data.metadata, "subscription_data[metadata]");
  }
  if (params.payment_intent_data !== undefined && mode !== "payment") {
    throw invalid("You can not pass `payment_intent_data` in `subscription` mode.", "payment_intent_data");
  }

  const sessionId = id("cs_test", 24);
  const session = {
    id: sessionId,
    object: "checkout.session",
    amount_subtotal: total,
    amount_total: total,
    cancel_url: params.cancel_url ?? null,
    client_reference_id: params.client_reference_id ?? null,
    created: now(),
    currency,
    customer: params.customer ?? null,
    customer_creation: mode === "payment" ? (params.customer_creation ?? "if_required") : null,
    customer_details: params.customer_email ? { email: params.customer_email, name: null, phone: null } : null,
    customer_email: params.customer_email ?? null,
    expires_at: now() + 24 * 3600,
    invoice: null,
    livemode: false,
    metadata,
    mode,
    payment_intent: null,
    payment_method_types: ["card"],
    payment_status: "unpaid",
    status: "open",
    subscription: null,
    success_url: params.success_url,
    url: `${SELF}/pay/${sessionId}`,
  };
  sessions.set(sessionId, session);
  lineItems.set(sessionId, stored);
  session.__subscriptionMetadata = subscriptionMetadata;
  return session;
}

/** What the API and webhooks show: the session without the stand-in's private fields. */
function publicSession(session) {
  const { __subscriptionMetadata, ...rest } = session;
  // A completed or expired session has no URL, as on Stripe.
  return { ...rest, url: session.status === "open" ? session.url : null };
}

// ── Webhook events ───────────────────────────────────────────────────────────
function makeEvent(type, object) {
  const event = {
    id: id("evt", 12),
    object: "event",
    api_version: API_VERSION,
    created: now(),
    data: { object: JSON.parse(JSON.stringify(object)) },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  };
  events.set(event.id, { event, payload: JSON.stringify(event) });
  return event;
}

/**
 * POST an event to the app's webhook endpoint, signed exactly as Stripe signs.
 * `badSignature` signs with a different secret (the request must be refused).
 */
async function deliver(eventId, { badSignature = false, note = "" } = {}) {
  const stored = events.get(eventId);
  if (!stored) throw new Error(`unknown event ${eventId}`);
  const header = signer.webhooks.generateTestHeaderString({
    payload: stored.payload,
    secret: badSignature ? "whsec_not_the_real_secret" : WEBHOOK_SECRET,
  });
  let status = 0;
  let body = "";
  try {
    const response = await fetch(`${APP_URL}/api/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "Stripe-Signature": header, "User-Agent": "Stripe/1.0 (+local stand-in)" },
      body: stored.payload,
    });
    status = response.status;
    body = await response.text();
  } catch (err) {
    body = `delivery failed: ${String(err)}`;
  }
  const record = { event_id: eventId, type: stored.event.type, status, body: body.slice(0, 2000), at: new Date().toISOString(), note, bad_signature: badSignature };
  deliveries.push(record);
  return record;
}

async function emit(type, object, options) {
  const event = makeEvent(type, object);
  const delivery = await deliver(event.id, options);
  return { event, delivery };
}

// ── What "Pay" does ──────────────────────────────────────────────────────────
function ensureCustomer(session) {
  if (session.customer) return session.customer;
  // Subscription mode always creates a customer; payment mode only with customer_creation=always.
  if (session.mode === "subscription" || session.customer_creation === "always") {
    const customer = { id: id("cus", 7), object: "customer", email: session.customer_email, created: now(), livemode: false, metadata: {} };
    customers.set(customer.id, customer);
    session.customer = customer.id;
  }
  return session.customer;
}

/** Complete the session. `paid` false = a delayed method (bank debit): completed but unpaid. */
function completeSession(session, { paid }) {
  if (session.status !== "open") throw new Error(`session is ${session.status}`);
  ensureCustomer(session);
  session.status = "complete";
  session.customer_details = { email: session.customer_email ?? customers.get(session.customer)?.email ?? null, name: "Test Payer", phone: null };
  if (session.mode === "payment") {
    const intent = {
      id: id("pi", 12), object: "payment_intent", amount: session.amount_total, amount_received: paid ? session.amount_total : 0,
      currency: session.currency, customer: session.customer, invoice: null, metadata: {}, status: paid ? "succeeded" : "processing", latest_charge: null, livemode: false,
    };
    paymentIntents.set(intent.id, intent);
    session.payment_intent = intent.id;
    if (paid) settleIntent(intent);
  } else {
    const subscription = {
      id: id("sub", 12), object: "subscription", customer: session.customer, status: "active", currency: session.currency,
      metadata: session.__subscriptionMetadata ?? {}, cancellation_details: { reason: null, comment: null, feedback: null }, created: now(), livemode: false,
    };
    subscriptions.set(subscription.id, subscription);
    session.subscription = subscription.id;
    const invoice = makeInvoice(subscription, session.amount_total, "subscription_create", { paid: true });
    session.invoice = invoice.id;
  }
  session.payment_status = paid ? "paid" : "unpaid";
}

function settleIntent(intent) {
  const charge = {
    id: id("ch", 12), object: "charge", amount: intent.amount, amount_captured: intent.amount, amount_refunded: 0, captured: true,
    currency: intent.currency, customer: intent.customer, disputed: false, invoice: intent.invoice ?? null, paid: true,
    payment_intent: intent.id, refunded: false, status: "succeeded", livemode: false, metadata: {},
  };
  charges.set(charge.id, charge);
  intent.status = "succeeded";
  intent.amount_received = intent.amount;
  intent.latest_charge = charge.id;
  return charge;
}

/** A subscription invoice with its own payment intent and (when paid) charge. */
function makeInvoice(subscription, amount, billingReason, { paid }) {
  const line = lineForSubscription(subscription);
  const invoice = {
    id: id("in", 12), object: "invoice", amount_due: amount, amount_paid: paid ? amount : 0, amount_remaining: paid ? 0 : amount,
    billing_reason: billingReason, currency: subscription.currency, customer: subscription.customer,
    lines: { object: "list", data: [{ id: id("il"), object: "line_item", amount, currency: subscription.currency, description: line }], has_more: false },
    livemode: false, metadata: {}, paid, status: paid ? "paid" : "open",
    subscription: subscription.id,
    subscription_details: { metadata: subscription.metadata },
    payment_intent: null, charge: null,
  };
  const intent = {
    id: id("pi", 12), object: "payment_intent", amount, amount_received: 0, currency: subscription.currency, customer: subscription.customer,
    invoice: invoice.id, metadata: {}, status: paid ? "succeeded" : "requires_payment_method", latest_charge: null, livemode: false,
  };
  paymentIntents.set(intent.id, intent);
  invoice.payment_intent = intent.id;
  if (paid) invoice.charge = settleIntent(intent).id;
  invoices.set(invoice.id, invoice);
  return invoice;
}
function lineForSubscription(subscription) {
  return `1 × ${subscription.metadata.product_name || "Subscription"} (at stand-in price / year)`;
}

/** Events Stripe sends when a hosted checkout is paid, in the order Stripe sends them. */
async function sendCompletionEvents(session) {
  const sent = [];
  if (session.mode === "subscription") {
    sent.push(await emit("customer.subscription.created", subscriptions.get(session.subscription)));
    sent.push(await emit("invoice.paid", invoices.get(session.invoice)));
  } else if (session.payment_status === "paid") {
    const intent = paymentIntents.get(session.payment_intent);
    sent.push(await emit("payment_intent.succeeded", intent));
    sent.push(await emit("charge.succeeded", charges.get(intent.latest_charge)));
  }
  sent.push(await emit("checkout.session.completed", publicSession(session)));
  return sent;
}

function successUrl(session) {
  return String(session.success_url).replace("{CHECKOUT_SESSION_ID}", session.id);
}

function chargeForSession(session) {
  if (session.payment_intent) return charges.get(paymentIntents.get(session.payment_intent)?.latest_charge);
  if (session.invoice) return charges.get(invoices.get(session.invoice)?.charge);
  return undefined;
}

// ── HTML ─────────────────────────────────────────────────────────────────────
const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const money = (cents, currency) => new Intl.NumberFormat("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() }).format(cents / 100);

function hostedPage(session, notice = "") {
  const items = lineItems.get(session.id) ?? [];
  const rows = items.map((item) => `<tr data-testid="line-item"><td data-testid="line-description">${esc(item.description)}</td><td data-testid="line-price-id">${esc(item.price.id)}</td><td data-testid="line-quantity">${item.quantity}</td><td data-testid="line-unit">${money(item.price.unit_amount, item.currency)}</td><td data-testid="line-total">${money(item.amount_total, item.currency)}</td></tr>`).join("");
  const open = session.status === "open";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Stripe stand-in checkout (LOCAL TEST)</title>
<style>body{font:16px system-ui;margin:40px auto;max-width:720px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;text-align:left}button{font:inherit;padding:10px 16px;margin:6px 6px 0 0}.banner{background:#fde68a;padding:10px;font-weight:bold}.error{color:#b91c1c;font-weight:bold}</style></head>
<body><p class="banner">LOCAL TEST STAND-IN — this is not Stripe and no money moves.</p>
<h1>Checkout</h1>
<p>Session <code data-testid="session-id">${esc(session.id)}</code> · mode <span data-testid="session-mode">${esc(session.mode)}</span> · status <span data-testid="session-status">${esc(session.status)}</span></p>
<p>Paying as <span data-testid="customer-email">${esc(session.customer_email ?? customers.get(session.customer)?.email ?? "")}</span></p>
<table><thead><tr><th>Item</th><th>Price id</th><th>Qty</th><th>Unit</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
<p>Total due: <strong data-testid="amount-total">${money(session.amount_total, session.currency)}</strong></p>
${notice ? `<p class="error" role="alert">${esc(notice)}</p>` : ""}
${open ? `<form method="post" action="/pay/${esc(session.id)}/pay"><button type="submit">Pay</button></form>
<form method="post" action="/pay/${esc(session.id)}/async"><button type="submit">Pay later (async)</button></form>
<form method="post" action="/pay/${esc(session.id)}/decline"><button type="submit">Card declined</button></form>
<form method="post" action="/pay/${esc(session.id)}/cancel"><button type="submit">Cancel</button></form>`
    : `<p role="status">This checkout session is ${esc(session.status)} and can no longer be paid.</p>`}
</body></html>`;
}

// ── HTTP plumbing ────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolvePromise(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function sendJson(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { "Content-Type": "application/json", "Request-Id": id("req", 7) });
  res.end(text);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(html);
}
function redirect(res, location) {
  res.writeHead(303, { Location: location, "Cache-Control": "no-store" });
  res.end();
}
const list = (data, url) => ({ object: "list", data, has_more: false, url });

async function handleApi(req, res, url) {
  const entry = { method: req.method, path: url.pathname, query: url.search, status: 0, params: null, error: null, at: new Date().toISOString() };
  requestLog.push(entry);
  try {
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Bearer ")) {
      throw new StripeError(401, "invalid_request_error", "You did not provide an API key.");
    }
    if (auth.slice(7) !== SECRET_KEY) {
      throw new StripeError(401, "invalid_request_error", `Invalid API Key provided: ${auth.slice(7, 15)}…`);
    }
    let params = {};
    if (req.method === "POST") {
      const contentType = String(req.headers["content-type"] || "");
      const raw = await readBody(req);
      if (raw && !contentType.startsWith("application/x-www-form-urlencoded")) {
        throw invalid("Invalid request: the body must be application/x-www-form-urlencoded, as the Stripe API requires.");
      }
      params = decodeForm(raw);
    } else {
      params = decodeForm(url.search.slice(1));
    }
    entry.params = params;
    const path = url.pathname;
    let match;

    if (path === "/v1/checkout/sessions" && req.method === "POST") {
      const session = createCheckoutSession(params);
      entry.session_id = session.id;
      entry.status = 200;
      return sendJson(res, 200, publicSession(session));
    }
    if (path === "/v1/checkout/sessions" && req.method === "GET") {
      let found = [...sessions.values()];
      if (params.payment_intent) found = found.filter((s) => s.payment_intent === params.payment_intent);
      if (params.subscription) found = found.filter((s) => s.subscription === params.subscription);
      if (params.customer) found = found.filter((s) => s.customer === params.customer);
      const limit = params.limit ? Number(params.limit) : 10;
      entry.status = 200;
      return sendJson(res, 200, list(found.reverse().slice(0, limit).map(publicSession), "/v1/checkout/sessions"));
    }
    if ((match = path.match(/^\/v1\/checkout\/sessions\/([^/]+)$/)) && req.method === "GET") {
      const session = sessions.get(match[1]);
      if (!session) throw missing("checkout.session", match[1], "session");
      entry.status = 200;
      return sendJson(res, 200, publicSession(session));
    }
    if ((match = path.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/)) && req.method === "GET") {
      if (!sessions.has(match[1])) throw missing("checkout.session", match[1], "session");
      entry.status = 200;
      return sendJson(res, 200, list(lineItems.get(match[1]) ?? [], path));
    }
    if ((match = path.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/)) && req.method === "POST") {
      const session = sessions.get(match[1]);
      if (!session) throw missing("checkout.session", match[1], "session");
      if (session.status !== "open") {
        throw invalid(`Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of ${session.status}.`);
      }
      session.status = "expired";
      entry.status = 200;
      sendJson(res, 200, publicSession(session));
      // Stripe sends checkout.session.expired for a session expired through the API too.
      void emit("checkout.session.expired", publicSession(session), { note: "expired through the API" });
      return;
    }
    if ((match = path.match(/^\/v1\/payment_intents\/([^/]+)$/)) && req.method === "GET") {
      const intent = paymentIntents.get(match[1]);
      if (!intent) throw missing("payment_intent", match[1], "intent");
      entry.status = 200;
      return sendJson(res, 200, intent);
    }
    if ((match = path.match(/^\/v1\/charges\/([^/]+)$/)) && req.method === "GET") {
      const charge = charges.get(match[1]);
      if (!charge) throw missing("charge", match[1], "charge");
      entry.status = 200;
      return sendJson(res, 200, charge);
    }
    if ((match = path.match(/^\/v1\/invoices\/([^/]+)$/)) && req.method === "GET") {
      const invoice = invoices.get(match[1]);
      if (!invoice) throw missing("invoice", match[1], "invoice");
      entry.status = 200;
      return sendJson(res, 200, invoice);
    }
    if (path === "/v1/customers" && req.method === "GET") {
      let found = [...customers.values()];
      if (params.email) found = found.filter((c) => c.email === params.email);
      entry.status = 200;
      return sendJson(res, 200, list(found.slice(0, params.limit ? Number(params.limit) : 10), path));
    }
    if (path === "/v1/billing_portal/sessions" && req.method === "POST") {
      if (!params.customer) throw invalid("Missing required param: customer.", "customer", "parameter_missing");
      if (!customers.has(params.customer)) throw missing("customer", params.customer, "customer");
      if (params.return_url !== undefined && !isAbsoluteHttpUrl(params.return_url)) throw invalid("Not a valid URL", "return_url", "url_invalid");
      const portal = { id: id("bps", 12), object: "billing_portal.session", customer: params.customer, return_url: params.return_url ?? null, url: `${SELF}/billing/${params.customer}?return_url=${encodeURIComponent(params.return_url ?? "")}`, livemode: false, created: now() };
      entry.status = 200;
      return sendJson(res, 200, portal);
    }
    throw new StripeError(404, "invalid_request_error", `Unrecognized request URL (${req.method}: ${path}). The local Stripe stand-in does not model this call.`);
  } catch (err) {
    if (err instanceof StripeError) {
      entry.status = err.status;
      entry.error = err.body.error;
      return sendJson(res, err.status, err.body);
    }
    entry.status = 500;
    entry.error = { message: String(err) };
    return sendJson(res, 500, { error: { type: "api_error", message: String(err) } });
  }
}

async function handleHosted(req, res, url) {
  const match = url.pathname.match(/^\/pay\/([^/]+)(?:\/(pay|async|decline|cancel))?$/);
  if (!match) return sendHtml(res, 404, "<h1>Not found</h1>");
  const session = sessions.get(match[1]);
  if (!session) return sendHtml(res, 404, "<h1>No such checkout session</h1>");
  const action = match[2];
  if (!action) {
    if (req.method !== "GET") return sendHtml(res, 405, "<h1>Method not allowed</h1>");
    return sendHtml(res, 200, hostedPage(session));
  }
  if (req.method !== "POST") return sendHtml(res, 405, "<h1>Method not allowed</h1>");
  await readBody(req);
  if (session.status !== "open") return sendHtml(res, 409, hostedPage(session));

  if (action === "cancel") {
    // The "back" arrow on Stripe's page: the session stays open, no event is sent.
    return redirect(res, session.cancel_url || successUrl(session));
  }
  if (action === "decline") {
    // A declined card keeps the customer on Stripe's page; the session stays open.
    // Stripe reports it as payment_intent.payment_failed, which the app does not act on.
    const failedIntent = id("pi", 12);
    (session.__failed ??= []).push(failedIntent); // so /__control/events?session_id= finds the event
    await emit("payment_intent.payment_failed", {
      id: failedIntent, object: "payment_intent", amount: session.amount_total, currency: session.currency, status: "requires_payment_method",
      last_payment_error: { code: "card_declined", decline_code: "generic_decline", message: "Your card was declined." }, metadata: {},
    });
    return sendHtml(res, 200, hostedPage(session, "Your card was declined."));
  }
  completeSession(session, { paid: action === "pay" });
  // Delivered before the redirect so a test sees a settled state on the page it lands on.
  // (Real Stripe sends the webhook independently of the redirect; the control endpoint
  // /__control/complete with "deliver": false models "redirected before the webhook arrived".)
  await sendCompletionEvents(session);
  return redirect(res, successUrl(session));
}

// ── Test control ─────────────────────────────────────────────────────────────
//
//   GET  /__control/health
//   GET  /__control/sessions[?metadata.<key>=<value>]     sessions with line items
//   GET  /__control/sessions/:id
//   GET  /__control/requests                              log of /v1 calls (params + errors)
//   GET  /__control/deliveries[?event_id=|type=]          webhook deliveries and the app's answers
//   POST /__control/complete   { session_id, paid?: true, deliver?: true }      complete without the page
//   POST /__control/emit       { type, session_id?, ... }                        see emitControl()
//   POST /__control/redeliver  { event_id, bad_signature?: false }               duplicate delivery
//   POST /__control/customers  { email }                                         a customer that exists in the stand-in
async function emitControl(body) {
  const type = body.type;
  const session = body.session_id ? sessions.get(body.session_id) : null;
  const needSession = () => {
    if (!session) throw new Error(`unknown session ${body.session_id}`);
    return session;
  };
  const options = { badSignature: Boolean(body.bad_signature), note: body.note || "control" };

  switch (type) {
    case "checkout.session.completed": {
      // Re-emits the completion of an already completed session as a NEW event
      // (use /__control/redeliver for the same event id).
      const s = needSession();
      if (s.status === "open") completeSession(s, { paid: body.paid !== false });
      return emit(type, publicSession(s), options);
    }
    case "checkout.session.expired": {
      const s = needSession();
      if (s.status === "open") s.status = "expired";
      return emit(type, publicSession(s), options);
    }
    case "checkout.session.async_payment_succeeded": {
      const s = needSession();
      if (s.status !== "complete") throw new Error("session is not complete");
      if (s.payment_status !== "paid") {
        s.payment_status = "paid";
        const intent = paymentIntents.get(s.payment_intent);
        if (intent && !intent.latest_charge) settleIntent(intent);
      }
      return emit(type, publicSession(s), options);
    }
    case "checkout.session.async_payment_failed": {
      const s = needSession();
      if (s.status !== "complete") throw new Error("session is not complete");
      const intent = paymentIntents.get(s.payment_intent);
      if (intent) intent.status = "requires_payment_method";
      return emit(type, publicSession(s), options);
    }
    case "charge.refunded": {
      // amount: cents refunded by THIS refund (default: everything left). Stripe's
      // charge.amount_refunded is the running total, which is what the event carries.
      const charge = chargeForSession(needSession());
      if (!charge) throw new Error("session has no charge (not paid?)");
      const left = charge.amount - charge.amount_refunded;
      const amount = body.amount === undefined ? left : Number(body.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > left) throw new Error(`refund amount must be 1..${left}`);
      charge.amount_refunded += amount;
      charge.refunded = charge.amount_refunded >= charge.amount;
      return emit(type, charge, options);
    }
    case "charge.dispute.created": {
      const s = needSession();
      const charge = chargeForSession(s);
      if (!charge) throw new Error("session has no charge (not paid?)");
      const dispute = {
        id: id("dp", 12), object: "dispute", amount: charge.amount, currency: charge.currency, charge: charge.id,
        // Newer API versions omit payment_intent on some disputes; "without_payment_intent" exercises the charge lookup.
        payment_intent: body.without_payment_intent ? null : charge.payment_intent,
        reason: body.reason || "fraudulent", status: "needs_response", created: now(), livemode: false,
        evidence_details: { due_by: now() + 14 * 86400, has_evidence: false, past_due: false, submission_count: 0 },
      };
      disputes.set(dispute.id, dispute);
      charge.disputed = true;
      s.__dispute = dispute.id;
      return emit(type, dispute, options);
    }
    case "charge.dispute.closed": {
      const s = needSession();
      const dispute = disputes.get(s.__dispute);
      if (!dispute) throw new Error("no open dispute for this session");
      const outcome = body.outcome || "lost";
      if (!["won", "lost", "warning_closed"].includes(outcome)) throw new Error("outcome must be won, lost or warning_closed");
      dispute.status = outcome;
      return emit(type, dispute, options);
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      // A subscription RENEWAL (billing_reason subscription_cycle) for the subscription this session created.
      const s = needSession();
      const subscription = subscriptions.get(s.subscription);
      if (!subscription) throw new Error("session has no subscription");
      let invoice = body.invoice_id ? invoices.get(body.invoice_id) : null;
      if (!invoice) invoice = makeInvoice(subscription, s.amount_total, "subscription_cycle", { paid: type === "invoice.paid" });
      else if (type === "invoice.paid" && !invoice.paid) {
        invoice.paid = true; invoice.status = "paid"; invoice.amount_paid = invoice.amount_due; invoice.amount_remaining = 0;
        invoice.charge = settleIntent(paymentIntents.get(invoice.payment_intent)).id;
      }
      return emit(type, invoice, options);
    }
    case "customer.subscription.deleted": {
      const s = needSession();
      const subscription = subscriptions.get(s.subscription);
      if (!subscription) throw new Error("session has no subscription");
      subscription.status = "canceled";
      subscription.cancellation_details = { reason: body.reason || "cancellation_requested", comment: null, feedback: null };
      return emit(type, subscription, options);
    }
    case "unknown_session": {
      // A correctly signed checkout.session.completed for a session the app never created.
      const ghost = {
        id: id("cs_test", 24), object: "checkout.session", amount_subtotal: 12300, amount_total: 12300, currency: "usd",
        client_reference_id: null, customer: null, customer_email: "nobody@test.local", metadata: {}, mode: "payment",
        payment_intent: id("pi", 12), payment_status: "paid", status: "complete", livemode: false, created: now(),
      };
      return emit("checkout.session.completed", { ...ghost, ...(body.overrides || {}) }, options);
    }
    case "raw": {
      // Any event type with a caller-supplied object (for event types the app must ignore).
      return emit(String(body.event_type), body.object || {}, options);
    }
    default:
      throw new Error(`unsupported control event type: ${type}`);
  }
}

function sessionView(session) {
  return { ...publicSession(session), url_for_test: session.url, line_items: lineItems.get(session.id) ?? [], charge: chargeForSession(session)?.id ?? null };
}

async function handleControl(req, res, url) {
  try {
    const path = url.pathname;
    if (path === "/__control/health") return sendJson(res, 200, { ok: true, app_url: APP_URL, prices: PRICES.size });
    if (path === "/__control/prices") return sendJson(res, 200, [...PRICES.values()]);
    if (path === "/__control/requests") return sendJson(res, 200, requestLog);
    if (path === "/__control/deliveries") {
      let found = deliveries;
      const eventId = url.searchParams.get("event_id");
      const type = url.searchParams.get("type");
      if (eventId) found = found.filter((d) => d.event_id === eventId);
      if (type) found = found.filter((d) => d.type === type);
      return sendJson(res, 200, found);
    }
    if (path === "/__control/events") {
      const sessionId = url.searchParams.get("session_id");
      const found = [...events.values()].map((e) => e.event).filter((event) => {
        if (!sessionId) return true;
        const object = event.data.object;
        const session = sessions.get(sessionId);
        return object.id === sessionId || (session && [session.payment_intent, session.subscription, session.invoice, ...(session.__failed ?? [])].includes(object.id)) ||
          (session && object.payment_intent && object.payment_intent === session.payment_intent);
      });
      return sendJson(res, 200, found);
    }
    if (path === "/__control/sessions" && req.method === "GET") {
      let found = [...sessions.values()];
      for (const [key, value] of url.searchParams) {
        if (key.startsWith("metadata.")) found = found.filter((s) => s.metadata[key.slice(9)] === value);
        if (key === "client_reference_id") found = found.filter((s) => s.client_reference_id === value);
      }
      return sendJson(res, 200, found.map(sessionView));
    }
    let match;
    if ((match = path.match(/^\/__control\/sessions\/([^/]+)$/)) && req.method === "GET") {
      const session = sessions.get(match[1]);
      return session ? sendJson(res, 200, sessionView(session)) : sendJson(res, 404, { error: "unknown session" });
    }
    if (req.method !== "POST") return sendJson(res, 404, { error: "unknown control endpoint" });
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : {};
    if (path === "/__control/complete") {
      const session = sessions.get(body.session_id);
      if (!session) return sendJson(res, 404, { error: "unknown session" });
      completeSession(session, { paid: body.paid !== false });
      if (body.deliver === false) {
        // Build the completion event but hold it: the test delivers it later (out-of-order / late webhook).
        const event = makeEvent("checkout.session.completed", publicSession(session));
        return sendJson(res, 200, { session: sessionView(session), event, delivered: false, success_url: successUrl(session) });
      }
      const sent = await sendCompletionEvents(session);
      return sendJson(res, 200, { session: sessionView(session), sent, success_url: successUrl(session) });
    }
    if (path === "/__control/emit") {
      const result = await emitControl(body);
      return sendJson(res, 200, result);
    }
    if (path === "/__control/redeliver") {
      const delivery = await deliver(body.event_id, { badSignature: Boolean(body.bad_signature), note: body.note || "redelivery" });
      return sendJson(res, 200, { delivery });
    }
    if (path === "/__control/customers") {
      const customer = { id: id("cus", 7), object: "customer", email: body.email ?? null, created: now(), livemode: false, metadata: {} };
      customers.set(customer.id, customer);
      return sendJson(res, 200, customer);
    }
    return sendJson(res, 404, { error: "unknown control endpoint" });
  } catch (err) {
    return sendJson(res, 400, { error: String(err instanceof Error ? err.message : err) });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", SELF);
  const run = url.pathname.startsWith("/v1/")
    ? handleApi(req, res, url)
    : url.pathname.startsWith("/__control/")
      ? handleControl(req, res, url)
      : url.pathname.startsWith("/pay/")
        ? handleHosted(req, res, url)
        : url.pathname.startsWith("/billing/")
          ? Promise.resolve(sendHtml(res, 200, `<!doctype html><title>Billing portal stand-in</title><h1>Billing portal (local stand-in)</h1><p data-testid="portal-customer">${esc(url.pathname.split("/")[2])}</p><a href="${esc(url.searchParams.get("return_url") || "/")}">Return</a>`))
          : Promise.resolve(sendHtml(res, 404, "<h1>Stripe stand-in: not found</h1>"));
  run.catch((err) => {
    console.error("stand-in error", err);
    if (!res.headersSent) sendJson(res, 500, { error: { type: "api_error", message: String(err) } });
  });
});

// Loopback only: never reachable from another machine.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Stripe stand-in listening on ${SELF} — webhooks go to ${APP_URL}/api/stripe/webhook (${PRICES.size} catalog prices)`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
