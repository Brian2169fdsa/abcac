"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { MemberOption } from "@/components/admin/send-message-form";
import { createMemberInvoice } from "@/app/(admin)/admin/members/[id]/billing-actions";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to create invoices.",
  bad_request: "Select a member, description, and amount.",
};

// Issue an invoice through the createMemberInvoice server action (staff-gated,
// validated and audited there). Nothing is written from the browser.
export function CreateInvoiceForm({ members, defaultMemberId }: { members: MemberOption[]; defaultMemberId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  function fail(text: string) {
    setIsError(true);
    setMsg(text);
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMsg(null);
    setIsError(false);
    const f = e.currentTarget;
    const memberId = (f.elements.namedItem("member") as HTMLSelectElement).value;
    const desc = (f.elements.namedItem("desc") as HTMLInputElement).value.trim();
    const amount = parseFloat((f.elements.namedItem("amount") as HTMLInputElement).value);
    if (!memberId || !desc || !(amount > 0)) return fail("Select a member, description, and amount.");
    setBusy(true);
    try {
      const res = await createMemberInvoice(memberId, { description: desc, amount });
      if (!res.ok) return fail(res.message ?? ERRORS[res.error] ?? "Failed: " + res.error);
      f.reset();
      setMsg(res.invoiceNumber ? `Invoice ${res.invoiceNumber} created.` : "Invoice created.");
      router.refresh();
    } catch {
      fail("The invoice could not be created. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="max-w-2xl space-y-4 rounded-xl border border-line bg-surface p-6">
      <label className="block"><span className="mb-1.5 block text-sm font-semibold">Member</span>
        <select name="member" className={field} defaultValue={defaultMemberId ?? ""}>
          <option value="" disabled>— Select member —</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Description</span><input name="desc" maxLength={200} className={field} placeholder="e.g. Renewal Fee" /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Amount (USD)</span><input name="amount" type="number" min="0" step="0.01" className={field} placeholder="150.00" /></label>
      </div>
      {msg && <p role={isError ? "alert" : "status"} className={`text-sm ${isError ? "text-red-600" : "text-muted"}`}>{msg}</p>}
      <Button type="submit" disabled={busy}>Create Invoice</Button>
    </form>
  );
}
