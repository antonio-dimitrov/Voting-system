import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Republic of Bulgaria — Voter Authority & Identity Service",
  description:
    "Zero-trust Voter Authority service for Bulgarian Virtual eID authentication and RFC 9474 blind ballot signing.",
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
