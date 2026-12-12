import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = {
  poweredByHeader: false,
  // The hosting template uses a public-prefixed name for a private runtime credential.
  // Override Next's build-time substitution; server code reads the real key dynamically.
  env: { NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: "" },
  outputFileTracingRoot: projectRoot,
  async redirects() {
    // Browsers may request the legacy path even when metadata advertises icon.svg.
    return [{ source: "/favicon.ico", destination: "/icon.svg", permanent: true }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // A native same-origin logout POST needs its Origin for CSRF validation.
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
          },
        ],
      },
      {
        source: "/auth/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};
export default nextConfig;
