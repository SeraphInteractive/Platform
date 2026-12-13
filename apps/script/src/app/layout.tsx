import type { Metadata } from "next";
import { Courier_Prime, Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const courierPrime = Courier_Prime({
    weight: ["400", "700"],
    subsets: ["latin"],
    variable: "--font-courier-prime",
    display: "swap"
});

const inter = Inter({
    subsets: ["latin"],
    variable: "--font-inter",
    display: "swap"
});

const jetbrainsMono = JetBrains_Mono({
    subsets: ["latin"],
    variable: "--font-jetbrains",
    display: "swap"
});

export const metadata: Metadata = {
    title: { default: "Studio · Project Stairway", template: "%s · Studio · Project Stairway" },
    description: "Studio screenplay editor and story development platform for Project Stairway.",
    icons: {
        icon: "/branding/logo.svg",
        apple: "/branding/logo.png"
    }
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en" className={`dark ${inter.variable} ${jetbrainsMono.variable} ${courierPrime.variable}`} suppressHydrationWarning>
            <body
                suppressHydrationWarning
                className="antialiased min-h-screen bg-[#1a1c1f] text-zinc-100 selection:bg-[#4c8aec]/30 selection:text-white"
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
