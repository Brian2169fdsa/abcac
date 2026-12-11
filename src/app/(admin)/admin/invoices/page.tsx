import { requireStaff } from "@/lib/auth/current-user";
import { CreateInvoiceForm } from "@/components/admin/create-invoice-form";
import { RecordOfflinePayment } from "@/components/admin/record-offline-payment";
import { ReceiptDownload } from "@/components/receipt-download";
import { InvoicesStatusChip } from "@/components/account/invoices-status-chip";
import type { MemberOption } from "@/components/admin/send-message-form";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fetchAllPages, formatBusinessDate } from "@/lib/admin-reports";
import { filterInvoices, INVOICE_STATUS_FILTERS, invoiceTotals, param } from "../finance/helpers";

export const dynamic = "force-dynamic";

interface ProfileRow { id: string; first_name: string | null; last_name: string | null; email: string | null }
interface Invoice {
  id: string; member_id: string | null; invoice_number: string | null; description: string | null;
  amount_cents: number | null; status: string | null; paid_at: string | null; created_at: string | null;
}

function memberLabel(p: ProfileRow | undefined): string {
  if (!p) return "—";
  return [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "—";
}
/** Dates are shown in Arizona time. */
const fmt = formatBusinessDate;
function money(c: number | null) { return "$" + ((c ?? 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

/** How many invoices the list shows at once (search or filter to narrow it). */
const LIST_LIMIT = 200;
const field = "h-10 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const linkBtn =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-brand bg-transparent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:bg-brand hover:text-white";

async function loadData() {
  const sb = createSupabaseServerClient();
  // Read in pages: one request returns at most 1,000 rows, which would hide
  // members from the invoice form and older invoices from the list.
  const [profs, invs] = await Promise.all([
    fetchAllPages<ProfileRow>((from, to) =>
      sb.from("profiles").select("id,first_name,last_name,email").order("first_name", { ascending: true }).order("id", { ascending: true }).range(from, to),
    ),
    fetchAllPages<Invoice>((from, to) =>
      sb.from("invoices").select("*").order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to),
    ),
  ]);
  const profiles = profs.rows;
  const invoices = invs.rows;
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const members: MemberOption[] = profiles.map((p) => ({
    id: p.id,
    label: memberLabel(p) + (p.email ? ` (${p.email})` : ""),
  }));
  return { invoices, byId, members, loadError: profs.error ?? invs.error };
}

export default async function AdminInvoices({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  await requireStaff();
  const { invoices: allInvoices, byId, members, loadError } = await loadData();
  const filters = { q: param(searchParams?.q), status: param(searchParams?.status) };
  const filtered = Boolean(filters.q || filters.status);
  const matching = filterInvoices(allInvoices, filters, (inv) => {
    const p = inv.member_id ? byId.get(inv.member_id) : undefined;
    return p ? { name: [p.first_name, p.last_name].filter(Boolean).join(" "), email: p.email } : undefined;
  });
  const totals = invoiceTotals(matching);
  const invoices = matching.slice(0, LIST_LIMIT);

  return (
    <>
      <h1 className="text-2xl font-bold">Invoices &amp; Receipts</h1>
      <p className="mb-6 text-muted">Issue an invoice to a member. They can pay it from their portal, and you can download receipts for paid items. When a check or money order arrives for an unpaid invoice, use “Record offline payment”.</p>

      <CreateInvoiceForm members={members} />

      <div className="mb-3 mt-10 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-xl font-bold">All Invoices</h2>
        <Link href="/admin/finance" className={linkBtn}>Payments and revenue</Link>
      </div>
      {loadError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Some invoices could not be loaded, so this list may be incomplete: {loadError}</p>
      )}
      <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Search invoice number, member or description</span>
          <input name="q" defaultValue={filters.q} className={`${field} w-72`} placeholder="e.g. Garcia or renewal" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-muted">Status</span>
          <select name="status" defaultValue={filters.status} className={field}>
            {INVOICE_STATUS_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <button type="submit" className={linkBtn}>Apply</button>
        {filtered && <Link href="/admin/invoices" className="pb-2 text-sm font-semibold text-brand hover:underline">Clear</Link>}
      </form>
      {matching.length > 0 && (
        <p className="mb-3 text-sm text-muted">
          {matching.length > invoices.length ? `Showing the ${invoices.length} most recent of ${totals.count} invoices` : `${totals.count} invoice${totals.count === 1 ? "" : "s"}`}
          {filtered ? " matching" : ""} · {money(totals.unpaidCents)} unpaid · {money(totals.collectedCents)} collected (net of refunds)
        </p>
      )}
      {invoices.length === 0 ? (
        <p className="text-muted">{filtered ? "No invoices match this search." : "No invoices yet."}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-3">Invoice #</th><th className="px-4 py-3">Member</th><th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">Date</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Receipt / payment</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => {
                const p = inv.member_id ? byId.get(inv.member_id) : undefined;
                return (
                  <tr key={inv.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-ink">{inv.invoice_number ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{inv.member_id && p ? <Link href={`/admin/members/${inv.member_id}`} className="font-semibold text-brand hover:underline">{memberLabel(p)}</Link> : memberLabel(p)}</td>
                    <td className="px-4 py-3 text-muted">{inv.description ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{fmt(inv.created_at)}</td>
                    <td className="px-4 py-3 text-muted">{money(inv.amount_cents)}</td>
                    <td className="px-4 py-3"><InvoicesStatusChip status={inv.status ?? "unpaid"} /></td>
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
                      ) : inv.status === "unpaid" && inv.member_id ? (
                        <RecordOfflinePayment
                          compact
                          targetType="invoice"
                          targetId={inv.id}
                          memberId={inv.member_id}
                          defaultAmountCents={inv.amount_cents}
                          amountLocked
                        />
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
