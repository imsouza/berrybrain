/** @type {import('next').NextConfig} */
const assetPrefix = process.env.NEXT_PUBLIC_BERRYBRAIN_ASSET_PREFIX || "";
const apiOrigin = (process.env.BERRYBRAIN_INTERNAL_API_URL || "http://api:8000").replace(/\/+$/, "");
const configuredProxyTimeout = Number.parseInt(process.env.BERRYBRAIN_PROXY_TIMEOUT_MS || "330000", 10);
const proxyTimeout = Number.isFinite(configuredProxyTimeout) ? configuredProxyTimeout : 330000;

const nextConfig = {
  output: "standalone",
  assetPrefix,
  devIndicators: false,
  typedRoutes: true,
  experimental: {
    // A cloud answer takes up to 80s. A local model on a modest computer may need
    // the whole BERRYBRAIN_LOCAL_AI_TIMEOUT (300s): the proxy must wait longer than that.
    proxyTimeout,
    // Calls under the base path pass through the middleware, which holds the body in
    // memory and cuts it at 10 MB by default. The API accepts up to 36 MB (attachments).
    middlewareClientMaxBodySize: "36mb",
    // Keep builds viable on the small local-first host without starving services.
    cpus: 1,
    webpackMemoryOptimizations: true,
  },
  images: {
    path: `${assetPrefix}/_next/image`,
  },
  async headers() {
    // The pages of the interface. The API answers with its own headers, so /api is left out:
    // a header sent twice can make the browser ignore it.
    return [
      {
        source: "/:path((?!api/).*)",
        headers: [
          // No other site can show BerryBrain in a frame and trick a click (clickjacking).
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // The microphone is for dictating a question; nothing else is used.
          { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=(), payment=(), usb=()" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
    ];
  },
};

export default nextConfig;
