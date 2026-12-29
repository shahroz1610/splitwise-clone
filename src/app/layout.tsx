import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import { OpenFromNotification, ReloadOnRestore, ReloadOnSignOut, ServiceWorkerRegister } from "@/components/Pwa";
import "./globals.css";

const figtree = Figtree({
  variable: "--font-figtree",
  // The second one has the signs of most currencies, like ₹.
  subsets: ["latin", "latin-ext"],
});

export const metadata: Metadata = {
  title: "Splitwisely — shared expenses",
  description: "Track shared expenses, balances and settle-ups for your groups.",
  applicationName: "Splitwisely",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Splitwisely",
  },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f0f1f5" },
    { media: "(prefers-color-scheme: dark)", color: "#041720" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${figtree.variable} h-full antialiased`}>
      <body className="min-h-full">
        <ServiceWorkerRegister />
        <OpenFromNotification />
        <ReloadOnRestore />
        <ReloadOnSignOut />
        {children}
      </body>
    </html>
  );
}
