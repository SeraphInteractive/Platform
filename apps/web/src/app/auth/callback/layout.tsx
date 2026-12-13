import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Signing in" };

export default function AuthCallbackLayout({ children }: { readonly children: ReactNode }): ReactNode {
    return children;
}
