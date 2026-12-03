bl_info = {
    "name": "Project Stairway Sync",
    "author": "Seraph Interactive",
    "version": (0, 2, 2),
    "blender": (4, 0, 0),
    "location": "View3D > Sidebar > Stairway",
    "description": "Sync shared Assets and Shots under a unified workspace directory with external link guards.",
    "category": "Pipeline",
}

if "bpy" in locals():
    import importlib
    for _mod in (api, connected_page, auth, ignore, linking, sync, ui):
        importlib.reload(_mod)
else:
    import bpy
    from . import api, connected_page, auth, ignore, linking, sync, ui


def register():
    ui.register()


def unregister():
    ui.unregister()


if __name__ == "__main__":
    register()
