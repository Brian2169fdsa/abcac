import type { ReactNode } from "react";

/**
 * A titled card section used to compose the per-member 360° detail page.
 * Matches the admin console card styling (rounded-xl border + surface bg).
 */
export function MemberDetailSection({
  title,
  description,
  children,
  id,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  /** Anchor id so other pages can deep-link here (e.g. #certifications). */
  id?: string;
}) {
  return (
    <section id={id} className={id ? "mb-8 scroll-mt-20" : "mb-8"}>
      <h2 className="text-lg font-semibold">{title}</h2>
      {description && <p className="mb-3 mt-0.5 text-sm text-muted">{description}</p>}
      <div className={description ? "" : "mt-3"}>{children}</div>
    </section>
  );
}

/** A simple key/value grid for displaying record fields. */
export function FieldGrid({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((it) => (
        <div key={it.label}>
          <dt className="text-xs uppercase tracking-wide text-muted">{it.label}</dt>
          <dd className="mt-0.5 text-sm font-medium text-ink">{it.value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A bordered table wrapper matching the admin list styling.
 *
 * TWO empty states, never one. `empty` is the ordinary copy for a member who
 * genuinely has none of something — "No certifications issued." — and it is a
 * lie about a read that did not answer. supabase-js RESOLVES a failed query
 * (`{ data: null, error }`, nothing thrown; postgrest-js only throws under
 * `throwOnError`, which this repo never sets), so `data ?? []` hands this
 * component the identical `[]` an empty table does, and the empty state it
 * prints over it reads as a fact about the member. The page that bound the
 * error knows the difference and passes the refusal down as `loadError`; that
 * is what goes where the empty state would have gone, in the repo's amber
 * load-fault palette rather than the ordinary muted grey.
 *
 * The two must stay distinguishable on the screen, because the right reaction
 * to each is the opposite of the other: one is a fact about the member to act
 * on, the other is a reason to reload before acting at all. Same prop, same
 * palette and same reasoning as `loadError` in
 * components/admin/member-list-table.tsx.
 *
 * ROWS WIN OVER BOTH. `loadError` replaces the EMPTY STATE, not the data: a
 * table that has rows still shows them, so a partial failure elsewhere on the
 * page can never blank a surface that answered.
 */
export function DataTable({
  head,
  rows,
  empty,
  loadError = null,
}: {
  head: ReactNode[];
  rows: ReactNode[][];
  empty: string;
  /** Staff sentence when THIS table's read failed. Never Postgres text. */
  loadError?: string | null;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            {head.map((h, i) => (
              <th key={i} className="px-5 py-3">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              {loadError ? (
                <td
                  colSpan={head.length}
                  className="border border-amber-300 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"
                >
                  {loadError}
                </td>
              ) : (
                <td colSpan={head.length} className="px-5 py-6 text-center text-muted">{empty}</td>
              )}
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i} className="border-b border-line last:border-0 align-top">
                {r.map((c, j) => (
                  <td key={j} className="px-5 py-3 text-muted">{c ?? "—"}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
