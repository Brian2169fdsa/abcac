"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import {
  updateCertification,
  setCertStatus,
  toggleCertSync,
  revokeCertification,
} from "@/app/(admin)/admin/members/[id]/cert-actions";
import { adminActionMessage } from "@/lib/admin-action-error";

const field =
  "h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Revoking is not one of the lifecycle choices in this dropdown — it is
// destructive from the member's point of view, so it has its own two-step
// control below that records a reason.
const STATUSES = ["active", "expired"] as const;
type Status = (typeof STATUSES)[number];

// Revoke-specific copy, kept local because it names this control and this
// record; every other token on this row goes through adminActionMessage.
const REVOKE_ERRORS: Record<string, string> = {
  reason_required: "Enter the reason for revoking this credential.",
  reason_too_long: "That reason is too long — please shorten it.",
  forbidden: "You do not have permission to revoke a credential.",
  unauthorized: "Your session has expired. Sign in again.",
};

const STATUS_STYLES: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  expired: "bg-amber-100 text-amber-800",
  revoked: "bg-red-100 text-red-800",
};

function fmtDateInput(v: string | null | undefined): string {
  if (!v) return "";
  // Accept either a date (YYYY-MM-DD) or an ISO timestamp; keep the date part.
  return String(v).slice(0, 10);
}

type Cert = {
  id: string;
  cert_type?: string | null;
  cert_number?: string | null;
  issued_date?: string | null;
  expiration_date?: string | null;
  ic_rc_level?: string | null;
  status?: string | null;
  sync_enabled?: boolean | null;
  revoked_at?: string | null;
  revoked_reason?: string | null;
};

export function MemberCertManage({
  memberId,
  certs,
}: {
  memberId: string;
  certs: any[];
}) {
  if (!certs || certs.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface p-6">
        <p className="text-sm text-muted">
          This member has no certifications yet. Issue one from the Issue
          Certification form.
        </p>
      </div>
    );
  }

  return (
    // Write gate — branch 2 (admin-capabilities.tsx): a row's number, dates,
    // status and revocation note ARE the credential record. Hiding the rows
    // would empty the cockpit's certification section for a reader.
    <ReadOnlyFieldset action="Editing certifications">
      <div className="space-y-4">
        {(certs as Cert[]).map((c) => (
          <CertRow key={c.id} memberId={memberId} cert={c} />
        ))}
      </div>
    </ReadOnlyFieldset>
  );
}

