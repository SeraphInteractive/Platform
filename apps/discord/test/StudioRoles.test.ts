import { NotificationType, Role, Specialty } from "@platform/contracts";
import type { Collection, GuildMember, Role as DiscordRole } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { NotificationDispatcher } from "../src/Services/NotificationDispatcher.js";
import { ServerProvisioner } from "../src/Services/ServerProvisioner.js";
import { hasAtLeast } from "../src/Commands/Command.js";
import {
    contributorRoleName,
    findStudioRole,
    memberPermissions,
    permissionsForRole,
    platformRoleOf,
    studioRoleAndSpecialtiesOf,
    syncMemberStudioRoles,
    targetStudioRoleNames
} from "../src/Services/StudioRoles.js";
import { SettingsStore } from "../src/State/SettingsStore.js";

function createMockDiscordRole(id: string, name: string): DiscordRole {
    return { id, name } as unknown as DiscordRole;
}

function createMockMember(
    roleMap: Map<string, DiscordRole>,
    guildRoles: Map<string, DiscordRole>
): {
    member: GuildMember;
    added: string[];
    removed: string[];
} {
    const added: string[] = [];
    const removed: string[] = [];
    const cache = {
        has: (id: string) => roleMap.has(id)
    } as unknown as Collection<string, DiscordRole>;

    const member = {
        id: "123456789012345678",
        roles: {
            cache,
            add: vi.fn(async (ids: string | string[]) => {
                const list = Array.isArray(ids) ? ids : [ids];
                added.push(...list);
                for (const id of list) {
                    const found = guildRoles.get(id);
                    if (found !== undefined) {
                        roleMap.set(id, found);
                    }
                }
            }),
            remove: vi.fn(async (ids: string | string[]) => {
                const list = Array.isArray(ids) ? ids : [ids];
                removed.push(...list);
                for (const id of list) {
                    roleMap.delete(id);
                }
            })
        },
        guild: {
            roles: {
                fetch: vi.fn(async () => guildRoles)
            }
        }
    } as unknown as GuildMember;

    return { member, added, removed };
}

describe("targetStudioRoleNames", () => {
    it("returns Members for base members and ignores craft specialties", () => {
        const names = targetStudioRoleNames(Role.Member, [Specialty.Animator]);
        expect(names).toEqual(new Set(["Members"]));
    });

    it("returns Voters for verified voters and ignores craft specialties", () => {
        const names = targetStudioRoleNames(Role.Voter, [Specialty.Animator, Specialty.Modeler3d]);
        expect(names).toEqual(new Set(["Voters"]));
    });

    it("returns External Developers for external developers and ignores craft specialties", () => {
        const names = targetStudioRoleNames(Role.ExternalDeveloper, [Specialty.Animator]);
        expect(names).toEqual(new Set(["External Developers"]));
    });

    it("returns General Contributors plus craft specialty roles for contributors", () => {
        const names = targetStudioRoleNames(Role.Contributor, [Specialty.Animator, Specialty.Modeler3d]);
        expect(names).toEqual(new Set([contributorRoleName, "Animators", "3D Modelers"]));
    });

    it("returns General Contributors for senior contributors", () => {
        const names = targetStudioRoleNames(Role.SeniorContributor, [Specialty.Rigger]);
        expect(names).toEqual(new Set([contributorRoleName, "Riggers"]));
    });

    it("returns executive and department roles based on specialty plus base leadership roles", () => {
        const adminNames = targetStudioRoleNames(Role.Admin, [Specialty.Producer]);
        expect(adminNames).toEqual(new Set(["Admin", "Producer"]));

        const supervisorNames = targetStudioRoleNames(Role.Supervisor, [Specialty.AnimationSupervisor]);
        expect(supervisorNames).toEqual(new Set(["Supervisor", "Animation Supervisor"]));

        const generalAdminNames = targetStudioRoleNames(Role.Admin, []);
        expect(generalAdminNames).toEqual(new Set(["Admin"]));

        const superAdminNames = targetStudioRoleNames(Role.SuperAdmin, []);
        expect(superAdminNames).toEqual(new Set(["Admin"]));

        const producerAdminNames = targetStudioRoleNames(Role.SuperAdmin, [Specialty.Producer]);
        expect(producerAdminNames).toEqual(new Set(["Admin", "Producer"]));

        const adminWithCraftSpecialty = targetStudioRoleNames(Role.Admin, [Specialty.Animator]);
        expect(adminWithCraftSpecialty).toEqual(new Set(["Admin"]));
    });
});

