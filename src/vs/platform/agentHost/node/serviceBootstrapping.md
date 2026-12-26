# Agent Host service construction

> **Status: CURRENT** (2026-08-24)

## Maintaining this document

This is a decision guide for Agent Host service bootstrapping, not a running implementation diary.

- Update it when a placement rule, construction phase, ownership contract, accepted wart, or extension checklist changes.
- Prefer rules, small representative examples, and explicit exit conditions.
- Do not append incident history, temporary symbol lists, exhaustive service inventories, review chronology, or details already obvious from the code.
- Keep stable contracts separate from accepted debt.
- Remove obsolete guidance in the same change that makes it obsolete.
- Keep this file focused on `agentHostBootstrap.ts`, `agentHostServices.ts`, `agentServiceFoundation.ts`, `agentServiceComposition.ts`, `agentHostContributions.ts`, and their test graph.

## Primary graph

Each Agent Host process has one primary process-local `ServiceCollection` and strict `InstantiationService`, owned by `AgentHostRuntime`. The closest VS Code analogy is the shared process bootstrap in `src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts`: concrete pre-DI foundations, local `SyncDescriptor` registrations, strict DI, root composition, then activation.

Scoped child instantiation services or service collections are allowed when an isolated lifetime or override scope genuinely needs them. They should inherit from the primary graph where possible, have an explicit owner, and must not create competing instances of primary runtime services.

The primary Agent Host graph does not use the global `registerSingleton` registry because tests and runtime-selected implementations need independent process-local roots. This does not prohibit using a child graph for a scoped subsystem.

## Stability

### Stable contracts

These are the intended extension points for new work:

- one primary runtime graph, with explicitly scoped child graphs allowed;
- foundation, core-service, host-service, composition, contribution, and entry-activation placement categories;
- lazy descriptor construction on first resolution;
- ordered chat contributions for cross-cutting turn, action, hydration, and outgoing-message behavior;
- named resolution sites for descriptors whose constructors register behavior required independently of their direct consumers;
- one disposal owner per object and phase-ordered runtime teardown;
- typed test overrides that reuse the production core registration list.

New services should follow these contracts. Do not add another exception merely because an existing exception looks convenient.

### Accepted debt

