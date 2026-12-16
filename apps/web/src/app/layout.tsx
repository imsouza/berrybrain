import type { Metadata, Viewport } from "next";
import { PwaRegister } from "@/components/pwa-register";
import berrylogo from "../../public/berrylogo.png";
import { inter } from "@/fonts";
import { PERFORMANCE_BOOT } from "@/lib/performance-boot";
import { CSRF_COOKIE_NAME } from "@/lib/csrf";
import "./globals.css";

const publicBase = process.env.NEXT_PUBLIC_BERRYBRAIN_ASSET_PREFIX || "";

export const metadata: Metadata = {
  title: "BerryBrain",
  description: "Local second brain for AI-assisted study.",
  applicationName: "BerryBrain",
  manifest: `${publicBase}/manifest.webmanifest`,
  icons: {
    icon: berrylogo.src,
    apple: `${publicBase}/apple-touch-icon.png`,
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "BerryBrain",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#9EBF61",
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        <script
          // The script reads the cookie name from this attribute: the value is never written into its code.
          data-csrf-cookie={CSRF_COOKIE_NAME}
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var s=document.currentScript,name=(s&&s.getAttribute("data-csrf-cookie"))||"bb_csrf";function c(n){var m=document.cookie.match(new RegExp("(?:^|;\\\\s*)"+n+"=([^;]+)"));return m?decodeURIComponent(m[1]):""}var of=window.fetch;window.fetch=function(i,init){init=init||{};if(init.credentials===undefined)init.credentials="include";var method=(init.method||"GET").toUpperCase();if(method!=="GET"&&method!=="HEAD"&&method!=="OPTIONS"){var token=c(name);if(token){var h=new Headers(init.headers||{});if(!h.has("X-CSRF-Token"))h.set("X-CSRF-Token",token);init.headers=h;}}return of(i,init);};}catch(e){}})();`,
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var l=localStorage,root=document.documentElement,r=root.style;root.setAttribute("data-theme",l.getItem("bb_theme")==="dark"?"dark":"light");if(l.getItem("bb_ui_font")==="system")r.setProperty("--font-ui","ui-sans-serif,system-ui,-apple-system,sans-serif");if(l.getItem("bb_editor_font")==="sans")r.setProperty("--font-editor","var(--font-ui)");var fs=parseInt(l.getItem("bb_font_size")||"",10);if(fs>=11&&fs<=24)r.fontSize=(fs/15*100)+"%";${PERFORMANCE_BOOT}}catch(e){}})();`,
          }}
        />
      </head>
      <body suppressHydrationWarning>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
