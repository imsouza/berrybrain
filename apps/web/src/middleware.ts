import { NextRequest, NextResponse } from "next/server";

// The path this instance is served under, set when the image is built. Several instances
// can share one domain, each under its own path; without one, it is /berrybrain.
const BERRYBRAIN_PREFIX = (process.env.NEXT_PUBLIC_BERRYBRAIN_BASE_PATH || "/berrybrain").replace(/\/+$/, "");

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith(`${BERRYBRAIN_PREFIX}/_next/`)) {
    return NextResponse.next();
  }

  if (pathname === BERRYBRAIN_PREFIX || pathname.startsWith(`${BERRYBRAIN_PREFIX}/`)) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(BERRYBRAIN_PREFIX.length) || "/";
    return NextResponse.rewrite(url);
  }

  return NextResponse.next();
}

export const config = {
  // A matcher must be a literal, so every page reaches the check of the prefix above. The
  // API at the root goes straight to its proxy: what passes here is held in memory.
  matcher: ["/((?!api/|_next/static|_next/image).*)"],
};
