import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { ChatWidget } from "@/components/assistant/chat-widget";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="site-shell">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-brand focus:px-4 focus:py-2 focus:text-white">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="site-main">{children}</main>
      <SiteFooter />
      {/* Level-1 public AI assistant — available to every visitor (no auth). */}
      <ChatWidget surface="website" />
      {/* "Request a change" is NOT mounted here. It is mounted once in the root
          layout, so it reaches the pages that have no group layout too. */}
    </div>
  );
}
