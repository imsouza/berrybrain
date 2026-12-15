import localFont from "next/font/local";

/*
 * The typeface of the brand, for the whole product: without it, each computer shows the
 * interface in another one. Latin only, 73 KB. Licence: OFL.txt in this folder.
 */
export const inter = localFont({
  src: "./inter-latin.woff2", weight: "100 900", variable: "--font-inter", display: "swap",
});
