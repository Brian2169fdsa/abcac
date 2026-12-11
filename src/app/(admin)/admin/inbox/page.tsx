import { requireStaff } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { contactHandledFormAction } from "./actions";

export const dynamic = "force-dynamic";

const LIST_LIMIT = 200;
const BOARD_PREFIX = "BOARD MEMBER APPLICATION";

interface ContactMessageRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  created_at: string | null;
  // Added by migration 061; absent on a database that has not applied it.
  handled_at?: string | null;
}

function fmt(d: string | null) {
  return d
    ? new Date(d).toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";
}

export default async function AdminInbox({ searchParams }: { searchParams?: { error?: string } }) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  // select("*"): handled_at / handled_by arrive with migration 061, and naming
  // them would fail the query on a database without the columns. Open messages
  // first (handled_at IS NULL), newest first within each group; if ordering by
  // handled_at fails because the column is not there yet, fall back to newest
  // first.
  let { data, error } = await sb
    .from("contact_messages")
    .select("*")
    .order("handled_at", { ascending: false, nullsFirst: true })
    .order("created_at", { ascending: false })
    .limit(LIST_LIMIT);
  if (error) {
    ({ data, error } = await sb
      .from("contact_messages")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(LIST_LIMIT));
  }

  const actionError = typeof searchParams?.error === "string" ? searchParams.error.slice(0, 400) : "";
  const all = (data as ContactMessageRow[]) ?? [];
  // Stable: keeps the query's order inside the open and handled groups.
  const rows = [...all.filter((m) => !m.handled_at), ...all.filter((m) => !!m.handled_at)];
  const openCount = all.filter((m) => !m.handled_at).length;

  return (
    <>
      <h1 className="text-2xl font-bold">Inbox</h1>
      <p className="mb-6 text-muted">
        Submissions from the public contact form. Every submission is recorded here even if the email notification
        fails. Open messages are listed first; mark a message handled once it has been dealt with. Board member
        applications are now completed in the Member Portal and are reviewed under Admin → Applications; any sent from
        the website before that change are still listed here.
      </p>

      {actionError && (
        <p role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">{actionError}</p>
      )}

      {error && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Could not load the inbox: {error.message}</p>
      )}
      {rows.length >= LIST_LIMIT && (
        <p className="mb-4 text-sm text-muted">Showing {LIST_LIMIT} submissions (open first, then the most recently handled).</p>
      )}

      {rows.length > 0 && (
        <p className="mb-4 text-sm font-semibold text-ink">{openCount} open · {rows.length - openCount} handled</p>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-5 py-12 text-center text-muted">
          No messages yet. New contact form submissions will appear here. Board member applications are under Admin → Applications.
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((m) => {
            const isBoard = (m.message ?? "").startsWith(BOARD_PREFIX);
            const handled = !!m.handled_at;
            return (
              <li key={m.id} className={`rounded-xl border border-line bg-surface p-5${handled ? " opacity-70" : ""}`}>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-brand">{m.name || "—"}</span>
                    <span
                      className={
                        isBoard
                          ? "rounded-full bg-brand px-2 py-0.5 text-[11px] font-bold leading-none text-white"
                          : "rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold leading-none text-brand"
                      }
                    >
                      {isBoard ? "Board Application" : "Contact"}
                    </span>
                    {handled && (
                      <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-semibold leading-none text-muted">
                        Handled {fmt(m.handled_at ?? null)}
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-muted">{fmt(m.created_at)}</span>
                </div>

                <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
                  {m.email ? (
                    <a href={`mailto:${m.email}`} className="font-medium text-brand hover:text-brand-600">
                      {m.email}
                    </a>
                  ) : (
                    <span>—</span>
                  )}
                  {m.phone ? <a href={`tel:${m.phone}`} className="hover:text-brand">{m.phone}</a> : <span>No phone</span>}
                </div>

                <p className="whitespace-pre-wrap text-sm text-ink">{m.message || "—"}</p>

                <form action={contactHandledFormAction} className="mt-4">
                  <input type="hidden" name="id" value={m.id} />
                  <input type="hidden" name="handled" value={handled ? "0" : "1"} />
                  <button
                    type="submit"
                    className={
                      handled
                        ? "rounded-full border border-line px-4 py-1.5 text-xs font-semibold text-ink hover:border-brand hover:text-brand"
                        : "rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-600"
                    }
                  >
                    {handled ? "Reopen" : "Mark handled"}
                  </button>
                </form>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