describe("studioRoleAndSpecialtiesOf", () => {
    it("maps craft roles to contributor role with specialties", () => {
        const roleMap = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Animators")],
            ["2", createMockDiscordRole("2", "Riggers")],
            ["3", createMockDiscordRole("3", "Nitro Booster")] // non-studio role
        ]);
        const member = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) => Array.from(roleMap.values()).map(fn)
                }
            }
        } as unknown as GuildMember;

        const result = studioRoleAndSpecialtiesOf(member);
        expect(result.role).toBe(Role.Contributor);
        expect(result.specialties).toEqual([Specialty.Animator, Specialty.Rigger]);
    });

    it("maps department lead to supervisor role with department specialty", () => {
        const roleMap = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Animation Supervisor")],
            ["2", createMockDiscordRole("2", "Animators")] // lower tier specialty ignored
        ]);
        const member = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) => Array.from(roleMap.values()).map(fn)
                }
            }
        } as unknown as GuildMember;

        const result = studioRoleAndSpecialtiesOf(member);
        expect(result.role).toBe(Role.Supervisor);
        expect(result.specialties).toEqual([Specialty.AnimationSupervisor]);
    });

    it("maps executive roles to admin role", () => {
        const roleMap = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Admin")],
            ["2", createMockDiscordRole("2", "Producer")]
        ]);
        const member = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) => Array.from(roleMap.values()).map(fn)
                }
            }
        } as unknown as GuildMember;

        const result = studioRoleAndSpecialtiesOf(member);
        expect(result.role).toBe(Role.Admin);
        expect(result.specialties).toEqual([Specialty.Producer]);
    });

    it("maps community roles to voter or member", () => {
        const voterMember = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) => [createMockDiscordRole("1", "Voters")].map(fn)
                }
            }
        } as unknown as GuildMember;
        expect(studioRoleAndSpecialtiesOf(voterMember)).toEqual({ role: Role.Voter, specialties: [] });

        const baseMember = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) => [createMockDiscordRole("1", "Members")].map(fn)
                }
            }
        } as unknown as GuildMember;
        expect(studioRoleAndSpecialtiesOf(baseMember)).toEqual({ role: Role.Member, specialties: [] });

        const externalDevMember = {
            roles: {
                cache: {
                    map: (fn: (r: DiscordRole) => unknown) =>
                        [createMockDiscordRole("1", "Members"), createMockDiscordRole("2", "External Developers")].map(fn)
                }
            }
        } as unknown as GuildMember;
        expect(studioRoleAndSpecialtiesOf(externalDevMember)).toEqual({ role: Role.ExternalDeveloper, specialties: [] });
    });

    it("resolves External Developers metadata, aliases, permissions, and rank gating", () => {
        const externalDev = findStudioRole("extdev");
        expect(externalDev?.name).toBe("External Developers");
        expect(findStudioRole("externaldeveloper")?.name).toBe("External Developers");
        expect(externalDev ? platformRoleOf(externalDev) : undefined).toBe(Role.ExternalDeveloper);
        expect(externalDev ? permissionsForRole(externalDev) : undefined).toEqual(memberPermissions);
        expect(hasAtLeast(Role.ExternalDeveloper, Role.Member)).toBe(true);
        expect(hasAtLeast(Role.ExternalDeveloper, Role.ExternalDeveloper)).toBe(true);
        expect(hasAtLeast(Role.ExternalDeveloper, Role.Voter)).toBe(false);
    });
});

