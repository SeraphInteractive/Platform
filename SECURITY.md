# Security Policy

Thank you for helping keep Project Stairway and its users safe. This policy explains how to report a vulnerability, what we do with your report, and what you can expect from us.

It follows the [OpenSSF Guide to Coordinated Vulnerability Disclosure for Open Source Projects](https://github.com/ossf/oss-vulnerability-guide).

## Report a vulnerability

**Do not report security vulnerabilities through public GitHub issues, pull requests, discussions or Discord.**

Report it privately through GitHub:

1. Go to the [**Security** tab](https://github.com/SeraphInteractive/Platform/security) of this repository.
2. Click **Report a vulnerability** ([direct link](https://github.com/SeraphInteractive/Platform/security/advisories/new)).
3. Fill in the form. Only the maintainers and you can see the report.

If you cannot use GitHub, contact a maintainer on our Discord server and ask for a private channel. Do not put details of the vulnerability in a public message.

### Include in your report

The more of this you give us, the faster we can fix it:

- The type of issue (for example, broken access control, XSS, SQL injection, SSRF).
- The affected component (API, web app, Discord bot, landing page, script app, infrastructure) and the file paths, routes or commands involved.
- The commit, release or deployment you tested (the web app footer shows the version and commit).
- Step-by-step instructions to reproduce the issue, and any special configuration.
- A proof of concept, if you have one.
- The impact: what an attacker can do, and what they need first (an account, a role, user interaction).
- Whether the issue is already public or known to others.
- How you want to be credited.

### Leaked credentials

If you find a token, password, API key or webhook URL that belongs to this project (in a commit, an image, a log or anywhere else), report it through the same private channel. **Do not use it, test it or post it.** We rotate exposed credentials immediately, including development credentials.

## What happens next

| Step               | Target                                                                       |
| ------------------ | ---------------------------------------------------------------------------- |
| Acknowledgement    | Within 3 days of your report                                                 |
| Initial assessment | Within 7 days: we confirm the issue or explain why we do not consider it one |
| Fix and deployment | Based on severity (see below)                                                |
| Public disclosure  | After the fix is deployed, and within 90 days of your report                 |

We are a small team of volunteers. We take every report seriously, but these are targets, not guarantees. We keep you informed while we work, and we tell you if we expect a delay.

1. **Triage.** A maintainer confirms the issue, finds the affected versions and assigns a severity.
2. **Fix.** We develop the fix in a private fork linked to the GitHub Security Advisory. We can invite you to review it.
3. **Deploy.** We deploy the fix to all official deployments before we disclose the issue. Security fixes can bypass the normal release cycle.
4. **Disclose.** We publish a GitHub Security Advisory with a description, the affected and fixed versions, and credit to you (if you agree). We ask GitHub for a CVE identifier when the issue affects people who run their own copy of the software.

### Severity and fix targets

We assess severity with [CVSS v4.0](https://www.first.org/cvss/v4.0/) and map it to our internal incident scale:

| Severity | CVSS     | Incident level | Target to deploy a fix |
| -------- | -------- | -------------- | ---------------------- |
| Critical | 9.0–10.0 | SEV-1          | 7 days                 |
| High     | 7.0–8.9  | SEV-2          | 30 days                |
| Medium   | 4.0–6.9  | SEV-3          | 60 days                |
| Low      | 0.1–3.9  | SEV-4          | 90 days                |

If a vulnerability is actively exploited, we start our incident response process immediately. This can include taking affected services offline.

### Disclosure deadline

Our default disclosure deadline is **90 days** from the report, or earlier when the fix is deployed and users have had time to update. We can agree to a different date with you if a fix needs more time. If we do not respond to your report, or do not make progress, you may disclose after 90 days. Please tell us before you do.

## Supported versions

Project Stairway is a hosted service with continuous releases. Version numbers come from [GitHub Releases](https://github.com/SeraphInteractive/Platform/releases).

| Version                                  | Supported |
| ---------------------------------------- | --------- |
| Latest release (production)              | ✅        |
| `development` branch (canary deployment) | ✅        |
| Earlier releases                         | ❌        |

If you run your own copy, update to the latest release to get security fixes.

## Scope

**In scope:**

- The source code in this repository: `apps/api`, `apps/web`, `apps/discord`, `apps/landing`, `apps/script` and `packages/*`.
- Official deployments of Project Stairway on `projectstairway.net` and its subdomains.
- Our container images (`ghcr.io/seraphinteractive/platform-*`), GitHub Actions workflows and build configuration.

**Out of scope:**

- Denial of service, load testing, spam and other volumetric attacks.
- Social engineering, phishing or physical attacks against team members or users.
- Vulnerabilities in third-party services (Discord, Cloudflare, GitHub). Report those to the vendor. Our _integration_ with them is in scope.
- Reports from automated scanners with no demonstrated impact.
- Missing security headers, cookie flags, SPF, DKIM or DMARC records with no demonstrated impact.
- Self-XSS, and clickjacking on pages with no sensitive actions.
- Vulnerabilities that need a compromised device, a rooted device or an outdated browser.
- Dependency vulnerabilities that cannot be reached from our code. Dependabot and CodeQL already monitor these.

## Rules for security research

We will not take legal action against, or ask law enforcement to investigate, people who research and report vulnerabilities in good faith under this policy. To stay in good faith:

- Test only with accounts that you own, or with the explicit permission of the account owner.
- Prefer a local instance (`docker compose`, see the [README](README.md)) to the production service.
- Do not access, change, keep or delete data that does not belong to you. If you access other people's data by accident, stop, tell us, and delete what you have.
- Do not degrade the service for other users.
- Do not use a vulnerability more than is necessary to prove it.
- Give us reasonable time to fix the issue before you disclose it.

If you are not sure whether something is allowed, ask us first through a private report.

We do not run a paid bug bounty program. We credit every valid report in the advisory and the release notes, unless you prefer to stay anonymous.

## Security practices

For contributors, the following controls protect this project:

- Branch protection on `master` and `development`. Only the Technical Lead can merge.
- Code review for every change. Changes to authentication, the database and security controls get additional review.
- Secret scanning (`npm run security:secrets` and GitHub secret scanning), CodeQL analysis, Dependabot updates and container image scanning with Trivy.
- Signed container images with build provenance and an SBOM.
- Multi-factor authentication on all accounts with access to the project.

When an incident affects users, we publish a post-incident review.
