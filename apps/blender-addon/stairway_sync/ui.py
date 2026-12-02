import os
import threading
import bpy

from . import api, auth, linking, sync

_TIMER_REGISTERED = False


def get_prefs(context=None):
    ctx = context or bpy.context
    addon = ctx.preferences.addons.get(__package__)
    return addon.preferences if addon else None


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


def _active_urls(prefs) -> tuple[str, str]:
    return auth.resolve_urls(prefs.server_preset, prefs.custom_web_url, prefs.custom_api_url)


def _sync_entry_filter(entries: list[dict], scope: str, claims: list[dict], dept_slug: str) -> list[dict]:
    if scope == "ASSETS":
        return [e for e in entries if e.get("rootKind") == "assets"]
    if scope == "CLAIMED":
        claim_ids = {c.get("id") for c in claims}
        return [e for e in entries if e.get("rootKind") == "assets" or e.get("shotId") in claim_ids]
    if scope == "DEPT" and dept_slug:
        return [e for e in entries if e.get("rootKind") == "assets" or e.get("departmentSlug") == dept_slug]
    return entries


def _first_active_claim(snapshot: dict) -> dict | None:
    claims = snapshot.get("active_claims") or []
    return claims[0] if claims else None


def _shot_dept_slug(claim: dict, entries: list[dict]) -> str:
    shot_id = claim.get("id")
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
    )
    custom_web_url: bpy.props.StringProperty(name="Custom Web URL", default="http://localhost:3000")
    custom_api_url: bpy.props.StringProperty(name="Custom API URL", default="http://localhost:3333")
    workspace_dir: bpy.props.StringProperty(
        name="Workspace Folder",
        subtype="DIR_PATH",
        default=os.path.join(os.path.expanduser("~"), "Stairway"),
    )
    api_token: bpy.props.StringProperty(name="Session Token", subtype="PASSWORD", default="")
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
        if self.api_token:
            layout.label(text=f"Signed in as @{self.username or 'member'} ({self.user_role or 'contributor'})")
            row = layout.row(align=True)
            row.operator("stairway.refresh_manifest", icon="FILE_REFRESH")
            row.operator("stairway.logout", icon="PANEL_CLOSE")
        else:
            layout.operator("stairway.login_discord", icon="URL")
            layout.prop(self, "api_token", text="Manual Key (optional)")
            if self.api_token.strip():
                layout.operator("stairway.verify_token", icon="CHECKMARK")


class STAIRWAY_OT_login_discord(bpy.types.Operator):
    bl_idname = "stairway.login_discord"
    bl_label = "Sign in with Discord"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        web_url, api_url = _active_urls(prefs)
        sync.SYNC_STATE.update(busy=True, error_text="", status_text="Waiting for Discord authorization in browser...")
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
                p.api_token = result.token
                try:
                    me = api.get_session_me(api_url, result.token)
                    p.user_id = me.get("id", "")
                    p.username = me.get("username", result.username)
                    p.user_role = me.get("role", result.role)
                    _start_worker(sync.refresh_manifest_worker, api_url, p.api_token, p.user_id)
                except Exception as err:
                    sync.SYNC_STATE.update(busy=False, error_text=str(err), status_text="Session verification failed")
                    _redraw_viewports()
                return None

            bpy.app.timers.register(apply_main, first_interval=0.05)

        auth.start_discord_loopback_login(web_url, on_done)
        return {"FINISHED"}


class STAIRWAY_OT_verify_token(bpy.types.Operator):
    bl_idname = "stairway.verify_token"
    bl_label = "Verify Session Key"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None or not prefs.api_token.strip():
            self.report({"ERROR"}, "Paste a session key first.")
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            me = api.get_session_me(api_url, prefs.api_token.strip())
            prefs.api_token = prefs.api_token.strip()
            prefs.user_id = me.get("id", "")
            prefs.username = me.get("username", "")
            prefs.user_role = me.get("role", "")
            _start_worker(sync.refresh_manifest_worker, api_url, prefs.api_token, prefs.user_id)
            return {"FINISHED"}
        except Exception as err:
            sync.SYNC_STATE.update(error_text=str(err))
            self.report({"ERROR"}, str(err))
            return {"CANCELLED"}