function CertRow({ memberId, cert }: { memberId: string; cert: Cert }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  const [certNumber, setCertNumber] = useState(cert.cert_number ?? "");
  const [issuedDate, setIssuedDate] = useState(fmtDateInput(cert.issued_date));
  const [expirationDate, setExpirationDate] = useState(
    fmtDateInput(cert.expiration_date),
  );
  const [icRcLevel, setIcRcLevel] = useState(cert.ic_rc_level ?? "");
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revokeReason, setRevokeReason] = useState("");

  const status = (cert.status ?? "active") as string;
  const syncEnabled = Boolean(cert.sync_enabled);
  const isRevoked = status === "revoked" || Boolean(cert.revoked_at);

  function flash(ok: boolean, text: string) {
    setIsError(!ok);
    setMsg(text);
  }

  function onSave() {
    setMsg(null);
    startTransition(async () => {
      const res = await updateCertification(memberId, cert.id, {
        cert_number: certNumber,
        issued_date: issuedDate,
        expiration_date: expirationDate,
        ic_rc_level: icRcLevel,
      });
      if (res.ok) {
        flash(true, "Saved.");
        router.refresh();
      } else {
        flash(false, adminActionMessage(res.error));
      }
    });
  }

  function onStatusChange(next: Status) {
    if (next === status) return;
    // Confirm destructive lifecycle transitions.
    if (next === "expired") {
      const ok = window.confirm(
        `Are you sure you want to expire this ${cert.cert_type ?? "certification"}? The member will see the updated status.`,
      );
      if (!ok) return;
    }
    if (next === "active" && isRevoked) {
      const ok = window.confirm(
        `Reinstate this ${cert.cert_type ?? "certification"}? It becomes publicly verifiable again and the revocation reason is cleared from the record.`,
      );
      if (!ok) return;
    }
    setMsg(null);
    startTransition(async () => {
      const res = await setCertStatus(memberId, cert.id, next);
      if (res.ok) {
        flash(true, next === "active" && isRevoked ? "Credential reinstated." : `Status set to ${next}.`);
        router.refresh();
      } else {
        flash(false, adminActionMessage(res.error));
      }
    });
  }

  /** Step 2 of revoke: the reason is filled in and the admin confirms. */
  function onConfirmRevoke() {
    if (!revokeReason.trim()) {
      flash(false, REVOKE_ERRORS.reason_required);
      return;
    }
    setMsg(null);
    startTransition(async () => {
      const res = await revokeCertification(memberId, cert.id, revokeReason);
      if (res.ok) {
        setRevokeOpen(false);
        setRevokeReason("");
        flash(true, "Credential revoked.");
        router.refresh();
      } else {
        flash(false, REVOKE_ERRORS[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  function onToggleSync() {
    const next = !syncEnabled;
    setMsg(null);
    startTransition(async () => {
      const res = await toggleCertSync(memberId, cert.id, next);
      if (res.ok) {
        flash(true, next ? "Sync enabled." : "Sync disabled.");
        router.refresh();
      } else {
        flash(false, adminActionMessage(res.error));
      }
    });
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-base font-semibold">
            {cert.cert_type ?? "Certification"}
          </h3>
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${
              STATUS_STYLES[status] ?? "bg-line text-muted"
            }`}
          >
            {status}
          </span>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <span className="font-semibold">Sync</span>
          <button
            type="button"
            role="switch"
            aria-checked={syncEnabled}
            aria-label="Toggle certification sync"
            onClick={onToggleSync}
            disabled={pending}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${
              syncEnabled ? "bg-brand" : "bg-line"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                syncEnabled ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>
          <span className="text-muted">{syncEnabled ? "On" : "Off"}</span>
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">
            Certificate Number
          </span>
          <input
            className={field}
            value={certNumber}
            onChange={(e) => setCertNumber(e.target.value)}
            placeholder="e.g. 123456"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">
            IC&amp;RC Level
          </span>
          <input
            className={field}
            value={icRcLevel}
            onChange={(e) => setIcRcLevel(e.target.value)}
            placeholder="e.g. Level II"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Issued Date</span>
          <input
            type="date"
            className={field}
            value={issuedDate}
            onChange={(e) => setIssuedDate(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">
            Expiration Date
          </span>
          <input
            type="date"
            className={field}
            value={expirationDate}
            onChange={(e) => setExpirationDate(e.target.value)}
          />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Status</span>
          <select
            className={`${field} w-44`}
            value={status}
            onChange={(e) => onStatusChange(e.target.value as Status)}
            disabled={pending}
          >
            {/* A revoked credential keeps its own (unselectable) entry so the
                dropdown shows the real state; choosing "active" reinstates it. */}
            {isRevoked && (
              <option value="revoked" disabled>
                revoked
              </option>
            )}
            {STATUSES.map((s) => (
              <option key={s} value={s} className="capitalize">
                {s === "active" && isRevoked ? "active (reinstate)" : s}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-3">
          {msg && (
            <span
              className={`text-sm ${isError ? "text-destructive" : "text-muted"}`}
            >
              {msg}
            </span>
          )}
          <Button type="button" size="sm" onClick={onSave} disabled={pending}>
            {pending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>

      {/* Revocation. Two steps and a recorded reason — never a one-click action. */}
      <div className="mt-5 border-t border-line pt-4">
        {isRevoked ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm font-semibold text-red-900">This credential is revoked.</p>
            {cert.revoked_reason && (
              <p className="mt-1 text-sm text-red-900">Reason on record: {cert.revoked_reason}</p>
            )}
            <p className="mt-1 text-xs text-red-900/80">
              It does not appear in the public directory or verification lookup, and the member cannot
              download the certificate or wallet card. The record itself is intact — set the status
              above to active to reinstate it.
            </p>
          </div>
        ) : !revokeOpen ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted">
              Revoking pulls the credential: it stops verifying publicly and the member&rsquo;s
              downloads are withdrawn. The record is kept and can be reinstated.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setMsg(null);
                setRevokeOpen(true);
              }}
              disabled={pending}
            >
              Revoke credential…
            </Button>
          </div>
        ) : (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm font-semibold text-red-900">
              Revoke this {cert.cert_type ?? "certification"}
              {cert.cert_number ? ` (#${cert.cert_number})` : ""}?
            </p>
            <p className="mt-1 text-xs text-red-900/80">
              The credential stops verifying on the public directory and verification lookup, and the
              member loses the certificate and wallet-card downloads. Nothing is deleted and this can
              be reinstated. The reason below is stored on the record and written to the audit log.
            </p>
            <label className="mt-3 block">
              <span className="mb-1.5 block text-sm font-semibold text-red-900">
                Reason for revoking <span className="font-normal">(required)</span>
              </span>
              <textarea
                className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                rows={3}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
              />
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={onConfirmRevoke}
                disabled={pending || !revokeReason.trim()}
              >
                {pending ? "Revoking…" : "Confirm revoke"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setRevokeOpen(false);
                  setRevokeReason("");
                  setMsg(null);
                }}
                disabled={pending}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
