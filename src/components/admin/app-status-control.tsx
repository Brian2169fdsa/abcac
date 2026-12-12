"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { adminActionMessage } from "@/lib/admin-action-error";
import { ADMIN_WRITE_MISSED } from "@/lib/scoped-write";
import {
  APPLICATION_DECISION_NOT_NOTIFIED,
  APPLICATION_DECISION_NOT_RECORDED,
  decideApplication,
  normalizeReviewerNote,
  rejectingWithoutNote,
  sameReviewerNote,
} from "@/lib/application-decision";

const UPDATE_FAILED = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

const STATUSES = ["submitted", "under_review", "approved", "rejected"];
const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const area = "w-full rounded-lg border border-line bg-bg p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Set an application's status, and the note the member reads with it.
//
// Migration 005's tr_status_application only calls notify_events(), which posts
// to an Edge Function and no-ops while the Vault secrets are unset — it writes
// no in-app notification. So after the status write lands we ensure the
// member's notification ourselves; ensureNotification() is idempotent inside a
// short window, so a double-clicked Save cannot produce two.
//
// THE ORDER IS THE POINT, and src/lib/application-decision.ts holds the three
// rules it follows: the write asks for its own columns back, the decision is
// compared with what was asked for, and only a proved decision reaches the
// member. The reviewer note travels in the SAME statement as the status, so
// there is one write to prove and the member can never be sent to read a note
// that was not saved with the decision that sends them.
function AppStatusControlControl({
  id,
  status,
  memberId,
  appType,
  note,
}: {
  id: string;
  status: string | null;
  /** Who to notify, and what to call the application, in that notification. */
  memberId?: string | null;
  appType?: string | null;
  /**
   * The member-facing reviewer note this surface offers, with the value the row
   * currently holds. OMITTED means this surface does not offer it — the member
   * detail page has its own review panel for the same column and two fields for
   * one column on one page is a lost update waiting to happen.
   */
  note?: { current: string | null };
}) {
  const router = useRouter();
  const [value, setValue] = useState(status ?? "submitted");
  const [noteDraft, setNoteDraft] = useState(note?.current ?? "");
  const [busy, setBusy] = useState(false);

  const noteChanged = Boolean(note) && !sameReviewerNote(noteDraft, note?.current);
  // Nothing to save is not an error to report: the button stays disabled, which
  // is what it did before the note existed.
  const dirty = value !== status || noteChanged;

  async function save() {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();

      // Trimmed and bounded by the helper the document and CEU rejection
      // reasons use, so there is one limit on staff-written member-facing text
      // and one token for exceeding it.
      let written: string | null | undefined;
      if (noteChanged) {
        const normalized = normalizeReviewerNote(noteDraft);
        if (!normalized.ok) { alert(adminActionMessage(normalized.error)); return; }
        written = normalized.note;
      }

      // The write, the proof, the notification and the audit row, in that
      // order — src/lib/application-decision.ts. The component's remaining job
      // is to say which of the four outcomes happened.
      const decision = await decideApplication(supabase, {
        id,
        status: value,
        previousStatus: status,
        note: written,
        memberId,
        appType,
      });

      if (!decision.ok) {
        // decideApplication returns the provider error untouched so the real
        // reason reaches the log; masking it is this boundary's job.
        if (decision.failure === "write_error") {
          alert(logAndMask("admin-app-status", decision.detail, UPDATE_FAILED));
        } else if (decision.failure === "no_row") {
          alert(ADMIN_WRITE_MISSED);
        } else {
          alert(APPLICATION_DECISION_NOT_RECORDED);
        }
        return;
      }

      // Recorded. The third outcome: the decision stands and the member was
      // not told, which neither the success copy nor ADMIN_WRITE_MISSED says.
      if (decision.notifyFailed) alert(APPLICATION_DECISION_NOT_NOTIFIED);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <select value={value} onChange={(e) => setValue(e.target.value)} className={field}>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
        </select>
        <Button size="sm" onClick={save} disabled={busy || !dirty}>Save</Button>
      </div>
      {note && (
        <label className="block max-w-xs">
          {/* The label names the reader, because this column IS the member's
              note: /account/applications and the packet workspace both print
              it under "Note from ABCAC", and the rejection notification tells
              the member to go and read it. Calling it internal — which is what
              the member page's panel used to do — publishes staff's private
              remarks. */}
          <span className="mb-1 block text-xs font-semibold text-muted">
            Note to the member — they read this
          </span>
          <textarea
            className={area}
            rows={2}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            disabled={busy}
            placeholder="What you want this member to read about their application"
          />
          <span className="mt-1 block text-xs text-muted">
            Saved with the status and shown to the member under &ldquo;Note from ABCAC&rdquo;.
          </span>
          {rejectingWithoutNote(value, noteDraft) && (
            <span className="mt-1 block text-xs font-semibold text-amber-700">
              Not approved with no note: the member&apos;s own page sends them to read the reviewer&apos;s
              notes, so leave one here before you save.
            </span>
          )}
        </label>
      )}
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so AppStatusControlControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function AppStatusControl(props: React.ComponentProps<typeof AppStatusControlControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Changing status" />;
  return <AppStatusControlControl {...props} />;
}
