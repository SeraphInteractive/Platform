import os
import tempfile
import textwrap
import threading
import bpy
from bpy.app.handlers import persistent

from . import api, auth, ignore, linking, sync

_TIMER_REGISTERED = False
_ALERT_PENDING = False
_LAST_ALERT_SIGNATURE = ""
_RESTORING_SETTINGS = False
_CLAIMED_ITEMS_CACHE = [("NONE", "No claimed shot", "")]
_MANAGEABLE_ITEMS_CACHE = [("NONE", "No department tasks", "")]
_BLOCKING_LINK_KINDS = frozenset({"OUTSIDE_WORKSPACE", "MISSING", "NON_RELATIVE", "PACKED", "VERSION_MISMATCH"})
_ALERT_POPUP_KINDS = frozenset({"OUTSIDE_WORKSPACE", "MISSING", "VERSION_MISMATCH"})
_PLAYBLAST_MIME_BY_EXT = {".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime"}


def get_prefs(context=None):
    ctx = context or bpy.context
    addon = ctx.preferences.addons.get(__package__)
    return addon.preferences if addon else None


def _active_urls(prefs) -> tuple[str, str]:
    return auth.resolve_urls(prefs.server_preset, prefs.custom_web_url, prefs.custom_api_url)


def _persist_prefs_settings(prefs) -> None:
    if prefs is None:
        return
    auth.save_settings(prefs.server_preset, prefs.custom_web_url, prefs.custom_api_url, prefs.workspace_dir)


def _on_setting_changed(self, _context):
    if _RESTORING_SETTINGS:
        return
    _persist_prefs_settings(self)
    sync.SYNC_STATE.update(error_text="")


def _session_info(prefs) -> tuple[str, str, str, str]:
    if prefs is None:
        return "", "", "", ""
    _, api_url = _active_urls(prefs)
    saved = auth.load_saved_session(api_url)
    tok = str(saved.get("token") or "")
    if not tok:
        return "", "", "", ""
    return (
        tok,
        str(saved.get("user_id") or prefs.user_id or ""),
        str(saved.get("username") or prefs.username or ""),
        str(saved.get("role") or prefs.user_role or ""),
    )


def _startup_restore_session():
    global _RESTORING_SETTINGS
    prefs = get_prefs(bpy.context)
    if prefs is None:
        return None
    saved_settings = auth.load_settings()
    if saved_settings:
        _RESTORING_SETTINGS = True
        try:
            preset = saved_settings.get("server_preset")
            if preset in ("PROD", "DEV", "CUSTOM"):
                prefs.server_preset = preset
            if isinstance(saved_settings.get("custom_web_url"), str):
                prefs.custom_web_url = saved_settings["custom_web_url"]
            if isinstance(saved_settings.get("custom_api_url"), str):
                prefs.custom_api_url = saved_settings["custom_api_url"]
            if isinstance(saved_settings.get("workspace_dir"), str) and saved_settings["workspace_dir"]:
                prefs.workspace_dir = saved_settings["workspace_dir"]
        finally:
            _RESTORING_SETTINGS = False

    legacy_token = (getattr(prefs, "api_token", "") or "").strip()
    if legacy_token:
        _, api_url = _active_urls(prefs)
        auth.save_saved_session(
            api_url,
            legacy_token,
            getattr(prefs, "user_id", ""),
            getattr(prefs, "username", ""),
            getattr(prefs, "user_role", ""),
        )
        prefs.api_token = ""

    token, uid, uname, urole = _session_info(prefs)
    if token:
        prefs.user_id = uid
        prefs.username = uname
        prefs.user_role = urole
        if not bpy.app.background:
            _, api_url = _active_urls(prefs)
            _start_worker(sync.refresh_manifest_worker, api_url, token, uid)
    return None


def _redraw_viewports():
    wm = getattr(bpy.context, "window_manager", None)
    if wm is None:
        return
    for window in wm.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                area.tag_redraw()


def _timer_tick():
    global _TIMER_REGISTERED
    _redraw_viewports()
    if sync.SYNC_STATE.snapshot()["busy"]:
        return 0.2
    _TIMER_REGISTERED = False
    return None


def _ensure_redraw_timer():
    global _TIMER_REGISTERED
    if not _TIMER_REGISTERED:
        _TIMER_REGISTERED = True
        bpy.app.timers.register(_timer_tick, first_interval=0.1)


def _start_worker(target, *args):
    _ensure_redraw_timer()
    thread = threading.Thread(target=target, args=args, daemon=True)
    thread.start()


def _claimed_shot_items(_self, _context):
    global _CLAIMED_ITEMS_CACHE
    snap = sync.SYNC_STATE.snapshot()
    claims = snap.get("active_claims") or []
    if not claims:
        _CLAIMED_ITEMS_CACHE = [("NONE", "No claimed shot", "")]
    else:
        _CLAIMED_ITEMS_CACHE = [
            (str(c.get("id")), f"{c.get('shotCode')} - {(c.get('title') or '')[:28]}", str(c.get("description") or ""))
            for c in claims
        ]
    return _CLAIMED_ITEMS_CACHE


def _manageable_shot_items(_self, _context):
    global _MANAGEABLE_ITEMS_CACHE
    snap = sync.SYNC_STATE.snapshot()
    shots_list = snap.get("manageable_shots") or []
    if not shots_list:
        _MANAGEABLE_ITEMS_CACHE = [("NONE", "No department tasks", "")]
    else:
        _MANAGEABLE_ITEMS_CACHE = [
            (
                str(s.get("id")),
                f"{s.get('shotCode')} ({s.get('status')}) - {(s.get('title') or '')[:24]}",
                str(s.get("description") or ""),
            )
            for s in shots_list
        ]
    return _MANAGEABLE_ITEMS_CACHE


def _selected_claim(context, snapshot: dict) -> dict | None:
    claims = snapshot.get("active_claims") or []
    if not claims:
        return None
    wm = getattr(context, "window_manager", None)
    chosen_id = getattr(wm, "stairway_active_shot_id", "") if wm else ""
    for c in claims:
        if c.get("id") == chosen_id:
            return c
    return claims[0]


