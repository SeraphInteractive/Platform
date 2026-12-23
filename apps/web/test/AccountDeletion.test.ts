import { accountDeletionStatusSchema, ledgerBallotSchema, requestAccountDeletionSchema, Role, userSchema } from "@platform/contracts";
import { describe, expect, it } from "vitest";

describe("account deletion contracts", () => {
    it("allows nullable discordId and pending deletion fields on userSchema and ledgerBallotSchema", () => {
        const parsedUser = userSchema.parse({
            id: "5d208b4b-e013-4244-86a2-077de8803350",
            discordId: null,
            username: "Deleted user",
            avatarUrl: null,
            role: Role.Member,
            specialties: [],
            isBlacklisted: false,
            isOnboarded: false,
            termsVersion: null,
            isVerified: false,
            deletionRequestedAt: "2026-12-23T00:00:00.000Z",
            deletionScheduledFor: "2027-01-22T00:00:00.000Z",
            creditAnonymized: true,
            createdAt: "2026-09-27T00:00:00.000Z"
        });
        expect(parsedUser.discordId).toBeNull();
        expect(parsedUser.creditAnonymized).toBe(true);

        const ledgerRow = ledgerBallotSchema.parse({
            discordId: null,
            discordUsername: "Deleted user",
            picks: ["5d208b4b-e013-4244-86a2-077de8803351"],
            castAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z"
        });
        expect(ledgerRow.discordId).toBeNull();
    });

    it("validates deletion request confirmation, captcha, and status response", () => {
        const request = requestAccountDeletionSchema.parse({
            confirmation: "  alice_anim  ",
            captchaToken: "token-123"
        });
        expect(request).toEqual({
            confirmation: "alice_anim",
            captchaToken: "token-123",
            anonymizeCredits: false
        });

        expect(() =>
            requestAccountDeletionSchema.parse({
                confirmation: "",
                captchaToken: "token-123"
            })
        ).toThrow();

        const status = accountDeletionStatusSchema.parse({
            status: "active",
            canSelfDelete: true,
            blockReason: null,
            deletionRequestedAt: null,
            deletionScheduledFor: null,
            gracePeriodDays: 30,
            creditAnonymized: false,
            unfinishedBallotCount: 2,
            activeClaimCount: 1,
            hasSignedCla: true,
            hasContributions: true,
            eligibleForCreditAnonymity: true,
            retainedClaRecordCount: 1
        });
        expect(status.eligibleForCreditAnonymity).toBe(true);
    });
});
