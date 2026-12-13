"use client";

import { PollType, RaidSeverity, type LeaderboardItemDto, type RaidTelemetryDto } from "@platform/contracts";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState } from "@/Components/Common/States";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/Components/Ui/table";
import { formatNumber } from "@/Lib/Format";
import { cn } from "@/Lib/Utils";

interface CartesianBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
}

interface CartesianPadding {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
}

function generateNiceTicks(min: number, max: number, maxTicks = 5): number[] {
    const range = max - min;
    if (range <= 0 || !Number.isFinite(range)) {
        return [min];
    }

    const roughStep = range / Math.max(1, maxTicks - 1);
    const exponent = Math.floor(Math.log10(roughStep));
    const fraction = roughStep / Math.pow(10, exponent);

    let niceFraction: number;
    if (fraction <= 1.5) {
        niceFraction = 1;
    } else if (fraction <= 3.5) {
        niceFraction = 2;
    } else if (fraction <= 7.5) {
        niceFraction = 5;
    } else {
        niceFraction = 10;
    }

    const step = niceFraction * Math.pow(10, exponent);
    const firstTick = Math.ceil(min / step) * step;
    const lastTick = Math.floor(max / step) * step;

    const ticks: number[] = [];
    const precision = Math.max(0, -exponent + (niceFraction === 1 ? 0 : 1));
    for (let t = firstTick; t <= lastTick + step * 0.5; t += step) {
        ticks.push(Number(t.toFixed(Math.min(precision + 2, 6))));
    }
    return ticks;
}

