from gi.repository import Gio, GObject, Nautilus


class DirlumeFolderMenu(GObject.GObject, Nautilus.MenuProvider):
    def get_file_items(self, *args):
        # Nautilus 3 passes the window first. Nautilus 4 passes just the files.
        files = args[-1]
        if len(files) != 1 or not files[0].is_directory():
            return []
        path = files[0].get_location().get_path()
        if not path:
            return []
        action = Nautilus.MenuItem(name="Dirlume::OpenFolder", label="Open in Dirlume")
        action.connect("activate", self.open_folder, path)
        return [action]

    @staticmethod
    def open_folder(_item, path):
        Gio.Subprocess.new(["/usr/bin/dirlume", "--reveal-path", path], Gio.SubprocessFlags.NONE)
