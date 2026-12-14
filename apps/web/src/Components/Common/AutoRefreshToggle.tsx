"use client";

import { Pause, Play } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/Components/Ui/button";
import { setAutoRefresh, useAutoRefreshEnabled } from "@/Hooks/UseAutoRefresh";

/** Lets people stop lists from changing under them while they read (WCAG 2.2.2). The choice applies site-wide. */
export function AutoRefreshToggle(): ReactNode {
    const enabled = useAutoRefreshEnabled();
    return (
        <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => {
                setAutoRefresh(!enabled);
            }}
        >
            {enabled ? <Pause aria-hidden /> : <Play aria-hidden />}
            {enabled ? "Pause auto-refresh" : "Resume auto-refresh"}
        </Button>
    );
}
