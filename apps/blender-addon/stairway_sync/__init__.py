bl_info = {
    "name": "Project Stairway Sync",
    "author": "Seraph Interactive",
    "version": (0, 1, 0),
    "blender": (4, 0, 0),
    "location": "View3D > Sidebar > Stairway",
    "description": "Sync shared Assets and Shots under a unified workspace directory with Relative Paths.",
    "category": "Pipeline",
}

from . import ui


def register():
    ui.register()


def unregister():
    ui.unregister()


if __name__ == "__main__":
    register()
