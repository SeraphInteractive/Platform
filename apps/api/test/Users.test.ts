import { NotificationType } from "@platform/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, Specialty } from "../src/Domain/Roles.js";
import { createTestContext, json, nextSnowflake, serviceToken, type TestContext } from "./Support/TestApplication.js";

describe("user management", () => {
    let context: TestContext;

    beforeAll(async () => {
        context = await createTestContext();
    });

    afterAll(async () => {
        await context.close();
    });

    it("hides the member directory from regular users but allows supervisors and service tokens", async () => {
        const voter = await context.createUser(Role.Voter);
        const supervisor = await context.createUser(Role.Supervisor);
        expect((await context.application.inject({ method: "GET", url: "/api/v1/users", headers: voter.headers })).statusCode).toBe(403);
        const list = await context.application.inject({ method: "GET", url: "/api/v1/users?perPage=5", headers: supervisor.headers });
        expect(list.statusCode).toBe(200);
        expect(json<{ meta: { perPage: number } }>(list).meta.perPage).toBe(5);

        const serviceList = await context.application.inject({
            method: "GET",
            url: "/api/v1/users?perPage=5",
            headers: { authorization: `Bearer ${serviceToken}` }
        });
        expect(serviceList.statusCode).toBe(200);
        expect(json<{ meta: { perPage: number } }>(serviceList).meta.perPage).toBe(5);
    });

    it("lets users choose craft specialties while preserving assigned team and internal ones", async () => {
        const user = await context.createUser(Role.Contributor, { specialties: [Specialty.MediaTeam] });
        expect(
            json<{ data: { isOnboarded: boolean } }>(
                await context.application.inject({ method: "GET", url: "/api/v1/auth/me", headers: user.headers })
            ).data.isOnboarded
        ).toBe(false);

        const leadership = await context.application.inject({
            method: "PUT",
            url: "/api/v1/users/me/specialties",
            headers: user.headers,
            payload: { specialties: [Specialty.CreativeDirector] }
        });
        expect(leadership.statusCode).toBe(400);

        const internalCraft = await context.application.inject({
            method: "PUT",
            url: "/api/v1/users/me/specialties",
            headers: user.headers,
            payload: { specialties: [Specialty.Screenwriter] }
        });
        expect(internalCraft.statusCode).toBe(400);

        const chosen = await context.application.inject({
            method: "PUT",
            url: "/api/v1/users/me/specialties",
            headers: user.headers,
            payload: { specialties: [Specialty.Animator] }
        });
        expect(chosen.statusCode).toBe(200);
        const body = json<{ data: { specialties: string[]; isOnboarded: boolean } }>(chosen).data;
        expect(body.specialties).toEqual([Specialty.MediaTeam, Specialty.Animator]);
        expect(body.isOnboarded).toBe(true);
    });

    it("never grants the super admin role through the api", async () => {
        const superAdmin = await context.createUser(Role.SuperAdmin);
        const admin = await context.createUser(Role.Admin);
        const target = await context.createUser(Role.Voter);

        for (const actor of [superAdmin, admin]) {
            const response = await context.application.inject({
                method: "PATCH",
                url: `/api/v1/users/${target.record.id}/role`,
                headers: actor.headers,
                payload: { role: Role.SuperAdmin }
            });
            expect(response.statusCode).toBe(403);
        }

        const demoteAdmin = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${admin.record.id}/role`,
            headers: superAdmin.headers,
            payload: { role: Role.Supervisor }
        });
        expect(demoteAdmin.statusCode).toBe(200);

        const peerAdminA = await context.createUser(Role.Admin, { specialties: [] });
        const peerAdminB = await context.createUser(Role.Admin, { specialties: [] });
        const adminDemotePeer = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${peerAdminB.record.id}/role`,
            headers: peerAdminA.headers,
            payload: { role: Role.Contributor }
        });
        expect(adminDemotePeer.statusCode).toBe(403);

        const adminPromoteSupervisor = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${target.record.id}/role`,
            headers: peerAdminA.headers,
            payload: { role: Role.Supervisor }
        });
        expect(adminPromoteSupervisor.statusCode).toBe(200);
    });

    it("prevents supervisors from escalating privileges", async () => {
        const supervisor = await context.createUser(Role.Supervisor);
        const target = await context.createUser(Role.Voter);
        const admin = await context.createUser(Role.Admin);

        const grantAdmin = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${target.record.id}/role`,
            headers: supervisor.headers,
            payload: { role: Role.Admin }
        });
        expect(grantAdmin.statusCode).toBe(403);

        const grantSelf = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisor.record.id}/role`,
            headers: supervisor.headers,
            payload: { role: Role.Contributor }
        });
        expect(grantSelf.statusCode).toBe(403);

        const blacklistAdmin = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/${admin.record.id}/blacklist`,
            headers: supervisor.headers,
            payload: { reason: "nope" }
        });
        expect(blacklistAdmin.statusCode).toBe(403);

        const promote = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${target.record.id}/role`,
            headers: supervisor.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.Animator, Specialty.VoiceActor] }
        });
        expect(promote.statusCode).toBe(200);
        expect(json<{ data: { role: string; specialties: string[] } }>(promote).data).toMatchObject({
            role: Role.Contributor,
            specialties: [Specialty.Animator, Specialty.VoiceActor]
        });

        const crossDepartment = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${target.record.id}/role`,
            headers: supervisor.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.Rigger] }
        });
        expect(crossDepartment.statusCode).toBe(403);
    });

    it("lets the bot service upsert roles below supervisor by Discord ID", async () => {
        const headers = { authorization: `Bearer ${serviceToken}` };
        const discordId = nextSnowflake();
        const created = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/by-discord/${discordId}/role`,
            headers,
            payload: { role: Role.Contributor, discordUsername: "botmade" }
        });
        expect(created.statusCode).toBe(200);
        expect(json<{ data: { discordId: string; username: string } }>(created).data).toMatchObject({ discordId, username: "botmade" });

        const escalate = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/by-discord/${discordId}/role`,
            headers,
            payload: { role: Role.Supervisor }
        });
        expect(escalate.statusCode).toBe(403);
    });

    it("blacklists and reinstates users", async () => {
        const supervisor = await context.createUser(Role.Supervisor);
        const target = await context.createUser(Role.Voter);
        const blacklisted = await context.application.inject({
            method: "PUT",
            url: `/api/v1/users/by-discord/${target.record.discordId}/blacklist`,
            headers: supervisor.headers,
            payload: { reason: "vote brigading" }
        });
        expect(json<{ data: { isBlacklisted: boolean; blacklistReason: string } }>(blacklisted).data).toMatchObject({
            isBlacklisted: true,
            blacklistReason: "vote brigading"
        });
        const reinstated = await context.application.inject({
            method: "DELETE",
            url: `/api/v1/users/${target.record.id}/blacklist`,
            headers: supervisor.headers
        });
        expect(json<{ data: { isBlacklisted: boolean } }>(reinstated).data.isBlacklisted).toBe(false);
    });

    it("validates presence lookups", async () => {
        const viewer = await context.createUser(Role.Voter);
        const anonymous = await context.application.inject({ method: "GET", url: `/api/v1/users/presence?ids=${nextSnowflake()}` });
        expect(anonymous.statusCode).toBe(401);
        const bad = await context.application.inject({
            method: "GET",
            url: "/api/v1/users/presence?ids=../../etc",
            headers: viewer.headers
        });
        expect(bad.statusCode).toBe(400);
        const good = await context.application.inject({
            method: "GET",
            url: `/api/v1/users/presence?ids=${nextSnowflake()}`,
            headers: viewer.headers
        });
        expect(good.statusCode).toBe(200);
    });

    it("fetches users by discord id and returns 404 if missing", async () => {
        const user = await context.createUser(Role.Contributor, { specialties: [Specialty.Animator] });
        const headers = { authorization: `Bearer ${serviceToken}` };

        const response = await context.application.inject({
            method: "GET",
            url: `/api/v1/users/by-discord/${user.record.discordId}`,
            headers
        });
        expect(response.statusCode).toBe(200);
        expect(json<{ data: { id: string; role: string; specialties: string[] } }>(response).data).toMatchObject({
            id: user.record.id,
            role: Role.Contributor,
            specialties: [Specialty.Animator]
        });

        const missing = await context.application.inject({
            method: "GET",
            url: `/api/v1/users/by-discord/${nextSnowflake()}`,
            headers
        });
        expect(missing.statusCode).toBe(404);
    });

    it("emits UserRoleChanged notification when role or specialties change", async () => {
        const admin = await context.createUser(Role.Admin);
        const target = await context.createUser(Role.Voter);
        context.notifier.notifications.length = 0;

        const response = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${target.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.Animator] }
        });
        expect(response.statusCode).toBe(200);

        const emitted = context.notifier.notifications.find((n) => n.type === NotificationType.UserRoleChanged);
        expect(emitted).toBeDefined();
        expect(emitted).toMatchObject({
            type: NotificationType.UserRoleChanged,
            user: { discordId: target.record.discordId, username: target.record.discordUsername },
            role: Role.Contributor,
            previousRole: Role.Voter,
            specialties: [Specialty.Animator]
        });
    });

    it("automatically strips craft and department specialties when demoting a user to Voter or Member", async () => {
        const admin = await context.createUser(Role.Admin);
        const contributor = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Animator, Specialty.Modeler3d]
        });
        context.notifier.notifications.length = 0;

        const response = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${contributor.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Voter }
        });
        expect(response.statusCode).toBe(200);

        const updated = json<{ data: { role: string; specialties: string[] } }>(response).data;
        expect(updated.role).toBe(Role.Voter);
        expect(updated.specialties).toEqual([]);

        const emitted = context.notifier.notifications.find((n) => n.type === NotificationType.UserRoleChanged);
        expect(emitted).toBeDefined();
        expect(emitted).toMatchObject({
            type: NotificationType.UserRoleChanged,
            user: { discordId: contributor.record.discordId },
            role: Role.Voter,
            previousRole: Role.Contributor,
            specialties: []
        });

        // also verify intermediate demotion (supervisor -> contributor wipes specialties)
        const supervisor = await context.createUser(Role.Supervisor, {
            specialties: [Specialty.ArtDirector]
        });
        const demoteSupervisor = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisor.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Contributor }
        });
        expect(demoteSupervisor.statusCode).toBe(200);
        expect(json<{ data: { role: string; specialties: string[] } }>(demoteSupervisor).data).toMatchObject({
            role: Role.Contributor,
            specialties: []
        });
    });

    it("retains craft specialties when promoting contributor to senior contributor", async () => {
        const admin = await context.createUser(Role.Admin);
        const contributor = await context.createUser(Role.Contributor, {
            specialties: [Specialty.Animator]
        });
        context.notifier.notifications.length = 0;

        const response = await context.application.inject({
            method: "POST",
            url: `/api/v1/users/${contributor.record.id}/promote`,
            headers: admin.headers
        });
        expect(response.statusCode).toBe(200);
        expect(json<{ data: { role: string; specialties: string[] } }>(response).data).toMatchObject({
            role: Role.SeniorContributor,
            specialties: [Specialty.Animator]
        });

        const emitted = context.notifier.notifications.find((n) => n.type === NotificationType.ContributorPromoted);
        expect(emitted).toBeDefined();
        expect(emitted).toMatchObject({
            type: NotificationType.ContributorPromoted,
            user: { discordId: contributor.record.discordId },
            specialties: [Specialty.Animator]
        });
    });

    it("allows admins to manage secondary roles for themselves and peer admins while preventing primary role self-mutation", async () => {
        const admin1 = await context.createUser(Role.Admin, { specialties: [Specialty.Producer] });
        const admin2 = await context.createUser(Role.Admin);
        const supervisor1 = await context.createUser(Role.Supervisor);
        const supervisor2 = await context.createUser(Role.Supervisor);
        const contributor = await context.createUser(Role.Contributor);

        // admin updating their own secondary role
        const selfSpecialty = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${admin1.record.id}/role`,
            headers: admin1.headers,
            payload: { role: Role.Admin, specialties: [Specialty.CreativeDirector] }
        });
        expect(selfSpecialty.statusCode).toBe(200);
        expect(json<{ data: { specialties: string[] } }>(selfSpecialty).data.specialties).toEqual([Specialty.CreativeDirector]);

        // admin cannot modify their own primary role
        const selfPrimary = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${admin1.record.id}/role`,
            headers: admin1.headers,
            payload: { role: Role.Contributor }
        });
        expect(selfPrimary.statusCode).toBe(403);

        // admin updating peer admin's secondary role
        const peerSpecialty = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${admin2.record.id}/role`,
            headers: admin1.headers,
            payload: { role: Role.Admin, specialties: [Specialty.ProductionManager] }
        });
        expect(peerSpecialty.statusCode).toBe(200);
        expect(json<{ data: { specialties: string[] } }>(peerSpecialty).data.specialties).toEqual([Specialty.ProductionManager]);

        // admin cannot modify peer admin's primary role
        const peerPrimary = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${admin2.record.id}/role`,
            headers: admin1.headers,
            payload: { role: Role.Contributor }
        });
        expect(peerPrimary.statusCode).toBe(403);

        // supervisor cannot change own secondary role
        const supervisorSelf = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisor1.record.id}/role`,
            headers: supervisor1.headers,
            payload: { role: Role.Supervisor, specialties: [Specialty.Producer] }
        });
        expect(supervisorSelf.statusCode).toBe(403);

        // supervisor cannot change peer supervisor's secondary role
        const supervisorPeer = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisor2.record.id}/role`,
            headers: supervisor1.headers,
            payload: { role: Role.Supervisor, specialties: [Specialty.Producer] }
        });
        expect(supervisorPeer.statusCode).toBe(403);

        // supervisor can change subordinate's secondary role within their department
        const supervisorSubordinate = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${contributor.record.id}/role`,
            headers: supervisor1.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.Animator] }
        });
        expect(supervisorSubordinate.statusCode).toBe(200);
        expect(json<{ data: { specialties: string[] } }>(supervisorSubordinate).data.specialties).toEqual([Specialty.Animator]);
    });

    it("enforces 1-person exclusivity on supervisor/admin roles and supports atomic transfer", async () => {
        const admin = await context.createUser(Role.Admin);
        const supervisorA = await context.createUser(Role.Supervisor, { specialties: [Specialty.EditorialSupervisor] });
        const supervisorB = await context.createUser(Role.Supervisor);
        const member1 = await context.createUser(Role.Contributor);
        const member2 = await context.createUser(Role.Contributor);

        // specialty-holders lists current holder
        const holders = await context.application.inject({
            method: "GET",
            url: "/api/v1/users/specialty-holders",
            headers: admin.headers
        });
        expect(holders.statusCode).toBe(200);
        const holdersData = json<{ data: Record<string, { id: string; username: string } | null> }>(holders).data;
        expect(holdersData[Specialty.EditorialSupervisor]?.id).toBe(supervisorA.record.id);

        // assigning occupied supervisor role without transfer throws 409
        const conflict = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisorB.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Supervisor, specialties: [Specialty.EditorialSupervisor] }
        });
        expect(conflict.statusCode).toBe(409);

        // assigning with transfer: true reassigns role from A to B
        context.notifier.notifications.length = 0;
        const transferred = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${supervisorB.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Supervisor, specialties: [Specialty.EditorialSupervisor], transfer: true }
        });
        expect(transferred.statusCode).toBe(200);
        expect(json<{ data: { specialties: string[] } }>(transferred).data.specialties).toEqual([Specialty.EditorialSupervisor]);

        // verify previous holder A lost the specialty
        const previous = await context.application.inject({
            method: "GET",
            url: `/api/v1/users/by-discord/${supervisorA.record.discordId}`,
            headers: admin.headers
        });
        expect(json<{ data: { specialties: string[] } }>(previous).data.specialties).toEqual([]);

        // multiple users can hold team and non-exclusive craft specialties; culled lead values are rejected
        const culled = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${member1.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Supervisor, specialties: [Specialty.ModelingAndSurfacingLead] }
        });
        expect(culled.statusCode).toBe(400);

        const team1 = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${member1.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.MediaTeam] }
        });
        expect(team1.statusCode).toBe(200);

        const team2 = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${member2.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.MediaTeam] }
        });
        expect(team2.statusCode).toBe(200);
    });

    it("allows assigning secondary roles across staff primary roles while clearing them on community roles", async () => {
        const admin = await context.createUser(Role.Admin);
        const contributor = await context.createUser(Role.Contributor);
        const voter = await context.createUser(Role.Voter);

        const contributorCraft = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${contributor.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Contributor, specialties: [Specialty.Screenwriter] }
        });
        expect(contributorCraft.statusCode).toBe(200);

        const voterLead = await context.application.inject({
            method: "PATCH",
            url: `/api/v1/users/${voter.record.id}/role`,
            headers: admin.headers,
            payload: { role: Role.Voter, specialties: [Specialty.ArtDirector] }
        });
        expect(voterLead.statusCode).toBe(200);
        expect(json<{ data: { specialties: string[] } }>(voterLead).data.specialties).toEqual([]);
    });

    it("filters users by secondary role and searches by discord id", async () => {
        const admin = await context.createUser(Role.Admin);
        const artLead = await context.createUser(Role.Supervisor, {
            discordId: "111222333444555001",
            specialties: [Specialty.ArtDirector]
        });
        const mediaStaff = await context.createUser(Role.Contributor, {
            discordId: "111222333444555002",
            specialties: [Specialty.VideoEditor]
        });
        const plainUser = await context.createUser(Role.Contributor, {
            discordId: "999888777666555003"
        });

        // filter by secondary role
        const artResponse = await context.application.inject({
            method: "GET",
            url: `/api/v1/users?specialty=${Specialty.ArtDirector}`,
            headers: admin.headers
        });
        expect(artResponse.statusCode).toBe(200);
        const artUsers = json<{ data: { id: string; discordId: string }[] }>(artResponse).data;
        expect(artUsers.some((u) => u.id === artLead.record.id)).toBe(true);
        expect(artUsers.some((u) => u.id === mediaStaff.record.id)).toBe(false);

        // filter by no secondary role (none)
        const noneResponse = await context.application.inject({
            method: "GET",
            url: "/api/v1/users?specialty=none",
            headers: admin.headers
        });
        expect(noneResponse.statusCode).toBe(200);
        const noneUsers = json<{ data: { id: string }[] }>(noneResponse).data;
        expect(noneUsers.some((u) => u.id === plainUser.record.id)).toBe(true);
        expect(noneUsers.some((u) => u.id === artLead.record.id)).toBe(false);

        // search by discord id (exact and partial)
        const discordResponse = await context.application.inject({
            method: "GET",
            url: "/api/v1/users?discordId=999888777",
            headers: admin.headers
        });
        expect(discordResponse.statusCode).toBe(200);
        const discordUsers = json<{ data: { id: string; discordId: string }[] }>(discordResponse).data;
        expect(discordUsers.length).toBe(1);
        expect(discordUsers[0]?.id).toBe(plainUser.record.id);

        // search by mention-formatted discord id (<@...>)
        const mentionResponse = await context.application.inject({
            method: "GET",
            url: `/api/v1/users?discordId=%3C@!${artLead.record.discordId}%3E`,
            headers: admin.headers
        });
        expect(mentionResponse.statusCode).toBe(200);
        const mentionUsers = json<{ data: { id: string; discordId: string }[] }>(mentionResponse).data;
        expect(mentionUsers.length).toBe(1);
        expect(mentionUsers[0]?.id).toBe(artLead.record.id);
    });
});