def _selected_manageable_shot(context, snapshot: dict) -> dict | None:
    shots_list = snapshot.get("manageable_shots") or []
    if not shots_list:
        return None
    wm = getattr(context, "window_manager", None)
    chosen_id = getattr(wm, "stairway_target_shot_id", "") if wm else ""
    for s in shots_list:
        if s.get("id") == chosen_id:
            return s
    return shots_list[0]


def _shot_dept_slug(claim: dict, entries: list[dict], dept_by_id: dict[str, str] | None = None) -> str:
    shot_id = claim.get("id")
    dept_id = str(claim.get("departmentId") or "")
    if dept_by_id and dept_id in dept_by_id:
        return dept_by_id[dept_id]
    for entry in entries:
        if entry.get("shotId") == shot_id and entry.get("departmentSlug"):
            return entry["departmentSlug"]
    shot_type = claim.get("shotType", "")
    mapping = {
        "concept_art": "art-and-writing",
        "3d_modelling": "assets",
        "rigging": "assets",
        "surface_texture_art": "assets",
        "animation": "animation",
        "lighting": "lighting-and-vfx",
        "vfx": "lighting-and-vfx",
        "video_editing": "post-production",
        "sound_design": "post-production",
        "voice_acting": "post-production",
    }
    return mapping.get(shot_type, "animation")


def _run_link_check_and_alert(allow_popup: bool = False) -> list[dict]:
    global _ALERT_PENDING, _LAST_ALERT_SIGNATURE
    prefs = get_prefs(bpy.context)
    if prefs is None:
        return []
    root = bpy.path.abspath(prefs.workspace_dir)
    snap = sync.SYNC_STATE.snapshot()
    issues = linking.inspect_workspace_links_detailed(root, server_blender_pin=str(snap.get("required_blender_version") or ""))
    warnings = [item["summary"] for item in issues]
    sync.SYNC_STATE.update(link_issues=issues, last_warnings=warnings)

    in_workspace = bool(root and bpy.data.filepath and ignore.to_workspace_relpath(root, bpy.data.filepath) is not None)
    alert_issues = [item for item in issues if item.get("kind") in _ALERT_POPUP_KINDS]
    if allow_popup and in_workspace and alert_issues and not bpy.app.background:
        sig = "|".join(f"{i.get('kind')}:{i.get('name')}:{i.get('resolved_path')}" for i in alert_issues)
        if sig != _LAST_ALERT_SIGNATURE and not _ALERT_PENDING:
            _LAST_ALERT_SIGNATURE = sig
            _ALERT_PENDING = True

            def _open_dialog():
                global _ALERT_PENDING
                _ALERT_PENDING = False
                wm = getattr(bpy.context, "window_manager", None)
                if wm and wm.windows:
                    try:
                        bpy.ops.stairway.external_links_dialog("INVOKE_DEFAULT")
                    except Exception:
                        pass
                return None

            bpy.app.timers.register(_open_dialog, first_interval=0.25)
    return issues


@persistent
def _on_blend_load_post(_dummy):
    _run_link_check_and_alert(allow_popup=True)


@persistent
def _on_blend_save_post(_dummy):
    _run_link_check_and_alert(allow_popup=True)


def _render_locked_playblast(scene, dest_mp4_path: str) -> None:
    render = scene.render
    img = render.image_settings
    ff = render.ffmpeg
    prev = {
        "filepath": render.filepath,
        "use_file_extension": render.use_file_extension,
        "media_type": getattr(img, "media_type", None),
        "file_format": img.file_format,
        "ff_format": ff.format,
        "ff_codec": ff.codec,
        "ff_crf": ff.constant_rate_factor,
        "ff_preset": ff.ffmpeg_preset,
        "ff_audio": ff.audio_codec,
    }
    try:
        os.makedirs(os.path.dirname(dest_mp4_path), exist_ok=True)
        render.filepath = dest_mp4_path
        render.use_file_extension = False
        if hasattr(img, "media_type"):
            img.media_type = "VIDEO"
        img.file_format = "FFMPEG"
        ff.format = "MPEG4"
        ff.codec = "H264"
        ff.constant_rate_factor = "MEDIUM"
        ff.ffmpeg_preset = "GOOD"
        ff.audio_codec = "AAC" if any(s for s in getattr(bpy.data, "sounds", ())) else "NONE"
        bpy.ops.render.opengl(animation=True)
    finally:
        render.filepath = prev["filepath"]
        render.use_file_extension = prev["use_file_extension"]
        if prev["media_type"] is not None and hasattr(img, "media_type"):
            img.media_type = prev["media_type"]
        img.file_format = prev["file_format"]
        ff.format = prev["ff_format"]
        ff.codec = prev["ff_codec"]
        ff.constant_rate_factor = prev["ff_crf"]
        ff.ffmpeg_preset = prev["ff_preset"]
        ff.audio_codec = prev["ff_audio"]


class STAIRWAY_AddonPreferences(bpy.types.AddonPreferences):
    bl_idname = __package__

    server_preset: bpy.props.EnumProperty(
        name="Server",
        items=[
            ("PROD", "Prod (projectstairway.net)", "Production server"),
            ("DEV", "Dev (dev-app.projectstairway.net)", "Development server"),
            ("CUSTOM", "Custom", "Custom self-hosted URLs"),
        ],
        default="PROD",
        update=_on_setting_changed,
    )
    custom_web_url: bpy.props.StringProperty(name="Custom Web URL", default="http://localhost:3000", update=_on_setting_changed)
    custom_api_url: bpy.props.StringProperty(name="Custom API URL", default="http://localhost:3333", update=_on_setting_changed)
    workspace_dir: bpy.props.StringProperty(
        name="Workspace Folder",
        subtype="DIR_PATH",
        default=os.path.join(os.path.expanduser("~"), "Stairway"),
        update=_on_setting_changed,
    )
    # retained only to migrate/clear legacy userpref tokens; active tokens live in 0600 stairway_sync_auth.json
    api_token: bpy.props.StringProperty(name="Legacy Token", subtype="PASSWORD", default="")
    manual_key: bpy.props.StringProperty(name="Manual Key", subtype="PASSWORD", default="")
    username: bpy.props.StringProperty(name="Username", default="")
    user_id: bpy.props.StringProperty(name="User ID", default="")
    user_role: bpy.props.StringProperty(name="Role", default="")

    def draw(self, context):
        layout = self.layout
        layout.prop(self, "server_preset")
        if self.server_preset == "CUSTOM":
            layout.prop(self, "custom_web_url")
            layout.prop(self, "custom_api_url")
        layout.prop(self, "workspace_dir")
        layout.separator()
        token, _, username, role = _session_info(self)
        if token:
            layout.label(text=f"Signed in as @{username or 'unknown'} ({role or 'unverified'})")
            row = layout.row(align=True)
            row.operator("stairway.refresh_manifest", icon="FILE_REFRESH")
            row.operator("stairway.logout", icon="PANEL_CLOSE")
        else:
            layout.operator("stairway.login_discord", icon="URL")
            layout.prop(self, "manual_key", text="Manual Key (optional)")
            if self.manual_key.strip():
                layout.operator("stairway.verify_token", icon="CHECKMARK")


