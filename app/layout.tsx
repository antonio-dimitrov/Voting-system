import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Republic of Bulgaria — Multi-Election E-Voting System",
  description:
    "Cryptographically verifiable, ballot-secret multi-election e-voting platform for Bulgarian elections.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