function formatTickValue(val: number): string {
    if (Math.abs(val) >= 10_000) return `${(val / 1000).toFixed(0)}k`;
    if (Math.abs(val) >= 1_000) return `${(val / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    if (Number.isInteger(val)) return String(val);
    const abs = Math.abs(val);
    if (abs < 0.01) return val.toFixed(3);
    if (abs < 1) return val.toFixed(2);
    return val.toFixed(1).replace(/\.0$/, "");
}

function useContainerDimensions(initialHeight = 300, defaultWidth = 800) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [dimensions, setDimensions] = useState({ width: defaultWidth, height: initialHeight });

    useEffect(() => {
        const el = containerRef.current;
        if (el === null) {
            return;
        }
        const update = (w: number): void => {
            if (w > 0) {
                setDimensions((prev) => (prev.width === w ? prev : { width: w, height: initialHeight }));
            }
        };
        const rect = el.getBoundingClientRect();
        if (rect.width > 0) {
            update(Math.round(rect.width));
        }
        const observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const w = Math.round(entry.contentRect.width);
                if (w > 0) update(w);
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [initialHeight]);

    return { containerRef, width: dimensions.width, height: dimensions.height };
}

function useCartesianZoom({
    width,
    height,
    padding,
    initialBounds,
    maxZoom = 16
}: {
    readonly width: number;
    readonly height: number;
    readonly padding: CartesianPadding;
    readonly initialBounds: CartesianBounds;
    readonly maxZoom?: number;
}) {
    const [bounds, setBounds] = useState<CartesianBounds>(initialBounds);
    const isDraggingRef = useRef(false);
    const dragStartRef = useRef<{ clientX: number; clientY: number; bounds: CartesianBounds }>({
        clientX: 0,
        clientY: 0,
        bounds: initialBounds
    });
    const [mouseDataPos, setMouseDataPos] = useState<{ x: number; y: number } | null>(null);
    const [svgNode, setSvgNode] = useState<SVGSVGElement | null>(null);

    // reset zoom smoothly whenever the underlying round bounds change
    useEffect(() => {
        setBounds(initialBounds);
    }, [initialBounds.minX, initialBounds.maxX, initialBounds.minY, initialBounds.maxY, initialBounds]);

    const plotW = Math.max(1, width - padding.left - padding.right);
    const plotH = Math.max(1, height - padding.top - padding.bottom);

    const projectX = useCallback(
        (val: number): number => padding.left + ((val - bounds.minX) / (bounds.maxX - bounds.minX)) * plotW,
        [bounds.minX, bounds.maxX, padding.left, plotW]
    );
    const projectY = useCallback(
        (val: number): number => height - padding.bottom - ((val - bounds.minY) / (bounds.maxY - bounds.minY)) * plotH,
        [bounds.minY, bounds.maxY, height, padding.bottom, plotH]
    );
    const invertX = useCallback(
        (screenX: number): number => bounds.minX + ((screenX - padding.left) / plotW) * (bounds.maxX - bounds.minX),
        [bounds.minX, bounds.maxX, padding.left, plotW]
    );
    const invertY = useCallback(
        (screenY: number): number => bounds.minY + ((height - padding.bottom - screenY) / plotH) * (bounds.maxY - bounds.minY),
        [bounds.minY, bounds.maxY, height, padding.bottom, plotH]
    );

    const initSpanX = initialBounds.maxX - initialBounds.minX;
    const zoomLevel = Math.max(1, initSpanX / (bounds.maxX - bounds.minX));
    const isZoomed = zoomLevel > 1.02;

    const resetZoom = useCallback((): void => {
        setBounds(initialBounds);
    }, [initialBounds]);

    // WCAG 2.5.7 / 2.1.1: buttons that zoom and pan without wheel or drag
    const zoomBy = useCallback(
        (factor: number): void => {
            setBounds((prev) => {
                const spanX = prev.maxX - prev.minX;
                const spanY = prev.maxY - prev.minY;
                const nextZoom = (initialBounds.maxX - initialBounds.minX) / (spanX / factor);
                if (nextZoom <= 1.01) {
                    return initialBounds;
                }
                if (nextZoom > maxZoom) {
                    return prev;
                }
                const centerX = prev.minX + spanX / 2;
                const centerY = prev.minY + spanY / 2;
                return {
                    minX: centerX - spanX / factor / 2,
                    maxX: centerX + spanX / factor / 2,
                    minY: centerY - spanY / factor / 2,
                    maxY: centerY + spanY / factor / 2
                };
            });
        },
        [initialBounds, maxZoom]
    );
    const panBy = useCallback((fractionX: number, fractionY: number): void => {
        setBounds((prev) => {
            const dx = (prev.maxX - prev.minX) * fractionX;
            const dy = (prev.maxY - prev.minY) * fractionY;
            return { minX: prev.minX + dx, maxX: prev.maxX + dx, minY: prev.minY + dy, maxY: prev.maxY + dy };
        });
    }, []);

    // wheel zoom needs a non-passive listener so scrolling over the svg doesn't scroll the page
    useEffect(() => {
        if (svgNode === null) {
            return;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const rect = svgNode.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * width;
            const svgY = ((e.clientY - rect.top) / rect.height) * height;
            if (svgX < padding.left || svgX > width - padding.right || svgY < padding.top || svgY > height - padding.bottom) {
                return;
            }
            const factor = e.deltaY < 0 ? 1.2 : 0.83;
            setBounds((prev) => {
                const prevSpanX = prev.maxX - prev.minX;
                const prevSpanY = prev.maxY - prev.minY;
                const nextZoom = (initSpanX / prevSpanX) * factor;
                if (nextZoom <= 1.01) {
                    return initialBounds;
                }
                if (nextZoom > maxZoom) {
                    return prev;
                }
                const ratioX = (svgX - padding.left) / plotW;
                const ratioY = (height - padding.bottom - svgY) / plotH;
                const pivotX = prev.minX + ratioX * prevSpanX;
                const pivotY = prev.minY + ratioY * prevSpanY;
                const nextSpanX = prevSpanX / factor;
                const nextSpanY = prevSpanY / factor;
                return {
                    minX: pivotX - ratioX * nextSpanX,
                    maxX: pivotX + (1 - ratioX) * nextSpanX,
                    minY: pivotY - ratioY * nextSpanY,
                    maxY: pivotY + (1 - ratioY) * nextSpanY
                };
            });
        };
        svgNode.addEventListener("wheel", onWheel, { passive: false });
        return () => svgNode.removeEventListener("wheel", onWheel);
    }, [svgNode, width, height, padding.left, padding.right, padding.top, padding.bottom, plotW, plotH, initSpanX, initialBounds, maxZoom]);

    const onMouseDown = (e: React.MouseEvent<SVGSVGElement>): void => {
        if (e.button !== 0) return;
        isDraggingRef.current = true;
        dragStartRef.current = { clientX: e.clientX, clientY: e.clientY, bounds };
    };

    const onMouseMove = (e: React.MouseEvent<SVGSVGElement>): void => {
        if (svgNode !== null) {
            const rect = svgNode.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * width;
            const svgY = ((e.clientY - rect.top) / rect.height) * height;
            if (svgX >= padding.left && svgX <= width - padding.right && svgY >= padding.top && svgY <= height - padding.bottom) {
                setMouseDataPos({ x: invertX(svgX), y: invertY(svgY) });
            } else {
                setMouseDataPos(null);
            }
        }
        if (!isDraggingRef.current || svgNode === null) {
            return;
        }
        const rect = svgNode.getBoundingClientRect();
        const scale = width / rect.width;
        const dx = (e.clientX - dragStartRef.current.clientX) * scale;
        const dy = (e.clientY - dragStartRef.current.clientY) * scale;
        const startSpanX = dragStartRef.current.bounds.maxX - dragStartRef.current.bounds.minX;
        const startSpanY = dragStartRef.current.bounds.maxY - dragStartRef.current.bounds.minY;
        const deltaDataX = -(dx / plotW) * startSpanX;
        const deltaDataY = (dy / plotH) * startSpanY;
        setBounds({
            minX: dragStartRef.current.bounds.minX + deltaDataX,
            maxX: dragStartRef.current.bounds.maxX + deltaDataX,
            minY: dragStartRef.current.bounds.minY + deltaDataY,
            maxY: dragStartRef.current.bounds.maxY + deltaDataY
        });
    };

    const onMouseUp = (): void => {
        isDraggingRef.current = false;
    };

    const onMouseLeave = (): void => {
        isDraggingRef.current = false;
        setMouseDataPos(null);
    };

    return {
        setSvgNode,
        projectX,
        projectY,
        zoomLevel,
        isZoomed,
        resetZoom,
        zoomBy,
        panBy,
        xTicks: generateNiceTicks(bounds.minX, bounds.maxX, 6),
        yTicks: generateNiceTicks(bounds.minY, bounds.maxY, 5),
        mouseDataPos,
        onMouseDown,
        onMouseMove,
        onMouseUp,
        onMouseLeave,
        onDoubleClick: resetZoom
    };
}

function PointChip({
    cx,
    cy,
    label,
    plotRight,
    plotTop,
    selected
}: {
    readonly cx: number;
    readonly cy: number;
    readonly label: string;
    readonly plotRight: number;
    readonly plotTop: number;
    readonly selected: boolean;
}): ReactNode {
    const chipW = label.length * 5.6 + 10;
    const chipH = 14;
    // flip label left/down when near the right or top edges so text never clips against the frame
    const flipLeft = cx + 8 + chipW > plotRight;
    const x = flipLeft ? cx - 8 - chipW : cx + 8;
    const y = cy - chipH - 2 < plotTop ? cy + 5 : cy - chipH - 1;

    return (
        <g className="pointer-events-none select-none">
            <rect
                x={x}
                y={y}
                width={chipW}
                height={chipH}
                rx="3"
                className={cn("transition-colors", selected ? "fill-card stroke-primary/80" : "fill-card/90 stroke-border/70")}
                strokeWidth="0.9"
            />
            <text
                x={x + 5}
                y={y + 10}
                fontSize="8.5"
                className={cn("font-mono", selected ? "fill-foreground font-semibold" : "fill-muted-foreground")}
            >
                {label}
            </text>
        </g>
    );
}

type MarkerShape = "circle" | "diamond" | "triangle-up" | "triangle-down";

/** Severity and direction are shown by shape as well as colour (WCAG 1.4.1). */
const severityMarkers: Readonly<Record<RaidSeverity, { readonly shape: MarkerShape; readonly color: string; readonly label: string }>> = {
    [RaidSeverity.Normal]: { shape: "circle", color: "var(--success)", label: "Normal" },
    [RaidSeverity.Suspicious]: { shape: "diamond", color: "var(--warning)", label: "Suspicious" },
    [RaidSeverity.CriticalRaid]: { shape: "triangle-up", color: "var(--destructive)", label: "Critical" }
};

function markerPath(shape: MarkerShape, cx: number, cy: number, r: number): string {
    switch (shape) {
        case "diamond": {
            const d = r * 1.3;
            return `M${cx} ${cy - d}L${cx + d} ${cy}L${cx} ${cy + d}L${cx - d} ${cy}Z`;
        }
        case "triangle-up": {
            const d = r * 1.4;
            return `M${cx} ${cy - d}L${cx + d} ${cy + d * 0.75}L${cx - d} ${cy + d * 0.75}Z`;
        }
        case "triangle-down": {
            const d = r * 1.4;
            return `M${cx} ${cy + d}L${cx + d} ${cy - d * 0.75}L${cx - d} ${cy - d * 0.75}Z`;
        }
        case "circle":
            return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
    }
}

function Marker({
    shape,
    cx,
    cy,
    r,
    fill,
    fillOpacity,
    stroke,
    strokeWidth
}: {
    readonly shape: MarkerShape;
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly fill: string;
    readonly fillOpacity?: number;
    readonly stroke?: string;
    readonly strokeWidth?: number;
}): ReactNode {
    return <path d={markerPath(shape, cx, cy, r)} fill={fill} fillOpacity={fillOpacity} stroke={stroke} strokeWidth={strokeWidth} />;
}

function LegendMarker({ shape, color }: { readonly shape: MarkerShape; readonly color: string }): ReactNode {
    return (
        <svg viewBox="0 0 12 12" aria-hidden="true" className="size-2.5 shrink-0">
            <Marker shape={shape} cx={6} cy={6} r={4} fill={color} />
        </svg>
    );
}

interface ChartTableColumn {
    readonly label: string;
    readonly numeric?: boolean;
}

/** The plotted values as a table, for anyone who cannot see or point at the chart (WCAG 1.1.1). */
function ChartDataTable({
    caption,
    columns,
    rows
}: {
    readonly caption: string;
    readonly columns: readonly ChartTableColumn[];
    readonly rows: readonly { readonly key: string; readonly cells: readonly ReactNode[] }[];
}): ReactNode {
    return (
        <details className="border-t px-3 py-2 text-xs">
            <summary className="text-muted-foreground hover:text-foreground w-fit cursor-pointer py-1">Show data as a table</summary>
            <div className="mt-2 max-h-80 overflow-auto">
                <Table>
                    <caption className="sr-only">{caption}</caption>
                    <TableHeader>
                        <TableRow>
                            {columns.map((column) => (
                                <TableHead key={column.label} className={cn(column.numeric === true && "text-right")}>
                                    {column.label}
                                </TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map((row) => (
                            <TableRow key={row.key}>
                                {row.cells.map((cell, index) => (
                                    <TableCell
                                        key={columns[index]?.label ?? index}
                                        className={cn(columns[index]?.numeric === true && "text-right font-mono tabular-nums")}
                                    >
                                        {cell}
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
        </details>
    );
}

interface PlotCardProps {
    readonly width: number;
    readonly height: number;
    readonly padding: CartesianPadding;
    readonly xAxisLabel: string;
    readonly yAxisLabel: string;
    readonly headerLeft: ReactNode;
    readonly xTicks: readonly number[];
    readonly yTicks: readonly number[];
    readonly projectX: (val: number) => number;
    readonly projectY: (val: number) => number;
    readonly zoomLevel: number;
    readonly isZoomed: boolean;
    readonly onResetZoom: () => void;
    readonly onZoom: (factor: number) => void;
    readonly onPan: (fractionX: number, fractionY: number) => void;
    readonly setSvgNode: (node: SVGSVGElement | null) => void;
    readonly onMouseDown: (e: React.MouseEvent<SVGSVGElement>) => void;
    readonly onMouseMove: (e: React.MouseEvent<SVGSVGElement>) => void;
    readonly onMouseUp: () => void;
    readonly onMouseLeave: () => void;
    readonly onDoubleClick: () => void;
    readonly activeXCallout?: { readonly x: number; readonly label: string } | null;
    readonly activeYCallout?: { readonly y: number; readonly label: string } | null;
    /** A one-sentence description of what the chart shows, read in place of the drawing. */
    readonly summary: string;
    readonly dataTable: ReactNode;
    readonly children: ReactNode;
}

function ChartButton({
    label,
    icon: Icon,
    disabled = false,
    onClick
}: {
    readonly label: string;
    readonly icon: typeof ZoomIn;
    readonly disabled?: boolean;
    readonly onClick: () => void;
}): ReactNode {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
            className="bg-background text-muted-foreground hover:text-foreground grid size-6 place-items-center rounded border disabled:opacity-50"
        >
            <Icon className="size-3" />
        </button>
    );
}

function CartesianPlotCard({
    width,
    height,
    padding,
    xAxisLabel,
    yAxisLabel,
    headerLeft,
    xTicks,
    yTicks,
    projectX,
    projectY,
    zoomLevel,
    isZoomed,
    onResetZoom,
    onZoom,
    onPan,
    setSvgNode,
    onMouseDown,
    onMouseMove,
    onMouseUp,
    onMouseLeave,
    onDoubleClick,
    activeXCallout,
    activeYCallout,
    summary,
    dataTable,
    children
}: PlotCardProps): ReactNode {
    const clipId = useId();
    const plotW = Math.max(1, width - padding.left - padding.right);
    const plotH = Math.max(1, height - padding.top - padding.bottom);

    return (
        <div className="bg-card overflow-hidden rounded-lg border">
            <div className="bg-muted/20 flex min-h-9 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-3">{headerLeft}</div>
                <div className="flex shrink-0 items-center gap-2">
                    <span className="text-muted-foreground hidden font-mono text-[10px] sm:inline">Scroll to zoom - Drag to pan</span>
                    <div role="group" aria-label="Zoom and pan" className="flex items-center gap-0.5">
                        <ChartButton label="Zoom in" icon={ZoomIn} onClick={() => onZoom(1.5)} />
                        <ChartButton label="Zoom out" icon={ZoomOut} disabled={!isZoomed} onClick={() => onZoom(1 / 1.5)} />
                        {isZoomed && (
                            <>
                                <ChartButton label="Pan left" icon={ArrowLeft} onClick={() => onPan(-0.2, 0)} />
                                <ChartButton label="Pan right" icon={ArrowRight} onClick={() => onPan(0.2, 0)} />
                                <ChartButton label="Pan up" icon={ArrowUp} onClick={() => onPan(0, 0.2)} />
                                <ChartButton label="Pan down" icon={ArrowDown} onClick={() => onPan(0, -0.2)} />
                            </>
                        )}
                    </div>
                    {isZoomed && (
                        <button
                            type="button"
                            onClick={onResetZoom}
                            className="bg-background text-muted-foreground hover:text-foreground flex min-h-6 items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px]"
                        >
                            <RotateCcw className="size-2.5" />
                            <span>{zoomLevel.toFixed(1)}x - Reset</span>
                        </button>
                    )}
                </div>
            </div>

            <div className="p-2">
                <svg
                    ref={setSvgNode}
                    role="img"
                    aria-label={summary}
                    viewBox={`0 0 ${width} ${height}`}
                    onMouseDown={onMouseDown}
                    onMouseMove={onMouseMove}
                    onMouseUp={onMouseUp}
                    onMouseLeave={onMouseLeave}
                    onDoubleClick={onDoubleClick}
                    className={cn("block w-full select-none", isZoomed ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair")}
                >
                    <defs>
                        <clipPath id={clipId}>
                            <rect x={padding.left} y={padding.top} width={plotW} height={plotH} />
                        </clipPath>
                    </defs>

                    <rect x={padding.left} y={padding.top} width={plotW} height={plotH} className="stroke-border/50 fill-none" />

                    <g clipPath={`url(#${clipId})`}>
                        {xTicks.map((tick) => {
                            const x = projectX(tick);
                            return (
                                <line
                                    key={`gx-${tick}`}
                                    x1={x}
                                    y1={padding.top}
                                    x2={x}
                                    y2={height - padding.bottom}
                                    className="stroke-border/20"
                                />
                            );
                        })}
                        {yTicks.map((tick) => {
                            const y = projectY(tick);
                            return (
                                <line
                                    key={`gy-${tick}`}
                                    x1={padding.left}
                                    y1={y}
                                    x2={width - padding.right}
                                    y2={y}
                                    className="stroke-border/20"
                                />
                            );
                        })}
                        {children}
                    </g>

                    {xTicks.map((tick) => {
                        const x = projectX(tick);
                        if (x < padding.left || x > width - padding.right) return null;
                        return (
                            <g key={`tx-${tick}`}>
                                <line
                                    x1={x}
                                    y1={height - padding.bottom}
                                    x2={x}
                                    y2={height - padding.bottom + 4}
                                    className="stroke-muted-foreground/60"
                                />
                                <text
                                    x={x}
                                    y={height - padding.bottom + 15}
                                    fontSize="9"
                                    textAnchor="middle"
                                    className="fill-muted-foreground pointer-events-none font-mono select-none"
                                >
                                    {formatTickValue(tick)}
                                </text>
                            </g>
                        );
                    })}

                    {yTicks.map((tick) => {
                        const y = projectY(tick);
                        if (y < padding.top || y > height - padding.bottom) return null;
                        return (
                            <g key={`ty-${tick}`}>
                                <line x1={padding.left - 4} y1={y} x2={padding.left} y2={y} className="stroke-muted-foreground/60" />
                                <text
                                    x={padding.left - 7}
                                    y={y + 3}
                                    fontSize="9"
                                    textAnchor="end"
                                    className="fill-muted-foreground pointer-events-none font-mono select-none"
                                >
                                    {formatTickValue(tick)}
                                </text>
                            </g>
                        );
                    })}

                    <text
                        x={(padding.left + width - padding.right) / 2}
                        y={height - 8}
                        fontSize="9.5"
                        textAnchor="middle"
                        className="fill-muted-foreground font-mono"
                    >
                        {xAxisLabel}
                    </text>
                    <text
                        x={-(padding.top + height - padding.bottom) / 2}
                        y={16}
                        transform="rotate(-90)"
                        fontSize="9.5"
                        textAnchor="middle"
                        className="fill-muted-foreground font-mono"
                    >
                        {yAxisLabel}
                    </text>

                    {activeXCallout !== undefined && activeXCallout !== null && (
                        <g className="pointer-events-none select-none">
                            <rect
                                x={Math.max(padding.left, Math.min(width - padding.right - 36, activeXCallout.x - 18))}
                                y={height - padding.bottom + 2}
                                width={36}
                                height={13}
                                rx="2"
                                className="fill-primary stroke-primary/30"
                            />
                            <text
                                x={Math.max(padding.left + 18, Math.min(width - padding.right - 18, activeXCallout.x))}
                                y={height - padding.bottom + 11}
                                fontSize="8"
                                textAnchor="middle"
                                className="fill-primary-foreground font-mono font-semibold"
                            >
                                {activeXCallout.label}
                            </text>
                        </g>
                    )}

                    {activeYCallout !== undefined && activeYCallout !== null && (
                        <g className="pointer-events-none select-none">
                            <rect
                                x={padding.left - 40}
                                y={Math.max(padding.top, Math.min(height - padding.bottom - 13, activeYCallout.y - 6.5))}
                                width={36}
                                height={13}
                                rx="2"
                                className="fill-primary stroke-primary/30"
                            />
                            <text
                                x={padding.left - 22}
                                y={Math.max(padding.top + 9.5, Math.min(height - padding.bottom - 3.5, activeYCallout.y + 3))}
                                fontSize="8"
                                textAnchor="middle"
                                className="fill-primary-foreground font-mono font-semibold"
                            >
                                {activeYCallout.label}
                            </text>
                        </g>
                    )}
                </svg>
            </div>
            {dataTable}
        </div>
    );
}

