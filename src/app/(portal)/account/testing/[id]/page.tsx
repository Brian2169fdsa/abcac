import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { ApplicationThread } from "@/components/application-thread";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { listThreadMessages, markThreadRead } from "@/lib/application-threads-server";
import { memberTestingStatus } from "@/lib/testing-requests";
import { formatDate } from "@/lib/format";
import { postMemberTestingMessage } from "./actions";

export const metadata = { title: "Exam Registration Messages" };
export const dynamic = "force-dynamic";

interface TestingHeader {
  id: string;
  exam_code: string | null;
  testing_mode: string | null;
  status: string | null;
  submitted_at: string | null;
  created_at: string | null;
}

/**
 * One exam registration, and the conversation about it.
 *
 * The same shape as `account/applications/[id]/page.tsx`, deliberately — a
 * member who has asked a question about a packet should not have to learn a
 * second screen to ask one about an exam.
 *
 * TWO READS, TWO ERRORS. A failed read of the REGISTRATION and a failed read
 * of the THREAD are reported separately. Collapsing them would tell someone
 * whose exam is booked that it does not exist because the messages would not
 * load.
 *
 * THE HEADER READ USES THE COOKIE-SCOPED CLIENT, unlike the list page it is
 * reached from, which reads with the service role. Here the id comes from the
 * URL, so RLS is doing real work; `member_id` is pinned as well, so a guessed
 * id answers "not found" rather than another member's exam — belt as well as
 * braces.
 */
export default async function TestingThreadPage({ params }: { params: { id: string } }) {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();

  const { data, error } = await supabase
    .from("testing_requests")
    .select("id,exam_code,testing_mode,status,submitted_at,created_at")
    .eq("id", params.id)
    .eq("member_id", memberId)
    .maybeSingle();

  const headerError = error
    ? logAndMask("account/testing/[id]:load", error, MEMBER_LOAD_ERROR)
    : null;
  const request = (data as TestingHeader | null) ?? null;

  // `maybeSingle` with no error and no row genuinely means absent — only then
  // is "we have no exam registration with that reference" a true sentence.
  if (!headerError && !request) {
    return (
      <>
        <PageHero eyebrow="Member Portal" title="Exam Registration Messages" />
        <Section compact>
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="text-muted">
              We have no exam registration with that reference on your account.
            </p>
            <p className="mt-4">
              <Link href="/account/testing" className="font-semibold text-brand underline">
                Back to Exam Registration
              </Link>
            </p>
          </div>
        </Section>
      </>
    );
  }

  const thread = await listThreadMessages(supabase, {
    kind: "testing_request",
    id: params.id,
  });
  const messages = thread.ok ? thread.messages : [];
  // Stamping happens on view, which is what makes the member's unread badge
  // clearable at all.
  const stamp = thread.ok ? await markThreadRead(supabase, "member", messages) : null;

  const stage = request ? memberTestingStatus(request.status ?? "") : null;

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Exam Registration Messages"
        intro="Ask the administrator about this exam registration, and read their answers here."
      />
      <Section compact>
        <p className="mb-5">
          <Link
            href="/account/testing"
            className="inline-flex items-center gap-1 text-sm font-semibold text-brand underline"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to Exam Registration
          </Link>
        </p>

        {headerError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {headerError} The details of this exam registration are not shown below because of
            that — this is not a statement that it is missing.
          </div>
        )}

        {request && (
          <div className="mb-6 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-surface p-6">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">
                {request.exam_code ? `Exam ${request.exam_code}` : "Exam registration"}
                {request.testing_mode ? ` — ${request.testing_mode.replace(/_/g, " ")}` : ""}
              </h2>
              <p className="text-sm text-muted">
                {request.submitted_at
                  ? `Submitted ${formatDate(request.submitted_at, "")}`
                  : request.created_at
                    ? `Started ${formatDate(request.created_at, "")}`
                    : "Not submitted yet"}
              </p>
            </div>
            {stage && (
              <span className="rounded-full border border-line bg-bg px-3 py-1 text-xs font-semibold text-ink">
                {stage.label}
              </span>
            )}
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
             record id on the server, where the client cannot swap it. */
          post={postMemberTestingMessage.bind(null, params.id)}
        />
      </Section>
    </>
  );
}
