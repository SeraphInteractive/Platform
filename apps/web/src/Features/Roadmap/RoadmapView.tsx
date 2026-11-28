"use client";

import { Role, type PipelineProgressDto } from "@platform/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { platformApi, type PipelineUpdateInput } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { ConfirmButton } from "@/Components/Common/ConfirmButton";
import { PageHeader } from "@/Components/Common/PageHeader";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { ErrorState, LoadingRows } from "@/Components/Common/States";
import { Badge } from "@/Components/Ui/badge";
import { Button } from "@/Components/Ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/Components/Ui/card";
import { Label } from "@/Components/Ui/label";
import { Progress } from "@/Components/Ui/progress";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/Components/Ui/select";
import { useSession } from "@/Hooks/UseSession";
import { pipelinePhases, pipelineSteps, progressPercentFor } from "@/Lib/Pipeline";
import { hasAtLeast } from "@/Lib/Roles";
import { cn } from "@/Lib/Utils";
import { AdvancementNode, type AdvancementState } from "./AdvancementNode";
import { frameSpritePath, rootVisual, visualForStep } from "./RoadmapIcons";

const LINE_LIT = "bg-[#e4ecf4]";
const LINE_DIM = "bg-[#2c4057]";

export function PipelineSummary({ progress }: { readonly progress: PipelineProgressDto }): ReactNode {
    return (
        <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-4">
                <p className="min-w-0 truncate text-sm font-medium text-foreground">{progress.stepTitle}</p>
                <span className="shrink-0 font-mono text-sm tabular-nums">{Math.round(progress.progressPercent)}%</span>
            </div>
            <Progress value={progress.progressPercent} aria-label="Overall production progress" />
            <p className="text-muted-foreground text-xs">{progress.phaseTitle}</p>
        </div>
    );
}

function buildUpdatePayload(stepIndex: number, currentIndex: number, currentPhase: number): PipelineUpdateInput | null {
    const step = pipelineSteps[stepIndex];
    if (step === undefined) {
        return null;
    }
    return {
        stepIndex: step.index,
        stepId: step.id,
        stepTitle: step.title,
        phaseNumber: step.phaseNumber,
        phaseTitle: step.phaseTitle,
        progressPercent: progressPercentFor(step.index),
        isPhaseTransition: step.phaseNumber !== currentPhase && step.index > currentIndex
    };
}

