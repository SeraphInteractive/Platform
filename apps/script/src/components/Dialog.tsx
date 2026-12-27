"use client";

import { useCallback, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { AlertTriangle } from "lucide-react";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface DialogProps {
    open: boolean;
    onClose: () => void;
    children: ReactNode;
    // id of the visible heading that names the dialog
    labelledBy?: string;
    // accessible name when there is no visible heading
    label?: string;
    describedBy?: string;
    role?: "dialog" | "alertdialog";
    className?: string;
    overlayClassName?: string;
    initialFocus?: RefObject<HTMLElement | null>;
    // set to false for dialogs that must be answered (escape does nothing)
    closeOnEscape?: boolean;
}

// accessible modal: named, aria-modal, focus moved inside and trapped, escape closes, focus returns to the opener
export function Dialog({
    open,
    onClose,
    children,
    labelledBy,
    label,
    describedBy,
    role = "dialog",
    className = "",
    overlayClassName = "",
    initialFocus,
    closeOnEscape = true
}: DialogProps) {
    const panelRef = useRef<HTMLDivElement>(null);
    useFocusTrap(panelRef, open, {
        ...(closeOnEscape ? { onEscape: onClose } : {}),
        ...(initialFocus ? { initialFocus } : {})
    });

    if (!open) return null;

    return (
        <div className={`wd-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto ${overlayClassName}`}>
            <div
                ref={panelRef}
                role={role}
                aria-modal="true"
                aria-labelledby={labelledBy}
                aria-label={labelledBy ? undefined : label}
                aria-describedby={describedBy}
                tabIndex={-1}
                className={`wd-modal w-full max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto outline-none ${className}`}
            >
                {children}
            </div>
        </div>
    );
}

export interface ConfirmOptions {
    title: string;
    message: ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    destructive?: boolean;
}

interface ConfirmDialogProps extends ConfirmOptions {
    open: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

export function ConfirmDialog({
    open,
    title,
    message,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    destructive = false,
    onConfirm,
    onCancel
}: ConfirmDialogProps) {
    const titleId = useId();
    const messageId = useId();
    const cancelRef = useRef<HTMLButtonElement>(null);

    return (
        <Dialog
            open={open}
            onClose={onCancel}
            role="alertdialog"
            labelledBy={titleId}
            describedBy={messageId}
            initialFocus={cancelRef}
            overlayClassName="z-[40000] bg-black/70 backdrop-blur-xs"
            className="max-w-sm bg-[#212326] border border-[#33353a] rounded-2xl shadow-2xl p-5 space-y-4 text-zinc-200"
        >
            <div className="flex items-start gap-3">
                {destructive && (
                    <span className="mt-0.5 flex items-center justify-center w-8 h-8 rounded-full bg-rose-500/10 text-rose-400 shrink-0">
                        <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                    </span>
                )}
                <div className="min-w-0 space-y-1.5">
                    <h2 id={titleId} className="text-sm font-semibold text-zinc-100">
                        {title}
                    </h2>
                    <div id={messageId} className="text-xs leading-relaxed text-zinc-300 break-words">
                        {message}
                    </div>
                </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[#33353a]">
                <button
                    ref={cancelRef}
                    type="button"
                    onClick={onCancel}
                    className="min-h-8 px-3.5 py-1.5 text-xs text-zinc-300 hover:text-white hover:bg-[#27292c] rounded-lg"
                >
                    {cancelLabel}
                </button>
                <button
                    type="button"
                    onClick={onConfirm}
                    className={`min-h-8 px-4 py-1.5 rounded-lg text-xs font-semibold text-white transition-colors ${
                        destructive ? "bg-rose-700 hover:bg-rose-600" : "bg-[#2f6fd6] hover:bg-[#2a68d0]"
                    }`}
                >
                    {confirmLabel}
                </button>
            </div>
        </Dialog>
    );
}

// promise based confirmation: `if (await confirm({...})) doIt()`; render `confirmDialog` once in the component
export function useConfirm() {
    const [state, setState] = useState<(ConfirmOptions & { resolve: (value: boolean) => void }) | null>(null);

    const confirm = useCallback(
        (options: ConfirmOptions) =>
            new Promise<boolean>((resolve) => {
                setState({ ...options, resolve });
            }),
        []
    );

    const settle = (value: boolean) => {
        state?.resolve(value);
        setState(null);
    };

    const confirmDialog = (
        <ConfirmDialog
            open={state !== null}
            title={state?.title ?? ""}
            message={state?.message ?? ""}
            confirmLabel={state?.confirmLabel ?? "Confirm"}
            cancelLabel={state?.cancelLabel ?? "Cancel"}
            destructive={state?.destructive ?? false}
            onConfirm={() => settle(true)}
            onCancel={() => settle(false)}
        />
    );

    return { confirm, confirmDialog };
}
