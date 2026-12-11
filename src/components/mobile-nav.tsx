"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { ChevronDown, X } from "lucide-react";
import { HOME_LINK, MENU, MENU_LINKS, HEADER_CTA } from "@/lib/nav";
import { CtaButton } from "@/components/cta-button";
import { BrandLogo } from "@/components/brand-logo";
import { cn } from "@/lib/utils";

interface MobileNavProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Mobile mega-menu drawer (sub-xl). Renders the MENU groups as collapsible
 * accordions, the simple MENU_LINKS, and the Member Portal / Get Certified
 * CTAs near the bottom. Desktop uses <MegaMenu /> instead.
 */
export function MobileNav({ open, onClose }: MobileNavProps) {
  const pathname = usePathname();
  // First group expanded by default; keeps the drawer feeling alive but tidy.
  const [expanded, setExpanded] = useState<number | null>(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Modal focus handling: move focus into the drawer when it opens, keep Tab
  // inside it while it is open, and hand focus back to whatever opened it
  // (the header's menu button) when it closes.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"),
      ).filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && opener.isConnected) opener.focus();
    };
  }, [open]);

  // Lock body scroll while the drawer is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Auto-close when the viewport grows to xl — the drawer is `xl:hidden` and the
  // hamburger disappears there, so without this the body scroll lock would stick.
  useEffect(() => {
    if (!open) return;
    const mq = window.matchMedia("(min-width: 1280px)");
    const onChange = () => mq.matches && onClose();
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] xl:hidden" role="dialog" aria-modal="true" aria-label="Site menu">
      <div className="absolute inset-0 bg-ink/45 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div ref={panelRef} className="absolute right-0 top-0 flex h-full w-[90%] max-w-md flex-col overflow-hidden rounded-l-[2rem] bg-surface shadow-[0_0_90px_-28px_rgba(13,34,63,0.75)]">
        {/* Header */}
        <div className="relative flex items-center justify-between border-b border-line bg-bg/70 px-5 py-5">
          <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-brand to-transparent" aria-hidden />
          <BrandLogo className="h-10" />
          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface text-ink shadow-sm hover:border-brand/20 hover:text-brand"
            aria-label="Close menu"
            ref={closeRef}
            onClick={onClose}
          >
            <X className="h-6 w-6" aria-hidden />
          </button>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-5">
          <nav className="flex flex-col gap-1" aria-label="Mobile">
            <Link
              href={HOME_LINK.href}
              aria-current={pathname === HOME_LINK.href ? "page" : undefined}
              className={cn(
                "flex min-h-[48px] items-center rounded-xl px-3 text-base font-semibold transition-colors hover:bg-brand/[0.05] active:bg-line/70",
                pathname === HOME_LINK.href ? "bg-brand/[0.07] text-brand" : "text-ink",
              )}
            >
              {HOME_LINK.label}
            </Link>

            {MENU.map((group, i) => {
              const isOpen = expanded === i;
              const panelId = `mobile-group-${i}`;
              return (
                <div key={group.label} className="border-b border-line/70 py-1">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => setExpanded(isOpen ? null : i)}
                    className="flex min-h-[52px] w-full items-center justify-between rounded-xl px-3 text-left text-xs font-bold uppercase tracking-[0.14em] text-accent-strong hover:bg-brand/[0.04]"
                  >
                    {group.label}
                    <ChevronDown
                      className={cn("h-5 w-5 shrink-0 text-muted transition-transform", isOpen && "rotate-180")}
                      aria-hidden
                    />
                  </button>

                  <div
                    id={panelId}
                    hidden={!isOpen}
                    className="pb-2"
                  >
                    {group.links.map((link) => {
                      const external = link.href.startsWith("http");
                      const inner = (
                        <>
                          {link.image && (link.imagePosition ? (
                            <span
                              aria-hidden
                              className="h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-line bg-bg bg-no-repeat"
                              style={{
                                backgroundImage: `url(${link.image})`,
                                backgroundPosition: link.imagePosition,
                                backgroundSize: "300% 300%",
                              }}
                            />
                          ) : (
                            <span className="relative h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-line bg-bg">
                              <Image src={link.image} alt="" fill sizes="44px" className="object-cover" />
                            </span>
                          ))}
                          <span className="min-w-0 flex-1">
                            <span className="block text-base font-semibold text-ink">{link.label}</span>
                            {link.desc && <span className="mt-0.5 block text-xs text-muted">{link.desc}</span>}
                          </span>
                        </>
                      );
                      const cls =
                        "flex min-h-[48px] items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-brand/[0.05] active:bg-line/70";
                      return external ? (
                        <a key={link.href} href={link.href} target="_blank" rel="noreferrer" className={cls}>
                          {inner}
                        </a>
                      ) : (
                        <Link
                          key={link.href}
                          href={link.href}
                          aria-current={pathname === link.href ? "page" : undefined}
                          className={cls}
                        >
                          {inner}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* Simple links */}
            <div className="mt-2 flex flex-col gap-1">
              {MENU_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={pathname === link.href ? "page" : undefined}
                  className="flex min-h-[48px] items-center rounded-xl px-3 text-base font-semibold text-ink transition-colors hover:bg-brand/[0.05] active:bg-line/70"
                >
                  {link.label}
                </Link>
              ))}
            </div>
          </nav>
        </div>

        {/* Sticky CTAs near the bottom (thumb-reachable) */}
        <div className="border-t border-line bg-bg/70 px-4 py-5">
          <CtaButton href="/account" className="w-full">Member Portal</CtaButton>
          <CtaButton href={HEADER_CTA.href} variant="outline" className="mt-3 w-full">
            {HEADER_CTA.label}
          </CtaButton>
        </div>
      </div>
    </div>
  );
}
