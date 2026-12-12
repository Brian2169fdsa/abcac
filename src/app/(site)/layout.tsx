import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { ChatWidget } from "@/components/assistant/chat-widget";
import { ChangeRequestWidgetAuto } from "@/components/change-request/change-request-widget-auto";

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
      {/* "Request a change", for a signed-in member of STAFF only. The check is
          a client component on purpose: this layout stays synchronous and these
          pages stay static. It asks the API whether the viewer may file one, so
          the rule is not restated here. See the component. */}
      <ChangeRequestWidgetAuto />
    </div>
  );
}
