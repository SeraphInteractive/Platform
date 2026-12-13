"use client";

import * as React from "react";
import { cn } from "@/Lib/Utils";
import { Label as LabelPrimitive } from "radix-ui";

function Label({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
    return (
        <LabelPrimitive.Root
            data-slot="label"
            className={cn(
                "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
                className
            )}
            {...props}
        />
    );
}

/** Visible name for a group of controls. Reference its id from the group's aria-labelledby. */
function GroupLabel({ className, ...props }: React.ComponentProps<"p">) {
    return <p data-slot="group-label" className={cn("text-sm leading-none font-medium", className)} {...props} />;
}

export { GroupLabel, Label };