describe("syncMemberStudioRoles", () => {
    it("adds missing studio roles and strips obsolete ones without touching non-studio roles", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Voters")],
            ["2", createMockDiscordRole("2", "General Contributors")],
            ["3", createMockDiscordRole("3", "Animators")],
            ["4", createMockDiscordRole("4", "Riggers")],
            ["99", createMockDiscordRole("99", "Server Booster")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["1", guildRoles.get("1")!],
            ["99", guildRoles.get("99")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.Contributor, [Specialty.Animator]);

        expect(removed).toEqual(["1"]);
        expect(new Set(added)).toEqual(new Set(["2", "3"]));
        expect(heldRoles.has("99")).toBe(true);
    });

    it("strips legacy department role and supports alias matching while preserving custom roles", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["10", createMockDiscordRole("10", "Modelling Supervisor")],
            ["20", createMockDiscordRole("20", "Supervisors")],
            ["30", createMockDiscordRole("30", "Art Director")],
            ["98", createMockDiscordRole("98", "Moderator")],
            ["99", createMockDiscordRole("99", "VIP")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["10", guildRoles.get("10")!],
            ["98", guildRoles.get("98")!],
            ["99", guildRoles.get("99")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.Supervisor, [Specialty.ArtDirector]);

        expect(removed).toEqual(["10"]);
        expect(new Set(added)).toEqual(new Set(["20", "30"]));
        expect(heldRoles.has("98")).toBe(true);
        expect(heldRoles.has("99")).toBe(true);
    });

    it("preserves assigned studio roles when preserveAssignedRoles is true", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Supervisor")],
            ["2", createMockDiscordRole("2", "General Contributors")],
            ["3", createMockDiscordRole("3", "Animators")],
            ["98", createMockDiscordRole("98", "Moderator")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["1", guildRoles.get("1")!],
            ["98", guildRoles.get("98")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        const result = await syncMemberStudioRoles(member, Role.Contributor, [Specialty.Animator], "Platform sync", {
            preserveAssignedRoles: true
        });

        expect(result.removed).toEqual([]);
        expect(removed).toEqual([]);
        expect(new Set(added)).toEqual(new Set(["2", "3"]));
        expect(heldRoles.has("1")).toBe(true);
        expect(heldRoles.has("98")).toBe(true);
    });

    it("strips craft and contributor roles on demotion from Contributor to Voter", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Voters")],
            ["2", createMockDiscordRole("2", "General Contributors")],
            ["3", createMockDiscordRole("3", "Animators")],
            ["99", createMockDiscordRole("99", "Server Booster")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["2", guildRoles.get("2")!],
            ["3", guildRoles.get("3")!],
            ["99", guildRoles.get("99")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.Voter, []);

        expect(new Set(removed)).toEqual(new Set(["2", "3"]));
        expect(added).toEqual(["1"]);
        expect(heldRoles.has("99")).toBe(true);
        expect(heldRoles.has("1")).toBe(true);
        expect(heldRoles.has("2")).toBe(false);
        expect(heldRoles.has("3")).toBe(false);
    });

    it("preserves manually assigned non-platform roles upon supervisor demotion to contributor", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Supervisor")],
            ["2", createMockDiscordRole("2", "General Contributors")],
            ["3", createMockDiscordRole("3", "Animators")],
            ["99", createMockDiscordRole("99", "Custom Donor Role")],
            ["100", createMockDiscordRole("100", "Server Booster")],
            ["101", createMockDiscordRole("101", "DJ")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["1", guildRoles.get("1")!],
            ["99", guildRoles.get("99")!],
            ["100", guildRoles.get("100")!],
            ["101", guildRoles.get("101")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.Contributor, [Specialty.Animator]);

        expect(removed).toEqual(["1"]);
        expect(new Set(added)).toEqual(new Set(["2", "3"]));
        expect(heldRoles.has("99")).toBe(true);
        expect(heldRoles.has("100")).toBe(true);
        expect(heldRoles.has("101")).toBe(true);
    });

    it("preserves manually assigned non-platform roles upon demotion from contributor to member", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Members")],
            ["2", createMockDiscordRole("2", "General Contributors")],
            ["3", createMockDiscordRole("3", "Animators")],
            ["99", createMockDiscordRole("99", "External Partner")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["2", guildRoles.get("2")!],
            ["3", guildRoles.get("3")!],
            ["99", guildRoles.get("99")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.Member, []);

        expect(new Set(removed)).toEqual(new Set(["2", "3"]));
        expect(added).toEqual(["1"]);
        expect(heldRoles.has("99")).toBe(true);
    });

    it("syncs External Developers role cleanly and strips Members without touching non-studio roles", async () => {
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Members")],
            ["2", createMockDiscordRole("2", "External Developers")],
            ["3", createMockDiscordRole("3", "Voters")],
            ["99", createMockDiscordRole("99", "Server Booster")]
        ]);

        const heldRoles = new Map<string, DiscordRole>([
            ["1", guildRoles.get("1")!],
            ["3", guildRoles.get("3")!],
            ["99", guildRoles.get("99")!]
        ]);

        const { member, added, removed } = createMockMember(heldRoles, guildRoles);

        await syncMemberStudioRoles(member, Role.ExternalDeveloper, []);

        expect(new Set(removed)).toEqual(new Set(["1", "3"]));
        expect(added).toEqual(["2"]);
        expect(heldRoles.has("99")).toBe(true);
    });
});

