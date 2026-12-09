Platform signals. Targets are Linux, Windows, web (Positron Server and Workbench), Remote SSH, WSL, and dev containers.

| Signal in the diff | Targets at risk |
|---|---|
| Path building or comparison: `/` joined by hand, `fsPath` vs `path`, `path.sep`, drive letters and drive case, spaces, case-insensitive compares or filesystems, forward slashes users type in settings, `~` or `os.homedir()` | Windows, remotes |
| Spawning processes: shell syntax and quoting, `.exe`/`.cmd`/`.bat` shims, `PATH` splitting (`:` vs `;`), signals, `chmod` or executable bits, symlinks | Windows, WSL |
| Interpreter or tool discovery: `bin/python` vs `Scripts\python.exe`, the registry, conda/pyenv/uv locations, `R_HOME` | Windows, Linux |
| Native binaries or architecture: ark, kcserver, pet, node-pty, x64 vs arm64 | Linux, Windows |
| `electron-main`/`electron-browser` code, native dialogs, clipboard, menus, keybindings (Cmd vs Ctrl) | web: check the `browser` fallback |
| URIs that assume `file:` or `localhost`, webviews, port forwarding, `asExternalUri`, proxies, auth, enforced settings | web, Remote SSH, WSL, dev containers |
| Extension code that touches the local machine (`os`, `child_process`, fs) or sets `extensionKind` | Remote SSH, WSL, dev containers (the extension host is remote) |
| Sizes tied to the default font: `em` values, fixed `px` heights around text, which grow or shrink with the default font size | Windows, Linux (14px default vs 12px on macOS) |
| CRLF vs LF in parsed text, file watchers, encodings | Windows |
