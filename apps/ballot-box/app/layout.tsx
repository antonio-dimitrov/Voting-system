import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Republic of Bulgaria — Anonymous Ballot Box & Verification Service",
  description:
    "Isolated zero-trust Ballot Box, Signed Decree Portal, and Public Results Verification service.",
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