describe("NotificationDispatcher moderation and role sync side effects", () => {
    it("bans blacklisted users from the discord guild", async () => {
        const banFn = vi.fn(async () => undefined);
        const mockGuild = {
            members: {
                cache: new Map(),
                ban: banFn,
                fetch: vi.fn(async () => null)
            },
            bans: {
                remove: vi.fn()
            }
        };
        const mockClient = {
            guilds: {
                fetch: vi.fn(async () => mockGuild)
            },
            channels: {
                fetch: vi.fn(async () => null)
            }
        };

        const settings = new SettingsStore("/tmp/test-settings");
        const dispatcher = new NotificationDispatcher(
            mockClient as any,
            "100000000000000001",
            settings,
            { threadFor: () => undefined } as any,
            { warn: vi.fn(), info: vi.fn() } as any
        );

        await dispatcher.handle({
            type: NotificationType.UserBlacklisted,
            occurredAt: new Date().toISOString(),
            user: { discordId: "215537065863938049", username: "badactor" },
            actor: { discordId: "100000000000000000", username: "admin" },
            reason: "sockpuppet abuse"
        });

        expect(banFn).toHaveBeenCalledWith("215537065863938049", { reason: "sockpuppet abuse" });
    });

    it("unbans reinstated users from the discord guild", async () => {
        const unbanFn = vi.fn(async () => undefined);
        const mockGuild = {
            members: {
                cache: new Map(),
                ban: vi.fn(),
                fetch: vi.fn(async () => null)
            },
            bans: {
                remove: unbanFn
            }
        };
        const mockClient = {
            guilds: {
                fetch: vi.fn(async () => mockGuild)
            },
            channels: {
                fetch: vi.fn(async () => null)
            }
        };

        const settings = new SettingsStore("/tmp/test-settings");
        const dispatcher = new NotificationDispatcher(
            mockClient as any,
            "100000000000000001",
            settings,
            { threadFor: () => undefined } as any,
            { warn: vi.fn(), info: vi.fn() } as any
        );

        await dispatcher.handle({
            type: NotificationType.UserReinstated,
            occurredAt: new Date().toISOString(),
            user: { discordId: "215537065863938049", username: "reinstateduser" },
            actor: { discordId: "100000000000000000", username: "admin" }
        });

        expect(unbanFn).toHaveBeenCalledWith("215537065863938049", "Reinstated on platform");
    });
});

