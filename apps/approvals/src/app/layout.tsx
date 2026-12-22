// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { Metadata } from "next";
import { IBM_Plex_Mono, Public_Sans } from "next/font/google";
import "./globals.css";

// 03-design-system.md §2: Public Sans (UI, the civic-form register) and IBM
// Plex Mono (refs, timestamps, hashes). Weights 400/600/700 only (D-028).
const publicSans = Public_Sans({
  variable: "--font-public-sans",
  subsets: ["latin"],
  weight: ["400", "600", "700"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "600"],
});

export const metadata: Metadata = {
  title: "Approvals",
  description: "Request and approval chains with a tamper-evident log (unfinished).",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${publicSans.variable} ${plexMono.variable}`}>{children}</body>
    </html>
  );
}