class STAIRWAY_OT_logout(bpy.types.Operator):
    bl_idname = "stairway.logout"
    bl_label = "Sign Out"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is not None:
            _, api_url = _active_urls(prefs)
            if prefs.api_token:
                threading.Thread(target=api.logout_token, args=(api_url, prefs.api_token), daemon=True).start()
            prefs.api_token = ""
            prefs.username = ""
            prefs.user_id = ""
            prefs.user_role = ""
        sync.SYNC_STATE.update(entries=[], checkpoints=[], active_claims=[], upload_requests=[], pending_approval_payload=None, status_text="Signed out", error_text="")
        return {"FINISHED"}


class STAIRWAY_OT_refresh_manifest(bpy.types.Operator):
    bl_idname = "stairway.refresh_manifest"
    bl_label = "Refresh"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None or not prefs.api_token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        _start_worker(sync.refresh_manifest_worker, api_url, prefs.api_token, prefs.user_id)
        return {"FINISHED"}


class STAIRWAY_OT_pull_workspace(bpy.types.Operator):
    bl_idname = "stairway.pull_workspace"
    bl_label = "Pull Latest"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None or not prefs.api_token:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        wm = context.window_manager
        snap = sync.SYNC_STATE.snapshot()
        filtered = _sync_entry_filter(snap["entries"], wm.stairway_sync_scope, snap["active_claims"], wm.stairway_dept_slug)
        root = bpy.path.abspath(prefs.workspace_dir)
        _start_worker(sync.pull_workspace_worker, api_url, prefs.api_token, root, filtered)
        return {"FINISHED"}


class STAIRWAY_OT_open_claimed_shot(bpy.types.Operator):
    bl_idname = "stairway.open_claimed_shot"
    bl_label = "Open Shot Scene"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        snap = sync.SYNC_STATE.snapshot()
        claim = _first_active_claim(snap)
        if claim is None:
            self.report({"WARNING"}, "No active claimed Grab-box task found.")
            return {"CANCELLED"}
        root = os.path.realpath(os.path.abspath(bpy.path.abspath(prefs.workspace_dir)))
        dept = _shot_dept_slug(claim, snap["entries"])
        shot_code = claim["shotCode"]
        shot_dir = os.path.join(root, "Shots", dept, shot_code)
        os.makedirs(shot_dir, exist_ok=True)
        existing_blends = sorted([f for f in os.listdir(shot_dir) if f.lower().endswith(".blend")])
        target_blend = os.path.join(shot_dir, existing_blends[0] if existing_blends else f"{shot_code.lower()}.blend")
        if bpy.data.is_dirty:
            self.report({"ERROR"}, "Save or discard your current open .blend file before switching scenes.")
            return {"CANCELLED"}
        if os.path.exists(target_blend):
            bpy.ops.wm.open_mainfile(filepath=target_blend)
            self.report({"INFO"}, f"Opened {target_blend}")
        else:
            bpy.ops.wm.read_homefile(app_template="")
            bpy.ops.wm.save_as_mainfile(filepath=target_blend)
            self.report({"INFO"}, f"Initialized new shot file at {target_blend}")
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
        ok, msg = linking.make_workspace_paths_relative()
        self.report({"INFO"} if ok else {"WARNING"}, msg)
        prefs = get_prefs(context)
        if prefs:
            root = bpy.path.abspath(prefs.workspace_dir)
            sync.SYNC_STATE.update(last_warnings=linking.inspect_workspace_links(root))
        return {"FINISHED"} if ok else {"CANCELLED"}


