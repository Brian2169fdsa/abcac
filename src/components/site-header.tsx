"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { HEADER_CTA } from "@/lib/nav";
import { siteConfig } from "@/lib/site-config";
import { BrandLogo } from "@/components/brand-logo";
import { CtaButton } from "@/components/cta-button";
import { MegaMenu } from "@/components/mega-menu";
import { MobileNav } from "@/components/mobile-nav";
import { cn } from "@/lib/utils";

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Close the drawer whenever the route changes.
  useEffect(() => setOpen(false), [pathname]);

  return (
    <>
      <header
        className={cn(
          "sticky top-0 z-40 border-b border-line/80 bg-bg transition-[background-color,box-shadow] duration-300",
          scrolled && "bg-surface shadow-[0_16px_45px_-32px_rgba(13,34,63,0.55)]",
        )}
      >
        <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-transparent via-brand to-transparent opacity-80" aria-hidden />
        <div className="mx-auto flex h-[78px] w-full max-w-[94rem] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="shrink-0 rounded-xl px-1 py-1 transition-opacity hover:opacity-80"
            aria-label={`${siteConfig.shortName} home`}
          >
            <BrandLogo priority className="h-10 sm:h-11" />
          </Link>

          <nav aria-label="Primary"><MegaMenu /></nav>

          <div className="flex shrink-0 items-center gap-2.5">
            <CtaButton href={HEADER_CTA.href} variant="ghost" size="sm" className="hidden 2xl:inline-flex">
              {HEADER_CTA.label}
            </CtaButton>
            <CtaButton href="/account" size="sm" className="whitespace-nowrap px-3 sm:px-5">
              Member Portal
            </CtaButton>
            <button
              type="button"
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface text-ink shadow-sm transition hover:border-brand/20 hover:text-brand xl:hidden"
              aria-label="Open menu"
              aria-expanded={open}
              onClick={() => setOpen(true)}
            >
              <Menu className="h-6 w-6" aria-hidden />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer (sub-xl). Rendered OUTSIDE the <header>: the header's
          `backdrop-blur` creates a containing block for fixed-position
          descendants, which otherwise traps this `fixed inset-0` drawer inside
          the 64px header box instead of covering the viewport. */}
      <MobileNav open={open} onClose={() => setOpen(false)} />
    </>
  );
}
