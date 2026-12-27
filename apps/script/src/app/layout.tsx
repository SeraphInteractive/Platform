import type { Metadata, Viewport } from "next";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/400-italic.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/courier-prime/700-italic.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/400-italic.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@fontsource/space-mono/400.css";
import "@fontsource/space-mono/400-italic.css";
import "@fontsource/space-mono/700.css";
import "./globals.css";

export const metadata: Metadata = {
    title: { default: "Studio · Project Stairway", template: "%s · Studio · Project Stairway" },
    description: "Studio screenplay editor and story development platform for Project Stairway.",
    icons: {
        icon: "/branding/logo.svg",
        apple: "/branding/logo.png"
    }
};

export const viewport: Viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    interactiveWidget: "resizes-content"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en" className="dark" suppressHydrationWarning>
            <body
                suppressHydrationWarning
                className="antialiased min-h-dvh bg-[#1a1c1f] text-zinc-100 selection:bg-[#4c8aec]/30 selection:text-white"
            >
                <a
                    href="#main"
                    className="sr-only z-50 rounded bg-white px-3 py-2 text-sm font-semibold text-zinc-900 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
                >
                    Skip to content
                </a>
                {children}
                {/* shared live regions used by announce() for status messages */}
                <div id="a11y-live-polite" role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
                <div id="a11y-live-assertive" role="alert" aria-live="assertive" aria-atomic="true" className="sr-only" />
            </body>
        </html>
    );
}
