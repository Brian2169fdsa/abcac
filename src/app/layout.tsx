import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ChangeRequestWidgetAuto } from "@/components/change-request/change-request-widget-auto";

// Read off disk, never off the network. `next/font/google` fetched the font CSS
// from Google during `next build`, so a throttled response failed the build with
// a null-regex TypeError inside the loader — see src/app/fonts/README.md. These
// are the same faces (latin subsets of Poppins v24 and Inter v21), vendored.
const poppins = localFont({
  src: [
    { path: "./fonts/poppins-latin-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/poppins-latin-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/poppins-latin-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/poppins-latin-700.woff2", weight: "700", style: "normal" },
  ],
  display: "swap",
  variable: "--font-display",
});

// One file, not three: Inter v21 is a variable font, so Google serves a single
// latin file spanning the weight axis and returns the identical URL for 400, 500
// and 600. The range keeps all three weights working.
const inter = localFont({
  src: [{ path: "./fonts/inter-latin-variable.woff2", weight: "400 600", style: "normal" }],
  display: "swap",
  variable: "--font-body",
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
