import type { Metadata } from "next";

// The page is a client component, so its document title comes from here
// (rendered as "Reset password | ABCAC" by the root layout's title template).
export const metadata: Metadata = { title: "Reset password" };

export default function ForgotLayout({ children }: { children: React.ReactNode }) {
  return <main id="main">{children}</main>;
}
