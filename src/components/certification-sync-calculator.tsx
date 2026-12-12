"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { CtaButton } from "@/components/cta-button";
import { portalGatewayHref } from "@/lib/portal-routing";
import { SYNC_CALCULATOR_MAX_MONTHS, clampSyncCalculatorMonths } from "@/lib/cert-sync";

const UNIT_PRICE = 15;

export function CertificationSyncCalculator() {
  const [months, setMonths] = useState(1);

  function updateMonths(next: number) {
    setMonths(clampSyncCalculatorMonths(next));
  }

  return (
    <div className="rounded-3xl border border-brand/15 bg-surface p-6 shadow-[0_28px_80px_-48px_rgba(13,34,63,0.5)] sm:p-8">
      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-accent-strong">Payment calculator</p>
      <h2 className="mt-3 text-3xl">Calculate your one-time sync fee</h2>
      <p className="mt-3 text-muted">
        Enter the number of months the earlier credential must move forward — up to {SYNC_CALCULATOR_MAX_MONTHS},
        one full two-year renewal cycle. ABCAC charges $15 for each month adjusted.
      </p>

      <div className="mt-7 grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <div>
          <label htmlFor="sync-months" className="text-sm font-semibold text-ink">Months to move forward</label>
          <div className="mt-2 flex items-center rounded-xl border border-line bg-bg p-1">
            <button
              type="button"
              onClick={() => updateMonths(months - 1)}
              disabled={months <= 1}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-brand transition hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Decrease months"
            >
              <Minus className="h-5 w-5" aria-hidden />
            </button>
            <input
              id="sync-months"
              type="number"
              min={1}
              max={SYNC_CALCULATOR_MAX_MONTHS}
              value={months}
              onChange={(event) => updateMonths(Number(event.target.value) || 1)}
              className="h-11 min-w-0 flex-1 bg-transparent px-3 text-center text-xl font-bold text-ink outline-none"
            />
            <button
              type="button"
              onClick={() => updateMonths(months + 1)}
              disabled={months >= SYNC_CALCULATOR_MAX_MONTHS}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-brand transition hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Increase months"
            >
              <Plus className="h-5 w-5" aria-hidden />
            </button>
          </div>
        </div>
        <div className="rounded-xl bg-info px-6 py-4 text-white sm:min-w-48">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/60">One-time total</p>
          <p className="mt-1 text-3xl font-bold">${months * UNIT_PRICE}.00</p>
        </div>
      </div>

      <p className="mt-4 rounded-xl bg-brand/[0.06] p-4 text-sm leading-relaxed text-muted">
        Example: moving a credential 6 months forward costs $90. This service is not a $15 monthly subscription. In
        your account, select the credentials to synchronize and ABCAC calculates the exact months and fee from their
        real expiration dates.
      </p>
      <CtaButton href={portalGatewayHref("/account/certification-sync")} size="lg" className="mt-6 w-full justify-center">
        Start your sync request
      </CtaButton>
    </div>
  );
}
