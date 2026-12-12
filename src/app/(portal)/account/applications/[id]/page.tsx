import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { ApplicationsStatusChip } from "@/components/account/applications-status-chip";
import { ApplicationThread } from "@/components/application-thread";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { listThreadMessages, markThreadRead } from "@/lib/application-threads-server";
import { formatDate } from "@/lib/format";
import { postMemberApplicationMessage } from "./actions";

export const metadata = { title: "Application Messages" };
export const dynamic = "force-dynamic";

interface ApplicationHeader {
  id: string;
  app_type: string | null;
  cert_type: string | null;
  status: string | null;
  submitted_at: string | null;
}

function title(value: string | null) {
  return (value ?? "").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * One application, and the conversation about it.
 *
 * The read is scoped to `member_id` as well as `id`, so a guessed id answers
 * "not found" rather than another member's application — belt as well as RLS's
 * braces.
 *
 * A failed read of the APPLICATION and a failed read of the THREAD are
 * reported separately. Collapsing them would tell someone whose packet is in
 * the review queue that it does not exist because the messages would not load.
 */
export default async function ApplicationThreadPage({
  params,
}: {
  params: { id: string };
}) {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();

  const { data, error } = await supabase
    .from("applications")
    .select("id,app_type,cert_type,status,submitted_at")
    .eq("id", params.id)
    .eq("member_id", memberId)
    .maybeSingle();

  const headerError = error
    ? logAndMask("account/applications/[id]:load", error, MEMBER_LOAD_ERROR)
    : null;
  const application = (data as ApplicationHeader | null) ?? null;

  // `maybeSingle` with no error and no row genuinely means absent — only then
  // is "we have no application with that reference for your account" true.
  if (!headerError && !application) {
    return (
      <>
        <PageHero eyebrow="Member Portal" title="Application Messages" />
        <Section compact>
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="text-muted">
              We have no application with that reference on your account.
            </p>
            <p className="mt-4">
              <Link href="/account/applications" className="font-semibold text-brand underline">
                Back to Application Status
              </Link>
            </p>
          </div>
        </Section>
      </>
    );
  }

  const thread = await listThreadMessages(supabase, { kind: "application", id: params.id });
  const messages = thread.ok ? thread.messages : [];
  // Stamping happens on view, which is what makes the member's unread badge
  // clearable at all. It is scoped to the ids that were unread for this side
  // and reports when it stamped fewer than it asked for.
  const stamp = thread.ok ? await markThreadRead(supabase, "member", messages) : null;

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Application Messages"
        intro="Ask the administrator about this application, and read their answers here."
      />
      <Section compact>
        <p className="mb-5">
          <Link
            href="/account/applications"
            className="inline-flex items-center gap-1 text-sm font-semibold text-brand underline"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to Application Status
          </Link>
        </p>

        {headerError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {headerError} The details of this application are not shown below because of that —
            this is not a statement that it is missing.
          </div>
        )}

        {application && (
          <div className="mb-6 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-surface p-6">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">
                {title(application.app_type)}
                {application.cert_type ? ` — ${application.cert_type}` : ""}
              </h2>
              <p className="text-sm text-muted">
                {application.status === "draft" || !application.submitted_at
                  ? "Saved draft"
                  : `Submitted ${formatDate(application.submitted_at, "")}`}
              </p>
            </div>
            <ApplicationsStatusChip status={application.status} />
          </div>
        )}

        <ApplicationThread
          messages={messages}
          side="member"
          loadError={thread.ok ? null : thread.error}
          readStampError={stamp?.error ?? null}
          /* `.bind` and not a local closure: a plain async function declared in
             a server component is not a server action, and Next refuses to pass
             one to a client component. Binding the id onto the action keeps the
             application id on the server, where the client cannot swap it. */
          post={postMemberApplicationMessage.bind(null, params.id)}
        />
      </Section>
    </>
  );
}
