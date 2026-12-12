import { Paperclip } from "lucide-react";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDateTimeWithYear as fmt } from "@/lib/format";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";

const BOARD_PREFIX = "BOARD MEMBER APPLICATION";

/** One stored file, as /api/board-application writes it (migration 063). */
interface MessageAttachment {
  name: string;
  path: string;
}

interface ContactMessageRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  message: string | null;
  created_at: string | null;
  attachments?: MessageAttachment[] | null;
}

const ATTACHMENT_BUCKET = "board-applications";
const SELECT_WITH_ATTACHMENTS = "id,name,email,phone,message,created_at,attachments";
const SELECT_LEGACY = "id,name,email,phone,message,created_at";

function parseAttachments(value: unknown): MessageAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const item = entry as { name?: unknown; path?: unknown };
    return typeof item?.path === "string" && item.path
      ? [{ name: typeof item.name === "string" && item.name ? item.name : item.path, path: item.path }]
      : [];
  });
}

/**
 * Signed URLs for every attachment on the page, keyed by object path.
 *
 * The bucket is private and only admins may read it, so each link is minted
 * here with the service-role client (same pattern as the application review
 * page) and expires in 20 minutes.
 */
async function signAttachments(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const signed: Record<string, string> = {};
  const admin = createSupabaseAdminClient();
  await Promise.all(
    paths.map(async (path) => {
      try {
        const { data } = await admin.storage.from(ATTACHMENT_BUCKET).createSignedUrl(path, 60 * 20);
        if (data?.signedUrl) signed[path] = data.signedUrl;
      } catch (detail) {
        console.error(`[admin/inbox:sign-attachment] ${String((detail as { message?: string })?.message ?? detail)}`);
      }
    }),
  );
  return signed;
}

export default async function AdminInbox({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const page = adminListPage(sp.page);
  const { from, to } = adminListRange(page);

  const sb = createSupabaseServerClient();
  // Bounded, ordered and counted. This asked for every row of
  // contact_messages, which takes one row per public contact-form submission
  // and one per board-member application and never shrinks. PostgREST answers
  // an over-large request with a silent prefix of the table, so the oldest
  // submissions would quietly stop being on the page staff read them from —
  // with the page still saying nothing about it. `id` is the tiebreaker (and
  // now the React key, which was the array index) so two submissions written in
  // the same instant cannot swap places between loads and hide one at the page
  // boundary.
  const listed = await sb
    .from("contact_messages")
    .select(SELECT_WITH_ATTACHMENTS, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);
  // A deployment that has not run migration 063 has no `attachments` column;
  // the message list must still load (without the document links).
  let attachmentsAvailable = true;
  let result: { data: unknown; error: unknown; count?: number | null } = listed;
  if (listed.error) {
    console.error(`[admin/inbox:list-with-attachments] ${String(listed.error.message ?? listed.error)}`);
    attachmentsAvailable = false;
    // The fallback's own error was dropped, so a genuine failure here — a
    // refused read, not a missing column — rendered "No messages yet." to the
    // one person who answers these. `adminListWindow` binds it.
    result = await sb
      .from("contact_messages")
      .select(SELECT_LEGACY, { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);
  }

  const list = adminListWindow<ContactMessageRow>(result, { page, context: "admin/inbox:list" });
  const rows = list.rows;
  const signedUrls = await signAttachments(
    rows.flatMap((row) => parseAttachments(row.attachments).map((file) => file.path)),
  );

  return (
    <>
      <h1 className="text-2xl font-bold">Inbox</h1>
      <p className="mb-6 text-muted">
        Submissions from the public contact form and board member applications. Every submission is recorded here even
        if the email notification fails, and a board applicant&apos;s resume and references open from the submission
        itself.
      </p>
      {!attachmentsAvailable && (
        <p className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950">
          Attachment links are unavailable until the latest database update has been applied. The submissions below
          are complete; applicants&apos; files are still in the application notification email.
        </p>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-5 py-12 text-center text-muted">
          {list.loadError ?? "No messages yet. New contact and board-application submissions will appear here."}
        </div>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((m) => {
            const isBoard = (m.message ?? "").startsWith(BOARD_PREFIX);
            return (
              <li key={m.id} className="rounded-xl border border-line bg-surface p-5">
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
                  <span>{m.phone || "No phone"}</span>
                </div>

                <p className="whitespace-pre-wrap text-sm text-ink">{m.message || "—"}</p>

                {(() => {
                  const files = parseAttachments(m.attachments);
                  if (!files.length) return null;
                  return (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {files.map((file) => {
                        const href = signedUrls[file.path];
                        return href ? (
                          <a
                            key={file.path}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-1.5 text-xs font-semibold text-brand hover:border-brand"
                          >
                            <Paperclip className="h-3.5 w-3.5" aria-hidden />
                            {file.name}
                          </a>
                        ) : (
                          <span
                            key={file.path}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-bg px-3 py-1.5 text-xs font-semibold text-muted"
                          >
                            <Paperclip className="h-3.5 w-3.5" aria-hidden />
                            {file.name} — link unavailable
                          </span>
                        );
                      })}
                    </div>
                  );
                })()}
              </li>
            );
          })}
        </ul>
      )}
      {!list.loadError && (
        <AdminListPager
          list={list}
          noun="submission"
          prevHref={page > 1 ? adminListHref("/admin/inbox", sp, "page", page - 1) : null}
          nextHref={page < list.lastPage ? adminListHref("/admin/inbox", sp, "page", page + 1) : null}
        />
      )}
    </>
  );
}
