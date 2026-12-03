# Changelog

Release notes for the Project Stairway Blender add-on (`stairway_sync`).

## Unreleased

## v0.2.0-alpha.1 (2026-12-03)

- Split `Save WIP` from `Submit Claimed Shot` and added a dedicated `4. Submit to Grab-box` section so WIP saves do not double as final shot turn-ins.
- Added playblast options when submitting (`Render` viewport H.264 MP4, `Upload File`, or `None`). Submitting auto-saves dirty `.blend` edits and pushes local shot changes first.
- Sessions, server preset, custom URLs, and workspace folder now save to `stairway_sync_auth.json` (`0600`) across restarts instead of needing `Save Preferences`, with startup auto-verify and clean reset on expired `401` tokens.
- Switched Discord login to single-use loopback auth codes scoped to workspace endpoints, with a static confirmation page after login.
- Added an automatic open/save link check popup that points to the exact object, material, node, or linked library referencing files outside the workspace, plus a one-click copy into `Assets/` or your shot and UDIM checks.
- Added studio Blender version mismatch warnings, live quota/freeze status (`Limits: X MB 24h | Y MB max`, `Assets R/W`), and multi-claim shot switching.
- Replaced hard deletes during pulls with `.stairway-trash/` backups and added `.stairwayignore` rules, upload retries, SHA verification checks, and optimistic version conflict checks.
- Cleaned up `R2` wording in panels and added full `importlib.reload` on add-on reload.

## v0.1.0-alpha.1 (2026-12-02)

- First alpha for Blender 4.0+ and 5.x (`Project Stairway Sync`).
- Local loopback (`127.0.0.1`) Discord sign-in for CLA-signed contributors plus manual session key verification.
- Unified `~/Stairway/` workspace layout with `Assets/` and `Shots/<department>/<shotCode>/` sync scopes (`Assets + My Shot`, `Assets Only`, `Assets + Department`, `Everything`).
- SHA-256 cached scanning, presigned single/multipart uploads and downloads, deletion sync, relative-path cleanup, and over-quota Discord DM supervisor approvals.
