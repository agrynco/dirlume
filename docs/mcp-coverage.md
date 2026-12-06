# MCP desktop command coverage

A connected local MCP client uses the same workspace and configured access as the desktop app. The tool list is the reference for request arguments. This inventory distinguishes direct tools, tools that provide part of a desktop command, and controls that still operate in the desktop UI.

## Source and permission coverage

| Operation | Tools and limits |
| --- | --- |
| Workspace and listings | `workspace` reads both panes. `switch_pane` activates the visible left or right file pane. `list_directory` and `select_items` address entries in a filesystem source. |
| Navigate | `navigate_pane` uses the existing pane loader. Local and SMB locations use desktop paths. Connected FTP/FTPS, SSH/SFTP, Dirlume Server, and archives accept slash-prefixed paths within the current source. The response reports the opened location. Google Drive, Collections, and extensions use their desktop pickers and ID-based navigation. |
| View | `open_viewer` and `open_quick_view` address an exact name in the visible file listing. The desktop's format and source availability applies. Quick View uses the opposite pane and can be closed in the desktop. Google Drive duplicate display names can be addressed by their displayed listing entry ID. |
| File text and metadata | `read_text`, `save_text`, and `item_properties` use the selected source. Saves require a matching revision. `create_entry` creates local items. |
| Copy and move | `transfer_items` copies from supported file sources to local, or from local to FTP. Move is available between local panes. It presents the complete set of source and destination paths for approval. Existing destinations are skipped. |
| Rename and delete | `rename_item` supports local and FTP items. `delete_items` supports moving local files and folders to Trash or permanently deleting them. Local confirmation captures the identities of regular files and folders. FTP confirmation compares the listing metadata reported by the server. |
| Connections | `list_ftp_profiles`, `connect_ftp_profile`, and `connect_dirlume_server` expose saved FTP profiles and Dirlume Server invitations. Profile creation, SMB credentials, SSH host acceptance, LAN pairing and permissions, and Google Drive sign-in are desktop controls. |
| Collections and shortcuts | `create_collection` adds local path references. `list_folder_shortcuts` and `bookmark_folder` expose numbered groups. Moving, sorting, editing, deleting, and opening bookmark entries are desktop controls. |
| Processes | `list_processes` inspects active processes. `find_locking_processes` uses the Windows locking-process API. `terminate_processes` requires confirmation of the displayed process IDs. |
| Embedded Terminal | `read_terminal` returns the active local or SSH terminal's rendered text and retained scrollback. `run_terminal_command` requests approval for the exact command, session, and working directory before submitting it to an idle prompt in that session. |
| Options and appearance | `search_settings` searches Options. `list_visual_settings`, `set_visual_settings`, `list_appearance_schemes`, `create_color_scheme`, and `tune_color_scheme` expose the documented appearance settings. Other settings, archive import and export, theme previews, and keyboard shortcut editing are desktop controls. |

The confirmation applies to one request and its displayed targets. Declining, dismissing the dialog, timing out, or starting an action without an available dialog leaves the files untouched. A changed target needs another request.

Terminal reads and pane switching do not open a confirmation. Terminal commands require a fresh approval and a supported, idle shell with a known working directory. If the terminal or directory changes before submission, send a new request. The response contains rendered output and a completion status. POSIX shells also report the exit code when available. After 50 seconds a long-running command returns the output available so far and can continue in Terminal. Large output or evicted scrollback can be truncated.

## Registered desktop commands

### Workspace and file panes

