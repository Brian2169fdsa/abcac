"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { sendMemberMessage } from "@/app/(admin)/admin/members/[id]/cockpit-actions";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

export interface MemberOption { id: string; label: string; }

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to message members.",
  bad_request: "Select a member and enter a subject.",
  too_long: "Keep the subject under 200 characters and the message under 10,000.",
};

// Compose a staff message through the sendMemberMessage server action
// (staff-gated and audited there). Nothing is written from the browser.
export function SendMessageForm({ members, defaultMemberId }: { members: MemberOption[]; defaultMemberId?: string }) {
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
    const subject = (f.elements.namedItem("subject") as HTMLInputElement).value.trim();
    const body = (f.elements.namedItem("body") as HTMLTextAreaElement).value.trim();
    if (!memberId || !subject) return fail("Select a member and enter a subject.");
    setBusy(true);
    try {
      const res = await sendMemberMessage(memberId, subject, body);
      if (!res.ok) return fail(ERRORS[res.error] ?? "Failed: " + res.error);
      f.reset();
      setMsg("Message sent.");
      // Show the new message in the thread list on the page hosting this form.
      router.refresh();
    } catch {
      fail("The message could not be sent. Check your connection and try again.");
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
      <label className="block"><span className="mb-1.5 block text-sm font-semibold">Subject</span><input name="subject" maxLength={200} className={field} /></label>
      <label className="block"><span className="mb-1.5 block text-sm font-semibold">Message</span>
        <textarea name="body" rows={5} maxLength={10000} className="w-full rounded-lg border border-line bg-bg p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" />
      </label>
      {msg && <p role={isError ? "alert" : "status"} className={`text-sm ${isError ? "text-red-600" : "text-muted"}`}>{msg}</p>}
      <Button type="submit" disabled={busy}>Send Message</Button>
    </form>
  );
}