class STAIRWAY_OT_login_discord(bpy.types.Operator):
    bl_idname = "stairway.login_discord"
    bl_label = "Sign in with Discord"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        web_url, api_url = _active_urls(prefs)
        sync.SYNC_STATE.update(busy=True, error_text="", status_text="Waiting for authorization in browser...")
        _ensure_redraw_timer()

        def on_done(result):
            def apply_main():
                p = get_prefs(bpy.context)
                if p is None:
                    return None
                if result.error or not result.token:
                    sync.SYNC_STATE.update(busy=False, error_text=result.error or "Sign in cancelled", status_text="Idle")
                    _redraw_viewports()
                    return None
                try:
                    me = api.get_session_me(api_url, result.token)
                    uid = me.get("id", "")
                    uname = me.get("username", result.username)
                    urole = me.get("role", result.role)
                    auth.save_saved_session(api_url, result.token, uid, uname, urole)
                    _persist_prefs_settings(p)
                    p.user_id = uid
                    p.username = uname
                    p.user_role = urole
                    _start_worker(sync.refresh_manifest_worker, api_url, result.token, uid)
                except Exception as err:
                    sync.SYNC_STATE.update(busy=False, error_text=str(err), status_text="Session verification failed")
                    _redraw_viewports()
                return None

            bpy.app.timers.register(apply_main, first_interval=0.05)

        auth.start_discord_loopback_login(web_url, api_url, on_done)
        return {"FINISHED"}


class STAIRWAY_OT_verify_token(bpy.types.Operator):
    bl_idname = "stairway.verify_token"
    bl_label = "Verify Session Key"

    def execute(self, context):
        prefs = get_prefs(context)
        raw_key = (prefs.manual_key if prefs else "").strip()
        if prefs is None or not raw_key:
            self.report({"ERROR"}, "Paste a session key first.")
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            me = api.get_session_me(api_url, raw_key)
            uid = me.get("id", "")
            uname = me.get("username", "")
            urole = me.get("role", "")
            auth.save_saved_session(api_url, raw_key, uid, uname, urole)
            _persist_prefs_settings(prefs)
            prefs.manual_key = ""
            prefs.user_id = uid
            prefs.username = uname
            prefs.user_role = urole
            _start_worker(sync.refresh_manifest_worker, api_url, raw_key, uid)
            return {"FINISHED"}
        except Exception as err:
            sync.handle_worker_error(api_url, err, "Sign in failed")
            self.report({"ERROR"}, str(err))
            return {"CANCELLED"}


class STAIRWAY_OT_logout(bpy.types.Operator):
    bl_idname = "stairway.logout"
    bl_label = "Sign Out"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is not None:
            _, api_url = _active_urls(prefs)
            token, _, _, _ = _session_info(prefs)
            if token:
                threading.Thread(target=api.logout_token, args=(api_url, token), daemon=True).start()
            auth.clear_saved_session(api_url)
            prefs.api_token = ""
            prefs.manual_key = ""
            prefs.username = ""
            prefs.user_id = ""
            prefs.user_role = ""
        sync.SYNC_STATE.update(
            entries=[],
            checkpoints=[],
            active_claims=[],
            upload_requests=[],
            pending_approval_payload=None,
            active_request_id="",
            active_request_status="",
            status_text="Signed out",
            error_text="",
        )
        return {"FINISHED"}


class STAIRWAY_OT_refresh_manifest(bpy.types.Operator):
    bl_idname = "stairway.refresh_manifest"
    bl_label = "Refresh"

    def execute(self, context):
        prefs = get_prefs(context)
        token, uid, _, _ = _session_info(prefs)
        if prefs is None or not token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        _start_worker(sync.refresh_manifest_worker, api_url, token, uid)
        return {"FINISHED"}


class STAIRWAY_OT_pull_workspace(bpy.types.Operator):
    bl_idname = "stairway.pull_workspace"
    bl_label = "Pull Latest"

    def execute(self, context):
        prefs = get_prefs(context)
        token, uid, _, _ = _session_info(prefs)
        if prefs is None or not token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        wm = context.window_manager
        root = bpy.path.abspath(prefs.workspace_dir)
        _start_worker(
            sync.pull_workspace_worker,
            api_url,
            token,
            root,
            wm.stairway_sync_scope,
            wm.stairway_dept_slug,
            uid,
            bool(wm.stairway_force_pull),
            bpy.data.filepath or "",
            bool(bpy.data.is_dirty),
        )
        return {"FINISHED"}


