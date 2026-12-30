# Copilot Host compatibility on Mission Control

The native VS Code Agent Host exposes the following Copilot Host extension methods on its authenticated Mission Control listener:

`MissionControlHost` injects a `MissionControlCopilotExtension` into the listener. The contribution owns method registration, read-only classification, capability metadata, and the project catalogue. `ProtocolServerHandler` enforces relay authentication, passive access, and channel visibility, and records contribution actions in the listener's replay stream.

| Method | Request | Result |
| --- | --- | --- |
| `extensions/listProjects` | `{}` | `{ projects: Project[] }` |
| `extensions/addProject` | `{ path: string }` | `{ project: Project }` |
| `extensions/cloneProject` | `{ url: string, branch?: string, depth?: number, targetRoot?: string }` | `{ project: Project }` |
| `extensions/removeProject` | `{ id: string }` | `{ removed: boolean }` |
| `extensions/setSessionApproveAll` | `{ channel: string, enabled: boolean }` | `null` |
| `extensions/getPlan` | `{ channel: string }` | `{ plan: { exists, content, path }, todos, dependencies }` |

## Projects

Availability is advertised as `_meta["copilot.projectManagement"] = { available: true }`. The catalogue is published in `config.values.copilot.projects`, with changes delivered through `root/configChanged`. Root snapshots and updates include the catalogue before AHP authentication; clients do not need to subscribe again after authentication to receive it. Each project carries an opaque, restart-stable `id`, a display `name`, an absolute host `path`, its `pinned` or `cloned` `origin`, a `git` flag, and its `ready`, `cloning`, or `failed` `status`. Cloning entries additionally carry `progress`; failed entries carry `error`. Git projects can carry a credential-free `remoteUrl` and `defaultBranch`.

Clones use the first nonempty local setting in `chat.agentHost.defaultCloneDirectory` → `git.defaultCloneDirectory` → the host user's home directory, with repositories placed at `<clone-root>/<owner>/<repository>`. Both settings accept an absolute path or a leading `~` for the host user's home directory; the root is created when needed. Empty or unset values fall through to the next choice. Only local user and application values apply, not remote user or workspace values. Changes apply to future clone requests without moving existing projects or changing the browsing default. The settings reach the host through trusted local IPC, not remote Host Settings. An explicit client-supplied `targetRoot` takes precedence and must be an existing granted directory, regardless of the configured default. HTTPS and SSH repository URLs are accepted; local file URLs must address a repository inside the existing grants. An occupied destination is never overwritten. GitHub SSH URLs use the configured GitHub HTTPS origin, and GitHub clones can use the authenticated bearer through an origin-scoped, process-local credential helper. Credentials are not embedded in arguments or repository configuration. A shallow clone without an explicit branch retains an all-branches fetch refspec.

Source-supplied clones capture the requesting connection's GitHub API token before starting work. A supplied token installs an origin-scoped helper after resetting inherited credential helpers; no other client's or desktop token is selected from the host authentication store. Git configuration, proxies, custom certificates and normal transport behavior remain available, matching Copilot Host. When no requester token is supplied, Git uses its normal unauthenticated/configured behavior; this is not a sandbox against machine-owned Git configuration or credentials. Private clone failures are reported in the catalogue. Legacy clones without an explicit source retain their existing authentication/environment behavior.

Cloning returns a provisional entry immediately. Clients must observe that exact project in the live catalogue, or poll `listProjects`, until it becomes `ready` or `failed`. A caller disconnecting does not cancel cloning. Unpinning an in-flight project cancels its clone; unpinning a settled project leaves its files intact. Explicit destructive removal flags are rejected rather than deleting user content or bypassing worktree safety checks.

Ready runtime entries are persisted in the user-data directory. Shared workspace roots are published as boot-time pins; boot pins are reconciled with current sharing grants rather than persisted, and withdrawn pins no longer grant remote filesystem access. Ready projects extend filesystem grants only to their own directories, not to the entire home folder.

### Workspace projects

When [workspace projects](./MISSION_CONTROL.md#workspace-projects) are enabled, the Agents window supplies its owned local workspace files, names and ordered folders through trusted local management IPC. A workspace with skipped folder entries is withdrawn until a complete read succeeds, so a surviving folder cannot silently become the default. The host checks each file and requires all folders to be local directories inside existing grants. The workspace file's UUID parent directory identifies a boot pin; renaming the file, changing its folders, or moving a window between stacks does not change that identity. The catalogue exposes the workspace name, not the UUID, as its label. These non-Git pins are not persisted in the runtime project store and do not extend filesystem grants.

The directory is a selection key, not a checkout. Send its file URI as `workingDirectory` for configuration queries or as the sole `workingDirectories` entry for `createSession`. The host uses the default folder for configuration, checks grants on all expanded folders before creation, and records the original workspace file using the existing multi-root session metadata. A withdrawn selection is rejected. When project metadata is enabled, newly mirrored sessions referencing a shared workspace use its directory URI and name for both namespaces; the local repository identity remains unchanged. Unpinning removes the workspace from new mirror registrations and launches without rewriting previously registered history.

This is a single-environment mapping. It does not copy files, import app-created pins as workspaces, or translate arbitrary resource and terminal requests into workspace operations.

## Sessions and authorization

Session creation follows Copilot Host's working-directory resolution: explicit nonempty `workingDirectories` take precedence; an omitted or empty list uses the advertised `defaultDirectory`. The selected directories must remain inside the host's active filesystem grants. An absent or ungranted default does not authorize session creation, and passive connections cannot create sessions.

Simple Copilot SDK user-input requests expose one text or single-select question with the request-scoped ID `answer`, matching Copilot Host clients' input classification. Structured elicitation forms retain their schema field IDs and require a client that supports those forms.

Session requests address the exact host-advertised session URI and route through its owning provider. Copilot approval changes apply the SDK permission mode before publishing the native `autoApprove` configuration selection. Runtime and enterprise policy refusals are returned to the caller. Approval changes require a live Copilot runtime; deferred or unloaded sessions are rejected without publishing an unapplied selection. A host-wide global auto-approval setting must be disabled locally before the legacy toggle can select manual approval.

Plan reads use the live Copilot SDK's plan and SQL todo APIs. The result includes both todo rows and dependency edges. Native plan and todo changes publish `copilot.planHint` and `copilot.todosHint` session metadata, including source event IDs, so clients can refetch the plan.

Project listing and root configuration discovery are available before relay identity authentication. Other extension requests require authentication. Passive connections may list projects, read plans, and view Host Settings, but cannot mutate projects, approval modes, or host configuration. Root snapshots and updates include the full host configuration alongside the host-owned project namespace; authenticated active owner clients can explicitly edit Host Settings. Read-only host properties cannot be overridden and retain their current values when omitted from a replacement. Incoming configuration changes exclude listener-owned fields while retaining native settings in the same namespace. Catalogue actions share the global protocol sequence and are recorded/replayed by the owning relay listener without modifying shared host configuration or notifying local configuration listeners. Native host configuration and the catalogue remain consistent through full settings replacement and reconnect replay. VS Code extension methods are available subject to the same relay authentication and request authorization; remote managed-permission changes remain unavailable through Mission Control.
