import { CreateInvoiceForm } from "@/components/admin/create-invoice-form";
import { VoidInvoiceButton } from "./void-invoice-button";
import { ReceiptDownload } from "@/components/receipt-download";
import type { MemberOption } from "@/components/admin/send-message-form";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { memberPickerOptions } from "@/lib/member-picker";
import { formatDate as fmt } from "@/lib/format";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";

interface ProfileRow { id: string; first_name: string | null; last_name: string | null; email: string | null }
interface Invoice {
  id: string; member_id: string | null; invoice_number: string | null; description: string | null;
  amount_cents: number | null; status: string | null; paid_at: string | null; created_at: string | null;
  stripe_session_id: string | null; stripe_payment_intent: string | null;
}

/** Statuses that are closed out — a void button on one would do nothing. */
const CLOSED_INVOICE_STATUSES = new Set(["paid", "void", "voided", "canceled", "cancelled", "refunded"]);

function isClosedInvoice(status: string | null): boolean {
  return CLOSED_INVOICE_STATUSES.has(String(status ?? "").trim().toLowerCase());
}

/**
 * The Stripe reference staff need to match this invoice to a payment: the
 * Checkout session a member opened for it (stamped the moment they click Pay,
 * migration 068) and, once the money lands, the charge the webhook recorded.
 */
function stripeReference(inv: Invoice): string {
  return inv.stripe_session_id || inv.stripe_payment_intent || "—";
}

function memberLabel(p: ProfileRow | undefined): string {
  if (!p) return "—";
  return [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "—";
}
function money(c: number | null) { return "$" + ((c ?? 0) / 100).toFixed(2); }

async function loadData(page: number) {
  const sb = createSupabaseServerClient();
  const { from, to } = adminListRange(page);
  const [profileResult, invoiceResult] = await Promise.all([
    // `profiles` is the member picker's own list, and the picker needs every
    // member to be choosable, so this read is bounded by the roster itself —
    // 288 rows, two orders of magnitude below any PostgREST ceiling — rather
    // than by a page. It is ordered, and its error is bound: a failed read used
    // to leave an empty picker and a "—" in every Member cell with nothing on
    // the page to say why.
    sb.from("profiles").select("id,first_name,last_name,email").order("first_name", { ascending: true }).order("id", { ascending: true }),
    // `invoices` is not roster-sized: it grows by one row per billed item, for
    // ever. This asked for the whole table, so PostgREST's row ceiling would
    // have answered with a silent prefix and the oldest invoices would simply
    // not be here — on the page staff use to find a receipt. Bounded, ordered
    // with `id` as the tiebreaker so the window is stable between loads, and
    // counted so the page can say how many invoices there really are.
    sb.from("invoices").select("*", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to),
  ]);

  const profiles = (profileResult.data as ProfileRow[] | null) ?? [];
  const membersError = profileResult.error
    ? logAndMask("admin/invoices:members", profileResult.error, ADMIN_LOAD_ERROR)
    : null;
  const list = adminListWindow<Invoice>(invoiceResult, { page, context: "admin/invoices:list" });
  const byId = new Map(profiles.map((p) => [p.id, p]));
  // One label rule for every admin member picker (@/lib/member-picker): the
  // email always shows, and two same-named accounts never read alike.
  const members: MemberOption[] = memberPickerOptions(profiles);
  return { list, byId, members, membersError };
}

export default async function AdminInvoices({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const page = adminListPage(sp.page);
  const { list, byId, members, membersError } = await loadData(page);
  const invoices: Invoice[] = list.rows;

  return (
    <>
      <h1 className="text-2xl font-bold">Invoices &amp; Receipts</h1>
      <p className="mb-6 text-muted">Issue an invoice to a member. They can pay it from their portal, and you can download receipts for paid items.</p>

      {membersError && (
        <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{membersError}</p>
      )}
      <CreateInvoiceForm members={members} />

      <h2 className="mb-3 mt-10 text-xl font-bold">All Invoices</h2>
      {list.loadError ? (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{list.loadError}</p>
      ) : invoices.length === 0 ? (
        <p className="text-muted">No invoices yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-3">Invoice #</th><th className="px-4 py-3">Member</th><th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">Date</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Stripe reference</th><th className="px-4 py-3">Receipt</th><th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => {
                const p = inv.member_id ? byId.get(inv.member_id) : undefined;
                return (
                  <tr key={inv.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-ink">{inv.invoice_number ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{memberLabel(p)}</td>
                    <td className="px-4 py-3 text-muted">{inv.description ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{fmt(inv.created_at)}</td>
                    <td className="px-4 py-3 text-muted">{money(inv.amount_cents)}</td>
                    <td className="px-4 py-3 capitalize text-muted">{inv.status ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-muted break-all">{stripeReference(inv)}</td>
                    <td className="px-4 py-3">
                      {inv.status === "paid" ? (
                        <ReceiptDownload
                          receipt={{
                            invoiceNumber: inv.invoice_number,
                            description: inv.description,
                            amountCents: inv.amount_cents,
                            paidAt: inv.paid_at ?? inv.created_at,
                            id: inv.id,
                            billedTo: memberLabel(p),
                          }}
                        />
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {isClosedInvoice(inv.status) ? (
                        <span className="text-xs text-muted">—</span>
                      ) : (
                        <VoidInvoiceButton invoiceId={inv.id} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!list.loadError && (
        <AdminListPager
          list={list}
          noun="invoice"
          prevHref={page > 1 ? adminListHref("/admin/invoices", sp, "page", page - 1) : null}
          nextHref={page < list.lastPage ? adminListHref("/admin/invoices", sp, "page", page + 1) : null}
        />
      )}
    </>
  );
}