class STAIRWAY_OT_open_claimed_shot(bpy.types.Operator):
    bl_idname = "stairway.open_claimed_shot"
    bl_label = "Open Shot Scene"

    target_mode: bpy.props.StringProperty(default="CLAIMED", options={"SKIP_SAVE"})

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        snap = sync.SYNC_STATE.snapshot()
        target_shot = _selected_manageable_shot(context, snap) if self.target_mode == "TASK" else _selected_claim(context, snap)
        if target_shot is None:
            msg = "No department task selected." if self.target_mode == "TASK" else "No active claimed Grab-box task found."
            self.report({"WARNING"}, msg)
            return {"CANCELLED"}
        root = os.path.realpath(os.path.abspath(bpy.path.abspath(prefs.workspace_dir)))
        dept = _shot_dept_slug(target_shot, snap["entries"], snap.get("dept_by_id"))
        shot_code = target_shot["shotCode"]
        shot_dir = os.path.join(root, "Shots", dept, shot_code)
        os.makedirs(shot_dir, exist_ok=True)
        existing_blends = sorted([f for f in os.listdir(shot_dir) if f.lower().endswith(".blend")])
        preferred = next((f for f in existing_blends if f.lower() == f"{shot_code.lower()}.blend"), None)
        chosen = preferred or (existing_blends[0] if existing_blends else f"{shot_code.lower()}.blend")
        target_blend = os.path.join(shot_dir, chosen)
        if bpy.data.is_dirty:
            self.report({"ERROR"}, "Save or discard your current open .blend file before switching scenes.")
            return {"CANCELLED"}
        if os.path.exists(target_blend):
            if os.path.islink(target_blend):
                self.report({"ERROR"}, f"Refusing to open symlinked .blend file: {target_blend}")
                return {"CANCELLED"}
            bpy.ops.wm.open_mainfile(filepath=target_blend, use_scripts=False)
            scripts_found = linking.inspect_embedded_scripts()
            if scripts_found:
                self.report(
                    {"WARNING"},
                    f"Opened {chosen} safely with scripts disabled ({len(scripts_found)} script/driver item(s) - normal for Rigify).",
                )
            else:
                self.report({"INFO"}, f"Opened {target_blend} safely (scripts disabled)")
        else:
            has_remote = any(
                e.get("shotId") == target_shot.get("id") and not e.get("isDeleted") for e in (snap.get("entries") or [])
            )
            if has_remote:
                self.report(
                    {"WARNING"},
                    f"Remote files exist for {shot_code} - run Pull Latest first instead of overwriting with a blank scene.",
                )
                return {"CANCELLED"}
            bpy.ops.wm.read_homefile(app_template="")
            bpy.ops.wm.save_as_mainfile(filepath=target_blend)
            self.report({"INFO"}, f"Initialized new shot file at {target_blend}")
        _run_link_check_and_alert(allow_popup=True)
        return {"FINISHED"}


class STAIRWAY_OT_link_asset(bpy.types.Operator):
    bl_idname = "stairway.link_asset"
    bl_label = "Link Asset from Assets/"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        root = os.path.realpath(os.path.abspath(bpy.path.abspath(prefs.workspace_dir)))
        assets_dir = os.path.join(root, "Assets")
        os.makedirs(assets_dir, exist_ok=True)
        bpy.ops.wm.link("INVOKE_DEFAULT", directory=assets_dir + os.sep, relative_path=True)
        return {"FINISHED"}


class STAIRWAY_OT_make_relative(bpy.types.Operator):
    bl_idname = "stairway.make_relative"
    bl_label = "Make Paths Relative"

    def execute(self, context):
        prefs = get_prefs(context)
        root = bpy.path.abspath(prefs.workspace_dir) if prefs else ""
        in_ws = bool(root and bpy.data.filepath and ignore.to_workspace_relpath(root, bpy.data.filepath) is not None)
        ok, msg = linking.make_workspace_paths_relative(save_if_saved=in_ws)
        self.report({"INFO"} if ok else {"WARNING"}, msg)
        _run_link_check_and_alert(allow_popup=False)
        return {"FINISHED"} if ok else {"CANCELLED"}


class STAIRWAY_OT_preflight_links(bpy.types.Operator):
    bl_idname = "stairway.preflight_links"
    bl_label = "Check Links"

    def execute(self, context):
        issues = _run_link_check_and_alert(allow_popup=False)
        if issues:
            self.report({"WARNING"}, f"{len(issues)} link issue(s) detected.")
            if not bpy.app.background:
                bpy.ops.stairway.external_links_dialog("INVOKE_DEFAULT")
        else:
            self.report({"INFO"}, "All links look clean inside workspace.")
        return {"FINISHED"}


class STAIRWAY_OT_collect_external_files(bpy.types.Operator):
    bl_idname = "stairway.collect_external_files"
    bl_label = "Copy External Files to Workspace"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        root = bpy.path.abspath(prefs.workspace_dir)
        copied, errors = linking.collect_external_files_into_workspace(root)
        _run_link_check_and_alert(allow_popup=False)
        if errors:
            self.report({"WARNING"}, f"Copied {copied} file(s); error: {errors[0]}")
        elif copied > 0:
            self.report({"INFO"}, f"Copied {copied} external file(s) into workspace and saved relative links.")
        else:
            self.report({"INFO"}, "No copyable local out-of-workspace files found.")
        return {"FINISHED"}


class STAIRWAY_OT_external_links_dialog(bpy.types.Operator):
    bl_idname = "stairway.external_links_dialog"
    bl_label = "Stairway Link Audit - External / Broken Paths"

    def invoke(self, context, _event):
        return context.window_manager.invoke_props_dialog(self, width=680)

    def draw(self, _context):
        layout = self.layout
        snap = sync.SYNC_STATE.snapshot()
        issues = snap.get("link_issues") or []
        if not issues:
            layout.label(text="All linked libraries and external files resolve inside your Stairway workspace.", icon="CHECKMARK")
            return

        layout.label(text=f"Detected {len(issues)} audit notice(s) in this .blend file:", icon="ERROR")
        collectable = 0
        for item in issues[:12]:
            box = layout.box()
            kind = item.get("kind", "ISSUE")
            atype = item.get("asset_type", "Asset")
            name = item.get("name", "")
            box.label(text=f"[{kind}] {atype}: {name}", icon="ERROR" if item.get("severity") == "ERROR" else "INFO")
            used_by = item.get("used_by") or []
            if used_by:
                box.label(text=f"Where used: {', '.join(used_by)[:95]}")
            loc = item.get("resolved_path") or item.get("raw_path") or ""
            if loc:
                box.label(text=f"Disk path: {loc[:95]}")
            if item.get("can_collect"):
                collectable += 1

        if len(issues) > 12:
            layout.label(text=f"... and {len(issues) - 12} more issue(s).")

        row = layout.row(align=True)
        row.operator("stairway.make_relative", icon="FILE_FOLDER")
        if collectable > 0:
            row.operator("stairway.collect_external_files", text=f"Copy {collectable} External File(s) In", icon="IMPORT")

    def execute(self, _context):
        return {"FINISHED"}


def _refresh_live_claim(operator, context, api_url: str, token: str, uid: str, snap: dict, prefs=None) -> tuple[dict, dict | None, bool]:
    try:
        sync.refresh_manifest_snapshot(api_url, token, uid)
        fresh = sync.SYNC_STATE.snapshot()
        return fresh, _selected_claim(context, fresh), True
    except Exception as err:
        sync.handle_worker_error(api_url, err, "Claim refresh failed")
        if prefs is not None and isinstance(err, api.ApiError) and err.status == 401:
            prefs.user_id = ""
            prefs.username = ""
            prefs.user_role = ""
        operator.report({"ERROR"}, f"Could not refresh claimed tasks: {err}")
        return snap, None, False