The items in [Known warts](#known-warts) are not target patterns. They remain because removing them requires a separate ownership or API refactoring. Each wart has an explicit exit condition; update this document when one is removed.

## Construction phases

Bootstrap creates the pre-DI foundation, awaits telemetry, registers lazy descriptors, creates the strict instantiation service, composes `AgentService`, and finally activates contributions.

The Node child-process IPC server is constructed after runtime initialization, with its channels registered synchronously before yielding. Construction announces IPC readiness to the parent, so asynchronous initialization must not separate that handshake from channel registration. The Electron utility-process transport is attached early to receive MessagePorts during startup.

WSL and desktop-local Dev Container clients advertise the optional `vscode.clientCertificates` capability. Dev Container locality follows Docker's endpoint precedence: `DOCKER_HOST`, then the active context; an unknown endpoint is treated as remote. The Agent Host requests trust roots on demand through `vscode/loadCertificates`, backed by the client's existing request service. Remote-editor connections use the server's `useHostProxy` default; SSH, tunnels, remote containers, and non-advertising clients do not serve certificates. Connecting does not wait for a certificate transfer; AH networking and Copilot startup await the cached pull when needed. Requests are coalesced per connection and invalidated on reconnect, with disconnected or superseded replies discarded. A failed load, including a timeout or malformed response, is logged and leaves native and previously loaded trust intact; it is not retried until the client reconnects. Changed certificates refresh AH networking and follow the existing Copilot runtime restart lifecycle.

The Agent Host combines client roots with its own native trust in memory without changing its process environment. Native roots, including the Agent Host's own `NODE_EXTRA_CA_CERTS` bundle as loaded by Node, are loaded once; client roots are pulled once per connection. Child processes that cannot receive certificates through an API use one content-addressed PEM bundle of that shared set under the Agent Host user data: Copilot uses it when client roots are present and `http.systemCertificates` is on; otherwise it inherits the Agent Host's environment, and the runtime trusts the OS roots it loads itself. The Agent Host's Dev Container CLI always uses it instead of the supplied file, refreshing the path from those cached roots before each CLI run. Desktop-launched Dev Containers keep Remote Containers' behavior of resolving their bundle once and using a supplied bundle as-is. If the bundle cannot be written, Copilot and the Dev Container CLI start with their existing environments and log a warning. As in the extension host, `http.systemCertificates` gates certificate serving and whether the Agent Host and Copilot trust the added roots; changing it restarts Copilot when its bundle changes. Cached trust is retained across brief disconnects and removed when the client record is discarded.

Malformed PEM certificates are skipped with a count-only warning rather than failing connection setup; valid certificates in the same update or bundle still apply. Certificates are canonicalized, deduplicated, and sorted before hashing and writing, so equivalent certificate sets reuse the same file regardless of order, grouping, or line endings.

The same clients, and remote-editor connections under the same `useHostProxy` gate, also advertise the optional `vscode.clientProxy` capability, mirroring a remote extension host that uses the local proxy configuration. While such a client is connected, the Agent Host resolves proxies through `vscode/resolveProxy` after `http.proxy` and the proxy environment variables. The client returns no proxy when its `http.useLocalProxyConfiguration` is off. The Agent Host drops the loopback proxies in the client's results that it cannot connect to, which name the client's machine, not its own, such as a Windows proxy on `127.0.0.1` for an Agent Host in WSL without mirrored networking; when no proxy is left, it connects directly, and the Copilot runtime resolves its proxy itself. When its proxy settings change, a client the Agent Host confirmed serving reports `vscode/clientProxyChanged`; the Agent Host then drops cached resolutions, which the Copilot runtime picks up when its short-lived proxy cache expires. For Kerberos proxy authentication, the Agent Host, like the extension host, acquires this machine's tickets itself with the `kerberos` package and falls back to the client's through `vscode/lookupProxyKerberosAuthorization`. Local renderers are not asked for tickets: they run on the same machine. The client only issues tickets for proxies it points the Agent Host at: its local `http.proxy` setting, proxies it resolved for that Agent Host, or its system proxy for GitHub Copilot. A locally configured `http.proxyKerberosServicePrincipal` limits tickets to that principal instead; remote settings cannot widen this. For Basic proxy authentication of its own requests, the Agent Host does not send the credentials of a proxy URL with its requests up front: they would come first on every request, ahead of any it looks up, even after the proxy rejects them. It answers the first challenge of the proxy an `http.proxy` setting or a proxy environment variable names with their credentials, and after the proxy rejects them, asks the client for credentials through `vscode/lookupProxyBasicAuthorization`, so a WSL Agent Host can use the credentials of the Windows client's `http.proxy` setting or proxy login dialog without writing them to disk. Basic credentials are reusable secrets, so the client only returns them for the endpoint, host and port, of its local `http.proxy` setting, or, while that is not set, of proxies it resolved for that Agent Host or its system proxy for GitHub Copilot, and not when `http.useLocalProxyConfiguration` is off; a configured Kerberos principal does not widen this. Relay connections never serve proxy lookups.

Like the remote extension host, a remote-editor connection mirrors the client's proxy settings, such as `http.proxy` and `http.noProxy`, to its Agent Host only when the server uses the host proxy or the remote's `http.useLocalProxyConfiguration` is on. Otherwise it mirrors the remote's values, so the Agent Host doesn't use a proxy only the client can reach.

The Copilot runtime gets proxies from the Agent Host through the SDK's network callbacks rather than proxy environment variables, which would also apply to the tools it runs. The runtime resolves each request's proxy with the `network.resolveProxy` callback, which applies the Agent Host's proxy precedence above and passes on the full PAC-style list, so the runtime can fail over to the fallback proxies a client resolves. When none of `http.noProxy`, `http.proxy`, the proxy environment variables or a connected client decides, for example while no client is connected, or when system proxy discovery is disabled, the callback gives no answer, and the runtime resolves that proxy itself from the environment and the operating system's settings. A PAC-style answer cannot carry credentials, so the callback answers an `http.proxy` setting with credentials without them, and gives no answer for a proxy environment variable with credentials: the runtime inherits the proxy environment variables of the Agent Host unchanged and uses that one itself. The runtime gets Kerberos tokens through the `network.authenticateNegotiate` callback: this machine's ticket for exactly the principal the runtime requests, else one from a client sharing its network. It gets Basic proxy credentials through the `network.authenticateBasic` callback: on the first challenge for the proxy of an `http.proxy` setting with credentials, those of the setting, like the Agent Host's own requests, and after the proxy rejects them, those of the setting again only when they changed since; otherwise from a local renderer, which serves those of the `http.proxy` setting until the proxy rejects them, then its stored credentials or its proxy login dialog, else from a client sharing its network under the restrictions above. Each runtime keeps the credentials it was answered until the proxy rejects them, so after a rejection, the Agent Host first answers a client's current credentials, which a login dialog for another runtime may already have replaced, and asks the client for others only when the proxy rejected those: when the password changes, the runtimes of the local and a WSL Agent Host share one login dialog. Credentials are not written to the runtime's environment or disk. Clients connecting or leaving, or `http.proxy` and `http.noProxy` changing, don't restart the runtime.

An Agent Host started with `code agent host --client-forwarding`, as the Dev Container launcher does, forwards what clients advertising the optional `vscode.clientForwarding` capability offer to the processes it starts, such as the Copilot runtime and terminals, like the Dev Containers extension forwards them into a container: the client machine's Git configuration and identity, Git credentials, SSH agent and GPG agent. So does the Agent Host that the server of an editor window connected to a Dev Container starts, which the launcher reuses: the window asks for it with the `clientForwarding` connection option. The CLI with the flag, or the server, starts the Agent Host with `VSCODE_AGENT_HOST_CLIENT_FORWARDING=1`; without the flag, the CLI removes the variable. Only such an Agent Host confirms the capability in its initialize result. Processes get their environment when they start, so it is set up once, when the Agent Host starts: the Agent Host listens on sockets in an owner-only folder, points `SSH_AUTH_SOCK` to its SSH socket, and appends a credential helper to the configuration Git reads from the environment after its files, `GIT_CONFIG_COUNT` or, before Git 2.31, `GIT_CONFIG_PARAMETERS`, so the configured helpers come first and a reset of the helper list in a file does not remove it. It asks each client what it offers with `vscode/forwarding/describe`; the newest client offering something serves it. A connection to the SSH socket goes to that client's agent, else to the agent the Agent Host had, else gets the answers of an agent without keys. The Git helper runs with the Agent Host's Node.js and gets credentials from that client through `vscode/forwarding/gitCredential`, which runs `git credential fill`, `approve` or `reject` in the client machine's shell environment; without a client or an answer, Git continues with its other helpers. For each connection to an agent, the Agent Host opens a client connection with `vscode/forwarding/open`; both sides then send the connection's data and closing as `vscode/forwarding/data` and `vscode/forwarding/close` notifications, which have no flow control, as agents exchange small messages. On Linux and macOS, while a client offers its GPG agent and unless GnuPG there has private keys of its own, the Agent Host listens on GnuPG's standard agent socket and, when the client uses `keyboxd`, on its `keyboxd` socket, enabling `keyboxd` without existing keyrings, and imports the client's public keys, certificates and owner trust from `vscode/forwarding/gpgKeys` once it listens, so no agent of its own starts; after a failed import, the next client retries it. All its processes share this environment, so while one of the Agent Host's sessions has terminal sandboxing on, it forwards none of its clients' agents and credentials: it closes open connections, its SSH socket answers as an agent without keys and the Git helper without credentials, also for a request that was pending when sandboxing turned on. Like the Dev Containers extension's `forward*` resolver properties and `forwardingUse` event, it reports what each client connection forwards as `agentHost.forwardingSetup`, and the first use of each forwarded service per client connection, operation and outcome as `agentHost.forwardingUse`, with fixed values only, such as a category of a credential request's host or of why connecting to an agent failed; its own import of GPG keys is not use. Its protocol debug logs redact forwarded agent data, credentials and Git configuration.

With `vscode/forwarding/gitConfig`, the Agent Host gets the Git identity the client uses for the workspace folder, following its conditional includes, and, from clients that offer it while none of its sessions is sandboxed, also when the client answers, their global Git configuration and the files in their home folder that settings name, such as allowed signers. Like the Dev Containers extension, it copies the client's `~/.gitconfig` only where it has none or one with only `[filter]`, `[safe]` or `[user]` sections, and only once, marking the copy with a comment, and the client's XDG configuration only where it has none. It then removes from the copied files what cannot work there: editors and programs it lacks, a TLS backend, except on Windows, whose Git supports several, credential helpers whose commands it lacks (with their URL's reset of the helper list), and commit and tag signing that neither an agent the client forwards nor a key of its own supports; GnuPG with keys of its own does not use the client's agent, so the signing key must then be one of them. It sets the client's identity where it has none, and after copying, where the copy's differs because of the client folder's conditional includes or adds a second value. It asks the client only when there is something to do. It answers `initialize` once its environment is in place, waiting at most 10 seconds for its own startup but not for clients: the Git configuration follows in the background. Relay connections never forward.

The foundation loads persisted session storage identities before constructing `SessionDataService` or any provider. The orchestrator and per-session storage boundaries share that codec and retain foundation ownership.

Tests use the same synchronous foundation, core registrations, and composition, but supply telemetry directly, apply typed overrides after registering core defaults, skip production host services, and use a mutable worktree seam whose default delegate is `NullAgentHostWorktreeIsolation`.

## Where does a new object go?

| If the object... | Put it in | Construction |
|---|---|---|
| must exist before DI, performs bootstrap I/O, or needs entry-point inputs | `agentHostBootstrap.ts` foundation | concrete instance registered during bootstrap |
| is shared by production and AgentService tests | `registerAgentHostCoreServices` | local `SyncDescriptor`; tests must supply any required host-facing dependency override |
| needs production environment, sandbox, SDK, plugin, or provider-host inputs | `registerAgentHostHostServices` | local descriptor or selected concrete null implementation |
| needs a back-reference to `AgentService` | `agentServiceComposition.ts` | explicit callback seam |
| observes or enriches chat turns, actions, hydration, or outgoing messages | `chatContributions/` | implement `IAgentHostChatContribution` and register it in `registerBuiltInChatContributions` |
| registers non-chat providers, handlers, listeners, or other disposable behavior after construction | `agentHostContributions.ts` | create and immediately register in its returned store |
| starts transports, providers, recurring schedulers, or process listeners | entry point | activation after runtime creation |

`IAgentHostProviderService` is the core service that owns provider registration, routing, lifetime, and provider-wide diagnostics aggregation. A successful `registerProvider` call transfers disposal ownership to that service.

Place an object based on construction requirements and lifetime, not on which existing file first needs it.

## Descriptor rules

- All non-service parameters that bootstrap must supply must precede the first decorated service parameter. A trailing non-service parameter is valid only when it has an optional/default value and the descriptor intentionally accepts that value; DI cannot supply a trailing static argument.
- Follow the standard `SyncDescriptor` convention: static arguments precede decorated service dependencies.
- Do not use `supportsDelayedInstantiation`. In Node it schedules construction on a later macrotask, which makes startup failures and disposal timing nondeterministic. An eager descriptor is already lazy until first resolved.
- Descriptors resolve lazily through normal DI demand. If a constructor registers behavior required independently of direct calls, resolve it at a named composition or activation site, explain why, and test the behavior.
- Descriptor constructors must not read `AgentServiceCallbackAdapter.value`; lazy resolution order is not fixed relative to adapter binding.
- Never call `createInstance()` for a class registered as a descriptor.
- Migrate a service atomically: add its descriptor and remove its old imperative construction in the same commit.

## Registration window

The collection is created, populated, and dropped inside `createAgentHostRuntime` or `createTestAgentService`. It is never returned or handed to another component; `InstantiationService` keeps its reference private. That ownership boundary, rather than a runtime seal, makes post-bootstrap registration unavailable.

Dynamic feature registration belongs in a service-owned registry or the contribution phase, not in the service collection.

## Ownership and disposal

| Owner | Objects |
|---|---|
| foundation | concrete instances it constructs |
| `InstantiationService` | descriptor-created services |
| AgentService composition | callback-bound objects and `AgentService` |
| contribution store | activation objects and registration disposables |
| `IAgentHostChatContributions` | registered chat contribution instances and their scoped mementos |
| entry point | transports, process listeners, providers, schedulers |

Both entry points activate `AgentHostKeepAwake` after runtime creation. It observes host-owned running-chat state and root configuration; its OS helper and power-source polling share that entry-point lifetime, so inhibition does not depend on a window or transport connection. The test service graph does not start native power inhibitors.

Never add a descriptor-created service to another `DisposableStore`. `AgentHostRuntime` tears phases down explicitly: contributions, composition, instantiation service, then foundation. Entry-point resources and logging are disposed outside the runtime.

A descriptor that is never resolved is never constructed and therefore never disposed. `InstantiationService` disposes only instances it creates.

## Test overrides

Copilot runtime startup, session storage, plan permissions, MCP definition locations, and local-model storage share `ICopilotHomeService`. Production resolves the home URI and its diagnostic source once from `COPILOT_HOME` or the native user home. Consumers compose URIs and convert to filesystem paths only at native filesystem or SDK boundaries. Unit fixtures register `TestCopilotHomeService` with their fake home instead of changing the process environment; resolver tests cover environment-variable precedence.

`createTestAgentService` builds the shared foundation and core graph with typed overrides applied explicitly after the core defaults. Its returned `AgentService` disposes the whole test graph.

The test graph does not force construction of unused descriptors. Whole-graph dependency completeness and cycle freedom are checked statically in `agentHostServices.test.ts`.

The compatibility graph intentionally defaults to:

- a mutable worktree seam whose default delegate is the folder-preserving null implementation;
- `NullAgentEditAttributionService`, keeping telemetry attribution out of the default test graph;
- the caller-supplied git service required by core git/changeset descriptors.

Production and targeted graph tests still resolve the real implementations.

## Known warts

### `AgentServiceCallbackAdapter`

**Why it exists:** several composition-owned collaborators are constructed before `AgentService` but still invoke behavior that it owns.

Cross-cutting turn behavior now belongs in `IAgentHostChatContributions`; do not add callbacks for behavior expressible through its lifecycle hooks.

**Do not extend it by default:** a new callback usually means another responsibility should move to a narrower owning service.

**Exit condition:** move the remaining callback operations to injectable owners, then delete the adapter and binder contract.

### Post-DI service registrations

`IAgentHostSessionTitleController`, `IAgentHostLocalCommands`, and `IAgentService` are currently registered after the primary `InstantiationService` is created because they depend on composition-owned callbacks or objects.

**Do not add another post-DI registration.** Ordinary services belong in the descriptor lists or the pre-DI foundation.

**Exit condition:** remove the remaining callback cycles, then register the remaining services before constructing `InstantiationService`, with `IAgentService` as a descriptor.

### Chat contribution host bridge

`AgentSideEffects` registers its narrow `sendTurnMessage`/launch-kind host bridge after the chat contribution service is constructed.

**Do not broaden this bridge for behavior that fits a contribution hook.**

**Exit condition:** once turn admission and dispatch have injectable owners, inject those services into contributions directly and remove `registerHost`/`getHost`.

### Concrete foundation services

State manager, configuration, authentication, GitHub endpoint, proxy, and request services are concrete foundations.

**Why they exist:** some must precede telemetry; others have constructor shapes that are not descriptor-safe because non-service arguments follow decorated service arguments.

**Exit condition:** a service may move to `agentHostServices.ts` when its constructor has leading static arguments only and no pre-telemetry ordering requirement. Moving one is optional cleanup, not a prerequisite for adding unrelated services.

## Anti-patterns

- Handing the service collection to anything outside bootstrap.
- A parallel root graph that duplicates services owned by the primary runtime.
- Public service getters on `AgentService`.
- Adding a post-construction `setX(...)` to fix ordinary ordering.
- Adding cross-cutting chat behavior directly to `AgentService` or `AgentSideEffects` when an existing contribution hook fits.
- Global `registerSingleton` for node Agent Host services.
- Process behavior in service constructors when it belongs in activation.
- A second test-only list of production service registrations.

## Adding a service checklist

- [ ] Classify it as foundation, core descriptor, host descriptor, composition, contribution, or entry activation.
- [ ] Keep constructor service parameters trailing and follow standard `SyncDescriptor` static-argument conventions.
- [ ] Register its service ID in the appropriate graph.
- [ ] If its constructor registers required behavior, add a documented resolution site and a behavior test.
- [ ] Put cross-cutting chat behavior in an ordered contribution and use scoped mementos for per-chat or per-session state.
- [ ] If using a child graph, document its scope, parent, and disposal owner.
- [ ] Give it exactly one disposal owner.
- [ ] Add a typed test override only when default test behavior must differ.
- [ ] Update this file if the placement rules or exceptions change.
