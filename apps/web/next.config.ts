import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";
const origin = (u: string | undefined) => {
  try {
    return u ? new URL(u).origin : "";
  } catch {
    return "";
  }
};
const api = origin(process.env.NEXT_PUBLIC_API_URL);
const supabase = origin(process.env.NEXT_PUBLIC_SUPABASE_URL);

// Strict CSP: no third-party images/scripts, so even if an answer ever contained markup
// it could not exfiltrate data through image or script URLs.
const csp = [
  `default-src 'self'`,
  `connect-src 'self' ws: http://localhost:* https://*.supabase.co https://chat-with-your-docs-8sp6.onrender.com;`,
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: blob:`,
  `font-src 'self' data:`,
  `connect-src 'self' ${api} ${supabase}${isDev ? " ws: http://localhost:*" : ""}`.trim(),
  `worker-src 'self' blob:`,
  `frame-ancestors 'none'`,
  `base-uri 'self'`,
  `form-action 'self'`,
  `object-src 'none'`,
].join("; ");

const nextConfig: NextConfig = {
  transpilePackages: ["@virallens/shared"],
  poweredByHeader: false,
  // This repo's AI working agreement lives in /CLAUDE.md; don't auto-generate AGENTS.md.
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
