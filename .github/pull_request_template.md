<!--
Thank you for contributing! Before you open this pull request:

- The title must follow Conventional Commits, for example "feat(web): show the version in the footer".
  CI checks the title and every commit. The title becomes the release note.
- Keep to one change per pull request. We ask you to split pull requests that contain unrelated changes.
- Target the `development` branch. Only release pull requests target `master`.
- Do NOT report security vulnerabilities here. See SECURITY.md.

Delete the comments as you fill in the template.
-->

## Summary

<!-- What does this change, and why? Write for a reviewer who has not seen the task. -->

**Task:** <!-- Link the issue or task, for example "Closes #123". Each change needs a task. -->

## Area

<!-- Mark every area this pull request changes. The lead for each area reviews it. -->

- [ ] Backend (`apps/api`)
- [ ] Frontend (`apps/web`, `apps/script`)
- [ ] Landing page (`apps/landing`)
- [ ] Discord bot (`apps/discord`)
- [ ] Shared packages (`packages/*`)
- [ ] Infrastructure, CI or deployment
- [ ] Documentation

## Type of change

- [ ] Bug fix (`fix`)
- [ ] New feature (`feat`)
- [ ] Breaking change (`!` or `BREAKING CHANGE:`, for an API, database, configuration or behaviour change that needs action from others)
- [ ] Refactor, performance, docs, tests or maintenance

## Approach

<!--
How did you make the change, and where? List the important files or modules.
Tell us about alternatives you rejected, trade-offs, and anything you are unsure about.
-->

## Screenshots or recordings

<!-- Required for UI changes. Show before and after, on desktop and mobile, in light and dark themes. The UI/UX lead reviews these. Delete this section if there are no UI changes. -->

| Before | After |
| ------ | ----- |
|        |       |

## Testing

<!-- How did you test this change? Give the steps, so that a reviewer or a tester can do them again. -->

- [ ] I tested this change myself, and wrote down the steps above.
- [ ] `npm run verify` passes on my machine.
- [ ] I added or updated tests. If no tests are necessary, I explained why.

## Sensitive changes

<!-- Mark everything that applies. These changes get additional review. -->

- [ ] Authentication, sessions, permissions or roles
- [ ] Database schema or migrations (I generated a migration with `npm run db:generate`)
- [ ] Security controls (CSP, headers, rate limits, input validation, uploads)
- [ ] New or changed environment variables (I updated `.env.example`)
- [ ] New dependencies (I explained why each is necessary)
- [ ] None of the above

## Checklist

- [ ] This pull request has one purpose and contains no unrelated changes.
- [ ] I did not commit secrets, tokens, webhook URLs or real user data.
- [ ] I updated the documentation that this change affects.
- [ ] I read and understood all code in this pull request, including code that AI tools wrote ([AI Usage Policy](https://github.com/SeraphInteractive/Platform/blob/development/CONTRIBUTING.md#ai-usage-policy)).
- [ ] The commits are mine, and an AI agent did not commit or open this pull request for me.

## Notes for reviewers

<!-- Optional: where to start reading, known problems, follow-up work. -->
