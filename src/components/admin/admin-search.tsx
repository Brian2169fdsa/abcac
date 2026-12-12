"use client";

import { useState, useRef } from "react";
import Link from "next/link";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import {
  buildMemberSearchFilter,
  memberDisplayName,
  memberHref,
  SEARCH_LIMIT,
} from "@/lib/member-search";
import { logAndMask } from "@/lib/member-safe-error";

interface Result {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  account_status: string | null;
  portal_role: string | null;
}

type SearchState = "idle" | "loading" | "done" | "error";

export function AdminSearch() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [state, setState] = useState<SearchState>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function runSearch(q: string) {
    // One shared builder with the AI Agent's find_member tool, so both find the
    // same people: words are matched across first/last/email AND as a full name,
    // and the query is sanitized before it reaches PostgREST's filter grammar.
    const filter = buildMemberSearchFilter(q);
    if (!filter) {
      inputRef.current?.focus();
      return;
    }

    setState("loading");
    setErrorMsg(null);
    setResults([]);

    const supabase = createSupabaseBrowserClient();
    const { data, error } = await supabase
      .from("profiles")
      .select("id,first_name,last_name,email,account_status,portal_role")
      .or(filter)
      .limit(SEARCH_LIMIT);

    if (error) {
      setState("error");
      // The real Postgres detail goes to the console; the operator gets a plain
      // sentence instead of a raw database error.
      setErrorMsg(
        logAndMask(
          "admin-search",
          error,
          "We could not run that search just now. Please try again, and contact ABCAC if it keeps happening.",
        ),
      );
      return;
    }

    const rows: Result[] = (data ?? []).map((row: any) => ({
      id: row.id as string,
      first_name: row.first_name ?? null,
      last_name: row.last_name ?? null,
      email: row.email ?? null,
      account_status: row.account_status ?? null,
      portal_role: row.portal_role ?? null,
    }));

    setResults(rows);
    setState("done");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      runSearch(query);
    }
  }

  return (
    <div>
      {/* Search bar */}
      <div className="mb-6 flex gap-2">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search by full name or email…"
          className="flex-1 rounded-lg border border-line bg-surface px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-brand"
        />
        <Button
          onClick={() => runSearch(query)}
          disabled={state === "loading"}
        >
          {state === "loading" ? "Searching…" : "Search"}
        </Button>
      </div>

      {/* Error */}
      {state === "error" && (
        <p className="mb-4 text-sm text-red-500">{errorMsg}</p>
      )}

      {/* Pre-search hint */}
      {state === "idle" && (
        <p className="text-sm text-muted">
          Enter a full name or email address above to find a member.
        </p>
      )}

      {/* No results */}
      {state === "done" && results.length === 0 && (
        <p className="text-sm text-muted">No matches found.</p>
      )}

      {/* Results table */}
      {state === "done" && results.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Email</th>
                <th className="px-5 py-3">Account Status</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr
                  key={r.id}
                  className="border-b border-line last:border-0 hover:bg-brand/[0.04]"
                >
                  <td className="px-5 py-3 font-semibold">
                    {/* The name is the link: a result is only useful if it opens
                        the member it found. */}
                    <Link
                      href={memberHref(r.id)}
                      className="text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      {memberDisplayName(r)}
                    </Link>
                  </td>
                  <td className="px-5 py-3 text-muted">{r.email ?? "—"}</td>
                  <td className="px-5 py-3 capitalize text-muted">
                    {(r.account_status ?? "—").replace(/_/g, " ")}
                  </td>
                  <td className="px-5 py-3 capitalize text-muted">
                    {(r.portal_role ?? "—").replace(/_/g, " ")}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <Link
                      href={memberHref(r.id)}
                      className="font-semibold text-brand hover:underline"
                    >
                      Open →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