def _claim_is_submitted(claim: dict | None) -> bool:
    return bool(claim) and (bool(claim.get("isSubmitted")) or claim.get("status") == "submitted")


def _draw_wrapped_label(layout, text: str, width: int = 44) -> None:
    for paragraph in text.splitlines():
        clean = paragraph.strip()
        if not clean:
            continue
        for line in textwrap.wrap(clean, width=width) or [clean]:
            layout.label(text=line)


def _refresh_claims_if_missing(operator, context, api_url: str, token: str, uid: str, snap: dict, prefs=None) -> tuple[dict, dict | None, bool]:
    claim = _selected_claim(context, snap)
    if claim is not None:
        return snap, claim, True
    try:
        sync.refresh_manifest_snapshot(api_url, token, uid)
        fresh = sync.SYNC_STATE.snapshot()
        return fresh, _selected_claim(context, fresh), True
    except Exception as err:
        sync.handle_worker_error(api_url, err, "Claim refresh failed")
        if prefs is not None and isinstance(err, api.ApiError) and err.status == 401:
            prefs.user_id = ""
            prefs.username = ""
            prefs.user_role = ""
        operator.report({"ERROR"}, f"Could not refresh claimed tasks: {err}")
        return snap, None, False


def _prepare_open_blend_before_upload(root: str) -> None:
    if not (bpy.data.is_saved and bpy.data.filepath):
        return
    if ignore.to_workspace_relpath(root, bpy.data.filepath) is None:
        return
    linking.make_workspace_paths_relative(save_if_saved=True)
    if bpy.data.is_dirty:
        bpy.ops.wm.save_mainfile()


def _validate_links_for_upload(operator, snap: dict, wm, action_label: str) -> list[str] | None:
    issues = _run_link_check_and_alert(allow_popup=False)
    blocking = [i for i in issues if i.get("kind") in _BLOCKING_LINK_KINDS]
    enforce_links = bool(snap.get("enforce_link_checks"))
    if blocking and (enforce_links or not wm.stairway_ignore_link_warnings):
        msg = (
            f"{action_label} blocked by studio policy: {len(blocking)} external/broken link issue(s)."
            if enforce_links
            else f"{action_label} blocked: {len(blocking)} external/broken link issue(s). Fix or enable override."
        )
        sync.SYNC_STATE.update(error_text=msg, status_text=f"Fix external links before {action_label.lower()}")
        operator.report({"ERROR"}, msg)
        if not bpy.app.background:
            bpy.ops.stairway.external_links_dialog("INVOKE_DEFAULT")
        return None
    return [i["summary"] for i in issues]


class STAIRWAY_OT_push_checkpoint(bpy.types.Operator):
    bl_idname = "stairway.push_checkpoint"
    bl_label = "Save WIP"
    bl_description = "Upload workspace edits to Cloud without submitting a Grab-box task"

    def execute(self, context):
        prefs = get_prefs(context)
        token, uid, uname, _ = _session_info(prefs)
        if prefs is None or not token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        wm = context.window_manager
        snap = sync.SYNC_STATE.snapshot()
        if wm.stairway_push_target == "CLAIMED":
            snap, _, ok = _refresh_claims_if_missing(self, context, api_url, token, uid, snap, prefs=prefs)
            if not ok:
                return {"CANCELLED"}
        root = bpy.path.abspath(prefs.workspace_dir)
        _prepare_open_blend_before_upload(root)
        warnings = _validate_links_for_upload(self, snap, wm, "Save WIP")
        if warnings is None:
            return {"CANCELLED"}

        if wm.stairway_push_target == "ASSETS":
            scope_prefixes = ["Assets"]
            dept_slug = "assets"
            shot_id = None
        elif wm.stairway_push_target == "TASK":
            if snap.get("actor_role") not in ("supervisor", "admin", "super_admin"):
                self.report({"ERROR"}, "Only Supervisors or Admins can push to unclaimed department tasks.")
                return {"CANCELLED"}
            target_shot = _selected_manageable_shot(context, snap)
            if target_shot is None:
                self.report({"ERROR"}, "No open department task available (click Refresh).")
                return {"CANCELLED"}
            dept_slug = _shot_dept_slug(target_shot, snap["entries"], snap.get("dept_by_id"))
            scope_prefixes = [f"Shots/{dept_slug}/{target_shot['shotCode']}"]
            shot_id = target_shot["id"]
        else:
            claim = _selected_claim(context, snap)
            if claim is None:
                who = f"@{uname}" if uname else "this account"
                self.report(
                    {"ERROR"},
                    f"No active claimed shot for {who}. Claim a task on Grab-box under {who} or publish Assets (leads).",
                )
                return {"CANCELLED"}
            dept_slug = _shot_dept_slug(claim, snap["entries"], snap.get("dept_by_id"))
            scope_prefixes = [f"Shots/{dept_slug}/{claim['shotCode']}"]
            shot_id = claim["id"]

        req_id = snap.get("active_request_id") if snap.get("active_request_status") == "approved" else None
        _start_worker(
            sync.push_scope_worker,
            api_url,
            token,
            root,
            scope_prefixes,
            dept_slug,
            shot_id,
            wm.stairway_checkpoint_message,
            warnings,
            req_id or None,
            uid,
        )
        return {"FINISHED"}


class STAIRWAY_OT_request_approval(bpy.types.Operator):
    bl_idname = "stairway.request_approval"
    bl_label = "Request Supervisor DM Approval"

    def execute(self, context):
        prefs = get_prefs(context)
        token, _, _, _ = _session_info(prefs)
        snap = sync.SYNC_STATE.snapshot()
        payload = snap.get("pending_approval_payload")
        if prefs is None or not token or not payload:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            created = api.create_upload_request(api_url, token, payload)
            sync.SYNC_STATE.update(
                active_request_id=created.get("id", ""),
                active_request_status=created.get("status", "pending"),
                pending_approval_payload=None,
                status_text="Waiting for Department Supervisor DM approval",
                error_text="",
            )
            self.report({"INFO"}, "Sent DM approval request to department supervisors.")
            return {"FINISHED"}
        except Exception as err:
            sync.handle_worker_error(api_url, err, "Approval request failed")
            self.report({"ERROR"}, str(err))
            return {"CANCELLED"}


