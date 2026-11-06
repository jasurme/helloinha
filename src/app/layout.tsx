import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HelloInha — Your campus companion",
  description: "A little guidance for life at Inha. Ask about College of International Studies notices, classes, and campus life.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