| Desktop command | MCP coverage |
| --- | --- |
| Switch pane | `switch_pane` |
| Swap panes | Desktop UI |
| Previous item | Desktop UI |
| Next item | Desktop UI |
| Extend selection up | `select_items` with explicit names |
| Extend selection down | `select_items` with explicit names |
| Mark range and move left | `select_items` with explicit names |
| Mark range and move right | `select_items` with explicit names |
| First item | Desktop UI |
| Last item | Desktop UI |
| Previous page or first item | Desktop UI |
| Next page or last item | Desktop UI |
| Previous page | Desktop UI |
| Next page | Desktop UI |
| Mark or unmark item | `select_items` with explicit names |
| Clear marks | `select_items` with explicit names |
| Restore operation marks | Desktop UI |
| Open | `navigate_pane` with an explicit folder path |
| Open in system | Desktop UI |
| Parent folder | `navigate_pane` with an explicit folder path |
| Back | `navigate_pane` with an explicit folder path |
| Forward | `navigate_pane` with an explicit folder path |
| Go to path | `navigate_pane` with an explicit folder path |
| Refresh | `list_directory` for a fresh listing |
| Filter folder | `search_files` with a mask for independent results |
| File attributes | `item_properties` for inspection |
| Quick search by name | `search_files` with a mask for independent results |
| Show or hide hidden files | Desktop UI |
| Rename | `rename_item` for local or FTP items, with confirmation |
| Find locking processes | `find_locking_processes` on Windows |
| Open process context menu | Desktop UI |
| Open file context menu | Desktop UI |
| Open document tab menu | Desktop UI |

### File and workspace tools

| Desktop command | MCP coverage |
| --- | --- |
| View text or measure folder | `open_viewer` for readable files |
| Quick View | `open_quick_view` with an explicit filename |
| Quick View: Previous File | `open_quick_view` with an explicit filename |
| Quick View: Next File | `open_quick_view` with an explicit filename |
| Previous NetBox settings page | Desktop UI |
| Next NetBox settings page | Desktop UI |
| Git View | Desktop UI |
| Git Changes | Desktop UI |
| Show diff in Git Changes | Desktop UI |
| Close Diff | Desktop UI |
| Open Git context menu | Desktop UI |
| Environment variables | Desktop UI |
| Analyze space | Desktop UI |
| Disk information | Desktop UI |
| Cancel folder operation or clear command line | Desktop UI |
| Return from command line to file pane | Desktop UI |
| Edit text | `read_text` and `save_text` with a revision |
| New file | `create_entry` in a local folder |
| Create archive | Desktop UI |
| Copy | `transfer_items` with the copy operation |
| Move | `transfer_items` with the move operation and confirmation |
| File operation history | Desktop UI |
| Open User Menu | Desktop UI |
| Undo file operation | Desktop UI |
| Redo file operation | Desktop UI |
| New folder | `create_entry` in a local folder |
| Find files | `search_files` with a mask for independent results |
| Copy files to clipboard | Desktop UI |
| Copy full path | Desktop UI |
| Copy item names | Desktop UI |
| Paste files from clipboard | Desktop UI |
| Move to Trash | `delete_items` with confirmation |
| Move to Trash (alternate) | `delete_items` with confirmation |
| Delete permanently | `delete_items` with confirmation |

### Main window and terminal

| Desktop command | MCP coverage |
| --- | --- |
| Open main menu | Desktop UI |
| Open main menu (alternate) | Desktop UI |
| Close main window | Desktop UI |
| Left pane sources | Desktop UI |
| Right pane sources | Desktop UI |
| Move pane divider left | Desktop UI |
| Move pane divider right | Desktop UI |
| Font zoom with mouse wheel | Desktop UI |
| Compare files | Desktop UI |
| Show or hide file panels | Desktop UI |
| Toggle terminal | Desktop UI |
| Paste text into terminal | Desktop UI |
| Copy selected terminal text | Desktop UI |
| Make the terminal taller | Desktop UI |
| Make the terminal shorter | Desktop UI |
| Insert selected path in command line | Desktop UI |
| Insert selected name in command line | Desktop UI |
| Previous command | Desktop UI |
| Command history | Desktop UI |
| Options | `search_settings`, `list_visual_settings` and `set_visual_settings` for exposed controls |
| Help | Desktop UI |
| Search Help | Desktop UI |

### Viewer, Editor, and Compare