class STAIRWAY_OT_check_approval_and_push(bpy.types.Operator):
    bl_idname = "stairway.check_approval_and_push"
    bl_label = "Check Approval & Continue"

    def execute(self, context):
        prefs = get_prefs(context)
        token, _, _, _ = _session_info(prefs)
        snap = sync.SYNC_STATE.snapshot()
        req_id = snap.get("active_request_id")
        if prefs is None or not token or not req_id:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            req = api.get_upload_request(api_url, token, req_id)
            status = req.get("status", "")
            sync.SYNC_STATE.update(active_request_status=status)
            if status == "pending":
                sync.SYNC_STATE.update(status_text="Still pending supervisor DM approval")
                self.report({"INFO"}, "Still waiting for supervisor approval in Discord DMs.")
                return {"FINISHED"}
            if status != "approved":
                sync.SYNC_STATE.update(error_text=req.get("decisionNote") or f"Request {status}", active_request_id="", active_request_status="")
                return {"CANCELLED"}
            bpy.ops.stairway.push_checkpoint()
            return {"FINISHED"}
        except Exception as err:
            sync.handle_worker_error(api_url, err, "Approval check failed")
            return {"CANCELLED"}


class STAIRWAY_OT_submit_shot(bpy.types.Operator):
    bl_idname = "stairway.submit_shot"
    bl_label = "Submit Claimed Shot"
    bl_description = "Upload playblast (with optional scene checkpoint sync) and submit your claimed task to Grab-box"

    def execute(self, context):
        prefs = get_prefs(context)
        token, uid, uname, _ = _session_info(prefs)
        if prefs is None or not token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        wm = context.window_manager
        snap = sync.SYNC_STATE.snapshot()
        # check live server state before saving/rendering so already-submitted shots abort early
        snap, claim, ok = _refresh_live_claim(self, context, api_url, token, uid, snap, prefs=prefs)
        if not ok:
            return {"CANCELLED"}
        if claim is None:
            who = f"@{uname}" if uname else "this account"
            self.report({"ERROR"}, f"No claimed shot found for {who}.")
            return {"CANCELLED"}
        if _claim_is_submitted(claim):
            self.report({"ERROR"}, f"{claim['shotCode']} is already submitted and awaiting supervisor review.")
            return {"CANCELLED"}

        root = os.path.realpath(os.path.abspath(bpy.path.abspath(prefs.workspace_dir)))
        dept = _shot_dept_slug(claim, snap["entries"], snap.get("dept_by_id"))
        shot_code = claim["shotCode"]
        shot_id = claim["id"]
        mode = wm.stairway_playblast_source
        sync_scene_files = True if mode == "NONE" else bool(wm.stairway_submit_sync_files)

        warnings: list[str] = []
        if sync_scene_files:
            _prepare_open_blend_before_upload(root)
            checked = _validate_links_for_upload(self, snap, wm, "Submit")
            if checked is None:
                return {"CANCELLED"}
            warnings = checked

        video_path = ""
        video_content_type = "video/mp4"
        cleanup_video = False
        if mode == "FILE":
            raw_path = (wm.stairway_playblast_file or "").strip()
            resolved = os.path.realpath(os.path.abspath(bpy.path.abspath(raw_path))) if raw_path else ""
            if not resolved or not os.path.isfile(resolved):
                self.report({"ERROR"}, "Pick a valid .mp4, .mov, or .webm playblast file first.")
                return {"CANCELLED"}
            ext = os.path.splitext(resolved)[1].lower()
            if ext not in _PLAYBLAST_MIME_BY_EXT:
                self.report({"ERROR"}, "Playblast file must be .mp4, .mov, or .webm.")
                return {"CANCELLED"}
            hard_max = int(snap.get("hard_max_file_bytes") or sync.DEFAULT_HARD_LIMIT_BYTES)
            if os.path.getsize(resolved) > hard_max:
                max_mb = max(1, int(hard_max / (1024 * 1024)))
                self.report({"ERROR"}, f"Playblast exceeds max allowed file size ({max_mb} MB).")
                return {"CANCELLED"}
            video_path = resolved
            video_content_type = _PLAYBLAST_MIME_BY_EXT[ext]
        elif mode == "RENDER":
            fd, video_path = tempfile.mkstemp(prefix=f"stairway_{shot_code.lower()}_", suffix=".mp4")
            os.close(fd)
            cleanup_video = True
            try:
                _render_locked_playblast(context.scene, video_path)
            except Exception as err:
                try:
                    os.remove(video_path)
                except OSError:
                    pass
                self.report({"ERROR"}, f"Playblast render failed: {err}")
                return {"CANCELLED"}

        req_id = (snap.get("active_request_id") if snap.get("active_request_status") == "approved" else None) if sync_scene_files else None
        _start_worker(
            sync.submit_shot_worker,
            api_url,
            token,
            root,
            dept,
            shot_code,
            shot_id,
            wm.stairway_checkpoint_message,
            warnings,
            video_path,
            video_content_type,
            req_id or None,
            uid,
            sync_scene_files,
            cleanup_video,
        )
        return {"FINISHED"}