class STAIRWAY_OT_preflight_links(bpy.types.Operator):
    bl_idname = "stairway.preflight_links"
    bl_label = "Check Links"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None:
            return {"CANCELLED"}
        root = bpy.path.abspath(prefs.workspace_dir)
        warnings = linking.inspect_workspace_links(root)
        sync.SYNC_STATE.update(last_warnings=warnings)
        self.report({"INFO"} if not warnings else {"WARNING"}, f"{len(warnings)} warning(s) found." if warnings else "All links look clean.")
        return {"FINISHED"}


class STAIRWAY_OT_push_checkpoint(bpy.types.Operator):
    bl_idname = "stairway.push_checkpoint"
    bl_label = "Push to R2"

    def execute(self, context):
        prefs = get_prefs(context)
        if prefs is None or not prefs.api_token:
            return {"CANCELLED"}
        wm = context.window_manager
        snap = sync.SYNC_STATE.snapshot()
        root = bpy.path.abspath(prefs.workspace_dir)

        if bpy.data.is_saved:
            linking.make_workspace_paths_relative()
        warnings = linking.inspect_workspace_links(root)
        sync.SYNC_STATE.update(last_warnings=warnings)

        if wm.stairway_push_target == "ASSETS":
            scope_prefixes = ["Assets"]
            dept_slug = wm.stairway_dept_slug or "assets"
            shot_id = None
        else:
            claim = _first_active_claim(snap)
            if claim is None:
                self.report({"ERROR"}, "No active claimed shot. Claim a task on Grab-box first or push Assets (leads).")
                return {"CANCELLED"}
            dept_slug = _shot_dept_slug(claim, snap["entries"])
            scope_prefixes = [f"Shots/{dept_slug}/{claim['shotCode']}"]
            shot_id = claim["id"]

        _, api_url = _active_urls(prefs)
        _start_worker(
            sync.push_scope_worker,
            api_url,
            prefs.api_token,
            root,
            scope_prefixes,
            dept_slug,
            shot_id,
            wm.stairway_checkpoint_message,
            warnings,
            snap.get("active_request_id") or None,
        )
        return {"FINISHED"}


class STAIRWAY_OT_request_approval(bpy.types.Operator):
    bl_idname = "stairway.request_approval"
    bl_label = "Request Supervisor DM Approval"

    def execute(self, context):
        prefs = get_prefs(context)
        snap = sync.SYNC_STATE.snapshot()
        payload = snap.get("pending_approval_payload")
        if prefs is None or not prefs.api_token or not payload:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            created = api.create_upload_request(api_url, prefs.api_token, payload)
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
            sync.SYNC_STATE.update(error_text=str(err))
            self.report({"ERROR"}, str(err))
            return {"CANCELLED"}


