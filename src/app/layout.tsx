import type { Metadata } from "next";
import { Poppins, Inter } from "next/font/google";
import "./globals.css";
import { ChangeRequestWidgetAuto } from "@/components/change-request/change-request-widget-auto";

const poppins = Poppins({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-display",
  weight: ["400", "500", "600", "700"],
});

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-body",
  weight: ["400", "500", "600"],
});

const defaultTitle = "ABCAC — Arizona Board for Certification of Addiction Counselors";
const defaultDescription =
  "Setting the Standard for Addiction Counselor Certification in Arizona. Initial certification, renewals, IC&RC exams, reciprocity, and CEU endorsement.";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: {
    default: defaultTitle,
    template: "%s | ABCAC",
  },
  description: defaultDescription,
  openGraph: {
    type: "website",
    siteName: "ABCAC",
    title: defaultTitle,
    description: defaultDescription,
    url: "/",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: defaultTitle,
    description: defaultDescription,
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${poppins.variable} ${inter.variable}`}>
      <body>
        {children}
        {/* "Request a change" lives HERE, in the root layout, and nowhere else.
            It used to be mounted three times — once per route group — which left
            every page that has no group layout without it: /login, /signup,
            /forgot, /reset-password, /styleguide and the public application
            signing page. One mount in the root layout covers all of them, and
            it cannot double-mount because there is only one root.

            This does not make any page dynamic: the layout stays a plain
            synchronous component and the eligibility check is a client
            component that runs after the page has been served. See
            change-request-widget-auto.tsx. */}
        <ChangeRequestWidgetAuto />
      </body>
    </html>
  );
}