function UpdateProgress({ progress }: { readonly progress: PipelineProgressDto }): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState(String(progress.stepIndex));
    const step = pipelineSteps[Number(selected)];
    const currentPhase = pipelineSteps[progress.stepIndex]?.phaseNumber ?? progress.phaseNumber;
    const update = useMutation({
        mutationFn: (input: PipelineUpdateInput) => platformApi.updatePipeline(input),
        onSuccess: (updated) => {
            queryClient.setQueryData(queryKeys.pipeline, updated);
            toast.success(`The roadmap now shows ${updated.stepTitle}.`);
        }
    });
    if (!hasAtLeast(user, Role.Supervisor) || step === undefined) {
        return null;
    }
    const isPhaseTransition = step.phaseNumber !== currentPhase && step.index > progress.stepIndex;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">Move the roadmap</CardTitle>
                <CardDescription>Supervisors only. Every move is announced in the Discord announcements channel.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-2">
                    <Label htmlFor="roadmap-step">Current milestone</Label>
                    <Select value={selected} onValueChange={setSelected}>
                        <SelectTrigger id="roadmap-step" className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {pipelinePhases.map((phase) => (
                                <SelectGroup key={phase.number}>
                                    <SelectLabel>{phase.title}</SelectLabel>
                                    {pipelineSteps
                                        .filter((item) => item.phaseNumber === phase.number)
                                        .map((item) => (
                                            <SelectItem key={item.id} value={String(item.index)}>
                                                {item.title}
                                            </SelectItem>
                                        ))}
                                </SelectGroup>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <ConfirmButton
                    title={`Move to ${step.title}?`}
                    description={
                        isPhaseTransition
                            ? `This unlocks ${step.phaseTitle} and pings the announcements channel with a phase unlock.`
                            : "The public roadmap updates and a short progress note is posted on Discord."
                    }
                    confirmLabel="Move roadmap"
                    variant="default"
                    disabled={update.isPending || step.index === progress.stepIndex}
                    onConfirm={() => {
                        const payload = buildUpdatePayload(step.index, progress.stepIndex, currentPhase);
                        if (payload !== null) {
                            update.mutate(payload);
                        }
                    }}
                >
                    Move roadmap
                </ConfirmButton>
            </CardContent>
        </Card>
    );
}

function stepStateFor(stepIndex: number, currentIndex: number): AdvancementState {
    if (stepIndex < currentIndex) {
        return "done";
    }
    if (stepIndex === currentIndex) {
        return "current";
    }
    return "upcoming";
}

function AdvancementBoard({ progress }: { readonly progress: PipelineProgressDto }): ReactNode {
    const { user } = useSession();
    const queryClient = useQueryClient();
    const [selectedIndex, setSelectedIndex] = useState(progress.stepIndex);

    // keep inspector locked to live milestone after supervisor updates
    useEffect(() => {
        setSelectedIndex(progress.stepIndex);
    }, [progress.stepIndex]);

    const moveRoadmap = useMutation({
        mutationFn: (input: PipelineUpdateInput) => platformApi.updatePipeline(input),
        onSuccess: (updated) => {
            queryClient.setQueryData(queryKeys.pipeline, updated);
            toast.success(`The roadmap now shows ${updated.stepTitle}.`);
        }
    });

    const currentIndex = progress.stepIndex;
    const currentPhaseNumber = pipelineSteps[currentIndex]?.phaseNumber ?? progress.phaseNumber;
    const selectedStep = pipelineSteps[selectedIndex] ?? pipelineSteps[currentIndex] ?? pipelineSteps[0]!;
    const selectedVisual = visualForStep(selectedStep.id);
    const selectedState = stepStateFor(selectedStep.index, currentIndex);
    const isSelectedObtained = selectedState !== "upcoming";
    const isSupervisor = hasAtLeast(user, Role.Supervisor);
    const isPhaseTransition = selectedStep.phaseNumber !== currentPhaseNumber && selectedStep.index > currentIndex;

    return (
        <div className="bezel overflow-visible rounded-md border border-border bg-[#0a131d] bg-linear-to-b from-[#0a131d] via-[#0a131d] to-[#0f1324] text-zinc-100">
            {/* top status strip */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/10 bg-[#0e1927] px-3.5 py-3 sm:px-6">
                <div className="flex items-center gap-2.5">
                    <span className="text-xs font-semibold tracking-wider text-zinc-200 uppercase">Production Advancements</span>
                    <span className="rounded border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-[11px] text-zinc-300 tabular-nums">
                        {Math.min(pipelineSteps.length, currentIndex + 1)} / {pipelineSteps.length}
                    </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-zinc-400 sm:gap-4">
                    <span className="flex items-center gap-1.5">
                        <span className="inline-block size-2.5 border border-black bg-[#b5891c]" aria-hidden="true" />
                        Completed
                    </span>
                    <span className="flex items-center gap-1.5">
                        <span className="border-primary bg-[#b5891c] inline-block size-2.5 border-2" aria-hidden="true" />
                        Current
                    </span>
                    <span className="flex items-center gap-1.5">
                        <span className="inline-block size-2.5 border border-black bg-[#555163]" aria-hidden="true" />
                        Upcoming
                    </span>
                </div>
            </div>

            {/* dark obsidian tree viewport */}
            <div className="px-3 py-5 sm:px-6 sm:py-7">
                <div className="mx-auto flex w-fit max-w-full flex-col">
                    {pipelinePhases.map((phase, phaseIdx) => {
                        const steps = pipelineSteps.filter((step) => step.phaseNumber === phase.number);
                        const firstIndex = steps[0]?.index ?? 0;
                        const lastIndex = steps.at(-1)?.index ?? 0;
                        const isPhaseReached = firstIndex <= currentIndex;
                        const isPhaseDone = currentIndex > lastIndex;
                        const isPhaseActive = !isPhaseDone && isPhaseReached;

                        const nextPhase = pipelinePhases[phaseIdx + 1];
                        const nextPhaseFirstIndex = nextPhase
                            ? (pipelineSteps.find((s) => s.phaseNumber === nextPhase.number)?.index ?? Infinity)
                            : Infinity;
                        const isNextPhaseReached = nextPhaseFirstIndex <= currentIndex;
                        const doneCount = steps.filter((s) => s.index < currentIndex).length;
                        const cleanPhaseTitle = phase.title.replace(/^Phase \d+: /u, "");

                        return (
                            <section key={phase.number} aria-label={phase.title} className="flex flex-col">
                                {/* band a: phase label aligned above horizontal step branch */}
                                <div className="flex items-stretch">
                                    <div className="hidden w-[68px] shrink-0 md:block" aria-hidden="true" />
                                    <div className="relative w-4 shrink-0 sm:w-7" aria-hidden="true">
                                        {phaseIdx > 0 && (
                                            <>
                                                <div className="absolute inset-y-0 left-1/2 w-[4px] -translate-x-1/2 bg-black" />
                                                <div
                                                    className={cn(
                                                        "absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2",
                                                        isPhaseReached ? LINE_LIT : LINE_DIM
                                                    )}
                                                />
                                            </>
                                        )}
                                    </div>
                                    <div
                                        className={cn(
                                            "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 pb-1.5 pl-1.5 sm:flex-nowrap sm:pl-3",
                                            phaseIdx > 0 && "pt-4 sm:pt-5"
                                        )}
                                    >
                                        <span className="font-mono text-[11px] text-zinc-400">0{phase.number}</span>
                                        <h2 className="min-w-0 text-xs leading-tight font-semibold text-zinc-200 sm:truncate sm:text-[13px]">
                                            {cleanPhaseTitle}
                                        </h2>
                                        <span
                                            className={cn(
                                                "font-mono text-[10px]",
                                                isPhaseActive ? "text-primary" : isPhaseDone ? "text-amber-300/85" : "text-zinc-500"
                                            )}
                                        >
                                            {isPhaseDone
                                                ? `${steps.length}/${steps.length}`
                                                : isPhaseActive
                                                  ? `${doneCount}/${steps.length}`
                                                  : "Locked"}
                                        </span>
                                    </div>
                                </div>

                                {/* band b: trunk junction + root (phase 0) + horizontal milestone chain */}
                                <div className="flex min-h-9 items-center sm:min-h-[52px]">
                                    {/* far left root plate anchored to phase 0 row */}
                                    {phaseIdx === 0 ? (
                                        <div className="hidden w-[68px] shrink-0 items-center md:flex">
                                            <AdvancementNode
                                                icon={rootVisual.icon}
                                                itemLabel={rootVisual.itemLabel}
                                                frameKind={rootVisual.frame}
                                                state="root"
                                                title="Project Stairway"
                                                description="Full film pipeline, from story pitch to YouTube premiere."
                                                isSelected={false}
                                                tooltipSide="bottom"
                                                tooltipAlign="left"
                                                onSelect={() => setSelectedIndex(currentIndex)}
                                            />
                                            <div aria-hidden="true" className={cn("h-[4px] flex-1 border-y border-black/90", LINE_LIT)} />
                                        </div>
                                    ) : (
                                        <div className="hidden w-[68px] shrink-0 md:block" aria-hidden="true" />
                                    )}

                                    {/* vertical trunk & branch arm gutter: black outline under 2px fill prevents seams at junctions */}
                                    <div className="relative w-4 shrink-0 self-stretch sm:w-7" aria-hidden="true">
                                        {phaseIdx > 0 && (
                                            <div className="absolute top-0 left-1/2 h-[calc(50%+2px)] w-[4px] -translate-x-1/2 bg-black" />
                                        )}
                                        {phaseIdx < pipelinePhases.length - 1 && (
                                            <div className="absolute bottom-0 left-1/2 h-[calc(50%+2px)] w-[4px] -translate-x-1/2 bg-black" />
                                        )}
                                        <div
                                            className={cn(
                                                "absolute top-1/2 right-0 h-[4px] -translate-y-1/2 bg-black",
                                                phaseIdx === 0 ? "left-1/2 md:left-0" : "left-1/2"
                                            )}
                                        />

                                        {phaseIdx > 0 && (
                                            <div
                                                className={cn(
                                                    "absolute top-0 left-1/2 h-[calc(50%+1px)] w-[2px] -translate-x-1/2",
                                                    isPhaseReached ? LINE_LIT : LINE_DIM
                                                )}
                                            />
                                        )}
                                        {phaseIdx < pipelinePhases.length - 1 && (
                                            <div
                                                className={cn(
                                                    "absolute bottom-0 left-1/2 h-[calc(50%+1px)] w-[2px] -translate-x-1/2",
                                                    isNextPhaseReached ? LINE_LIT : LINE_DIM
                                                )}
                                            />
                                        )}
                                        <div
                                            className={cn(
                                                "absolute top-1/2 right-0 h-[2px] -translate-y-1/2",
                                                phaseIdx === 0 ? "left-1/2 md:left-0" : "left-1/2",
                                                isPhaseReached ? LINE_LIT : LINE_DIM
                                            )}
                                        />
                                    </div>

                                    {/* horizontal chain of advancement plates */}
                                    <ol className="no-scrollbar -my-2 flex min-w-0 flex-1 items-center overflow-x-auto px-1.5 py-2 md:overflow-visible md:px-0">
                                        {steps.map((step, stepIdx) => {
                                            const visual = visualForStep(step.id);
                                            const state = stepStateFor(step.index, currentIndex);
                                            const isEdgeLit = step.index <= currentIndex;
                                            const tooltipAlign = stepIdx === 0 ? "left" : stepIdx >= steps.length - 2 ? "right" : "center";

                                            return (
                                                <li key={step.id} className="flex shrink-0 items-center">
                                                    {stepIdx > 0 && (
                                                        <div
                                                            aria-hidden="true"
                                                            className={cn(
                                                                "h-[4px] w-1.5 shrink-0 border-y border-black/90 sm:w-4 md:w-5",
                                                                isEdgeLit ? LINE_LIT : LINE_DIM
                                                            )}
                                                        />
                                                    )}
                                                    <AdvancementNode
                                                        icon={visual.icon}
                                                        itemLabel={visual.itemLabel}
                                                        frameKind={visual.frame}
                                                        state={state}
                                                        title={step.title}
                                                        description={step.description}
                                                        isSelected={selectedIndex === step.index}
                                                        tooltipSide={phase.number >= 5 ? "top" : "bottom"}
                                                        tooltipAlign={tooltipAlign}
                                                        onSelect={() => setSelectedIndex(step.index)}
                                                    />
                                                </li>
                                            );
                                        })}
                                    </ol>
                                </div>
                            </section>
                        );
                    })}
                </div>
            </div>

            {/* bottom milestone inspector bar */}
            <div className="flex flex-col gap-4 border-t border-white/10 bg-[#0e1927] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div className="flex min-w-0 items-start gap-3.5 sm:items-center">
                    <div className="relative flex size-12 shrink-0 items-center justify-center">
                        <img
                            src={frameSpritePath(selectedVisual.frame, isSelectedObtained)}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                            className={cn(
                                "pointer-events-none absolute inset-0 size-full [image-rendering:pixelated]",
                                !isSelectedObtained && "brightness-[0.44] contrast-110"
                            )}
                        />
                        <img
                            src={selectedVisual.icon}
                            alt={selectedVisual.itemLabel}
                            draggable={false}
                            className={cn(
                                "relative z-10 size-7 object-contain [image-rendering:pixelated]",
                                isSelectedObtained ? "drop-shadow-[1px_1px_0_rgba(0,0,0,0.65)]" : "opacity-65 grayscale-[35%]"
                            )}
                        />
                    </div>

                    <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-zinc-100">{selectedStep.title}</h3>
                            <Badge
                                variant={selectedState === "current" ? "default" : "outline"}
                                className={cn(
                                    "text-[10px] font-normal",
                                    selectedState === "done" && "border-amber-400/30 bg-amber-500/10 text-amber-300",
                                    selectedState === "upcoming" && "border-white/15 text-zinc-400"
                                )}
                            >
                                {selectedState === "done" ? "Completed" : selectedState === "current" ? "In progress" : "Upcoming"}
                            </Badge>
                        </div>
                        <p className="text-xs leading-relaxed text-zinc-300">{selectedStep.description}</p>
                        <p className="text-[11px] text-zinc-500">{selectedStep.phaseTitle}</p>
                    </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {selectedIndex !== currentIndex && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-zinc-300 hover:bg-white/10 hover:text-white"
                            onClick={() => setSelectedIndex(currentIndex)}
                        >
                            <RotateCcw className="size-3.5" />
                            Focus current
                        </Button>
                    )}

                    {isSupervisor && selectedIndex !== currentIndex && (
                        <ConfirmButton
                            title={`Move roadmap to ${selectedStep.title}?`}
                            description={
                                isPhaseTransition
                                    ? `This unlocks ${selectedStep.phaseTitle} and pings the announcements channel with a phase unlock.`
                                    : "The public roadmap updates and a short progress note is posted on Discord."
                            }
                            confirmLabel="Move roadmap"
                            variant="default"
                            disabled={moveRoadmap.isPending}
                            onConfirm={() => {
                                const payload = buildUpdatePayload(selectedStep.index, currentIndex, currentPhaseNumber);
                                if (payload !== null) {
                                    moveRoadmap.mutate(payload);
                                }
                            }}
                        >
                            Move here
                        </ConfirmButton>
                    )}
                </div>
            </div>
        </div>
    );
}

export function RoadmapView(): ReactNode {
    const { user, isLoading } = useSession();
    const pipeline = useQuery({ queryKey: queryKeys.pipeline, queryFn: () => platformApi.pipeline() });

    return (
        <>
            <PageHeader title="Roadmap" />
            {pipeline.isPending ? (
                <LoadingRows rows={6} />
            ) : pipeline.isError ? (
                <ErrorState error={pipeline.error} onRetry={() => void pipeline.refetch()} />
            ) : (
                <div className="space-y-6">
                    <Card>
                        <CardContent className="space-y-2">
                            <PipelineSummary progress={pipeline.data} />
                            {pipeline.data.updatedAt !== null && (
                                <p className="text-muted-foreground text-xs">
                                    Updated <RelativeTime value={pipeline.data.updatedAt} />
                                </p>
                            )}
                        </CardContent>
                    </Card>

                    <AdvancementBoard progress={pipeline.data} />

                    {!isLoading && hasAtLeast(user, Role.Supervisor) && (
                        <UpdateProgress key={pipeline.data.stepIndex} progress={pipeline.data} />
                    )}
                </div>
            )}
        </>
    );
}
