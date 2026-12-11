import type { Metadata } from "next";

// The page is a client component, so its document title comes from here
// (rendered as "Sign in | ABCAC" by the root layout's title template).
export const metadata: Metadata = { title: "Sign in" };

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return <main id="main">{children}</main>;
}
