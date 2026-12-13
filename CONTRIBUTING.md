# Contributing

Hey, thanks for your interest in contributing to Project Stairway! This monorepo contains everything behind our studio's community and production tooling.

## Code of Conduct

By participating, you agree to follow our [Code of Conduct](https://dev-app.projectstairway.net/legal/acceptable-use). Be kind, assume good faith, and keep discussion focused on the work.

## Security

Do not report vulnerabilities in public issues or pull requests. Read the [security policy](SECURITY.md) and use GitHub's private vulnerability reporting.

## Commit messages and pull request titles

Commit messages and pull request titles must follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). CI checks both. Releases and their changelogs come from these messages.

```
type(scope): subject in the imperative mood, without a final period
```

| Type       | Use it for                                   | Release |
| ---------- | -------------------------------------------- | ------- |
| `feat`     | A new feature                                | minor   |
| `fix`      | A bug fix                                    | patch   |
| `perf`     | A performance improvement                    | patch   |
| `refactor` | A code change that does not change behaviour | patch   |
| `docs`     | Documentation only                           | patch   |
| `style`    | Formatting only                              | patch   |
| `test`     | Tests only                                   | patch   |
| `build`    | Build system or dependencies                 | patch   |
| `ci`       | GitHub Actions workflows                     | patch   |
| `chore`    | Other maintenance                            | patch   |
| `revert`   | A revert of an earlier commit                | patch   |

Add `!` after the type or scope (`feat(api)!: remove the v1 routes`), or a `BREAKING CHANGE:` footer, for a breaking change. A breaking change releases a new major version.

Common scopes: `api`, `web`, `discord`, `landing`, `script`, `contracts`, `scoring`, `ci`, `docker`, `deps`.

To check each commit message on your machine before you commit, enable the hook once:

```bash
git config core.hooksPath .githooks
```

You can also check a range yourself: `node scripts/CheckCommits.ts --range origin/development..HEAD`.

## Releases

Every merge into `master` creates a release. The Images workflow calculates the next version from the commits since the last tag, creates the Git tag and publishes a GitHub Release with the changelog. Run `npm run release:preview` to see the next version and its notes.

The web app footer shows the version, the commit and the channel: **Production** for `master` and **Canary** for `development`.

## AI Usage Policy

AI tools (Claude Code, Copilot, Cursor, ChatGPT, and similar) are allowed in this project, under the following rules. These rules are mandatory and non-negotiable.

### 1. You must review ALL AI-generated code.

Every line of code AI-generated or modified by AI must be read and understood by you before it is committed. "The AI wrote it" is not an acceptable explanation for a bug, security issue or design choice. If you're unable to explain a change in a review, then don't submit it.

### 2. AI must never make a commit in your place

AI agents may edit files in your working tree, but they **must not** run `git commit`, `git push`, `git tag`, `git merge`, `git rebase`, amend commits, or open pull requests on your behalf. Commits made by an agent may be rejected, and you may be permanently barred from contributing.

### 3. You are responsible for the code your agents write

Code produced by an agent you ran is your code. You are accountable for its correctness, security, licensing, and quality, exactly as if you had typed it yourself. That includes making sure it doesn't contain copied code with incompatible licenses, leaked secrets, or fabricated APIs.
