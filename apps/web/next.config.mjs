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
    // Keep builds viable on the small local-first host without starving services.
    cpus: 1,
    webpackMemoryOptimizations: true,
  },
  images: {
    path: `${assetPrefix}/_next/image`,
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
    ];
  },
};

export default nextConfig;
