"use client";

import React, { useRef, useEffect, useCallback, useId } from "react";
import { AlignLeft, AlignCenter, AlignRight, ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";

export interface MarginSettings {
    left: number; // in inches, e.g. 2.5
    width: number; // in inches, e.g. 3.5
    right: number; // in inches, e.g. 1.2
    alignment: "left" | "center" | "right";
    spacingBefore: number; // in lines: 0, 1, 1.5, 2
}

export interface ArcMarginRulerProps {
    isOpen: boolean;
    onClose: () => void;
    elementType: string;
    margins: MarginSettings;
    onUpdateMargins: (margins: MarginSettings) => void;
    totalWidthInches?: number; // default 6.0 inches (60 characters)
}

const SPACING_OPTIONS = [
    { label: "0 lines", value: 0 },
    { label: "1 line", value: 1 },
    { label: "1½ lines", value: 1.5 },
    { label: "2 lines", value: 2 }
];

export function ArcMarginRuler({ isOpen, onClose, elementType, margins, onUpdateMargins, totalWidthInches = 6.0 }: ArcMarginRulerProps) {
    const rulerRef = useRef<HTMLDivElement>(null);
    const spacingId = useId();
    const draggingDividerRef = useRef<"left" | "right" | null>(null);
    const startXRef = useRef<number>(0);
    const startLeftRef = useRef<number>(0);
    const startWidthRef = useRef<number>(0);

    const safeLeft = Math.max(0, Math.min(margins.left, totalWidthInches - 1));
    const safeWidth = Math.max(1, Math.min(margins.width, totalWidthInches - safeLeft));
    const safeRight = Math.max(0, +(totalWidthInches - safeLeft - safeWidth).toFixed(2));

    const leftPct = (safeLeft / totalWidthInches) * 100;
    const widthPct = (safeWidth / totalWidthInches) * 100;
    const rightPct = Math.max(0, 100 - leftPct - widthPct);

    const charCount = Math.round(safeWidth * 10);

    const handleNudgeLeft = (deltaInches: number) => {
        const newLeft = Math.max(0, +(safeLeft + deltaInches).toFixed(2));
        const maxAllowedLeft = totalWidthInches - safeWidth;
        const clampedLeft = Math.min(newLeft, maxAllowedLeft);
        onUpdateMargins({
            ...margins,
            left: clampedLeft,
            right: +(totalWidthInches - clampedLeft - safeWidth).toFixed(2)
        });
    };

    const handleNudgeWidth = (deltaInches: number) => {
        const newWidth = Math.max(1, +(safeWidth + deltaInches).toFixed(2));
        const maxAllowedWidth = totalWidthInches - safeLeft;
        const clampedWidth = Math.min(newWidth, maxAllowedWidth);
        onUpdateMargins({
            ...margins,
            width: clampedWidth,
            right: +(totalWidthInches - safeLeft - clampedWidth).toFixed(2)
        });
    };

    const handleNudgeRight = (deltaInches: number) => {
        const newRight = Math.max(0, +(safeRight + deltaInches).toFixed(2));
        const newWidth = Math.max(1, +(totalWidthInches - safeLeft - newRight).toFixed(2));
        onUpdateMargins({
            ...margins,
            width: newWidth,
            right: +(totalWidthInches - safeLeft - newWidth).toFixed(2)
        });
    };

    const handleMouseDownDivider = (divider: "left" | "right", e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        draggingDividerRef.current = divider;
        startXRef.current = e.clientX;
        startLeftRef.current = safeLeft;
        startWidthRef.current = safeWidth;
    };

    const handlePointerMove = useCallback(
        (e: MouseEvent) => {
            if (!draggingDividerRef.current || !rulerRef.current) return;

            const rect = rulerRef.current.getBoundingClientRect();
            if (rect.width <= 0) return;

            const pxPerInch = rect.width / totalWidthInches;
            const deltaInches = (e.clientX - startXRef.current) / pxPerInch;

            if (draggingDividerRef.current === "left") {
                const newLeft = Math.max(0, Math.min(+(startLeftRef.current + deltaInches).toFixed(2), totalWidthInches - 1));
                const maxAvailableWidth = totalWidthInches - newLeft;
                const newWidth = Math.min(startWidthRef.current, maxAvailableWidth);
                onUpdateMargins({
                    ...margins,
                    left: newLeft,
                    width: newWidth,
                    right: +(totalWidthInches - newLeft - newWidth).toFixed(2)
                });
            } else if (draggingDividerRef.current === "right") {
                const newWidth = Math.max(1, Math.min(+(startWidthRef.current + deltaInches).toFixed(2), totalWidthInches - safeLeft));
                onUpdateMargins({
                    ...margins,
                    width: newWidth,
                    right: +(totalWidthInches - safeLeft - newWidth).toFixed(2)
                });
            }
        },
        [margins, onUpdateMargins, safeLeft, totalWidthInches]
    );

    const handlePointerUp = useCallback(() => {
        draggingDividerRef.current = null;
    }, []);

    useEffect(() => {
        window.addEventListener("mousemove", handlePointerMove);
        window.addEventListener("mouseup", handlePointerUp);
        return () => {
            window.removeEventListener("mousemove", handlePointerMove);
            window.removeEventListener("mouseup", handlePointerUp);
        };
    }, [handlePointerMove, handlePointerUp]);

    if (!isOpen) return null;

    const currentSpacingLabel = SPACING_OPTIONS.find((s) => s.value === margins.spacingBefore)?.label || `${margins.spacingBefore} lines`;

    return (
        <div className="relative w-full my-2 select-none z-[1001] animate-in fade-in duration-100">
            {/* Floating Top Toolbar Pill */}
            <div className="flex justify-center mb-1">
                <div
                    role="group"
                    aria-label={`Margins for ${elementType}`}
                    className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-2 py-1 bg-[#1d1f21] border border-white/15 rounded-lg shadow-xl text-xs text-zinc-300 max-w-full"
                >
                    {/* Alignment Segmented Control */}
                    <div
                        role="group"
                        aria-label="Alignment"
                        className="flex items-center bg-[#282830] p-0.5 rounded border border-white/10"
                    >
                        {(
                            [
                                { value: "left", label: "Align Left", Icon: AlignLeft },
                                { value: "center", label: "Align Center", Icon: AlignCenter },
                                { value: "right", label: "Align Right", Icon: AlignRight }
                            ] as const
                        ).map(({ value, label, Icon }) => (
                            <button
                                key={value}
                                type="button"
                                title={label}
                                aria-label={label}
                                aria-pressed={margins.alignment === value}
                                onClick={() => onUpdateMargins({ ...margins, alignment: value })}
                                className={`flex items-center justify-center min-w-6 min-h-6 p-1 rounded transition-colors ${
                                    margins.alignment === value ? "bg-[#6366f1] text-white" : "text-zinc-400 hover:text-white"
                                }`}
                            >
                                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                        ))}
                    </div>

                    {/* Spacing Above */}
                    <div className="flex items-center gap-1.5 text-xs">
                        <label htmlFor={spacingId} className="text-zinc-400">
                            Spacing above
                        </label>
                        <select
                            id={spacingId}
                            value={String(margins.spacingBefore)}
                            onChange={(e) => onUpdateMargins({ ...margins, spacingBefore: Number(e.target.value) })}
                            className="appearance-none min-h-6 px-2 py-0.5 bg-[#282830] border border-white/10 rounded hover:bg-[#32323c] text-zinc-200 cursor-pointer"
                        >
                            {SPACING_OPTIONS.map((opt) => (
                                <option key={opt.label} value={String(opt.value)}>
                                    {opt.label}
                                </option>
                            ))}
                            {!SPACING_OPTIONS.some((opt) => opt.value === margins.spacingBefore) && (
                                <option value={String(margins.spacingBefore)}>{currentSpacingLabel}</option>
                            )}
                        </select>
                    </div>

                    {/* numeric steppers: single-pointer and keyboard alternative to dragging the ruler handles */}
                    <div role="group" aria-label="Left margin" className="flex items-center gap-1">
                        <span className="text-zinc-400" aria-hidden="true">
                            Left
                        </span>
                        <button
                            type="button"
                            aria-label="Decrease left margin"
                            onClick={() => handleNudgeLeft(-0.1)}
                            className="flex items-center justify-center min-w-6 min-h-6 rounded hover:bg-white/10 text-zinc-300"
                        >
                            <Minus className="w-3 h-3" aria-hidden="true" />
                        </button>
                        <output className="tabular-nums text-zinc-200" aria-live="polite">
                            {safeLeft.toFixed(2)}&quot;
                        </output>
                        <button
                            type="button"
                            aria-label="Increase left margin"
                            onClick={() => handleNudgeLeft(0.1)}
                            className="flex items-center justify-center min-w-6 min-h-6 rounded hover:bg-white/10 text-zinc-300"
                        >
                            <Plus className="w-3 h-3" aria-hidden="true" />
                        </button>
                    </div>

                    <div role="group" aria-label="Text width" className="flex items-center gap-1">
                        <span className="text-zinc-400" aria-hidden="true">
                            Width
                        </span>
                        <button
                            type="button"
                            aria-label="Decrease text width"
                            onClick={() => handleNudgeWidth(-0.1)}
                            className="flex items-center justify-center min-w-6 min-h-6 rounded hover:bg-white/10 text-zinc-300"
                        >
                            <Minus className="w-3 h-3" aria-hidden="true" />
                        </button>
                        <output className="tabular-nums text-zinc-200" aria-live="polite">
                            {safeWidth.toFixed(2)}&quot;
                        </output>
                        <button
                            type="button"
                            aria-label="Increase text width"
                            onClick={() => handleNudgeWidth(0.1)}
                            className="flex items-center justify-center min-w-6 min-h-6 rounded hover:bg-white/10 text-zinc-300"
                        >
                            <Plus className="w-3 h-3" aria-hidden="true" />
                        </button>
                    </div>

                    {/* Close Margin Mode Button */}
                    <button
                        type="button"
                        onClick={onClose}
                        title="Close margin settings"
                        aria-label="Close margin settings"
                        className="flex items-center justify-center min-w-6 min-h-6 p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white transition-colors"
                    >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                </div>
            </div>

            {/* 3-Segment Visual Margin Banner */}
            <div
                ref={rulerRef}
                aria-hidden="true"
                className="relative flex items-center h-7 w-full overflow-hidden rounded font-mono text-[11px] border border-white/10"
            >
                {/* 1. Left Margin (Orange) */}
                <div
                    style={{ width: `${leftPct}%` }}
                    className="relative flex items-center justify-end h-full bg-[#ea580c]/20 text-[#fdba74] transition-all pr-1 border-r border-[#ea580c]/30"
                >
                    {leftPct > 6 && (
                        <span className="mr-1.5 select-none font-sans font-medium text-[11px] opacity-90 truncate">
                            {safeLeft.toFixed(2)}&quot;
                        </span>
                    )}
                    {/* Nudge/Drag Right Handle */}
                    <button
                        type="button"
                        tabIndex={-1}
                        title="Drag or nudge left margin"
                        onMouseDown={(e) => handleMouseDownDivider("left", e)}
                        onClick={() => handleNudgeLeft(0.1)}
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-[#ea580c] hover:bg-[#c2410c] text-white shrink-0 cursor-ew-resize shadow"
                    >
                        <ChevronRight className="w-3 h-3" />
                    </button>
                </div>

                {/* 2. Text Width (Blue) */}
                <div
                    style={{ width: `${widthPct}%` }}
                    className="relative flex items-center justify-between h-full bg-[#2563eb]/20 text-[#93c5fd] transition-all px-1 border-r border-[#2563eb]/30"
                >
                    {/* Contract Left Handle */}
                    <button
                        type="button"
                        tabIndex={-1}
                        title="Decrease text block width"
                        onClick={() => handleNudgeWidth(-0.1)}
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-[#2563eb] hover:bg-[#1d4ed8] text-white shrink-0 cursor-pointer shadow"
                    >
                        <ChevronLeft className="w-3 h-3" />
                    </button>

                    {/* Width and Character Count */}
                    <span className="px-1 text-center font-sans font-medium text-[11px] truncate opacity-90">
                        {safeWidth.toFixed(2)}&quot; / {charCount} characters
                    </span>

                    {/* Expand Right Handle */}
                    <button
                        type="button"
                        tabIndex={-1}
                        title="Increase text block width"
                        onMouseDown={(e) => handleMouseDownDivider("right", e)}
                        onClick={() => handleNudgeWidth(0.1)}
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-[#2563eb] hover:bg-[#1d4ed8] text-white shrink-0 cursor-ew-resize shadow"
                    >
                        <ChevronRight className="w-3 h-3" />
                    </button>
                </div>

                {/* 3. Right Margin (Orange) */}
                <div
                    style={{ width: `${rightPct}%` }}
                    className="relative flex items-center h-full bg-[#ea580c]/20 text-[#fdba74] transition-all pl-1"
                >
                    {/* Contract Right Handle */}
                    <button
                        type="button"
                        tabIndex={-1}
                        title="Contract right margin"
                        onClick={() => handleNudgeRight(-0.1)}
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-[#ea580c] hover:bg-[#c2410c] text-white shrink-0 cursor-pointer shadow"
                    >
                        <ChevronLeft className="w-3 h-3" />
                    </button>

                    {rightPct > 6 && (
                        <span className="ml-1.5 select-none font-sans font-medium text-[11px] opacity-90 truncate">
                            {safeRight.toFixed(2)}&quot;
                        </span>
                    )}
                </div>
            </div>
        </div>
    );
}