const plotPadding: CartesianPadding = { left: 60, right: 24, top: 20, bottom: 42 };

interface ScatterChartProps {
    readonly telemetryList: readonly RaidTelemetryDto[];
    readonly titleOf?: (entryId: string) => string;
    readonly hoveredEntryId?: string | null;
    readonly onHoverEntryId?: (entryId: string | null) => void;
}

export function ScatterChart({ telemetryList, titleOf, hoveredEntryId, onHoverEntryId }: ScatterChartProps): ReactNode {
    const [localHoverId, setLocalHoverId] = useState<string | null>(null);
    const activeId = hoveredEntryId !== undefined ? hoveredEntryId : localHoverId;
    const setHover = onHoverEntryId ?? setLocalHoverId;

    const { containerRef, width, height } = useContainerDimensions(310);

    const initialBounds = useMemo(() => {
        if (telemetryList.length === 0) {
            return { minX: -1, maxX: 6, minY: 0, maxY: 1 };
        }
        const zValues = telemetryList.map((p) => p.velocityZScore);
        const minZ = Math.min(...zValues, 0);
        const maxZ = Math.max(...zValues, 3);
        return {
            minX: Math.min(-1, Math.floor(minZ - 0.5)),
            maxX: Math.max(6, Math.ceil(maxZ * 1.15)),
            minY: 0,
            maxY: 1
        };
    }, [telemetryList]);

    const {
        setSvgNode,
        projectX,
        projectY,
        zoomLevel,
        isZoomed,
        resetZoom,
        zoomBy,
        panBy,
        xTicks,
        yTicks,
        mouseDataPos,
        onMouseDown,
        onMouseMove,
        onMouseUp,
        onMouseLeave,
        onDoubleClick
    } = useCartesianZoom({ width, height, padding: plotPadding, initialBounds });

    if (telemetryList.length === 0) {
        return <EmptyState title="No raid telemetry recorded yet" />;
    }

    const sorted = [...telemetryList].sort((a, b) => b.compositeScore - a.compositeScore);
    const activeHover = sorted.find((p) => p.entryId === activeId) ?? null;
    const getTitle = (entryId: string): string => (titleOf !== undefined ? titleOf(entryId) : `Entry #${entryId.slice(0, 6)}`);

    const headerLeft =
        activeHover !== null ? (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <LegendMarker shape={severityMarkers[activeHover.severity].shape} color={severityMarkers[activeHover.severity].color} />
                <span className="text-foreground max-w-52 truncate font-semibold">{getTitle(activeHover.entryId)}</span>
                <span className="text-muted-foreground">{severityMarkers[activeHover.severity].label}</span>
                <span className="text-muted-foreground">Z: {formatNumber(activeHover.velocityZScore)}</span>
                <span className="text-muted-foreground">H: {formatNumber(activeHover.rankEntropy, 2)}</span>
                <span className="text-muted-foreground">Skew: {formatNumber(activeHover.skewRatio)}</span>
                <span className="text-muted-foreground">Risk: {formatNumber(activeHover.compositeScore)}</span>
            </div>
        ) : mouseDataPos !== null ? (
            <div className="text-muted-foreground flex items-center gap-2 font-mono text-[11px]">
                <span>Velocity Z: {formatNumber(mouseDataPos.x, 2)}</span>
                <span>-</span>
                <span>Entropy H: {formatNumber(mouseDataPos.y, 2)}</span>
            </div>
        ) : (
            <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-[11px]">
                {Object.values(severityMarkers).map((marker) => (
                    <span key={marker.label} className="inline-flex items-center gap-1.5">
                        <LegendMarker shape={marker.shape} color={marker.color} />
                        {marker.label}
                    </span>
                ))}
                <span className="text-destructive/90 font-mono text-[10px]">Threat zone: Z &gt;= 2.5, H &lt;= 0.35</span>
            </div>
        );

    return (
        <div ref={containerRef} className="w-full">
            <CartesianPlotCard
                width={width}
                height={height}
                padding={plotPadding}
                xAxisLabel="Vote Velocity Z-Score"
                yAxisLabel="Rank Entropy (H)"
                summary={`Scatter plot of vote velocity Z-score against rank entropy for ${sorted.length} entries: ${
                    sorted.filter((p) => p.severity === RaidSeverity.CriticalRaid).length
                } critical, ${sorted.filter((p) => p.severity === RaidSeverity.Suspicious).length} suspicious. The threat zone is Z of 2.5 or more and entropy of 0.35 or less. The same values are in the table below.`}
                dataTable={
                    <ChartDataTable
                        caption="Raid telemetry by entry, highest risk first"
                        columns={[
                            { label: "Rank", numeric: true },
                            { label: "Entry" },
                            { label: "Severity" },
                            { label: "Velocity Z", numeric: true },
                            { label: "Entropy H", numeric: true },
                            { label: "Skew", numeric: true },
                            { label: "Risk", numeric: true }
                        ]}
                        rows={sorted.map((point, index) => ({
                            key: point.id,
                            cells: [
                                index + 1,
                                getTitle(point.entryId),
                                severityMarkers[point.severity].label,
                                formatNumber(point.velocityZScore, 2),
                                formatNumber(point.rankEntropy, 2),
                                formatNumber(point.skewRatio),
                                formatNumber(point.compositeScore)
                            ]
                        }))}
                    />
                }
                headerLeft={headerLeft}
                xTicks={xTicks}
                yTicks={yTicks}
                projectX={projectX}
                projectY={projectY}
                zoomLevel={zoomLevel}
                isZoomed={isZoomed}
                onResetZoom={resetZoom}
                onZoom={zoomBy}
                onPan={panBy}
                setSvgNode={setSvgNode}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseLeave}
                onDoubleClick={onDoubleClick}
                activeXCallout={
                    activeHover === null
                        ? null
                        : { x: projectX(activeHover.velocityZScore), label: formatNumber(activeHover.velocityZScore, 2) }
                }
                activeYCallout={
                    activeHover === null ? null : { y: projectY(activeHover.rankEntropy), label: formatNumber(activeHover.rankEntropy, 2) }
                }
            >
                <g>
                    <rect
                        x={projectX(2.5)}
                        y={projectY(0.35)}
                        width={Math.max(0, projectX(100) - projectX(2.5))}
                        height={Math.max(0, projectY(-50) - projectY(0.35))}
                        className="fill-destructive/12 stroke-destructive/40"
                        strokeDasharray="4 4"
                    />
                    <text
                        x={Math.max(plotPadding.left + 8, projectX(2.5) + 6)}
                        y={Math.min(height - plotPadding.bottom - 8, Math.max(plotPadding.top + 14, projectY(0.35) + 14))}
                        fontSize="8.5"
                        className="fill-destructive pointer-events-none font-mono font-medium select-none"
                    >
                        THREAT ZONE
                    </text>
                </g>

                {activeHover !== null && (
                    <g>
                        <line
                            x1={plotPadding.left}
                            y1={projectY(activeHover.rankEntropy)}
                            x2={width - plotPadding.right}
                            y2={projectY(activeHover.rankEntropy)}
                            className="stroke-primary/45"
                            strokeDasharray="2 2"
                        />
                        <line
                            x1={projectX(activeHover.velocityZScore)}
                            y1={plotPadding.top}
                            x2={projectX(activeHover.velocityZScore)}
                            y2={height - plotPadding.bottom}
                            className="stroke-primary/45"
                            strokeDasharray="2 2"
                        />
                    </g>
                )}

                {sorted.map((point, idx) => {
                    const cx = projectX(point.velocityZScore);
                    const cy = projectY(point.rankEntropy);
                    const isSelected = activeHover?.entryId === point.entryId;
                    const { shape, color: fillColor } = severityMarkers[point.severity];
                    const showChip = sorted.length <= 10 || isSelected;
                    const chipLabel = `#${idx + 1} ${getTitle(point.entryId).slice(0, 14)}`;

                    return (
                        <g
                            key={point.id}
                            onMouseEnter={() => setHover(point.entryId)}
                            onMouseLeave={() => setHover(null)}
                            onClick={(e) => {
                                e.stopPropagation();
                                setHover(point.entryId);
                            }}
                            className="cursor-pointer"
                        >
                            {isSelected && <circle cx={cx} cy={cy} r={10} fill={fillColor} fillOpacity={0.22} />}
                            <Marker
                                shape={shape}
                                cx={cx}
                                cy={cy}
                                r={isSelected ? 6 : 4.5}
                                fill={fillColor}
                                stroke="var(--background)"
                                strokeWidth={isSelected ? 2 : 1.5}
                            />
                            {showChip && (
                                <PointChip
                                    cx={cx}
                                    cy={cy}
                                    label={chipLabel}
                                    plotRight={width - plotPadding.right}
                                    plotTop={plotPadding.top}
                                    selected={isSelected}
                                />
                            )}
                        </g>
                    );
                })}
            </CartesianPlotCard>
        </div>
    );
}

