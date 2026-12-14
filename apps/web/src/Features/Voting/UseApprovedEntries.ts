"use client";

import { EntryStatus, PollType, Role, type EntryDto, type UserDto } from "@platform/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { platformApi } from "@/Api/PlatformApi";
import { queryKeys } from "@/Api/QueryKeys";
import { hasAtLeast } from "@/Lib/Roles";

const maximumPages = 20;

export const requiredPicks: Readonly<Record<PollType, number>> = {
    [PollType.RankedChoice]: 3,
    [PollType.Binary]: 1
};

async function fetchApprovedEntries(roundId: string): Promise<EntryDto[]> {
    const collected: EntryDto[] = [];
    for (let page = 1; page <= maximumPages; page++) {
        const result = await platformApi.entries(roundId, { page, perPage: 100, status: EntryStatus.Approved });
        collected.push(...result.data);
        if (page >= result.meta.totalPages) {
            break;
        }
    }
    return collected;
}

export function isEligible(entry: EntryDto): boolean {
    return entry.status === EntryStatus.Approved && !entry.isQuarantined;
}

export function submittedEntryCountForRound(
    user: UserDto | null,
    roundId: string,
    approvedEntries?: readonly EntryDto[],
    myEntries?: readonly EntryDto[]
): number {
    if (user === null) {
        return 0;
    }
    const seen = new Set<string>();
    for (const entry of approvedEntries ?? []) {
        if (entry.roundId === roundId && entry.submittedBy === user.id) {
            seen.add(entry.id);
        }
    }
    for (const entry of myEntries ?? []) {
        if (entry.roundId === roundId && (entry.status === EntryStatus.PendingReview || entry.status === EntryStatus.Approved)) {
            seen.add(entry.id);
        }
    }
    return seen.size;
}

export function hasSubmittedEntry(
    user: UserDto | null,
    roundId: string,
    approvedEntries?: readonly EntryDto[],
    myEntries?: readonly EntryDto[]
): boolean {
    if (user === null || hasAtLeast(user, Role.Admin)) {
        return false;
    }
    return submittedEntryCountForRound(user, roundId, approvedEntries, myEntries) > 0;
}

export function useApprovedEntries(roundId: string): UseQueryResult<EntryDto[]> {
    return useQuery({
        queryKey: queryKeys.approvedEntries(roundId),
        queryFn: () => fetchApprovedEntries(roundId)
    });
}
