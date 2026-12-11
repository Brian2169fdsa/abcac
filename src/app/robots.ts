import type { MetadataRoute } from "next";

const base = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/account/",
        "/admin/",
        "/api/",
        "/login",
        "/signup",
        "/forgot",
        "/reset-password",
        "/checkout/",
        "/auth/",
        "/logout",
        "/sign/",
        // Internal design reference page, not site content.
        "/styleguide",
      ],
    },
    sitemap: `${base}/sitemap.xml`,
  };
}
