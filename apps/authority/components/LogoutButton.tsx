"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface LogoutButtonProps {
  className?: string;
  redirectTo?: string;
}

export function LogoutButton({
  className = "",
  redirectTo = "/",
}: LogoutButtonProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleLogout() {
    setLoading(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      router.push(redirectTo);
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleLogout}
      disabled={loading}
      className={
        className ||
        "inline-flex items-center justify-center rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2 text-sm font-medium text-[#111827] transition hover:bg-[#EDF2F8] hover:border-[#C7D6EA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-60"
      }
    >
      {loading ? "Signing out..." : "Sign Out"}
    </button>
  );
}
