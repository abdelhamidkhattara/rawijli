import type { Metadata } from "next";
import localFont from "next/font/local";
import { Providers } from "@/components/providers";
import "./globals.css";

// Self-hosted official font files so `npm run dev` and `npm run build` never depend on live
// Google Fonts downloads (which time out at 3s per file in Next dev).
const manrope = localFont({
  src: "../fonts/manrope-latin-wght.woff2",
  weight: "200 800",
  style: "normal",
  variable: "--font-manrope",
  display: "swap",
});

const ibmPlexArabic = localFont({
  src: [
    { path: "../fonts/ibm-plex-arabic-400.woff2", weight: "400", style: "normal" },
    { path: "../fonts/ibm-plex-arabic-500.woff2", weight: "500", style: "normal" },
    { path: "../fonts/ibm-plex-arabic-600.woff2", weight: "600", style: "normal" },
    { path: "../fonts/ibm-plex-arabic-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-ibm-plex-arabic",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Rawijli — AI Marketing Workspace",
  description: "Rawijli — the AI marketing workspace and vetted freelance marketplace that turns ad data into revenue.",
  applicationName: "Rawijli",
  icons: {
    icon: [{ url: "/brand/rawijli-mark.svg", type: "image/svg+xml" }],
    shortcut: ["/brand/rawijli-mark.svg"],
    apple: [{ url: "/brand/rawijli-mark.svg" }],
  },
};

const themeInitScript = `(function(){try{var t=window.localStorage.getItem("rawijli:theme");var d=t==="dark";document.documentElement.classList.toggle("dark",d);document.documentElement.style.colorScheme=d?"dark":"light";}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" dir="ltr" suppressHydrationWarning className={`${manrope.variable} ${ibmPlexArabic.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
