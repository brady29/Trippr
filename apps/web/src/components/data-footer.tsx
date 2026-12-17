"use client";

import Link from "next/link";
import { useAuth } from "@/lib/auth";

/** The Data page's last line: back to your trips when signed in. The only part of the page that knows who is looking. */
export function DataFooter() {
  const { status } = useAuth();
  return (
    <p className="mt-3 text-sm text-ink-soft">
      {status === "signedIn" ? (
        <>
          Back to{" "}
          <Link href="/" className="text-sky hover:underline">
            your trips
          </Link>
          .
        </>
      ) : (
        <>This page is public; the trip itself needs a sign-in.</>
      )}
    </p>
  );
}
