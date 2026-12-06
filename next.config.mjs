const nextConfig = {
  poweredByHeader: false,
  // The hosting template uses a public-prefixed name for a private runtime credential.
  // Override Next's build-time substitution; server code reads the real key dynamically.
  env: { NEXT_PUBLIC_SUPABASE_SERVICE_ROLE: "" },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
          },
        ],
      },
    ];
  },
};
export default nextConfig;
