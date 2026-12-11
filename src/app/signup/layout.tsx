import type { Metadata } from "next";

// The page is a client component, so its document title comes from here
// (rendered as "Create account | ABCAC" by the root layout's title template).
export const metadata: Metadata = { title: "Create account" };

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return <main id="main">{children}</main>;
}
