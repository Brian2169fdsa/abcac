// Shown on a content screen when the engine's tables are not on this database
// yet. Staff see what to do, not a Postgres error string — the same rule the
// member portal follows with logAndMask.

export function NotSetUpNotice({ surface }: { surface: string }) {
  return (
    <div className="mb-6 rounded-xl border border-line bg-surface p-5 text-sm">
      <p className="font-semibold text-ink">
        The content engine is not installed on this database yet.
      </p>
      <p className="mt-1 text-muted">
        {surface} needs tables that arrive in migrations{" "}
        <span className="font-mono text-xs">070</span>–
        <span className="font-mono text-xs">072</span>. Run{" "}
        <span className="font-mono text-xs">APPLY-PENDING-MIGRATIONS.sql</span> once in the
        Supabase SQL editor — it carries those three along with everything else production has
        not had yet — then reload this page.
      </p>
      <p className="mt-2 text-muted">
        After that, use <span className="font-semibold">Fill calendar</span> to lay out the next
        90 days, and confirm the ABCAC facts before anything is drafted.
      </p>
    </div>
  );
}
