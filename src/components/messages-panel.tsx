"use client";

import { useEffect, useState, useCallback } from "react";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask, MEMBER_MESSAGES_LOAD_ERROR } from "@/lib/member-safe-error";
import { rowsChanged, MESSAGES_MARK_READ_ERROR } from "@/lib/write-outcome";
import { formatDate } from "@/lib/format";

interface Message {
  id: string; from_name: string | null; subject: string | null; body: string | null;
  is_read: boolean | null; created_at: string | null; sender_role: string | null;
}
function fmt(d: string | null) {
  return formatDate(d, "");
}

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

export function MessagesPanel() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [markReadError, setMarkReadError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); setLoadError("Your session has expired — please sign in again."); return; }
    const { data, error: loadReadError } = await supabase.from("messages").select("*").eq("member_id", user.id).order("created_at", { ascending: true });
    // A failed read used to fall through to "No messages yet." — a member with
    // an unanswered question then has no reason to look again, and emails the
    // administrator instead.
    setLoadError(loadReadError ? logAndMask("account/messages:load", loadReadError, MEMBER_MESSAGES_LOAD_ERROR) : null);
    const rows = (data as Message[]) ?? [];
    setMessages(rows);
    setLoading(false);
    // Mark-as-read on view: flip every unread admin-authored message to read.
    // (Members' own messages don't carry a member-facing read receipt.)
    const unreadIds = rows.filter((m) => !m.is_read && m.sender_role !== "member").map((m) => m.id);
    if (unreadIds.length === 0) { setMarkReadError(null); return; }
    // The page above this panel promises these are marked read automatically,
    // and this write used to discard its error AND never ask whether it
    // matched a row — a PostgREST UPDATE that changes nothing is not an error.
    // The local rows were then flipped to read regardless, so the panel showed
    // them read while the topbar badge went on counting them, and no action
    // available to the member could clear it. Ask for the affected ids back,
    // trust only those, and say plainly when the rest did not land.
    const { data: marked, error: markError } = await supabase
      .from("messages")
      .update({ is_read: true })
      .in("id", unreadIds)
      .select("id");
    const markedIds = new Set(((marked as { id: string }[] | null) ?? []).map((r) => r.id));
    if (markedIds.size > 0) {
      setMessages((prev) => prev.map((x) => (markedIds.has(x.id) ? { ...x, is_read: true } : x)));
    }
    setMarkReadError(
      markError || rowsChanged(marked) < unreadIds.length
        ? logAndMask("account/messages:mark-read", markError ?? "update matched fewer rows than asked", MESSAGES_MARK_READ_ERROR)
        : null,
    );
  }, []);

  useEffect(() => { load(); }, [load]);

  function open(m: Message) {
    setOpenId(openId === m.id ? null : m.id);
  }

  async function onSend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSent(false);
    const f = e.currentTarget;
    const subject = (f.elements.namedItem("subject") as HTMLInputElement).value.trim();
    const body = (f.elements.namedItem("body") as HTMLTextAreaElement).value.trim();
    if (!subject) { setError("Enter a subject."); return; }
    setSending(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); return; }
      // member_id / sender_role / from_name are pinned server-side by the
      // guard_message_insert trigger; we send our best values for clarity.
      const { error: insErr } = await supabase.from("messages").insert({
        member_id: user.id, subject, body: body || null, sender_role: "member", from_name: "Member", is_read: false,
      });
      if (insErr) throw insErr;
      f.reset();
      setSent(true);
      await load();
    } catch (err) {
      setError(
        logAndMask(
          "account/messages:send",
          err,
          "We could not send your message just now. Your text is still on this page — please try again, and contact ABCAC if it keeps happening.",
        ),
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={onSend} className="space-y-4 rounded-xl border border-line bg-surface p-6">
        <h3 className="font-semibold">Send a message to ABCAC</h3>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Subject *</span><input name="subject" className={field} required /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Message</span>
          <textarea name="body" rows={4} className="w-full rounded-lg border border-line bg-bg p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" />
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {sent && <p className="text-sm text-success">Message sent to ABCAC.</p>}
        <Button type="submit" disabled={sending}>{sending ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Send Message"}</Button>
      </form>

      {markReadError && !loadError && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          {markReadError}
        </div>
      )}

      {loadError ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          {loadError}
        </div>
      ) : loading ? (
        <p className="text-muted">Loading messages…</p>
      ) : messages.length === 0 ? (
        <p className="text-muted">No messages yet.</p>
      ) : (
        <div className="divide-y divide-line rounded-xl border border-line bg-surface">
          {messages.map((m) => {
            const mine = m.sender_role === "member";
            const unread = !m.is_read && !mine;
            return (
              <div key={m.id} className="p-4">
                <button onClick={() => open(m)} className="flex w-full items-center gap-3 text-left">
                  <span className={`h-2 w-2 flex-shrink-0 rounded-full ${unread ? "bg-brand" : "bg-line"}`} aria-hidden />
                  <span className="flex-1">
                    <span className={`block ${unread ? "font-semibold" : ""}`}>{m.subject ?? "—"}</span>
                    <span className="block text-xs text-muted">
                      {mine ? "You → ABCAC" : (m.from_name ?? "ABCAC Admin")} · {fmt(m.created_at)}
                    </span>
                  </span>
                </button>
                {openId === m.id && m.body && <p className="mt-3 whitespace-pre-wrap pl-5 text-sm text-muted">{m.body}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