interface ShrinkageChartProps {
    readonly items: readonly LeaderboardItemDto[];
    readonly hoveredEntryId?: string | null;
    readonly onHoverEntryId?: (entryId: string | null) => void;
}

export function ShrinkageChart({ items, hoveredEntryId, onHoverEntryId }: ShrinkageChartProps): ReactNode {
    const [localHoverId, setLocalHoverId] = useState<string | null>(null);
    const activeId = hoveredEntryId !== undefined ? hoveredEntryId : localHoverId;
    const setHover = onHoverEntryId ?? setLocalHoverId;

    const { containerRef, width, height } = useContainerDimensions(290);

    const maxVal = useMemo(() => {
        if (items.length === 0) return 10;
        const scores = items.flatMap((i) => [i.rawScore, i.regularizedTotalScore ?? i.rawScore]);
        return Math.max(10, ...scores) * 1.15;
    }, [items]);

    const initialBounds = useMemo(() => ({ minX: 0, maxX: maxVal, minY: 0, maxY: maxVal }), [maxVal]);
    const {
        setSvgNode,
        projectX,
        projectY,
        zoomLevel,
        isZoomed,
        resetZoom,
        zoomBy,
        panBy,
        xTicks,
        yTicks,
        mouseDataPos,
        onMouseDown,
        onMouseMove,
        onMouseUp,
        onMouseLeave,
        onDoubleClick
    } = useCartesianZoom({ width, height, padding: plotPadding, initialBounds });

    if (items.length === 0) {
        return <EmptyState title="No entries to evaluate" />;
    }

    const activeItem = items.find((i) => i.entryId === activeId) ?? null;
    const activeReg = activeItem !== null ? (activeItem.regularizedTotalScore ?? activeItem.rawScore) : null;
    const activeDelta = activeItem !== null && activeReg !== null ? activeReg - activeItem.rawScore : null;

    const headerLeft =
        activeItem !== null && activeReg !== null ? (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <LegendMarker
                    shape={activeReg >= activeItem.rawScore ? "triangle-up" : "triangle-down"}
                    color={activeReg >= activeItem.rawScore ? "var(--success)" : "var(--warning)"}
                />
                <span className="text-foreground max-w-52 truncate font-semibold">{activeItem.title}</span>
                <span className="text-muted-foreground">Raw: {formatNumber(activeItem.rawScore)} pts</span>
                <span className="text-muted-foreground">Reg: {formatNumber(activeReg)} pts</span>
                {activeDelta !== null && (
                    <span className={activeDelta >= 0 ? "text-success" : "text-warning"}>
                        Delta: {activeDelta >= 0 ? "+" : ""}
                        {formatNumber(activeDelta)}
                    </span>
                )}
            </div>
        ) : mouseDataPos !== null ? (
            <div className="text-muted-foreground flex items-center gap-2 font-mono text-[11px]">
                <span>Raw: {formatNumber(mouseDataPos.x, 1)}</span>
                <span>-</span>
                <span>Reg: {formatNumber(mouseDataPos.y, 1)}</span>
            </div>
        ) : (
            <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-[11px]">
                <span className="font-mono">Dashed diagonal: unshifted parity (y = x)</span>
                <span className="inline-flex items-center gap-1.5">
                    <LegendMarker shape="triangle-up" color="var(--success)" />
                    Lifted toward prior
                </span>
                <span className="inline-flex items-center gap-1.5">
                    <LegendMarker shape="triangle-down" color="var(--warning)" />
                    Shrunk toward prior
                </span>
            </div>
        );

    return (
        <div ref={containerRef} className="w-full">
            <CartesianPlotCard
                width={width}
                height={height}
                padding={plotPadding}
                xAxisLabel="Raw Total Score (Points)"
                yAxisLabel="Bayesian Regularized Score"
                summary={`Scatter plot of raw score against Bayesian regularized score for ${items.length} entries: ${
                    items.filter((i) => (i.regularizedTotalScore ?? i.rawScore) >= i.rawScore).length
                } lifted toward the prior, ${
                    items.filter((i) => (i.regularizedTotalScore ?? i.rawScore) < i.rawScore).length
                } shrunk. The same values are in the table below.`}
                dataTable={
                    <ChartDataTable
                        caption="Raw and regularized scores by entry"
                        columns={[
                            { label: "Position", numeric: true },
                            { label: "Entry" },
                            { label: "Raw", numeric: true },
                            { label: "Regularized", numeric: true },
                            { label: "Change", numeric: true }
                        ]}
                        rows={items.map((item) => {
                            const regularized = item.regularizedTotalScore ?? item.rawScore;
                            const change = regularized - item.rawScore;
                            return {
                                key: item.entryId,
                                cells: [
                                    item.position,
                                    item.title,
                                    formatNumber(item.rawScore),
                                    formatNumber(regularized),
                                    `${change >= 0 ? "+" : ""}${formatNumber(change)}`
                                ]
                            };
                        })}
                    />
                }
                headerLeft={headerLeft}
                xTicks={xTicks}
                yTicks={yTicks}
                projectX={projectX}
                projectY={projectY}
                zoomLevel={zoomLevel}
                isZoomed={isZoomed}
                onResetZoom={resetZoom}
                onZoom={zoomBy}
                onPan={panBy}
                setSvgNode={setSvgNode}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseLeave}
                onDoubleClick={onDoubleClick}
                activeXCallout={
                    activeItem === null ? null : { x: projectX(activeItem.rawScore), label: formatNumber(activeItem.rawScore, 1) }
                }
                activeYCallout={activeReg === null ? null : { y: projectY(activeReg), label: formatNumber(activeReg, 1) }}
            >
                <line
                    x1={projectX(-maxVal)}
                    y1={projectY(-maxVal)}
                    x2={projectX(maxVal * 100)}
                    y2={projectY(maxVal * 100)}
                    className="stroke-muted-foreground/40"
                    strokeDasharray="3 3"
                />

                {activeItem !== null && activeReg !== null && (
                    <g>
                        <line
                            x1={plotPadding.left}
                            y1={projectY(activeReg)}
                            x2={width - plotPadding.right}
                            y2={projectY(activeReg)}
                            className="stroke-primary/45"
                            strokeDasharray="2 2"
                        />
                        <line
                            x1={projectX(activeItem.rawScore)}
                            y1={plotPadding.top}
                            x2={projectX(activeItem.rawScore)}
                            y2={height - plotPadding.bottom}
                            className="stroke-primary/45"
                            strokeDasharray="2 2"
                        />
                    </g>
                )}

                {items.map((datum) => {
                    const raw = datum.rawScore;
                    const reg = datum.regularizedTotalScore ?? datum.rawScore;
                    const px = projectX(raw);
                    const py = projectY(reg);
                    const parityPy = projectY(raw);
                    const lifted = reg >= raw;
                    const color = lifted ? "var(--success)" : "var(--warning)";
                    const isSelected = activeId === datum.entryId;
                    const showChip = items.length <= 12 || isSelected;
                    const chipLabel = `#${datum.position} ${datum.title.slice(0, 14)}`;

                    return (
                        <g
                            key={datum.entryId}
                            onMouseEnter={() => setHover(datum.entryId)}
                            onMouseLeave={() => setHover(null)}
                            onClick={(e) => {
                                e.stopPropagation();
                                setHover(datum.entryId);
                            }}
                            className="cursor-pointer"
                        >
                            <line
                                x1={px}
                                y1={parityPy}
                                x2={px}
                                y2={py}
                                stroke={color}
                                strokeWidth={isSelected ? 2 : 1.2}
                                strokeDasharray="2 2"
                                opacity={isSelected ? 1 : 0.65}
                            />
                            {isSelected && <circle cx={px} cy={py} r={10} fill={color} fillOpacity={0.2} />}
                            <Marker
                                shape={lifted ? "triangle-up" : "triangle-down"}
                                cx={px}
                                cy={py}
                                r={isSelected ? 6 : 4.5}
                                fill={color}
                                stroke="var(--background)"
                                strokeWidth={isSelected ? 2 : 1.5}
                            />
                            {showChip && (
                                <PointChip
                                    cx={px}
                                    cy={py}
                                    label={chipLabel}
                                    plotRight={width - plotPadding.right}
                                    plotTop={plotPadding.top}
                                    selected={isSelected}
                                />
                            )}
                        </g>
                    );
                })}
            </CartesianPlotCard>
        </div>
    );
}