class STAIRWAY_PT_main_panel(bpy.types.Panel):
    bl_label = "Project Stairway"
    bl_idname = "STAIRWAY_PT_main_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Stairway"

    def draw(self, context):
        layout = self.layout
        prefs = get_prefs(context)
        if prefs is None:
            layout.label(text="Add-on preferences unavailable.")
            return

        wm = context.window_manager
        snap = sync.SYNC_STATE.snapshot()
        token, _, username, role = _session_info(prefs)

        if not token:
            box = layout.box()
            box.prop(prefs, "server_preset", text="Server")
            if prefs.server_preset == "CUSTOM":
                box.prop(prefs, "custom_web_url", text="Web")
                box.prop(prefs, "custom_api_url", text="API")
            box.prop(prefs, "workspace_dir", text="Folder")
            box.operator("stairway.login_discord", icon="URL")
            box.prop(prefs, "manual_key", text="Manual key")
            if prefs.manual_key.strip():
                box.operator("stairway.verify_token", icon="CHECKMARK")
            if snap["error_text"]:
                box.label(text=snap["error_text"], icon="ERROR")
            return

        top = layout.box()
        row = top.row(align=True)
        row.label(text=f"@{username or 'unknown'} ({role or 'unverified'})")
        row.operator("stairway.refresh_manifest", text="", icon="FILE_REFRESH")
        row.operator("stairway.logout", text="", icon="PANEL_CLOSE")
        direct_mb = max(1, round(int(snap.get("direct_limit_bytes") or sync.DEFAULT_DIRECT_LIMIT_BYTES) / (1024 * 1024)))
        hard_mb = max(1, round(int(snap.get("hard_max_file_bytes") or sync.DEFAULT_HARD_LIMIT_BYTES) / (1024 * 1024)))
        if snap.get("is_frozen"):
            top.label(text="Workspace sync FROZEN by studio staff", icon="LOCKED")
        else:
            assets_tag = " | Assets R/W" if snap.get("can_write_assets") else ""
            top.label(text=f"Limits: {direct_mb} MB 24h | {hard_mb} MB max{assets_tag}")
        top.prop(prefs, "workspace_dir", text="Folder")

        if snap["busy"]:
            prog = top.row()
            prog.label(text=f"{snap['status_text']} ({int(snap['progress'] * 100)}%)")
        elif snap["error_text"]:
            top.label(text=snap["error_text"][:110], icon="ERROR")
        else:
            top.label(text=snap["status_text"])

        sync_box = layout.box()
        sync_box.label(text="1. Cloud Workspace", icon="IMPORT")
        sync_box.prop(wm, "stairway_sync_scope", text="Scope")
        if wm.stairway_sync_scope == "DEPT":
            sync_box.prop(wm, "stairway_dept_slug", text="Dept")
        sync_box.prop(wm, "stairway_force_pull", text="Overwrite Local Edits")
        sync_row = sync_box.row(align=True)
        sync_row.enabled = not snap["busy"]
        sync_row.operator("stairway.pull_workspace", icon="TRIA_DOWN_BAR")

        claims = snap.get("active_claims") or []
        claim = _selected_claim(context, snap)
        if claims:
            if len(claims) > 1:
                sync_box.prop(wm, "stairway_active_shot_id", text="Shot")
            else:
                sync_box.label(text=f"Claimed: {claim.get('shotCode')} - {claim.get('title', '')[:30]}")
            claim_op = sync_box.operator("stairway.open_claimed_shot", icon="FILE_BLEND")
            claim_op.target_mode = "CLAIMED"
        else:
            sync_box.label(text="No claimed task (claim one on Grab-box).")

        link_box = layout.box()
        link_box.label(text="2. Link & Relative Paths", icon="LINKED")
        link_box.operator("stairway.link_asset", icon="APPEND_BLEND")
        lrow = link_box.row(align=True)
        lrow.operator("stairway.make_relative", icon="FILE_FOLDER")
        lrow.operator("stairway.preflight_links", icon="CHECKMARK")

        issues = snap.get("link_issues") or []
        if issues:
            alert_count = len(issues)
            link_box.operator("stairway.external_links_dialog", text=f"View Link Issues ({alert_count})", icon="ERROR")
            first = issues[0]
            link_box.label(text=first.get("summary", "")[:68], icon="ERROR")

        push_box = layout.box()
        push_box.label(text="3. Save WIP Checkpoint", icon="EXPORT")
        push_box.prop(wm, "stairway_push_target", text="Target")
        if wm.stairway_push_target == "TASK":
            if snap.get("actor_role") in ("supervisor", "admin", "super_admin"):
                push_box.prop(wm, "stairway_target_shot_id", text="Task")
                target_shot = _selected_manageable_shot(context, snap)
                if target_shot is not None:
                    tdept = _shot_dept_slug(target_shot, snap["entries"], snap.get("dept_by_id"))
                    push_box.label(text=f"Folder: Shots/{tdept}/{target_shot['shotCode']}/")
                    op = push_box.operator("stairway.open_claimed_shot", text="Open / Init Task Scene", icon="FILE_BLEND")
                    op.target_mode = "TASK"
            else:
                push_box.label(text="Leads only - pick My Claimed Shot or Assets/.", icon="LOCKED")
        push_box.prop(wm, "stairway_checkpoint_message", text="Note")
        if issues and not snap.get("enforce_link_checks"):
            push_box.prop(wm, "stairway_ignore_link_warnings", text="Ignore Link Warnings")
        elif issues and snap.get("enforce_link_checks"):
            push_box.label(text="Studio policy requires fixing links before upload.", icon="LOCKED")
        prow = push_box.row()
        prow.enabled = not snap["busy"]
        if wm.stairway_push_target == "ASSETS":
            push_label = "Publish Assets/"
        elif wm.stairway_push_target == "TASK":
            push_label = "Push to Task Folder"
        else:
            push_label = "Save WIP"
        prow.operator("stairway.push_checkpoint", text=push_label, icon="TRIA_UP_BAR")

        if snap["pending_approval_payload"] is not None:
            gate = push_box.box()
            limit_mb = max(1, round(int(snap.get("direct_limit_bytes") or sync.DEFAULT_DIRECT_LIMIT_BYTES) / (1024 * 1024)))
            gate.label(text=f"Over {limit_mb} MB limit: Supervisor approval needed", icon="INFO")
            gate.operator("stairway.request_approval", icon="OUTLINER_OB_SPEAKER")
        elif snap["active_request_status"] in ("pending", "approved"):
            gate = push_box.box()
            gate.label(text=f"Upload request: {snap['active_request_status']}")
            gate.operator("stairway.check_approval_and_push", icon="FILE_REFRESH")

        sub_box = layout.box()
        sub_box.label(text="4. Submit to Grab-box", icon="CHECKMARK")
        submitted = _claim_is_submitted(claim)
        feedback = (claim.get("reviewFeedback") if claim else None) or None

        if claim and submitted:
            status_box = sub_box.box()
            ver = feedback.get("version") if isinstance(feedback, dict) else None
            ver_txt = f" (v{ver})" if ver else ""
            status_box.label(text=f"Submitted{ver_txt} - awaiting supervisor review", icon="LOCKED")
        elif claim and isinstance(feedback, dict) and feedback.get("status") == "revision_requested":
            rev_box = sub_box.box()
            reviewer = feedback.get("reviewerUsername") or "Supervisor"
            ver = feedback.get("version")
            ver_txt = f"v{ver} " if ver else ""
            rev_box.label(text=f"Revision requested ({ver_txt}by @{reviewer})", icon="ERROR")
            notes_text = (feedback.get("supervisorNotes") or "").strip()
            if notes_text:
                _draw_wrapped_label(rev_box, notes_text)

        controls = sub_box.column()
        controls.enabled = bool(claim) and not submitted and not snap["busy"]
        mode_row = controls.row(align=True)
        mode_row.prop(wm, "stairway_playblast_source", expand=True)
        if wm.stairway_playblast_source == "FILE":
            controls.prop(wm, "stairway_playblast_file", text="Video")
        if wm.stairway_playblast_source != "NONE":
            controls.prop(wm, "stairway_submit_sync_files", text="Sync & Push Scene Files")
            if not wm.stairway_submit_sync_files:
                controls.label(text="Video-only: scene files won't be pushed.", icon="INFO")

        if not claim:
            sub_box.label(text="Claim a task on Grab-box (or Refresh) to submit.", icon="INFO")
        srow = sub_box.row()
        srow.enabled = bool(claim) and not submitted and not snap["busy"]
        srow.operator("stairway.submit_shot", icon="EXPORT")


