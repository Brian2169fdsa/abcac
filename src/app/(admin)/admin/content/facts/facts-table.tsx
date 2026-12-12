"use client";

// The ABCAC facts table — the only place a generated article may get an ABCAC
// fee, CE-hour count, credential requirement or timeline from, and only once a
// human has confirmed the row.
//
// Correcting a value deliberately drops its confirmation (a database trigger
// does it), so a changed number has to be re-confirmed before it can be quoted.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { updateFactValue, unverifyFact, verifyFact } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

export interface FactRow {
  key: string;
  value: string;
  fact_type: string;
  label: string | null;
  source_url: string | null;
  notes: string | null;
  verified: boolean;
}

const TYPE_LABEL: Record<string, string> = {
  fee: "Fee",
  ce_hours: "CE hours",
  credential_requirement: "Credential",
  timeline: "Timeline",
  exam: "Exam",
  contact: "Contact",
  other: "Other",
};

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can confirm facts.",
  value_required: "Enter a value.",
  value_too_long: "That value is too long.",
};

function FactValue({ fact, onError }: { fact: FactRow; onError: (m: string | null) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(fact.value);

  function save() {
    onError(null);
    startTransition(async () => {
      const res = await updateFactValue(fact.key, value);
      if (res.ok) {
        setEditing(false);
        router.refresh();
      } else {
        onError(MESSAGES[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap items-start gap-2">
        <span className="font-semibold text-ink">{fact.value}</span>
        <button
          type="button"
          onClick={() => {
            setValue(fact.value);
            setEditing(true);
          }}
          className="text-xs font-semibold text-brand hover:underline"
        >
          Edit
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <textarea
        rows={value.length > 90 ? 3 : 1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="min-w-[16rem] flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink"
        aria-label={`Value for ${fact.key}`}
      />
      <Button size="sm" disabled={pending || !value.trim()} onClick={save}>
        {pending ? "Saving…" : "Save"}
      </Button>
      <button
        type="button"
        onClick={() => setEditing(false)}
        className="text-xs font-semibold text-muted hover:text-brand"
      >
        Cancel
      </button>
      {fact.verified ? (
        <span className="w-full text-xs text-accent">
          Saving a new value clears the confirmation — it will need confirming again.
        </span>
      ) : null}
    </div>
  );
}

export function FactsTable({ rows }: { rows: FactRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [onlyUnverified, setOnlyUnverified] = useState(false);

  function flip(key: string, verified: boolean) {
    setError(null);
    startTransition(async () => {
      const res = verified ? await verifyFact(key) : await unverifyFact(key);
      if (res.ok) router.refresh();
      else setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
    });
  }

  const shown = onlyUnverified ? rows.filter((r) => !r.verified) : rows;
  const verifiedCount = rows.filter((r) => r.verified).length;

  return (
    <div>
      {error ? (
        <p className="mb-4 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-sm font-semibold text-accent">
          {error}
        </p>
      ) : null}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          <span className="font-semibold text-ink">
            {verifiedCount} of {rows.length} confirmed
          </span>
          {verifiedCount === 0 ? " — the writer can quote none of these yet." : null}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={onlyUnverified}
            onChange={(e) => setOnlyUnverified(e.target.checked)}
            className="h-4 w-4 accent-[#7B1F1F]"
          />
          <span className="font-semibold">Show only unconfirmed</span>
        </label>
      </div>

      {/* Write gate — branch 2 (admin-capabilities.tsx). The table IS the
          record, and the "show only unconfirmed" filter above is a read, so
          the fieldset goes round the table and nothing else. */}
      <ReadOnlyFieldset action="Confirming and correcting facts">
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="border-b border-line bg-bg/60 text-left">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Fact</th>
                <th className="px-4 py-2.5 font-semibold">Value</th>
                <th className="px-4 py-2.5 font-semibold">Type</th>
                <th className="px-4 py-2.5 font-semibold">Confirmed</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-muted">
                    {rows.length === 0
                      ? "No facts yet. They are seeded by migration 072."
                      : "Everything here is confirmed."}
                  </td>
                </tr>
              ) : (
                shown.map((fact) => (
                  <tr key={fact.key} className="border-b border-line/60 align-top last:border-0">
                    <td className="px-4 py-3">
                      <span className="block font-semibold text-ink">{fact.label ?? fact.key}</span>
                      <span className="mt-0.5 block font-mono text-[11px] text-muted">{fact.key}</span>
                      {fact.source_url ? (
                        <a
                          href={fact.source_url}
                          className="mt-0.5 block text-xs font-semibold text-brand hover:underline"
                        >
                          {fact.source_url}
                        </a>
                      ) : null}
                      {fact.notes ? (
                        <span className="mt-1 block max-w-[24rem] text-xs text-accent">
                          {fact.notes}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <FactValue fact={fact} onError={setError} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-muted">
                      {TYPE_LABEL[fact.fact_type] ?? fact.fact_type}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => flip(fact.key, !fact.verified)}
                        className={
                          "rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-50 " +
                          (fact.verified
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-accent hover:text-accent"
                            : "border-line bg-bg text-muted hover:border-brand hover:text-brand")
                        }
                      >
                        {fact.verified ? "Confirmed" : "Confirm"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </ReadOnlyFieldset>
    </div>
  );
}