describe("ServerProvisioner hierarchy", () => {
    it("sorts guild role positions from Executive down to Community", async () => {
        const setPositionsFn = vi.fn(async (_positions: { role: string; position: number }[]) => undefined);
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Producer")],
            ["2", createMockDiscordRole("2", "Admin")],
            ["3", createMockDiscordRole("3", "Supervisor")],
            ["4", createMockDiscordRole("4", "Animators")],
            ["5", createMockDiscordRole("5", "Voters")]
        ]);

        const mockGuild = {
            roles: {
                fetch: vi.fn(async () => guildRoles),
                setPositions: setPositionsFn
            }
        };

        const settings = new SettingsStore("/tmp/test-settings-hierarchy");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any);

        const count = await provisioner.enforceRoleHierarchy(mockGuild as any);
        expect(count).toBe(5);
        expect(setPositionsFn).toHaveBeenCalled();

        const positions = setPositionsFn.mock.calls[0]![0] as { role: string; position: number }[];
        const posMap = new Map(positions.map((p) => [p.role, p.position]));

        // Producer > Admin > Supervisor > Animators > Voters
        expect(posMap.get("1")!).toBeGreaterThan(posMap.get("2")!);
        expect(posMap.get("2")!).toBeGreaterThan(posMap.get("3")!);
        expect(posMap.get("3")!).toBeGreaterThan(posMap.get("4")!);
        expect(posMap.get("4")!).toBeGreaterThan(posMap.get("5")!);
    });

    it("orders Media Team under Supervisor and above Animators", async () => {
        const setPositionsFn = vi.fn(async (_positions: { role: string; position: number }[]) => undefined);
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Supervisor")],
            ["2", createMockDiscordRole("2", "Media Team")],
            ["3", createMockDiscordRole("3", "Animators")]
        ]);

        const mockGuild = {
            roles: {
                fetch: vi.fn(async () => guildRoles),
                setPositions: setPositionsFn
            }
        };

        const settings = new SettingsStore("/tmp/test-settings-media-hierarchy");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any);

        await provisioner.enforceRoleHierarchy(mockGuild as any);
        const positions = setPositionsFn.mock.calls[0]![0] as { role: string; position: number }[];
        const posMap = new Map(positions.map((p) => [p.role, p.position]));

        // supervisor > media team > animators
        expect(posMap.get("1")!).toBeGreaterThan(posMap.get("2")!);
        expect(posMap.get("2")!).toBeGreaterThan(posMap.get("3")!);
    });

    it("orders supervisor specialty roles above Supervisor and above Animators", async () => {
        const setPositionsFn = vi.fn(async (_positions: { role: string; position: number }[]) => undefined);
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Supervisor")],
            ["2", createMockDiscordRole("2", "Modeling and Surfacing Supervisor")],
            ["3", createMockDiscordRole("3", "Animators")]
        ]);

        const mockGuild = {
            roles: {
                fetch: vi.fn(async () => guildRoles),
                setPositions: setPositionsFn
            }
        };

        const settings = new SettingsStore("/tmp/test-settings-media-hierarchy");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any);

        await provisioner.enforceRoleHierarchy(mockGuild as any);
        const positions = setPositionsFn.mock.calls[0]![0] as { role: string; position: number }[];
        const posMap = new Map(positions.map((p) => [p.role, p.position]));

        // department supervisor > base supervisor > animators
        expect(posMap.get("2")!).toBeGreaterThan(posMap.get("1")!);
        expect(posMap.get("1")!).toBeGreaterThan(posMap.get("3")!);
    });

    it("orders External Developers under Voters and above Members", async () => {
        const setPositionsFn = vi.fn(async (_positions: { role: string; position: number }[]) => undefined);
        const guildRoles = new Map<string, DiscordRole>([
            ["1", createMockDiscordRole("1", "Voters")],
            ["2", createMockDiscordRole("2", "External Developers")],
            ["3", createMockDiscordRole("3", "Members")]
        ]);

        const mockGuild = {
            roles: {
                fetch: vi.fn(async () => guildRoles),
                setPositions: setPositionsFn
            }
        };

        const settings = new SettingsStore("/tmp/test-settings-extdev-hierarchy");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any);

        await provisioner.enforceRoleHierarchy(mockGuild as any);
        const positions = setPositionsFn.mock.calls[0]![0] as { role: string; position: number }[];
        const posMap = new Map(positions.map((p) => [p.role, p.position]));

        expect(posMap.get("1")!).toBeGreaterThan(posMap.get("2")!);
        expect(posMap.get("2")!).toBeGreaterThan(posMap.get("3")!);
    });

    it("binds existing department channels to platform API", async () => {
        const bindDepartmentDiscordMap = vi.fn(async () => ({}));
        const mockApi = {
            listDepartments: vi.fn(async () => [
                {
                    id: "dept-1",
                    name: "Animation",
                    slug: "animation",
                    supervisorSpecialties: [],
                    contributorSpecialties: [],
                    shotTypes: []
                }
            ]),
            bindDepartmentDiscordMap
        };

        const mockCategory = { id: "cat-1", name: "Animation", type: 4 }; // ChannelType.GuildCategory = 4
        const mockForum = { id: "forum-1", name: "animation-tasks", type: 15, parentId: "cat-1" }; // ChannelType.GuildForum = 15
        const mockChat = { id: "chat-1", name: "animation", type: 0, parentId: "cat-1" }; // ChannelType.GuildText = 0

        function createMockCollection<T>(items: Map<string, T>): {
            find(fn: (item: T) => boolean): T | undefined;
            get(key: string): T | undefined;
            values(): IterableIterator<T>;
        } {
            return {
                find(fn: (item: T) => boolean): T | undefined {
                    for (const item of items.values()) {
                        if (fn(item)) {
                            return item;
                        }
                    }
                    return undefined;
                },
                get(key: string): T | undefined {
                    return items.get(key);
                },
                values(): IterableIterator<T> {
                    return items.values();
                }
            };
        }

        const channelsMap = new Map<string, any>([
            ["cat-1", mockCategory],
            ["forum-1", mockForum],
            ["chat-1", mockChat]
        ]);

        const mockGuild = {
            id: "guild-1",
            roles: { fetch: vi.fn(async () => createMockCollection(new Map())) },
            channels: { fetch: vi.fn(async () => createMockCollection(channelsMap)) }
        };

        const settings = new SettingsStore("/tmp/test-settings-dept-bind");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any, undefined, mockApi as any);

        await provisioner.bindExisting(mockGuild as any);
        expect(bindDepartmentDiscordMap).toHaveBeenCalledWith(
            "dept-1",
            expect.objectContaining({
                discordCategoryId: "cat-1",
                discordForumId: "forum-1",
                discordChatChannelId: "chat-1"
            })
        );
    });

    it("binds department forums with GrabBox names", async () => {
        const bindDepartmentDiscordMap = vi.fn(async () => ({}));
        const mockApi = {
            listDepartments: vi.fn(async () => [
                {
                    id: "dept-assets",
                    name: "Assets",
                    slug: "assets",
                    supervisorSpecialties: [],
                    contributorSpecialties: [],
                    shotTypes: []
                },
                {
                    id: "dept-vfx",
                    name: "Lighting and VFX",
                    slug: "lighting-and-vfx",
                    supervisorSpecialties: [],
                    contributorSpecialties: [],
                    shotTypes: []
                }
            ]),
            bindDepartmentDiscordMap
        };

        const mockCategoryAssets = { id: "cat-assets", name: "Assets", type: 4 };
        const mockForumAssets = { id: "forum-assets", name: "Assets-GrabBox", type: 15, parentId: "cat-assets" };
        const mockCategoryVfx = { id: "cat-vfx", name: "Lighting and VFX", type: 4 };
        const mockForumVfx = { id: "forum-vfx", name: "Lighting-VFX-GrabBox", type: 15, parentId: "cat-vfx" };

        function createMockCollection<T>(items: Map<string, T>): {
            find(fn: (item: T) => boolean): T | undefined;
            get(key: string): T | undefined;
            values(): IterableIterator<T>;
        } {
            return {
                find(fn: (item: T) => boolean): T | undefined {
                    for (const item of items.values()) {
                        if (fn(item)) {
                            return item;
                        }
                    }
                    return undefined;
                },
                get(key: string): T | undefined {
                    return items.get(key);
                },
                values(): IterableIterator<T> {
                    return items.values();
                }
            };
        }

        const channelsMap = new Map<string, any>([
            ["cat-assets", mockCategoryAssets],
            ["forum-assets", mockForumAssets],
            ["cat-vfx", mockCategoryVfx],
            ["forum-vfx", mockForumVfx]
        ]);

        const mockGuild = {
            id: "guild-1",
            roles: { fetch: vi.fn(async () => createMockCollection(new Map())) },
            channels: { fetch: vi.fn(async () => createMockCollection(channelsMap)) }
        };

        const settings = new SettingsStore("/tmp/test-settings-grabbox-bind");
        const provisioner = new ServerProvisioner(settings, { warn: vi.fn(), info: vi.fn() } as any, undefined, mockApi as any);

        await provisioner.bindExisting(mockGuild as any);
        expect(bindDepartmentDiscordMap).toHaveBeenCalledWith(
            "dept-assets",
            expect.objectContaining({
                discordCategoryId: "cat-assets",
                discordForumId: "forum-assets"
            })
        );
        expect(bindDepartmentDiscordMap).toHaveBeenCalledWith(
            "dept-vfx",
            expect.objectContaining({
                discordCategoryId: "cat-vfx",
                discordForumId: "forum-vfx"
            })
        );
    });
});