CLASSES = (
    STAIRWAY_AddonPreferences,
    STAIRWAY_OT_login_discord,
    STAIRWAY_OT_verify_token,
    STAIRWAY_OT_logout,
    STAIRWAY_OT_refresh_manifest,
    STAIRWAY_OT_pull_workspace,
    STAIRWAY_OT_open_claimed_shot,
    STAIRWAY_OT_link_asset,
    STAIRWAY_OT_make_relative,
    STAIRWAY_OT_preflight_links,
    STAIRWAY_OT_collect_external_files,
    STAIRWAY_OT_external_links_dialog,
    STAIRWAY_OT_push_checkpoint,
    STAIRWAY_OT_request_approval,
    STAIRWAY_OT_check_approval_and_push,
    STAIRWAY_OT_submit_shot,
    STAIRWAY_PT_main_panel,
)


def register():
    bpy.types.WindowManager.stairway_sync_scope = bpy.props.EnumProperty(
        name="Sync Scope",
        items=[
            ("CLAIMED", "Assets + My Shot", "Sync shared Assets/ and your active claimed shot"),
            ("ASSETS", "Assets Only", "Sync shared Assets/ directory only"),
            ("DEPT", "Assets + Department", "Sync Assets/ and one department under Shots/"),
            ("ALL", "Everything", "Sync all files across Assets/ and Shots/"),
        ],
        default="CLAIMED",
    )
    bpy.types.WindowManager.stairway_dept_slug = bpy.props.EnumProperty(
        name="Department",
        items=[
            ("assets", "Assets", "Characters, rigs, props, textures"),
            ("animation", "Animation", "Layout and animation shots"),
            ("lighting-and-vfx", "Lighting and VFX", "Lighting and FX shots"),
            ("art-and-writing", "Art and Writing", "Concept art and boards"),
            ("post-production", "Post Production", "Edit and sound"),
        ],
        default="animation",
    )
    bpy.types.WindowManager.stairway_push_target = bpy.props.EnumProperty(
        name="Push Target",
        items=[
            ("CLAIMED", "My Claimed Shot", "Push changes inside your claimed Grab-box task folder"),
            ("ASSETS", "Assets/ (Leads / Assets Dept)", "Push shared Assets/ (Supervisors, Senior Assets, or Assets claims)"),
            ("TASK", "Department Task (Leads)", "Publish starter scene or WIP to any open task folder under your department"),
        ],
        default="CLAIMED",
    )
    bpy.types.WindowManager.stairway_active_shot_id = bpy.props.EnumProperty(
        name="Claimed Shot",
        items=_claimed_shot_items,
    )
    bpy.types.WindowManager.stairway_target_shot_id = bpy.props.EnumProperty(
        name="Department Task",
        items=_manageable_shot_items,
    )
    bpy.types.WindowManager.stairway_force_pull = bpy.props.BoolProperty(
        name="Overwrite Local Edits",
        default=False,
    )
    bpy.types.WindowManager.stairway_ignore_link_warnings = bpy.props.BoolProperty(
        name="Push Despite Link Warnings",
        default=False,
    )
    bpy.types.WindowManager.stairway_playblast_source = bpy.props.EnumProperty(
        name="Playblast",
        items=[
            ("RENDER", "Render", "Render a viewport H.264 MP4 playblast right now and submit it"),
            ("FILE", "Upload File", "Pick an existing .mp4, .mov, or .webm playblast file to upload"),
            ("NONE", "None", "Submit your synced .blend checkpoint without a video preview"),
        ],
        default="RENDER",
    )
    bpy.types.WindowManager.stairway_playblast_file = bpy.props.StringProperty(
        name="Playblast File",
        subtype="FILE_PATH",
        default="",
    )
    bpy.types.WindowManager.stairway_submit_sync_files = bpy.props.BoolProperty(
        name="Sync & Push Scene Files",
        description="Save and push your shot scene files along with the playblast (uncheck for video-only)",
        default=True,
    )
    bpy.types.WindowManager.stairway_checkpoint_message = bpy.props.StringProperty(
        name="Checkpoint Note",
        default="update scene",
        maxlen=200,
    )
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    if _on_blend_load_post not in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.append(_on_blend_load_post)
    if _on_blend_save_post not in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.append(_on_blend_save_post)
    bpy.app.timers.register(_startup_restore_session, first_interval=0.2)


def unregister():
    if _on_blend_load_post in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(_on_blend_load_post)
    if _on_blend_save_post in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(_on_blend_save_post)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    for attr in (
        "stairway_sync_scope",
        "stairway_dept_slug",
        "stairway_push_target",
        "stairway_active_shot_id",
        "stairway_target_shot_id",
        "stairway_force_pull",
        "stairway_ignore_link_warnings",
        "stairway_playblast_source",
        "stairway_playblast_file",
        "stairway_submit_sync_files",
        "stairway_checkpoint_message",
    ):
        if hasattr(bpy.types.WindowManager, attr):
            delattr(bpy.types.WindowManager, attr)
