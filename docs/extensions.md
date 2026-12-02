# File source extensions

Dirlume discovers extracted first-party packages under `extensions/<plugin-id>` in its per-user application data directory. Distribute a ZIP for each supported OS and architecture. The directory contains `manifest.json`, `manifest.sig`, the worker executable, and Help files. Paths are relative to the package directory and use `/` separators. Every payload must appear in the manifest with its SHA-256 digest as hexadecimal. The two manifest files are excluded from that map.

Sign the exact UTF-8 bytes of `manifest.json` with Ed25519 and write the raw 64-byte signature to `manifest.sig`. The production key is pinned in Dirlume. The PKCS#8 private key is stored as the base64 GitHub Actions secret `DIRLUME_EXTENSION_SIGNING_KEY` in the `extension-release` environment, restricted to `main`. Use a separate temporary key for testing. Native UI automation debug builds accept the test public key in `DIRLUME_EXTENSION_TEST_PUBLIC_KEY` at build time.

## Manifest

```json
{
  "id": "example",
  "name": "Example extension",
  "version": "1.0.0",
  "os": "windows",
  "arch": "x86_64",
  "protocolVersions": [1],
  "executable": "example.exe",
  "payloads": { "example.exe": "<SHA-256>", "help/en.md": "<SHA-256>" },
  "sources": [{ "id": "files", "name": "Example files", "canAddConnection": true, "help": "overview" }],
  "viewers": [{ "id": "record", "name": "Record", "source": "files", "nodeKind": "file", "mimeType": "application/x-record" }],
  "help": [{ "id": "overview", "title": "Overview", "documents": { "en": "help/en.md" } }]
}
```

Use the Rust platform names for `os` and `arch`. For instance, use `linux` and `x86_64` for Ubuntu x64. `viewers` is optional. A viewer can select a node kind, a MIME type, or both. A MIME type can use a wildcard subtype, such as `text/*`. Include an English Help document per topic. Add translations under their language codes when available. The `help` property of a source or viewer refers to a topic ID in the same manifest.

## Protocol version 1

Use binary framing on `stdin` and `stdout`. Keep diagnostics on `stderr`. Each frame starts with a little-endian unsigned 32-bit JSON length, followed by that many UTF-8 JSON bytes and then `payloadLength` bytes of binary data. Headers can contain up to 64 KiB and binary chunks can contain up to 256 KiB. Flush each reply.

The host sends `{ "type": "hello", "data": { "versions": [1] }, "payloadLength": 0 }`. Reply with type `hello`, `data.pluginId`, and `data.protocolVersion`. Subsequent requests have type `request`, a numeric `id`, and `data` with `method` and `args`. Reply with one `result` or `error` for the same ID. Error data includes `code` and `message`. A `cancel` frame identifies the outstanding request to stop. On `shutdown`, release source resources and exit. Workers must allow more than one outstanding request and allow streams to be closed after cancellation.

| Method | Arguments | Result |
| --- | --- | --- |
| `openSource` | `source`, `profile` | `session`, `root` node. The default profile is `null`. A saved profile is the connection ID returned by the worker. |
| `connectionSetup` | `source` | A list of `id`, `label`, `required`, and `secret` field definitions. |
| `addConnection` | `source`, `values` keyed by field ID | Stable connection `id` and display `label`. Store provider credentials in the worker's credential store. |
| `list` | `session`, `folder`, `cursor` | `nodes` and the next `cursor`, or `null` on the last page. |
| `stat` | `session`, `node` | Current node metadata. |
| `openRead` | `session`, `node` | `stream` and optional `revision`. |
| `readChunk` | `session`, `stream`, `limit` | `eof` and the next binary chunk. |
| `closeRead` | `session`, `stream` | `null`. |
| `openWrite` | `session`, `node`, `revision`, `length` | `stream`. Reject an outdated revision with code `conflict`. |
| `writeChunk` | `session`, `stream` and a binary chunk | `null`. |
| `commitWrite` | `session`, `stream` | `revision` when available. Commit the complete file before replying. |
| `abortWrite` | `session`, `stream` | `null`. Discard uncommitted bytes. |
| `view` | `session`, `node`, `viewer` | `title`, optional `fields`, `text`, `markdown`, and `links`. Fields contain `label` and `value`. Links contain `label` and an opaque node `reference`. |
| `closeSource` | `session` | `null`. |

A node has `reference`, `name`, `kind` (`file` or `folder`), and `capabilities` (a list containing `read` or `write` when supported). Optional metadata includes `size` in bytes, `modified` in Unix seconds, `mimeType`, and `revision`. Keep references stable across worker sessions so saved locations and bookmarks can reopen them. Node, session, and stream references are opaque. Render viewer content as plain text or Markdown. The host opens node links with its Viewer and Copy commands.

Run `node scripts/extension-sources-smoke.mjs` after building the frontend to exercise the pane and document workflows. On Windows, run `node scripts/extension-native-smoke.mjs` with Cargo and Rust on `PATH` to provision a signed test package and exercise the native viewer window.