class STAIRWAY_OT_check_approval_and_push(bpy.types.Operator):
    bl_idname = "stairway.check_approval_and_push"
    bl_label = "Check Approval & Push"

    def execute(self, context):
        prefs = get_prefs(context)
        snap = sync.SYNC_STATE.snapshot()
        req_id = snap.get("active_request_id")
        if prefs is None or not prefs.api_token or not req_id:
            return {"CANCELLED"}
        _, api_url = _active_urls(prefs)
        try:
            req = api.get_upload_request(api_url, prefs.api_token, req_id)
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
            sync.SYNC_STATE.update(error_text=str(err))
            return {"CANCELLED"}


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

        if not prefs.api_token:
            box = layout.box()
            box.prop(prefs, "server_preset", text="Server")
            if prefs.server_preset == "CUSTOM":
                box.prop(prefs, "custom_web_url", text="Web")
                box.prop(prefs, "custom_api_url", text="API")
            box.prop(prefs, "workspace_dir", text="Folder")
            box.operator("stairway.login_discord", icon="URL")
            box.prop(prefs, "api_token", text="Manual key")
            if prefs.api_token.strip():
                box.operator("stairway.verify_token", icon="CHECKMARK")
            if snap["error_text"]:
                box.label(text=snap["error_text"], icon="ERROR")
            return

        top = layout.box()
        row = top.row(align=True)
        row.label(text=f"@{prefs.username or 'member'} ({prefs.user_role or 'contributor'})")
        row.operator("stairway.refresh_manifest", text="", icon="FILE_REFRESH")
        row.operator("stairway.logout", text="", icon="PANEL_CLOSE")
        top.prop(prefs, "workspace_dir", text="Folder")

        if snap["busy"]:
            prog = top.row()
            prog.label(text=snap["status_text"])
        elif snap["error_text"]:
            top.label(text=snap["error_text"][:110], icon="ERROR")
        else:
            top.label(text=snap["status_text"])

        sync_box = layout.box()
        sync_box.label(text="1. Sync Workspace (R2)", icon="IMPORT")
        sync_box.prop(wm, "stairway_sync_scope", text="Scope")
        if wm.stairway_sync_scope == "DEPT":
            sync_box.prop(wm, "stairway_dept_slug", text="Dept")
        sync_row = sync_box.row(align=True)
        sync_row.enabled = not snap["busy"]
        sync_row.operator("stairway.pull_workspace", icon="TRIA_DOWN_BAR")

        claim = _first_active_claim(snap)
        if claim:
            sync_box.label(text=f"Claimed: {claim.get('shotCode')} - {claim.get('title', '')[:32]}")
            sync_box.operator("stairway.open_claimed_shot", icon="FILE_BLEND")
        else:
            sync_box.label(text="No claimed task (claim one on Grab-box).")

        link_box = layout.box()
        link_box.label(text="2. Link & Relative Paths", icon="LINKED")
        link_box.operator("stairway.link_asset", icon="APPEND_BLEND")
        lrow = link_box.row(align=True)
        lrow.operator("stairway.make_relative", icon="FILE_FOLDER")
        lrow.operator("stairway.preflight_links", icon="CHECKMARK")
        for warn in snap["last_warnings"][:4]:
            link_box.label(text=warn[:70], icon="ERROR")
        if len(snap["last_warnings"]) > 4:
            link_box.label(text=f"... +{len(snap['last_warnings']) - 4} more warning(s)")

        push_box = layout.box()
        push_box.label(text="3. Push Checkpoint", icon="EXPORT")
        push_box.prop(wm, "stairway_push_target", text="Target")
        if wm.stairway_push_target == "ASSETS":
            push_box.prop(wm, "stairway_dept_slug", text="Dept")
        push_box.prop(wm, "stairway_checkpoint_message", text="Note")
        prow = push_box.row()
        prow.enabled = not snap["busy"]
        prow.operator("stairway.push_checkpoint", icon="TRIA_UP_BAR")

        if snap["pending_approval_payload"] is not None:
            gate = push_box.box()
            gate.label(text="Over 25 MB limit: DM Supervisor approval needed", icon="INFO")
            gate.operator("stairway.request_approval", icon="OUTLINER_OB_SPEAKER")
        elif snap["active_request_id"]:
            gate = push_box.box()
            gate.label(text=f"Upload request: {snap['active_request_status'] or 'pending'}")
            gate.operator("stairway.check_approval_and_push", icon="FILE_REFRESH")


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
    STAIRWAY_OT_push_checkpoint,
    STAIRWAY_OT_request_approval,
    STAIRWAY_OT_check_approval_and_push,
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
            ("ASSETS", "Assets/ (Leads / Assets Dept)", "Push shared Assets/ (Supervisors or Assets dept claims)"),
        ],
        default="CLAIMED",
    )
    bpy.types.WindowManager.stairway_checkpoint_message = bpy.props.StringProperty(
        name="Checkpoint Note",
        default="update scene",
        maxlen=200,
    )
    for cls in CLASSES:
        bpy.utils.register_class(cls)


def unregister():
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
    for attr in ("stairway_sync_scope", "stairway_dept_slug", "stairway_push_target", "stairway_checkpoint_message"):
        if hasattr(bpy.types.WindowManager, attr):
            delattr(bpy.types.WindowManager, attr)