export interface InvarianceSummaryProps {
    readonly items: readonly LeaderboardItemDto[];
    readonly pollType: PollType;
    readonly totalBallots: number;
    readonly totalPoints: number;
    readonly isConserved: boolean;
}

export function InvarianceSummary({ items, pollType, totalBallots, totalPoints, isConserved }: InvarianceSummaryProps): ReactNode {
    const [hoveredEntryId, setHoveredEntryId] = useState<string | null>(null);
    const hasRegularization = pollType === PollType.RankedChoice && items.some((i) => i.regularizedTotalScore !== null);

    const regularizedRanks = [...items]
        .sort((a, b) => (b.regularizedTotalScore ?? b.rawScore) - (a.regularizedTotalScore ?? a.rawScore))
        .map((item, index) => ({ entryId: item.entryId, regRank: index + 1 }));
    const regRankMap = new Map(regularizedRanks.map((r) => [r.entryId, r.regRank]));

    const maxShift = items.reduce((max, item) => {
        const regRank = regRankMap.get(item.entryId) ?? item.position;
        return Math.max(max, Math.abs(item.position - regRank));
    }, 0);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="bg-card rounded-lg border p-3">
                    <p className="text-muted-foreground text-[11px]">Point Conservation</p>
                    <p className="mt-1 font-mono text-sm font-semibold">
                        {isConserved ? (
                            <span className="text-success">Invariant Preserved</span>
                        ) : (
                            <span className="text-destructive">Mismatch</span>
                        )}
                    </p>
                </div>
                <div className="bg-card rounded-lg border p-3">
                    <p className="text-muted-foreground text-[11px]">Total Ballots / Points</p>
                    <p className="mt-1 font-mono text-sm font-semibold tabular-nums">
                        {totalBallots} / {formatNumber(totalPoints)}
                    </p>
                </div>
                <div className="bg-card rounded-lg border p-3">
                    <p className="text-muted-foreground text-[11px]">Bayesian Prior Weight</p>
                    <p className="mt-1 font-mono text-sm font-semibold">{hasRegularization ? "K = 30" : "N/A (Binary)"}</p>
                </div>
                <div className="bg-card rounded-lg border p-3">
                    <p className="text-muted-foreground text-[11px]">Max Rank Shift</p>
                    <p className="mt-1 font-mono text-sm font-semibold">
                        {!hasRegularization ? "0 ranks" : maxShift === 0 ? "0 ranks (stable)" : `+/-${maxShift} ranks`}
                    </p>
                </div>
            </div>

            {hasRegularization && <ShrinkageChart items={items} hoveredEntryId={hoveredEntryId} onHoverEntryId={setHoveredEntryId} />}

            <div className="overflow-x-auto rounded-lg border">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Entry</TableHead>
                            <TableHead className="text-right">Raw Rank</TableHead>
                            {hasRegularization && <TableHead className="text-right">Reg. Rank</TableHead>}
                            <TableHead className="text-right">Raw Points</TableHead>
                            {hasRegularization && <TableHead className="text-right">Regularized Score</TableHead>}
                            {hasRegularization && <TableHead className="text-right">Delta</TableHead>}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {items.map((item) => {
                            const regRank = regRankMap.get(item.entryId) ?? item.position;
                            const regScore = item.regularizedTotalScore ?? item.rawScore;
                            const deltaScore = regScore - item.rawScore;
                            const isHovered = hoveredEntryId === item.entryId;

                            return (
                                <TableRow
                                    key={item.entryId}
                                    onMouseEnter={() => hasRegularization && setHoveredEntryId(item.entryId)}
                                    onMouseLeave={() => hasRegularization && setHoveredEntryId(null)}
                                    className={cn(hasRegularization && "cursor-pointer", isHovered && "bg-muted/60")}
                                >
                                    <TableCell className="max-w-56 truncate font-medium">{item.title}</TableCell>
                                    <TableCell className="text-right font-mono tabular-nums">#{item.position}</TableCell>
                                    {hasRegularization && <TableCell className="text-right font-mono tabular-nums">#{regRank}</TableCell>}
                                    <TableCell className="text-right font-mono tabular-nums">{formatNumber(item.rawScore)}</TableCell>
                                    {hasRegularization && (
                                        <TableCell className="text-right font-mono tabular-nums">{formatNumber(regScore)}</TableCell>
                                    )}
                                    {hasRegularization && (
                                        <TableCell className="text-right font-mono tabular-nums">
                                            <span className={deltaScore >= 0 ? "text-success" : "text-warning"}>
                                                {deltaScore >= 0 ? "+" : ""}
                                                {formatNumber(deltaScore)}
                                            </span>
                                        </TableCell>
                                    )}
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}