| Desktop command | MCP coverage |
| --- | --- |
| Next open window | Desktop UI |
| Previous open window | Desktop UI |
| Toggle hexadecimal viewer | Desktop UI |
| Previous image | Desktop UI |
| Next image | Desktop UI |
| Zoom in on image | Desktop UI |
| Zoom out from image | Desktop UI |
| Show image at actual size | Desktop UI |
| Fit image to window | Desktop UI |
| Rotate image left | Desktop UI |
| Rotate image right | Desktop UI |
| Crop image | Desktop UI |
| Apply crop | Desktop UI |
| Cancel crop | Desktop UI |
| Undo image edit | Desktop UI |
| Redo image edit | Desktop UI |
| Save a copy of the image | Desktop UI |
| Replace original image | Desktop UI |
| Switch between Viewer and Editor | Desktop UI |
| Save text | `read_text` and `save_text` with a revision |
| Close the viewer or editor | Desktop UI |
| Exit the viewer or editor | Desktop UI |
| Markdown back | Desktop UI |
| Markdown forward | Desktop UI |
| Search in document | Desktop UI |
| Copy document selection | Desktop UI |
| Select all document text | Desktop UI |
| Undo text edit | Desktop UI |
| Redo text edit | Desktop UI |
| Insert tab in Editor | Desktop UI |
| Outdent lines in Editor | Desktop UI |
| Go to start of document | Desktop UI |
| Go to end of document | Desktop UI |
| Go to matching delimiter | Desktop UI |
| Expand selection | Desktop UI |
| Symbols | Desktop UI |
| Go to implementation | Desktop UI |
| Navigate back in Editor | Desktop UI |
| Problems | Desktop UI |
| Bookmark line | Desktop UI |
| File bookmarks | Desktop UI |
| Previous difference | Desktop UI |
| Next difference | Desktop UI |

### Sources, shortcuts, and sorting

| Desktop command | MCP coverage |
| --- | --- |
| Folder name history | Desktop UI |
| Select Processes in the sources menu | `list_processes` for inspection |
| Select NetBox in the sources menu | `list_ftp_profiles` and `connect_ftp_profile` for FTP |
| Select SMB in the sources menu | Desktop UI |
| Select Google Drive in the sources menu | Desktop UI |
| Open Remote computers in the sources menu | `connect_dirlume_server` with an invitation |
| Select Collections in the sources menu | `create_collection` for local references |
| Add NetBox connection | Desktop UI |
| Edit NetBox connection | Desktop UI |
| Add SMB connection | Desktop UI |
| Edit SMB connection | Desktop UI |
| Add Google Drive connection | Desktop UI |
| Edit Google Drive connection | Desktop UI |
| Add remote machine | Desktop UI |
| Edit remote machine | Desktop UI |
| Folder shortcuts | `list_folder_shortcuts` for inspection |
| Bookmark current folder in group 8 | `bookmark_folder` by group |
| Sort modes | Desktop UI |
| Use sort groups | Desktop UI |
| Show selected first | Desktop UI |
| Show directories first | Desktop UI |
| Sort ascending | Desktop UI |
| Sort descending | Desktop UI |
| Reverse sort direction | Desktop UI |
| Edit sort tie-breakers | Desktop UI |
| Paste text into folder shortcut search | Desktop UI |
| Add a folder shortcut from the picker | `bookmark_folder` by group |
| Edit the selected folder shortcut | Desktop UI |
| Remove the selected folder shortcut | Desktop UI |
| Move the folder shortcut up | Desktop UI |
| Move the folder shortcut down | Desktop UI |

Generated shortcut families follow the same coverage. Drive shortcuts, panel modes, and sort modes operate in the desktop UI. Adding a numbered folder group maps to `bookmark_folder`, and inspecting a group's contents maps to `list_folder_shortcuts`.

The Git repository controls, terminal session controls, native system menus, image editing, document window placement, the release and update controls, the user menu, and extension management are accessed through the desktop UI. The application keeps those actions visible through their existing menus and settings.
