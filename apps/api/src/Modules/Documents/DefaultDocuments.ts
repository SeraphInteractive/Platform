import { DocumentSlug } from "@platform/contracts";
import type { StoredDocumentSection } from "../../Infrastructure/Database/Schema.js";

export interface DefaultDocument {
    readonly title: string;
    readonly sections: readonly StoredDocumentSection[];
}

export const defaultDocuments: Readonly<Record<DocumentSlug, DefaultDocument>> = {
    [DocumentSlug.Guidelines]: {
        title: "Stairway Guidelines",
        sections: [
            {
                id: "overview",
                title: "Overview",
                html: `<p>Project Stairway is a community-made 3D animated Minecraft movie built in Blender, led by MattSquared (CEO of Squared Media, makers of <em>Songs of War</em>) with department supervisors and operated on the web by Seraph Interactive.</p>
<p>Project Stairway has two goals: to produce a community made movie, and to create a positive, safe, and free learning community for anyone who wishes to participate. Whether you're around in <a href="https://discord.gg/WP7dhVzkaV" target="_blank" rel="noopener noreferrer nofollow">Discord</a> to share work and get feedback from more experienced artists, vote on decisions the production team puts to the community, or pitch in as a contributor across the areas that need help, there is something here to look forward to.</p>
<h3>Common Questions</h3>
<p><strong>Do I need prior studio experience?</strong><br />No. New artists are welcome to share WIP renders in Discord for feedback, vote in community rounds, or start with smaller Easy tasks once signed up for a specialty.</p>
<p><strong>How do decisions and pitches work?</strong><br />Creative calls run on <a href="/voting">Voting</a>. Leads screen community pitches into finalists, verified voters rank their top picks, and locked phases turn into hands-on shot work in <a href="/grabbox">Grab-Box</a>.</p>
<p><strong>What tools does production use?</strong><br />Scenes and character rigs target Blender 4 and 5, paired with our sync tooling and compressed <code>MP4</code> or <code>WebM</code> viewport renders for supervisor review.</p>
<p><strong>Does participating cost anything, and where will it release?</strong><br />Everything is free to join. Approved contributors earn film credits under their <a href="/profile">Profile</a> name, and the finished movie premieres free on YouTube. More questions are answered in the FAQ channel on <a href="https://discord.gg/WP7dhVzkaV" target="_blank" rel="noopener noreferrer nofollow">Discord</a>.</p>
<h3>Roles &amp; Access</h3>
<table><thead><tr><th>Role</th><th>Unlocked by</th><th>What you can do</th></tr></thead><tbody>
<tr><td><strong>Member</strong></td><td>Join Discord and accept <a href="/legal/terms">Terms of Service</a></td><td>Browse voting rounds, Grab-Box tasks, roadmap, positions, and public submissions.</td></tr>
<tr><td><strong>Voter</strong></td><td>Verify email at <a href="/verify">Verify</a> and vote</td><td>Vote in ranked and binary rounds, keep 1 active pitch per open round, and embed media in Discord.</td></tr>
<tr><td><strong>Contributor</strong></td><td>Get a pitch approved or submit a Grab-Box task</td><td>Pick up to 2 Grab-Box specialties (up to 3 total with lead-assigned roles) and claim tasks once your <a href="/cla">CLA</a> is active.</td></tr>
<tr><td><strong>Senior Contributor</strong></td><td>Awarded by leads for consistent delivery</td><td>Priority early access to claim senior-locked Hard and Complex tasks during lock windows.</td></tr>
<tr><td><strong>Supervisor</strong></td><td>Appointed department lead</td><td>Shortlist round finalists, publish Grab-Box tasks, review deliverables, and moderate threads.</td></tr>
<tr><td><strong>Admin</strong></td><td>Producers and platform operators</td><td>Manage departments, roles, permissions, round overrides, and platform configuration.</td></tr>
</tbody></table>`
            },
            {
                id: "conduct",
                title: "Conduct",
                html: `<p>Feedback stays focused on the work itself: animation curves, topology, rigging weights, lighting, and story clarity. Speak plainly when reviewing someone's shot without personal digs.</p>
<ul><li>Only claim a task when you have room in your schedule to finish it. Drop a claim early with <code>/release-task</code> or the task page button if plans change.</li><li>List collaborators accurately on shared work, speak up early in your task thread when blocked, and respect supervisor sign-off calls on shot continuity.</li></ul>`
            },
            {
                id: "server-rules",
                title: "Server Rules",
                html: `<p>These apply across Discord and the web platform (short version on <a href="/rules">Discord Rules</a>).</p>
<ol><li><strong>Age 13+:</strong> Follow Discord's Terms of Service. Anyone under 13 is removed immediately.</li><li><strong>Hate speech &amp; harassment:</strong> Slurs, harassment, racism, sexism, homophobia, transphobia, stereotyping, or refusing pronouns results in removal.</li><li><strong>Keep channels 13+:</strong> NSFW or gore media, romantic advances, flirting, bullying, unsolicited venting, and self-harm jokes are prohibited.</li><li><strong>Privacy:</strong> Never ask for or share personal addresses, phone numbers, or private details.</li><li><strong>Channel discipline:</strong> Use matching department channels, skip ping spam and promo DMs, and do not share malware, pirated files, exploits, or impersonate anyone.</li><li><strong>Moderation &amp; tickets:</strong> Follow moderator calls in-channel and open a Discord ticket if a warning needs review.</li></ol>
<p>These rules are not carved in stone and may change as project needs shift. Use common sense on gray areas, and keep in mind that moderation calls rest on staff discretion.</p>`
            },
            {
                id: "licensing",
                title: "Licensing",
                html: `<p>Upload only original work you built yourself or third-party assets carrying an open license cleared for commercial-scale adaptation. Ripped game files, uncredited copyrighted rigs or models, and AI outputs without provable training rights are rejected.</p>
<p>Every production contributor signs the <a href="/cla">Contributor License Agreement</a> before claiming Grab-Box work (contributors under 18 complete parent or guardian consent inside the same <a href="/cla">CLA flow</a>). You retain personal copyright in your original files while granting Project Stairway and Squared Media a perpetual, worldwide, royalty-free license to adapt, composite, render, and distribute your work across the feature film and behind-the-scenes releases.</p>`
            },
            {
                id: "departments",
                title: "Departments",
                html: `<p>Work splits across five departments, each backed by specialty roles, dedicated Grab-Box shot types, and lead reviewers. Apply for open spots on <a href="/positions">Positions</a> (contributors can self-pick up to 2 Grab-Box specialties, or hold up to 3 total when assigned internal crew roles).</p>
<table><thead><tr><th>Department</th><th>Specialties</th><th>Focus</th></tr></thead><tbody>
<tr><td><strong>Art &amp; Writing</strong></td><td>Concept Artist, Screenwriter</td><td>Concept art, color scripts, beat boards, and script drafts.</td></tr>
<tr><td><strong>Assets</strong></td><td>3D Modeler, Surface Texture Artist, Rigger</td><td>Environments, props, hero characters, shaders, textures, and rigs.</td></tr>
<tr><td><strong>Animation</strong></td><td>Layout Artist, Animator</td><td>Camera blocking, staging, acting shots, and polish.</td></tr>
<tr><td><strong>Lighting &amp; VFX</strong></td><td>Lighting Artist, VFX Artist</td><td>Shot lighting, atmospherics, cloth/hair CFX, and particles.</td></tr>
<tr><td><strong>Post-Production</strong></td><td>Video Editor, Sound Designer, Voice Actor</td><td>Cutting, voice recording, Foley, score, and final mix.</td></tr>
</tbody></table>`
            },
            {
                id: "voting",
                title: "Voting",
                html: `<p>Creative decisions run on <a href="/voting">Voting</a> and track live in Discord through <code>/rounds</code>.</p>
<h4>Ranked 3-2-1 Choice</h4>
<p>Used for open story pitches, character designs, and art direction. Verified voters can keep 1 active pitch per round (admins are uncapped) and withdraw an entry while the round stays open. Department leads screen pitches and approve finalists within each round's target bounds (3 to 20 entries, defaulting to 5) before ballots open.</p>
<p>Voters rank their top 3 picks per ballot. First place scores 3 points, second scores 2, and third scores 1:</p>
<pre><code>Score = (3 x 1st) + (2 x 2nd) + (1 x 3rd)</code></pre>
<p>When a round has few ballots, early totals can swing wildly, so standings blend each entry toward the round average using a prior weight of <code>30</code> ballots until turnout builds up:</p>
<pre><code>Smoothed Score = (Score + 30 x Mean Score) / (Total Ballots + 30)</code></pre>
<p>Close races also run a confidence check across ballots so statistical toss-ups are flagged instead of calling accidental gaps.</p>
<h4>Binary Choice</h4>
<p>Head-to-head A/B polls for lighting keys, framing tests, and look comparisons, decided directly by vote share.</p>`
            },
            {
                id: "fair-play",
                title: "Fair Play",
                html: `<p>One person, one account. Voting requires Discord login plus a quick email check at <a href="/verify">Verify</a>. We hash verified emails one-way on the server to catch duplicate accounts and never store your actual email address.</p>
<p>Once an entry passes 10 ballots, automated integrity checks watch for unusual patterns before locking final standings:</p>
<ul><li><strong>Vote spikes:</strong> Flags sudden bursts of ballots arriving within a 5-minute window compared to normal traffic.</li><li><strong>Lopsided rankings:</strong> Flags entries receiving an unusual share of 1st-place votes with almost no 2nd or 3rd placements.</li><li><strong>Coordinated ballots:</strong> Spots identical slate voting and tightly grouped ballot patterns that suggest organized brigading.</li></ul>
<p>Fake ballots are removed from results, and multi-accounting leads to permanent blacklisting on Discord and the site.</p>`
            },
            {
                id: "grab-box",
                title: "Grab-Box",
                html: `<p><a href="/grabbox">Grab-Box</a> handles production task assignments and QA review. Browse open tasks in the browser or run <code>/available-tasks</code> and <code>/take-task</code> in Discord once your <a href="/cla">CLA</a> and matching specialty are active.</p>
<p>Contributors normally hold 1 active claim at a time, with the deadline timer starting immediately on claim. Overdue shots return automatically to the open pool so production stays moving without stalled claims.</p>
<table><thead><tr><th>Difficulty</th><th>Deadline</th><th>Typical Scope</th></tr></thead><tbody>
<tr><td><strong>Easy</strong></td><td>5 days</td><td>Small props and cleanup tasks.</td></tr>
<tr><td><strong>Medium</strong></td><td>7 days</td><td>Secondary props, environment kits, and background loops.</td></tr>
<tr><td><strong>Hard</strong></td><td>10 days</td><td>Character acting shots or lighting passes (supports Senior Contributor priority window).</td></tr>
<tr><td><strong>Complex</strong></td><td>14 days</td><td>Multi-character sequences, heavy VFX sims, or hero environments (supports Senior Contributor priority window).</td></tr>
</tbody></table>`
            },
            {
                id: "workspace",
                title: "Workspace",
                html: `<p>Keep Blender scene files clean so downstream lighting and render steps open smoothly for other artists:</p>
<ul><li><strong>Clean Blender scenes (4/5):</strong> Pack textures into your <code>.blend</code> file (or use relative project paths), organize objects into clear collections, and keep modifiers non-destructive when possible.</li><li><strong>Include a preview video:</strong> Upload a quick <code>MP4</code> or <code>WebM</code> viewport render alongside your scene file so leads can review motion and framing before downloading large files.</li><li><strong>Sync and review tools:</strong> Grab the <code>stairway-sync</code> Blender add-on from your profile (or supported Clustta tools) after signing the <a href="/cla">CLA</a> to save checkpoints while working and send finished shots straight into supervisor QA. Source downloads stay limited to leads during review.</li></ul>`
            },
            {
                id: "pipeline",
                title: "Pipeline",
                html: `<p>Live shot counts and milestone status update on <a href="/roadmap">Roadmap</a> across eight sequential phases:</p>
<ol><li><strong>Phase 0 - Pre-Production:</strong> Community story pitch vote, screenplay writing, and script lock.</li><li><strong>Phase 1 - Animatic:</strong> Visual style votes, main character rigs, 3D camera storyboards, scratch voice, and animatic lock.</li><li><strong>Phase 2 - LookDev:</strong> Production modeling, deformation rigging, shaders/textures, and asset registry lock.</li><li><strong>Phase 3 - Layout:</strong> Rough scene blocking, set dressing, and locked camera framing.</li><li><strong>Phase 4 - Animation &amp; Effects:</strong> Grab-Box shot animation, background animation, cloth/hair CFX, and FX simulations.</li><li><strong>Phase 5 - Lighting &amp; Post:</strong> Shot lighting continuity, multi-layer EXR/PNG renders, compositing, and color grading.</li><li><strong>Phase 6 - Sound:</strong> Final voice recording, Foley, original score, and surround mix.</li><li><strong>Phase 7 - Release:</strong> Trailers, credit verification, and free public premiere on YouTube.</li></ol>`
            },
            {
                id: "credits",
                title: "Credits",
                html: `<p>Contributors with approved Grab-Box deliverables, winning vote pitches, or active department roles appear in the official credits under their verified <a href="/profile">Profile</a> name and completed shot credits.</p>
<p>If you later delete your account from <a href="/profile">Profile</a>, public film credits and submissions can be masked to <code>Anonymous contributor</code> while sealed CLA records remain archived for legal release compliance.</p>`
            }
        ]
    },
    [DocumentSlug.Rules]: {
        title: "Discord Rules",
        sections: [
            {
                id: "tos-respect",
                title: "1. Discord ToS & Respect",
                html: `<p>Joining Project Stairway means agreeing to follow Discord's Terms of Service and confirming you are at least 13 years old. Anyone found to be under 13 will be removed from the server immediately.</p>
<p>Think mindfully of other members and treat everyone in the community, moderation team, and studio staff with respect:</p>
<ul><li>Respect differences in religious beliefs, gender, and personal identity, including using people's correct pronouns.</li><li>Never discriminate against or stereotype members based on traits or identities.</li><li>Threats, harassment, mockery, insults, condescending behavior, or racist, sexist, homophobic, and transphobic content result in immediate removal from both Discord and the platform.</li></ul>`
            },
            {
                id: "safety-privacy",
                title: "2. Safety & Privacy (13+)",
                html: `<p>Project Stairway is open to 13+ users, so community safety comes first. Actions that put members in harm's way or make the space unsafe or uncomfortable are prohibited.</p>
<ul><li>Bullying, intimidation, personal attacks, violating stated boundaries, and sexualizing members are not allowed.</li><li>Keep romantic or sexual advances, attempts at romantic or sexual relationships, unwanted flirting, and sexually suggestive comments or NSFW media out of this server.</li><li>Leave jokes about self-harm or sexual assault, dark shock topics, and unsolicited venting outside server chats.</li><li>Never give out your own sensitive personal details, ask members for private information, or share and leak someone else's personal information.</li></ul>`
            },
            {
                id: "server-manners",
                title: "3. Server Manners & Conduct",
                html: `<p>Keep channels organized so contributors and visitors can find help and feedback easily:</p>
<ul><li>Keep conversations and media inside their matching department or topic channels.</li><li>Do not spam repetitive messages or ping people repeatedly without reason.</li><li>No self-promotion. This server is not here to advertise yourself or outside businesses, including unsolicited promo DMs.</li><li>Never share harmful links or files (malware, viruses, propaganda, or pirated content), do not exploit bugs, and do not pretend to be another member by copying usernames, nicknames, profile pictures, or speech patterns.</li><li>Report issues, bugs, spam links, viruses, or conflicts to staff promptly.</li></ul>`
            },
            {
                id: "moderation",
                title: "4. Moderation & Discretion",
                html: `<p>Respect moderators and their decisions, follow instructions when given by a moderator in-channel, and do not ignore them or argue over rulings in public chat. If you believe a situation or warning was handled incorrectly, open a Support Ticket in Discord.</p>
<ul><li>AutoMod filters profanity, slurs, and obfuscated variants across public channels.</li><li>Escalation steps from 1st offence (3 warnings = 24h mute) to 2nd offence (+1 warning = 1-week mute) and 3rd offence (+1 warning = 1-month ban), with warnings decaying after 30 days.</li><li>These rules are not carved in stone and may change over time as project needs or criteria shift. Use common sense when navigating gray areas, and keep in mind moderation decisions sit at staff discretion.</li></ul>`
            },
            {
                id: "platform-links",
                title: "5. Platform, Grab-Box & Links",
                html: `<p>New members hold text access in public channels until completing email verification on <a href="/verify">Verify</a>, which unlocks voting and Discord embeds. Claiming tasks on <a href="/grabbox">Grab-Box</a> requires an active <a href="/cla">CLA</a> and matching specialty (1 active claim at a time via <code>/available-tasks</code> or <code>/take-task</code>, released early with <code>/release-task</code> if blocked), paired with packed <code>.blend</code> files and compressed <code>MP4</code> or <code>WebM</code> previews.</p>
<ul><li><a href="https://projectstairway.net/guidelines">Stairway Guidelines</a></li><li><a href="https://projectstairway.net/grabbox">Grab-Box Tasks</a></li><li><a href="https://projectstairway.net/cla">Contributor License Agreement</a></li><li><a href="https://projectstairway.net/legal/terms">Terms of Service</a></li></ul>`
            }
        ]
    },
    [DocumentSlug.Terms]: {
        title: "Terms of Service",
        sections: [
            {
                id: "acceptance",
                title: "1. Acceptance of Terms",
                html: "<p>By accessing or using the Project Stairway web platform, API services, or connected Discord bot, you agree to be bound by these Terms of Service, our Privacy Policy, and our Acceptable Use Policy. If you do not agree to these terms, you must not use the platform.</p>"
            },
            {
                id: "accounts",
                title: "2. Account Registration & Sybil Prevention",
                html: "<p>To vote on production rounds or claim Grab-Box tasks, you must authenticate through Discord OAuth2 and complete zero-knowledge email verification. You agree to maintain only one account. Operating multiple accounts, automating account interactions, or bypassing anti-sybil protections is grounds for permanent disqualification and blacklisting.</p>"
            },
            {
                id: "contributions",
                title: "3. Contributor License & Intellectual Property",
                html: "<p>You retain personal ownership of original intellectual property you create. By submitting deliverables, scene files, pitches, or media to Project Stairway, you grant Project Stairway and Squared Media an irrevocable, perpetual, worldwide, royalty-free, transferable license to reproduce, adapt, modify, perform, composite, render, and distribute your submissions in the final film production, promotional campaigns, behind-the-scenes documentation, and related media in all formats now known or hereafter devised.</p>"
            },
            {
                id: "warranties",
                title: "4. Representations & Warranties",
                html: "<p>You represent and warrant that: (a) all material you submit is your original creation or you possess all necessary rights and licenses to grant the rights herein; (b) your submissions do not infringe upon any third-party copyright, trademark, patent, trade secret, or privacy right; and (c) your submissions contain no malicious code, unauthorized rips, or deceptive synthetic outputs.</p>"
            },
            {
                id: "governance",
                title: "5. Production Authority & Sanctions",
                html: "<p>Project Stairway supervisors and directors retain sole editorial and technical discretion over all round curation, deliverable QA, task approvals, and scene integration. The platform administrators reserve the right to suspend accounts, release claimed tasks, invalidate fraudulent ballots, or terminate access for violations of these terms.</p>"
            },
            {
                id: "disclaimer",
                title: "6. Limitation of Liability & Disclaimers",
                html: "<p>Project Stairway is provided 'as is' without warranties of any kind. Squared Media and project maintainers shall not be liable for any indirect, incidental, or consequential damages arising from platform downtime, lost submissions, or service modifications.</p>"
            }
        ]
    },
    [DocumentSlug.Privacy]: {
        title: "Privacy Policy",
        sections: [
            {
                id: "zk-verification",
                title: "1. Zero-Knowledge Email Verification",
                html: "<p>Project Stairway utilizes a zero-knowledge anti-sybil architecture. When you verify your email address to vote, the platform computes a one-way cryptographic HMAC-SHA256 digest using a secret server pepper. <strong>We do not store your plaintext email address in our database.</strong> The hash is retained solely to enforce one-person-one-vote mathematical invariants.</p>"
            },
            {
                id: "discord-data",
                title: "2. Discord Profile Data",
                html: "<p>When you authenticate via Discord OAuth2, we receive your Discord User ID, username, global display name, and avatar hash. This information is used to manage your studio permissions, display contributor credits, synchronize server roles, and deliver notification DMs.</p>"
            },
            {
                id: "telemetry-logs",
                title: "3. Operational Logs & Telemetry",
                html: "<p>We log platform interactions including ballot timestamps, task claims, deliverable uploads, and IP routing telemetry (via Cloudflare). These logs are processed automatically to detect bot attacks, velocity bursts, and voting anomalies, and are retained in accordance with standard infrastructure safety cycles.</p>"
            },
            {
                id: "data-sharing",
                title: "4. Data Sharing & Third Parties",
                html: "<p>We do not sell, rent, or monetize your personal data. Data is shared only with trusted infrastructure providers (Cloudflare for edge routing, Dokploy/Traefik for container hosting, Discord for identity authentication) strictly to operate the platform.</p>"
            }
        ]
    },
    [DocumentSlug.AcceptableUse]: {
        title: "Acceptable Use Policy",
        sections: [
            {
                id: "prohibited-activities",
                title: "1. Prohibited Activities",
                html: "<p>You may not engage in any of the following activities on the platform or studio Discord:</p><ul><li>Attempting to manipulate, brigade, script, or sybil-attack community voting ballots.</li><li>Using automated bots, scrapers, or self-bots to claim tasks or cast votes.</li><li>Uploading malware, corrupted files, deceptive blender scripts, or copyright-infringing assets.</li><li>Harassing, doxxing, impersonating, or abusing community members, supervisors, or directors.</li><li>Circumventing bans, blacklists, or security boundaries.</li></ul>"
            },
            {
                id: "enforcement",
                title: "2. Investigation & Enforcement",
                html: "<p>Platform administrators actively investigate telemetry alerts and user reports. Suspected violations will result in immediate investigative quarantine, followed by role revocation, submission forfeiture, or permanent blacklisting upon confirmation of bad faith.</p>"
            }
        ]
    },
    [DocumentSlug.Cla]: {
        title: "Contributor License Agreement",
        sections: [
            {
                id: "unpublished",
                title: "Not published yet",
                html: "<p>The Contributor License Agreement hasn't been published yet. You can sign it once it's available.</p>"
            }
        ]
    }
};
