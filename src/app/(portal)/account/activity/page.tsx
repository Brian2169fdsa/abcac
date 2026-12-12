import { requireUserId } from "@/lib/auth/current-user";
import Link from "next/link";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { ActivityTimeline } from "@/components/activity-timeline";
import { buildActivityFeed, activityMeta } from "@/lib/activity";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  assembleSources,
  parseActivityType,
  ACTIVITY_TYPES,
} from "@/lib/account-activity";
import { logAndMask, MEMBER_READ_ERROR } from "@/lib/member-safe-error";

export const metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

export default async function AccountActivityPage({
  searchParams,
}: {
  searchParams?: { type?: string | string[] };
}) {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const uid = __authUserId;

  const results = await Promise.all([
    supabase.from("applications").select("*").eq("member_id", uid),
    supabase.from("certifications").select("*").eq("member_id", uid),
    supabase.from("payments").select("*").eq("member_id", uid),
    supabase.from("invoices").select("*").eq("member_id", uid),
    supabase.from("ceu_records").select("*").eq("member_id", uid),
    supabase.from("documents").select("*").eq("member_id", uid),
    supabase.from("document_requests").select("*").eq("member_id", uid),
    supabase.from("messages").select("*").eq("member_id", uid),
    supabase.from("name_change_requests").select("*").eq("member_id", uid),
    supabase.from("reciprocity_requests").select("*").eq("member_id", uid),
  ]);

  const [
    { data: applications },
    { data: certifications },
    { data: payments },
    { data: invoices },
    { data: ceuRecords },
    { data: documents },
    { data: documentRequests },
    { data: messages },
    { data: nameChangeRequests },
    { data: reciprocityRequests },
  ] = results;

  // Ten independent reads build one feed. Dropping their errors meant a single
  // failure rendered as "No activity yet." — a member reading that concludes
  // the portal lost their history. Say the feed is incomplete instead.
  const readError = results.find((r) => r.error)?.error ?? null;
  const loadError = readError
    ? logAndMask("account/activity:load", readError, MEMBER_READ_ERROR)
    : null;

  const sources = assembleSources({
    applications,
    certifications,
    payments,
    invoices,
    ceuRecords,
    documents,
    documentRequests,
    messages,
    nameChangeRequests,
    reciprocityRequests,
  });

  const activeType = parseActivityType(searchParams?.type);
  const feed = buildActivityFeed(sources);
  const events = activeType ? feed.filter((e) => e.type === activeType) : feed;

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Activity"
        intro="Your full ABCAC history — applications, payments, credentials, and more."
      />
      <Section compact>
        {loadError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} Part of your history is missing from the list below — it has not been deleted.
          </div>
        )}
        {/* Type filter */}
        <div className="mb-6 flex flex-wrap gap-2">
          <Link
            href="/account/activity"
            className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
              activeType === null
                ? "border-brand bg-brand/10 text-brand"
                : "border-line text-muted hover:border-brand/50"
            }`}
          >
            All
          </Link>
          {ACTIVITY_TYPES.map((t) => (
            <Link
              key={t}
              href={`/account/activity?type=${t}`}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                activeType === t
                  ? "border-brand bg-brand/10 text-brand"
                  : "border-line text-muted hover:border-brand/50"
              }`}
            >
              {activityMeta(t).label}
            </Link>
          ))}
        </div>

        <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
          <ActivityTimeline
            events={events}
            linkable
            // THE EMPTY TEXT HAS TO CONSULT THE READ, like every other portal
            // page does. The banner above has just said part of the history is
            // missing and has not been deleted; "No activity yet." printed
            // underneath it contradicted that in the same breath, and of the
            // two sentences the flat one is the one a member believes. All ten
            // reads behind this feed resolve to `null` on failure, so the feed
            // really is empty and this text really does render — being empty
            // for a reason is exactly what it must not call having none.
            emptyText={
              loadError
                ? activeType
                  ? "Your activity history could not be loaded just now, so none of this type is listed here."
                  : "Your activity history could not be loaded just now, so none of it is listed here."
                : activeType
                  ? "No activity of this type yet."
                  : "No activity yet."
            }
          />
        </div>
      </Section>
    </>
  );
}
