# CloudForge Code OSS handoff

## VM size variable and size list, 30 December 2026

Branch `fXrazor/fix-cloudforge-studio-canvas`. Not merged. No installer.

- A size bound to `vm_size` stays the variable. The form no longer says "Required input · value not set". If terraform.tfvars (or a stored secret, or a project binding) assigns that name, the chip says "Set in a .tfvars file". Otherwise it says the value is read at plan. The SKU is not copied into the size box.
- That binding counts toward Required. Generated Terraform stays `size = var.vm_size` even if the settings still hold a SKU such as `Standard_B2s_v2`.
- While size is a variable, reference, or Terraform expression, the Choose a VM size list is not shown, so picking a SKU cannot replace the variable.
- The size list loads once per region. Clearing the cache, removing a NIC, or a sign-in check that still matches the linked account does not fetch Azure again. The refresh button does. A sign-in that is a different account still clears the list.
- Checked: `node --test` on studio `formTiers.test.ts`, `azureVmOfferings.test.ts`, `model.test.ts` (93 passed) and extension `azureVmOfferings.test.ts`, `sidePanel.test.ts` (22 passed). Not checked in the running Studio window.

## Everything merged, 23 December 2026, 20:15

Merged together on Dale's word: code #111, #112, #113, backend #47, #49, agent #10, #12. Merge order was backend, agent, code. An installer needs all three at these versions plus the Agents bundle from fXrazor/orca. Nothing of this has run in the Windows app yet; the test checklists are named in the entries below.

## Changes made in the cloud (drift check), 23 December 2026

Branch claude/project-thread-4k12dp, paired with cloudforge-backend. User guide: docs/cloudforge/user-guide/cloud-changes.md.

- Deploy panel, "Changes made in the cloud": `studio/src/CloudChanges.tsx` (list and canvas outlines) and `studio/src/cloudDrift.ts` (Keep, Ignore, what is still open). What is decided is read from the design each time, so undo works and nothing extra is stored.
- Keep goes through `applyTerraformDraft`, the same way as the Code tab. It refuses values that come from a variable or that the design does not show, and says where to change them. Rules and other blocks are changed in the form.
- The service method is `checkCloudDrift`. `reviewSavedInputs` in `extension.ts` holds the checks that a plan and this check share. No token and no plan is kept, so a plan that waits for approval stays valid.
- Fixed on the way: AWS and Google Cloud resources read from files got Azure's default settings (`address_space` on a VPC, `size` on an EC2 instance). The Code tab showed them and refused to apply.
- `cloudForgeServiceChannel.test.ts` runs without a full build when bundled with esbuild and given `suite`/`test` from `node:test`: 44 of 50 pass on Linux, the other 6 need Windows paths.
- Not run: the Windows app, a real cloud account.

## Agents that work for longer than half a day, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`, same pull request as the entries below. Needs cloudforge-backend pull request 49 (`renewMcpGrant`).

Before this, the access given to agents ended after a day, and opening the Agents tab after half a day replaced it, so agents that were still running lost their CloudForge tools. extensions/cloudforge/src/aiStudio/agents.ts now renews the same access, from the tab and once an hour while the Agent Studio server runs. When the service refuses (a week after it was given, or revoked) it gives new access, as before. Not tested with a real agent.

## Project documents and work tracking, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`, same pull request as the entries below. Not merged, not installed. User guide: docs/cloudforge/user-guide/project-documents.md.

- A page is a real Markdown file with YAML properties, in `docs/<type>/` (setting `cloudforge.documents.folder`). There is no database and no index file, so Git, Codex and any agent can read and write pages directly.
- Host code: extensions/cloudforge/src/documents. Files without a `vscode` import (pageModel, pageTypes, pageLibrary, pageViews, pageProtocol) are shared with the page and have the tests (test/pageModel.test.ts, test/pageLibrary.test.ts). documentIndex.ts reads and watches the files, documentsView.ts is the side panel, documentTabs.ts holds the custom editor `cloudforge.page` (priority `option`: Markdown still opens as text by default) and the "Project documents" tab.
- Page code: extensions/cloudforge/studio/src/documents. It uses the same page editor as the canvas. keepSource.ts writes only the blocks that changed, so the rest of a file keeps its own formatting. Do not save the editor's Markdown for the whole file.
- Every edit carries the count of the text it was made on (`rev`). An edit made on an older text is not taken, so a change by an agent or Git is never overwritten.
- A page of the canvas becomes a file with "Keep in the project documents" (message `keepPage`, checked by `keptPage`). The two are then separate; nothing keeps them in step.
- "Give to AI Studio" puts a message about the page in the message box; it is never sent by itself.
- Statuses of work are fixed (Backlog, To do, In progress, Done, Cancelled); `finished` is set and cleared with them.
- `studio/documents.html` in the browser build is a stand-in workbench to try all of it without VS Code (src/documents/preview).
- Checked in VS Code 1.151 on Linux with a small extension around this code: list, new page, edit, undo, outside change, rename with links, board with drag, encrypted send. Not tested: the CloudForge app itself, Windows.
- Ideas behind it come from the public documentation of Capacities, Obsidian and Plane. Plane is AGPL: nothing of its code is used, and none may be copied.

## Toolbar size, size badge and long names, 23 December 2026

Studio only. The size under a selected resource sits below its name, whether the name takes one line or two. The size button of the toolbar stays on one line. Long Terraform names break after dots, slashes and underscores in the save and review windows (Breakable.tsx).

## Live agents on the drawing, and documents you can send encrypted, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`, same pull request as the entries below. Needs cloudforge-backend pull request 49, which merges first. Not merged, not installed.

- Agents: studio/src/agentCanvas.ts answers `cloudforge_live_canvas` (look, how, edit). It waits while the person drags, refuses what another agent holds, and never changes Terraform. One edit is one undo step. Moves glide (glide.ts), off with reduced motion.
- Document view: every page is written where it is read (`PageInPlace`), New page adds a documentation card. The saving rules live in pageDraft.ts, shared with the page beside the canvas. "Linked from" comes from `pageBacklinks`. "Make a page from this" (pageFrom.ts) turns notes, maps and boards into one page and links the resources.
- Encrypted documents: securePackage.ts (PBKDF2-SHA256 with 600,000 rounds, AES-256-GCM, header authenticated) and secureViewer.ts (the page around it: no connections, one script named by its hash). CloudForge reads only the checked pages back, never the HTML inside. Pages that are left out are also left out of the picture (`withoutPages`).
- pageSecrets.ts notices passwords and keys before a plain Markdown copy or download.
- Not tested: the Windows app, a real agent, the core tests under src/vs.

## Kanban boards on the canvas, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`, same pull request as the two entries below. Studio only. Not merged, not installed.

- studio/src/kanban.ts (rules, saving, exports) and KanbanBoard.tsx (the board). A board is one drawing: a shape with `kanban` (columns and cards), so select, copy, lock, comment and undo work as for any shape. It grows with its cards and never shrinks on its own.
- A card can be about a resource or drawing (`about`, the same references as page links): click it to go there. "Add issues" makes a card for each resource with an error. Sticky notes dropped on a column become cards; a card dragged off the board becomes a sticky note.
- Exports, PowerPoint and thumbnails get plain shapes from `withPlainBoards`; add new card fields there too.
- The linked AI has `add_board` and `edit_board`. After changing abilities run `pnpm abilities <agent repo file>`.

## One dropdown, one tooltip and one + handle, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`, in the same pull request as the diagrams below. Studio only. Not merged, not installed.

- studio/src/controls.css is loaded last and holds the shared look of small controls. Every `<select>` gets the edit bar's menu look through `appearance: base-select`; keep using a plain `<select>`, do not build a list by hand. `select.font-select` shows each font in its own letters.
- ControlTips.tsx is the only tooltip. Give a control `data-tip` or `title` and it is centred on that control; do not add `::after` tooltips. Placement rules and tests: tipPlacement.ts.
- PlusHandle.tsx is the round + next to an element (connected copies, mind map nodes, swimlanes). Circle and plus are one drawing, because a border and an icon laid out apart are rounded separately and drift off centre when zoomed.
- Icon-only buttons with an `aria-label` are centred by a rule without specificity, so class rules still win.
- Pull request 111 also restyles the tool rail; the two do not touch the same lines.
- Not tested: the Windows app.

## Diagrams in the library, guide lines and line thickness, 23 December 2026

Claude, branch `claude/project-thread-4k12dp`. Studio only. Not merged, not installed (Dale: no installer until asked).

- Diagrams: studio/src/diagramTemplates.ts holds 29 diagrams made of ordinary shapes, notes, lines and mind-map nodes. The Design section of the library has tiles for Mind map, Flowchart and Diagrams, which opens a panel with all of them (DiagramLibrary.tsx); Dale does not want a section of its own. They are placed through `addReady('diagram:<id>')`, the library search and prompt bar find them, and `add_pattern` offers them to the linked AI.
- Guide lines were switched off by Snap to grid. They now show with it on, without moving anything (`fixed` in alignmentGuides.ts), and while resizing (`resizeGuides`). React Flow reports the pointer's own size at the end of a resize, so resizeSnap.ts hands over the size the guides settled on.
- Lines: hover adds 1.5 px, the area to hit is the same at every zoom, new lines take the last chosen thickness (lineLook.ts, 2 px at first). Lines saved without a width still draw at 1.5 px.
- Mind maps: click a line to edit it, thickness for one line or the whole map (`weight`), add a node in between, Shift+Enter adds before, Alt+arrows reorder, fold all.
- Checks: Studio type check and full Studio tests; library, all 29 diagrams, guides and mind maps seen in the browser version. Not run: the Windows app.

## Safe, recoverable deletion, 23 December 2026

Claude, branch `claude/project-thread-c6nssm` here and in cloudforge-backend. Merge the backend first. Not merged, not installed.

- Cause of the old problem: deleting a folder reports only the folder, so the watcher on `**/architectures/*/cloudforge.architecture.json` never fired. `src/project/index.ts` now watches the folders too. CloudForge's own Delete was refused because `deleteArchitecture` was missing from the desktop allow-lists.
- Dale's decisions: something still deployed needs its name typed; deleted architectures are kept until Dale removes them, with no expiry.
- One place for deleted things: `<project>/.cloudforge-deleted`, listed on the project dashboard and in the CloudForge panel. The Restore Center only links to it; it stays the place for earlier versions of an architecture that still exists.
- The Explorer hands folders under `architectures` to `_cloudforge.deleteArchitectureFolder` (`fileActions.ts`) before its own dialog. The folder is moved, never copied, because state ownership follows the directory identity.
- Wording and result parsing: `src/project/deletion.ts`. Flow: `controller.ts`. Tabs, canvas layout and baselines: the host methods in `extension.ts`.
- **Dashboard**: each card shows the canvas as it was last seen. Studio draws it again from the design (`studio/src/canvasPicture.ts`, `useCanvasPicture.ts`) 1.5 s after the last change or pan, because a closing tab gives no time to draw, and sends `canvasPicture`. `src/project/canvasPictures.ts` keeps it in the window's storage under the architecture's name, and it follows rename, delete and restore. It is never written to the project.
- What is in each architecture comes from the new `resourceTypes` in `summarizeArchitectures`. View Details shows the picture, all resources with their names, problems and what Terraform state lists as deployed (`previewArchitectureDelete`).
- Checks: extension type check and tests, type check of the three changed core files (Electron types missing), the new request validators run directly. Not run: the app itself, the core test runner. Checklist: project files safe-delete/TEST-CHECKLIST.md.

## Agents tab and Quiz tab in AI Studio (Phase II), 23 December 2026

Claude, branch `claude/project-thread-u99pc1` here, in cloudforge-backend, in cloudforge-agent and in fXrazor/orca. Merged on 23 December (backend 48, agent 13, orca 1, code 114), not installed.

Read first: docs/cloudforge/agent-and-quiz-studio.md. It says what of the guided design stays, what is extended and what is replaced (Dale: "overwrite what needs to be overwritten but keep what is needed"), where everything is, the decisions, the trust boundaries, limits and measurements. The service methods are in docs/protocol/cloudforge-service-v1.md in the backend.

- **AI Studio is still one panel**, now with Chat, Quiz and Agents. Codex's guided design, history, fork, rewind, queue and comments are unchanged. Replaced: the connection behind Coordinate with Orca (CloudForge's own server instead of a separate Orca app) and the quiz card between chat messages (the Quiz tab).
- **Agents tab**: Orca's interface from Orca's own server (`src/aiStudio/agents*.ts`), with CloudForge Agent (OpenCode), Claude Code, Codex and the other agents Orca knows. "Live editing" is a switch per architecture and per run. With it on, agents change names, networks and machines in the saved files through `cloudforge_live_*`, one agent for each block, each call an entry in the Restore Center. Without it they can only propose.
- **Quiz tab**: question banks from PDF, text, Markdown, CSV and JSON; guided study, practice and exam; hints, answers checked against official pages, the chat as tutor beside the question, a practice architecture for questions about what can be connected with what; progress for each certification and domain.
- **CloudForge Superpower** (`cloudforge_superpower` in cloudforge-context): picks one of seven workflows and gives the model one step at a time.
- The desktop's allow-lists refused `searchKnowledge`, `listAzureExistingResources` and `deleteArchitecture`, so the documentation lookup, "use an existing resource" and deleting an architecture failed without a message. Fixed here. PR 113 changes the same lists; keep both sides when they meet.
- **Installer**: build the Agents tab's folder on Windows with `pnpm run build:cloudforge-agents` in fXrazor/orca and pass it as `-AgentStudioDir` to build/cloudforge/package-win32-x64.ps1. Without it the tab says it is not installed. Orca needs Node 24.
- Open pull requests that touch the same lines: 112 (`DesignCanvas.tsx`, the test list in studio/package.json) and 113 (`cloudForgeService.ts`, its channel and its contribution).
- Checks: extension type check and 666 tests, Studio type check and 834 tests, service 547 tests under Wine (9 fail only there, as before), context package 52, plugin 6, Orca's own `check:changed`. Seen in Chromium with the real service, server and agent engine, and stand-ins for VS Code.
- Desktop core: the tests of the service channel ran on Linux, 43 pass and 6 fail on Windows paths, the same 6 as on main. The core type check was not run.
- Not run: the packaged app, Windows, a real model, Claude Code or Codex signed in, live editing by two real agents, a question document from Dale.

## Terraform file links and tool rail spacing, 23 December 2026

Claude, branch `claude/project-thread-q9p0so`. Desktop only, no backend change. Not merged, not installed.

- The links above a .tf file opened whatever architecture was already open. They now name the architecture that owns the file, open it, and plan it. `architectureForFile` in src/project/model.ts decides the owner; `architectureOfDocument` in src/extension.ts adds the open-graph cases.
- Reveal in Canvas, Explain, hovers and completions use the open graph only for files of the open architecture. Before, a same-named resource in another architecture matched.
- A repository with several linked architectures cannot be told apart by path, so its links offer the open architecture, by name.
- src/vs/editor/contrib/codelens/browser/codelensWidget.css: `gap` between an icon and its text (upstream file, keep on the next sync).
- Tool rail and pen options: icons were 24px and 2px off centre; now 20px, centred, with even space round the dividers.
- Not run: the packaged app.

## Everything merged, 23 December 2026

Dale asked to merge only: no installer was built or installed. Merged: CloudForge-Backend PR 46 (`13e5ef2`), cloudforge-agent PR 11 into `dev` (`91752f7`, its CI jobs never got a runner), cloudforge-code PR 109 (`1cc95a0`), then PR 106 together with the template add, variable and dev-update fixes from `claude/project-thread-dun4ng`. Sections below that say "not merged" are older than this one. The installed app needs a new installer to get the desktop core changes. Not run: core type check, core unit tests, a full app build.

## Template Library 2.0, documentation lookup and learning AI, 23 December 2026

Claude, branch `claude/project-thread-7u02f9` here, in cloudforge-backend and in cloudforge-agent. Not merged, not installed. Merge the backend first, then the agent, then this. It contains the unmerged commits of `claude/project-thread-dun4ng` (variables, and the fix that makes adding a template work).

- What, why and where: docs/cloudforge/template-library-2.md. Decision on databases: docs/cloudforge/adr-knowledge-engine.md. Checks for the AI: docs/cloudforge/ai-evaluation.md.
- Containers: `containerRules.ts` is the only place that decides what a resource takes from its container.
- AI Studio: a pasted exam question gets its official pages before the model starts (`examQuestion.ts`), then clues, then buttons for the answer, a build or a quiz. The selected block goes with each message.
- Checks: extension type check and 625 tests, Studio type check and 814 tests.
- Not run: the installed app, a real model, a real cloud. Next: Dale's test checklist.

## Variable form, 22 December 2026

Claude, branch `claude/project-thread-dun4ng`. Merged as PR 108 and installed. A new required variable stays open after Create so its value or secret can be set; an empty name now says so. Studio type check and 794 tests; not seen in the app.

## Sketch files and sketch to project, 22 December 2026

Claude, branch `claude/project-thread-2pibk6`, same pull request as the section below. Desktop extension, Studio and one Windows installer entry, no backend change. Not merged, not installed.

- A sketch is saved as a `.cfsketch` file anywhere: readable JSON, `format: cloudforge.sketch`, `version: 1` (src/sketches/sketchFile.ts). Save sketch and Ctrl+S open the Windows save dialog; from then on the file is written with every change. If something else changed or moved the file, it is not overwritten and the sketch bar says so.
- The sketch store keeps its own copy with `file` and `fileHash`. On opening, the file wins; the copy is used when the file is gone.
- Opening: Open sketch file on the start screen, `cloudforge.openSketch`, a custom editor for `*.cfsketch` that hands over to the canvas, and a file association in build/win32/code.iss. src/sketches/sketchHost.ts holds the dialogs and messages.
- Secret values are never written to a sketch file (`portableSketch`). The person enters them again in the project.
- Terraform pasted into a sketch, on the canvas or in the prompt bar, is drawn and its code kept in `Architecture.terraform`. Each drawn element names its block in `BoardItem.terraform`; deleting the element drops the block.
- studio/src/sketchProject.ts builds what a project starts with: resources, pasted Terraform, versions.tf, providers.tf, variables.tf, and the whole board in the template layout (`board`, `boardIds`, `loose`). Before this, variables, providers, pen drawings, views and pasted Terraform were lost.
- Checks: both type checks, Studio and extension tests, and save, change, reopen, clash and Make it a project in Chromium with the real sketch code and stand-ins for VS Code and the Rust service. Not run: the packaged app, Windows, the installer entry, `terraform validate` on the result.

## New sketches always start blank, 22 December 2026

Claude, branch `claude/project-thread-2pibk6`. Desktop extension and Studio, no backend change. Not merged, not installed.

- The start canvas no longer reopens the last sketch (`cloudforge.openSketchId` and `resumeSketchId` are gone). That reload used to land on top of a new sketch.
- A new sketch is a draft (`draft: true` in its file) until Save sketch or Ctrl+S. Closing the tab, Back, or starting another sketch moves a draft to Deleted for 30 days. Drafts left by a crash go there at the next start. Sketches from earlier versions count as saved.
- src/sketches/openSketch.ts owns the one open sketch and runs its saves and closes in order. `key` in sketchSave/sketchSaved stops an answer for an old sketch being taken for the new one.
- Moving the tab to another window reloads its page; the host sends the open sketch back.
- Checks: both type checks, Studio and extension tests, and the start canvas in Chromium with the real sketch store and a stand-in for the extension host. Not run in the packaged app or on Windows.

## Model refusals, compact container names and editor toolbar, 22 December 2026

Claude, branch `claude/project-thread-dun4ng`. Merged as PR 107, not installed.

- AI connectors: on Dale's PC both CLIs refuse the request. Claude Code gets 401 from the gateway in its settings (http://127.0.0.1:31415, not running when checked), Codex is out of usage until 27 December. CloudForge now says which (`nativeFailure`).
- A compact container's name sits under its icon, on the canvas and in exports.
- The page editor has a formatting toolbar.
- Container audit, built-in types: only the Azure resource group, virtual network and subnet, the AWS VPC and subnet, and the Google network, subnetwork and project hold other resources. No rule points at a parent that is not a container. The Google project has no children listed.
- Checks: Studio type check, 794 Studio tests, the model connector tests; toolbar and name seen in the browser preview.

## Canvas view options, container sizing and line ends, 22 December 2026

Claude, branch `claude/project-thread-dun4ng`. Studio only, under extensions/cloudforge/studio. Merged as PR 105, not installed.

- View panel: new "Page icons" and "Issue counters" switches (Comments already existed). Keyboard shortcuts are wider and boxed; the open View button is no longer see-through.
- A closed container opens to the outline it shows. Moving something inside it resizes the stored box (`openedBox` in resourceHierarchy.ts).
- A resource drawn outside every container stays there when its container field is picked in the form, and moving it keeps the reference. This changes the earlier "resource follows the field" behaviour for top-level resources.
- Thick lines stop inside their arrowheads, on the canvas and in exports (`headFit`, `trimPath` in arrowHeads.ts).
- Checks: Studio type check, 794 Studio and 590 extension tests. View panel and line ends seen in the browser preview; containers checked by tests only.

## Installer built and installed from f4528efc, 22 December 2026

Dale: "merge all and hand off build an installer". Merged cloudforge-backend#45, cloudforge-code#102, #101, #104, #103 and cloudforge-agent#9 (and the rest of agent dev). Built desktop f4528efc1cf, service 7dbccf4cf99e, agent engine dev 0e048e7bde.

- Installer: E:/CFStage/CloudForgeSetup-x64.exe, SHA-256 c85c2d4022ff4a5cf2798744134d4e7e960a105a28b9ba10790f5cc0f10033c5, unsigned. Installed silently per user; installed commit, service and engine hashes match.
- Service SHA-256 310998ee7c16147621e56a362dbdfa4b3dafc009b4cf9b1a4ede5ba6146ddd04, engine SHA-256 8f9b71e6cce8a8bf8fa64012ee21c6dec729455db621cd1d8c6673cd505c6a6c.
- Not run after the final merges: Studio, extension, service and agent tests, `cargo fmt --check` (failed earlier), and the app itself.
- The Rulesets workflow (copied from VS Code) is disabled in cloudforge-code.
- Next: Dale works through the f4528efc test checklist.

## Project sharing through GitHub and Git, built-in Git history, 22 December 2026

Branch claude/project-thread-thfyp7 from main, desktop only, no backend change. Not merged.

- Sharing: extensions/cloudforge/src/sharing (shareModel and sharedLayoutModel are the pure rules, projectRepository drives the Git extension, gitHubApi the REST calls, sharePage and shareController the page). Small hooks in extension.ts and project/controller.ts. A project counts as shared once its .gitignore has the CloudForge block. Canvas layouts are then written to <architecture>/.cloudforge/canvas.json with Terraform addresses as ids. Drawings join them once #102 lets the board through sanitizeViewState.
- Git history: extensions/cloudforge-git-history is GitLens 11.7.0, the last fully MIT release. Read its README before changing it: never copy code from 12.0.0 or later, and keep the es2019 target. It is a pnpm workspace member, so run pnpm install after pulling.
- Checks: extension type check and tests, sharing against real Git, and the share, get latest, clash and history flow in VS Code 1.151.1 on Linux with a stand-in for the Rust service. The Git history extension type checks with tsgo and bundles.
- Bug pass (same day): merges are detected and read through MERGE_HEAD (worktrees and larger repositories included), files keep their bytes when a side is chosen, Share version finishes a merge done by hand first, a suggestion that saves nothing leaves no branch, unlinked branches still get newer versions, and personal technical graph settings no longer mark a layout as changed. Opening, suggesting, going back, combining by hand, keeping mine and layouts between two copies now pass in VS Code on Linux.
- Not run: the CloudForge build and packaged app, Windows, a real GitHub account (so also Share architecture), layouts on the live Studio canvas.
- Next: Dale tests from the checklist (project files, project-sharing/TEST-CHECKLIST.md), then merge. User guide: docs/cloudforge/user-guide/sharing-projects.md.
## Separate state per environment, and pasted Terraform becomes real, 22 December 2026

Claude, branch `claude/project-thread-efijuz`, stacked on PR #102. Needs cloudforge-backend#45 in the same release: without it every environment keeps using one shared state, and saving a template or pasted Terraform is refused, because the old service rejects the new `additionsOnly` field. Merge the backend first.

- Environments: every `<name>.tfvars` that Terraform does not load by itself is an environment with its own workspace of the same name. The service sets `TF_WORKSPACE` for plan and apply. Counts and labels are in src/deploy/environmentState.ts, the table in studio/src/EnvironmentTable.tsx, the picker in deploymentCenterHtml.ts.
- An older deployment in the shared state is never guessed. Plan, deploy and secrets stop until the person says whose it is (`decideEnvironment` in extension.ts, `claimState` in the protocol). The answer is in `cloudforge.environments.json`. No state file is moved.
- Secrets are kept per environment, so they are entered once for each.
- Pasted Terraform: src/templates/pastedTerraform.ts plans it with the template import planner (`pasted: true`), a native dialog shows the result, and it is written into the .tf files. Clashing names are renamed with their references, a literal secret becomes a sensitive variable without its value, missing providers are added, and backend, moved, import and removed blocks are left out with a note.
- `applyNewArchitectureFiles` now sends `additionsOnly`. The service's block merge dropped comments and `locals`, so templates with locals lost them too.
- CloudFormation still becomes a drawing only. Unsaved canvas changes must be saved before pasting.
- The `add_resource` text in canvasAbilities.ts changed. Run `pnpm abilities` again for cloudforge-agent.
- Checks: 791 Studio tests, 560 extension tests, both type checks, a browser check of both features, and plans, applies and saves against the real service with OpenTofu and Terraform under Wine. Not run: the packaged Windows app, a real cloud.
## Restore Center: before, after and bring back, 22 December 2026

Claude, branch `claude/project-thread-4k12dp`, on top of PR #102 at 04afcda0. Extension only (plus one Studio help text), paths under extensions/cloudforge.

- Dale restored the revision that deleted resources and got the design without them. A revision is the state right after its change. The inspector now says so and offers "Go to before this change" (plans a restore of the parent), "Go to just after this change" and, after a delete, "Bring back what was deleted".
- Bring back: src/history/bringBack.ts plans it (blocks and their comments from the parent, appended to the files on disk, old canvas places merged in), `RestoreCenterPanel.bringBack` confirms and writes through one VS Code workspace edit. References that the delete removed from other blocks do not come back.
- `revisionTitle` (revisionModel.ts) names rows by what happened. Stored labels are unchanged; "Recorded as" shows them.
- The old text said a layout-only revision leaves Terraform files alone. Wrong: every revision stores all files. Fixed.
- A save that deletes blocks first records pending edits as their own revision (`removalPreviews` in extension.ts).
- Row highlight, ring and side note use the point's colour (`--node`): cyan saves, blue layout, red deletes, orange restores, green current.
- Checks: 554 extension tests (1 skipped), both type checks, rendered in Tokyo Night dark and light with Dale's history. Not run: the Windows app, a real bring back against the service.

## Closed containers keep their contents, and Shift while dragging, 22 December 2026

Claude, branch `claude/project-thread-4k12dp`, on top of the entry below. Studio only, paths under extensions/cloudforge/studio/src.

- A container shown as its icon keeps what is inside, wherever that is dragged; its hidden border grows round it. Only another container takes the resource. Open the box to drag something out onto the canvas. `containerAfterDrag` and `closedExtent` in resourceHierarchy.ts.
- While dragging, the container shows its border with a flashing green tick (stays or joins) or red cross (leaves). Resizing a container never detaches anything.
- Shift: shiftKey.ts holds the key state and `alongOneAxis`; ElementResizer.tsx keeps proportions. React Flow starts an area selection for any Shift press, so DesignCanvas.tsx marks a pressed element `nokey` for that one press. Do not make that class permanent: React Flow then ignores Shift while the element has focus.
- Shift+click outlined only the last element picked, although all were selected. Fixed in `onNodesChange`.
- Checks: 789 Studio tests, type check, mouse-driven browser checks. Not run: the Windows app.

## Sticky note text and the browser version, 22 December 2026

Claude, branch `claude/project-thread-4k12dp`, which now starts from PR #102 at a451f205.

- Sticky notes start in the centre (`drawingTextAlign`, `drawingVerticalAlign` in drawingTextFit.ts, also used by the exports) and their text grows with the note, up to 128px. DrawingText.tsx keeps 2px spare when it fits text, because `scrollWidth` is rounded and a line that only just fitted wrapped its last letter.
- Browser version for Dale: https://claude.ai/artifact/8psgJQNCkorqNnMhn5qp6n. Build with `node build.ts --production --outdir <built>`, then `node scripts/pack-web-preview.ts <built> <page>`. It keeps the drawing in the browser over a reload.

## Brand colours, container layering and the libraries, PR #102, 22 December 2026

Claude, same branch and pull request as the entry below. Studio and extension only.

- Colours: page buttons use the theme's main button colours. The guard in extensions/cloudforge/test/brandColours.test.ts refuses the grey secondary button variables in src and resources, and checks 4.5:1 text contrast in the three Tokyo Night themes. In the libraries and the Studio, a second-choice button is a violet tint and only the main action is solid. `--accent-solid` is for fills behind white text.
- The canvas right-click menu had not opened since #101: a context provider sat between the menu and `<main>`, which dropped the handler. `<main>` must stay the direct child of `CanvasActionMenu` (DesignCanvas.tsx); a test guards it.
- Layering: `sceneOrder` in studio/src/canvasOperations.ts now orders frames and container boxes too, as siblings per parent, always below lines and other elements. One step forward or backward passes the nearest overlapping element. Known limit: an icon in a lower frame still shows above an overlapping upper frame.
- Selecting: studio/src/canvasHit.ts finds what is under a point. A filled frame or container is solid; clicking inside an empty one selects the innermost box; Alt+click goes one deeper; "Select here" lists everything. Shift and Space let the pointer through (`data-through`).
- Real containers take a fill and a border: `containerFill` and `containerBorder` on Resource, saved with the canvas appearance and never in .tf.
- Provider Library: logos in resources/providers/logos (NOTICE.md there), documentation links from `providerDocLinks` in src/providers/model.ts.
- The `style` and `layer` entries of the ability map changed. Run `pnpm abilities` again for cloudforge-agent.
- Checks: 784 Studio tests, 547 extension tests (1 skipped), both type checks, mouse-driven browser checks and dark and light renders. Not run: the packaged Windows app.

## + handles, similar canvas bugs and unfinished items, PR #102, 22 December 2026

Branch claude/project-thread-iwqh8c on fXrazor/vscode, from main 6aa4ebe3. PR #102 is open and not merged. Studio and extension only; no backend, agent or installer change. All paths are under extensions/cloudforge.

- The + handles: a hover `scale` moved buttons placed with `transform: translate()`, and an edited node lost its `measured` size so React Flow hid it mid-click. Place canvas controls with the `translate` property, and pass replaced nodes through `keepMeasured` (studio/src/canvasProjection.ts). Files: SelectionResizeHandle.tsx, styles.css, canvasProjection.ts, canvasOperations.ts, ResourceNode.tsx, DesignCanvas.tsx.
- Issue counts were too low until the first edit, because the checks ran before provider rules loaded. App.tsx and DesignCanvas.tsx now check again when the catalogue revision changes.
- An AzureRM `*_name` field reading `.id` is an error with a "Use the name" button; an undeclared variable offers the one similar declared variable. studio/src/referenceRepairs.ts, diagnostics.ts, IssuesPanel.tsx, VariablePanel.tsx.
- Saved deployment history kept error text unmasked in workspace storage. src/deploy/deploymentCenterModel.ts masks it when a run is recorded and when old runs are read. An old record on disk is only replaced the next time history is saved.
- Checks: 665 Studio tests, 540 extension tests (539 passed, 1 skipped), both type checks, and mouse-driven checks of the browser preview. Not run: the packaged Windows app or a real deployment.

PR #101 (`claude/project-thread-4k12dp`, 94bd5b6c) is merged into this branch, with its six small conflicts resolved. Merging #102 therefore brings #101 along.

Added later the same day, all in studio/src unless a path is given:
- draw.io import: drawio.ts reads .drawio, .dio and exported SVGs (first page) into ordinary shapes, frames and lines. Icons are matched by name and never guessed. Menu: Export, "Import draw.io…"; also drop, paste and the shapes drawer.
- Saved views: savedViews.ts, ViewSwitcher.tsx, `Architecture.views`, action `setViews`. The canvas, document view and picture exports follow the open view (`shownDesign` in App.tsx). Checks, files and deployment always use the whole design. Kept with the board in the view state.
- Cloud-neutral blocks: blocks.ts, BlockTools.tsx, `BoardItem.block`, action `makeReal`. The resource takes over the id of the block, so lines, frames and views keep it.
- Environments: environments.ts, EnvironmentTable.tsx, opened from the Variables panel. Each environment is a `<name>.tfvars` file. `studioInput` has a new host-side action `setMany` (src/extension.ts) that confirms once and then calls the service's `set` for each value; the service did not change. All environments of an architecture share one Terraform state unless the workspace is switched. The table says so.
- Issue links: a resource that is not saved yet has a Problems row in the file it will go to ("Not saved to Terraform yet"), and a row of another architecture opens that architecture. issueLinks.ts `draftIssueFile`, `draft` on `canvasChecks`.
- The ability map has two new entries, `add_block` and `make_real`. Run `pnpm abilities` again for the copy in cloudforge-agent.
- Checks: 775 Studio tests, 544 extension tests (543 passed, 1 skipped), both type checks, and browser checks against a stand-in for the host. Not run: the packaged Windows app, the real Rust service, a real deployment. scripts/hosted-refresh-verify.mjs stops at a caption that #101 removed and needs updating.
- Next: Dale tests from the checklists, then merge #102. The installer is still on hold. Needs Dale: live sharing, and pasted Terraform as editable resources.

## Mind maps out of Templates, components per project, 22 December 2026

Claude, same branch and pull request (#101) as the three entries below. No installer built.

- Mind maps are only on the creation toolbar (and M), as in Miro. The Templates drawer now holds cloud patterns and documents. The toolbar button has its own mind map icon.
- Components belong to the open project and are shared by its architectures (Dale's decision). src/sketches/componentShelf.ts keeps them in `<project>/.cloudforge/components/<id>.json`, so they travel with the project folder and its Git repository. They are not yet part of an exported project bundle.
- With no project open, such as in a quick sketch, they stay in globalStorage/components. The Components panel of a project then offers "Move into this project"; one that cannot be written stays where it was.

Checks on Linux: 752 Studio tests, 544 extension tests, both type checks. Not tested: the Windows desktop.

## Pages written as blocks, and comments the AI acts on, 22 December 2026

Claude, same branch and pull request (#101) as the two entries below, plus branch `claude/project-thread-4k12dp` in cloudforge-agent (pull request to `dev`). No installer built.

Page editor (studio/src/pageEditor, markdownBlocks.ts, codeTokens.ts, pageLinks.ts):
- The features follow AFFiNE's editor; the code is our own, on ProseMirror (exact versions in package.json). NOTICES.md says so.
- `/` menu, `@` links to elements, formatting strip, block handle, tables with sort, align and colours, a table shown as a board, callouts, foldable headings, code colours, paste from spreadsheets.
- A page is still plain Markdown. markdownBlocks.ts is the only reader and writer. Colours and board settings sit in an HTML comment above the table.
- Not included: images, equations, footnotes, calendar view, typed columns, merged cells.

Comments that the linked model answers:
- canvasAbilities.ts is the map of every canvas edit (39), as a graph with inputs and examples. canvasEdits.ts carries them out. canvasEdits.test.ts runs every example, and fails to compile when a new canvas command or action has no ability and no reason to be left out.
- After changing the map, run `pnpm abilities <cloudforge-agent>/packages/cloudforge-context/src/canvas-abilities.json`.
- CommentPanel.tsx asks through `canvasAsk`; aiStudio.ts `askOnCanvas` keeps the comment and calls the linked Claude, Codex or bridge model. canvasAsk.ts writes the question: names, types, lines, setting names and the page of that element, never setting values.
- A model only proposes. The Studio checks the edits against the design, sends mistakes back once, lists the changes, and applies them as one undo step when the person presses Apply. Names are never guessed. Secrets, expressions, and values from variables or containers are refused.
- Drawings are commented under `canvas:<id>`; resources under their Terraform address, as before.
- newResource.ts now holds what App.tsx did when a catalogue resource is added.

Checks on Linux: 752 Studio tests, 541 extension tests, 14 context tests, both type checks. The whole comment flow was driven in a browser against the real host code with a stand-in for the model. Not tested: a real Claude or Codex answer, the Windows desktop, the cloudforge-plugin tests (their packages are not installed here).

Pull request #102 (plus handles) conflicts with this one in six small places. Its author left `/mnt/project-files/plus-handles/resolve-with-101.py` for whoever merges second.

## Floating canvas, documentation on every element, templates and prompt bar, 22 December 2026

Claude, same branch and pull request (#101) as the entry below. Studio and extension only. No installer built: Dale has it on hold. Plan and component breakdown: https://claude.ai/artifact/2ySrTD8YJQKDEYNQ3NzvTh

New in extensions/cloudforge/studio/src:
- Shell: the Architecture view floats its header, dock, drawers and prompt bar over the canvas (`is-floating` in App.tsx, last block of styles.css). Other views keep the full-width header. Present mode steps through the frames.
- Documentation: `doc { kind, body }` on resources and drawings (elementDocs.ts, DocPanel.tsx, DocCard.tsx, Markdown.tsx). 20,000 characters per page, 1 MB in total, checked in src/canvas/protocol.ts. Saved with the canvas, never written to Terraform. DocumentView.tsx is worked out from frames and containers and is not stored.
- Drawers: LibraryPacks.tsx, PatternLibrary.tsx, designPatterns.ts (four patterns) and mind maps (mindMap.ts, MindBranches.tsx).
- Prompt bar: CommandBar.tsx and canvasCommand.ts read words, Mermaid, Terraform and CloudFormation without AI. The result is a diagram, not deployable resources. "Ask Studio AI" hands the text to the assistant.
- Swimlanes (swimlanes.ts), Mermaid (mermaid.ts), line jumps (lineJumps.ts), own SVG shapes (ownShapes.ts, 500,000 characters per design), and inserting a shape on a line.
- Each container has its own box or icon button. The environment label is gone from the header.

Fixed: lines collapsed to a point when something was added while zoomed out, because the handles were `display: none`. They are now `visibility: hidden`; keep it that way.

Checks on Linux: Studio type check, 728 Studio tests and 539 extension tests pass. Browser preview driven in light and dark. SVG and PowerPoint exports opened in Chromium and LibreOffice. Not tested: the Windows desktop, real PowerPoint, the Studio AI handover, the full extension type check.

Not built: presence avatars, follow mode and Share (they need a hosted service), comments placed by people, Cisco and data-flow packs, coloured branches from a real resource, and turning pasted Terraform into editable resources.

## Miro-style editing, slides, PowerPoint and components, 22 December 2026

Claude, branch claude/project-thread-4k12dp, pull request open against main. Studio and extension only; no service, agent or installer change. No installer built.

New in extensions/cloudforge/studio/src:
- Notes: noteTags.ts, NoteTags.tsx (tags and duplicate on the edit bar). Corner handles sit on the outline with a larger grab zone.
- Lines: lineTools.ts, LineCapture.tsx, arrowHeads.ts, connectionGeometry.ts (several bends in `points`, nine line ends). Lines without a colour are black on light and light on dark.
- Pen: ink.ts (curve fitting), smartDrawing.ts, penSettings.ts, PenOptions.tsx. Shapes: shapes.ts (about 85), ShapeMenu.tsx, ShapeLibrary.tsx, shapeLook.ts.
- Containers and frames as an icon only: `containerStyle: 'icon'`, per element and for all in the View panel. Boxes are the default.
- Slides: `slide: true` on a frame, slideFrames.ts (order, 16:9), powerPoint.ts (hand-written OOXML, no dependency), powerPointFile.ts (icons to PNG in the browser). Export format `pptx` added to the canvas protocol and the save dialog.
- Components: components.ts, ComponentLibrary.tsx. Stored by SketchStore, one file each (since moved into the project, see the top entry). Secret values, source locations and links outside the selection are left out.

Fixed: the host's sanitizeViewState dropped every Studio drawing, so notes, lines, groups and layers were lost when a project architecture was closed and reopened. They now travel whole in the view state as `board` (studio/src/boardState.ts, sanitizeBoard in src/canvas/protocol.ts, 1 MB cap).

Checks on Linux: Studio type check, 692 Studio tests and 539 extension tests pass. The browser preview was driven in light and dark. PowerPoint files were opened with LibreOffice and python-pptx only. Not tested: the Windows desktop, real PowerPoint. The extension type check could not run in full here because @types/node is not installed; run it on Windows.

## Guided Studio, PR #100 and backend #44 merged; installer on hold, 22 December 2026

Dale asked to finish Codex's worktree, merge, build and install, then said "don't build yet" (10:25). No installer was packaged and nothing was installed. The installed app is still 8eb3e3f530d.

- Desktop main f77e511a3fb: Codex's last uncommitted change from E:/CFStage/guided-studio-design (a plain message when Orca is not running, extensions/cloudforge/src/aiStudio/orca.ts and test/orca.test.ts) and PR #100. Only HANDOFF.md conflicted. That worktree still holds the same two files uncommitted; they are already on main.
- Backend main 2db290edc61c5c87de670a301fc4c3d2072abb04: PR #44, which did not compile as pushed, repaired, plus an updated rename fixture. See the backend HANDOFF.md.
- Agent dev 1d2af85c78f: already merged by Codex. The engine built at 09:29 from that commit is in E:/CFStage/agent-guided/packages/cloudforge/dist.
- Checks: Studio type check and 659 tests, extension type check and 539 tests, all 20 Windows Rust test binaries. Codex's last desktop walkthrough stopped at the preview, before submitting the proposal. Not run: the packaged app, a live `az` listing.
- Next, when Dale says go: update E:/CFStage/code-f77e511a (dependencies installed) to main, build the release service from E:/CFStage/svc-merge44 with CLOUDFORGE_SERVICE_COMMIT set, run build/cloudforge/package-win32-x64.ps1 with -AgentEngineDir on Node 24.23.0, replace E:/CFStage/CloudForgeSetup-x64.exe, install per user. E:/CFStage/VSCode-win32-x64 is a partial payload from the stopped build; do not use it.

## Engine startup and Studio verification complete, 22 December 2026

Codex verified the merged desktop at 2a9c9496da5 in E:/CFStage/guided-studio-design on codex/integrate-studio-main. The agent fix is 1d2af85c78 on cloudforge-agent dev, from E:/CFStage/agent-guided on codex/integrate-studio-dev. Only packages/cloudforge/test/{sourceEngine,engine.test,studio.test}.ts changed there. The shared source launch options disable Bun transpiler cache writes in disposable child processes. No production options, isolation, assertions or timeouts changed.

The original agent suite took 227.22 seconds on the successful baseline rerun. The fixed suite passed twice in 34.09 and 24.96 seconds, including all four previously timing out tests. Agent and context type checks and 38 agent pre-push tasks passed. Node 24.23.0 Studio check and extension no-emit check passed. Totals are 12 engine, 13 context, 537 extension and 651 Studio tests, all passing. Logs under E:/CFStage include engine-confirm.log, studio-final-check.log, final-ctx.log, final-ext.log and final-studio.log. This closes the verification gaps in the entry below. No new desktop walkthrough or installer build. Repeat desktop acceptance on the next release candidate.

## Guided Studio integrated, 22 December 2026

Codex integrated CloudForge Code in E:/CFStage/guided-studio-design on codex/integrate-studio-main. Merge 5af818acafa joins main 8eb3e3f530d and guided work 8fcabb43028. Resolved HANDOFF.md and the aiStudio.ts and aiStudioView.ts conflicts. Preserved account sign-in and subscription labels in advanced tools and restricted guided model choices to compatible native and bridge connections. The matching agent merge 64ee6b6a39 on codex/integrate-studio-dev in E:/CFStage/agent-guided joins 5a0aa2cecb and 932b2f4516. It covers the context package, engine, Studio sessions and tests. Both merges were pushed and checked against GitHub main and agent dev. No backend changes.

Merged checks passed for 537 extension tests, extension type checking, 651 Studio tests, 13 context tests and all 38 agent pre-push type checks. The agent engine suite had 8 passes and 4 startup timeouts on repeated attempts. See E:/CFStage/agent-recheck.log. Studio type checking was interrupted without a confirmed exit. Next, investigate engine startup in isolation and repeat Studio type checking and desktop verification before packaging. The earlier desktop walkthrough predates integration. No build or installer requested for this integration.

## Local Orca coordination verified, 21 December 2026

Codex owns E:/CFStage/guided-studio-design on codex/guided-studio. Implementation 3d2aab464ca follows 12701300065. Files under extensions/cloudforge include src/aiStudio/{orca,aiStudio,guidedFlow,nativeModels}.ts and test/orca.test.ts, plus spec/SPEC-studio-orca.md and the Studio capability map at the repository root. No backend or agent source changes in this phase. Staged GuidedCheck.exe uses Workbench b0b124d570f, service 57859b0451ba31bbb97c11b14910c601782ed2e2 protocol 1 and the rebuilt extension.

Verified in the actual staged Windows desktop E:/CFStage/guided-smoke/app using profile orcaStudio. Started with Codex, clarified the brief, chose Coordinate with Orca and selected a registered local worktree. Only role names and status were supplied as task content. Codex planned and built. Claude Code reviewed through the configured FreeLLMAPI auto route, which may choose other providers. No direct Anthropic sign-in claim. Native calls used no tools, temporary adapters or Ollama. No deployment or apply.

Desktop Stop during planning in run_a2dae6d5aae3 failed all outstanding tasks and closed the owned coordinator. An early run stopped on a guided.tf comparison error. The original error did not include a service code. Added a scoped preflight checking the saved revision and reselecting only the same IDs on a lost selection. A subsequent run_bfead82fa0f5 completed. After a session gap the old fixture had a pending receipt and a separate later four-file canvas save. Left it alone.

Final uninterrupted run_8e59bd0fe2f7 used a fresh project Design1797883471602, architecture Review, revision 77ffd173. Verified the initial scope check, all three completed tasks and terminal cleanup. The diagram showed four additions and five dependencies. Selecting data explained subnet sizing and default routing. The diff contained a new East US group, one VNet 10.65.0.0/16 and standalone web and data subnets 10.65.1.0/24 and 10.65.2.0/24. Six checks passed. Single confirmed receipt prop-22196cc8ddb2396f693f4caeb39d421f showed as the sole pending proposal in Learning Studio. After closing the window the only Terraform file was still main.tf, 104 bytes, SHA-256 BC6E1A6DBAA30B1F0640CF1E0409CD46A4B4B5F14D07DF8EAB91B24D4E1A7C73 before and after.

Passed extension type check and build, 531 extension tests including nine Orca cases, Studio check and 615 tests, 13 context tests. Logs in E:/CFStage/orca-final-tests.log, orca-studio-tests.log and orca-context-tests.log. No user installation or installer changed. Next release action is reconciliation with the diverged upstream branches and repeat testing on the integrated build.

## Canvas removal investigation and Orca runtime check, 21 December 2026

Codex owns E:/CFStage/guided-studio-design, CloudForge Code codex/guided-studio, 325e4a83f07 after 9b09336bc93. Changed extensions/cloudforge/src/canvas/{canvasPanel,saveReview}.ts and test/saveReview.test.ts. No backend, agent or protocol changes.

AgentFixture revision 9 (0a6078afe6776aa7499aebca05a07b4e) records a single canvas save removing the only resource and all four lines. The recovery file at 11:15:50 precedes revision recording at 11:15:52 and window shutdown at 11:16:28. The service backup matched the earlier SHA-256 exactly. Recovered to E:/CFStage/guided-smoke/recovered-agentfixture/main.tf and preserved the original evidence. The history label does not distinguish manual and automatic saves. There is no proof of a specific triggering gesture.

Canvas panels now consume service preview tokens once, check revision and target, pause automatic removals and require native confirmation for destructive manual saves. Verified 522 extension tests, extension type check and bundle, staged the extension and exercised E:/CFStage/guided-smoke/save-review.mjs against service 57859b0451ba31bbb97c11b14910c601782ed2e2 protocol 1. The recovered fixture reproduced revision 77ffd173. A single removal paused, a cancelled batch preserved bytes and an ordinary edit saved. In GuidedCheck.exe, an isolated extension-development profile (E:/CFStage/guided-smoke/save-modal-profile) ran the bundled production panel review method with a synthetic removal preview. Its native warning named main.tf and offered Save removals and Cancel. Escape returned CANCELLED. This was separate from the live service test.

Orca 1.4.316 required its own sender handle. Synthetic local run run_4a3960ff4c44 used a dedicated coordinator terminal on the development worktree. Ready task lists contained only planner, builder, reviewer in sequence and then none. Closed that terminal. No worker launched or project data transferred. Next, review the Orca coordination delta before integrating it. Both branches still need release integration as described below.

## Embedded Studio assistant and architecture design, 21 December 2026

Codex owns both integration worktrees on codex/guided-studio. Desktop E:/CFStage/guided-studio-design 77501368c15 with 5adebc764b5 follows 71da871af90. It owns spec/studio-ai-capability-map.md, the extension manifests, extension.ts, learningPanel, aiStudio controllers, native models, architectureContext, canvas protocol and bridge, Studio App, VisualTopbar, StudioAssistant and the assistant, AI Studio and native provider tests. Agent E:/CFStage/agent-guided 932b2f4516 follows 0450b6f3b4 and owns packages/cloudforge-context src/context.ts, src/graph.ts and test/context.test.ts. Limited MCP shares distinguish withheld data from empty inventories. No backend or service protocol change.

In E:/CFStage/guided-smoke/app/GuidedCheck.exe with profile embeddedStudio, the staged Windows desktop used Workbench b0b124d570f and service 57859b0451ba31bbb97c11b14910c601782ed2e2, protocol 1. Verified focus mode, brain, Codex probe, selection-aware question, new and restored chat, guided brief and clarification, Plan, build and review, preview with four new resources and five dependencies, subnet explanation, diff, six checks, pending proposal prop-bf7ddd4211e9162c53cfc9eb27a04ff1, Escape and shared sidebar history. The post-walkthrough check recorded the original hash below. A later check found that disposable AgentFixture main.tf was empty, timestamp 11:15:50, before the desktop closed at 11:16. I could not establish what changed it. Leave that fixture for investigation and use a new project for further tests. No apply or deployment. Final history positioning, icon sizing, context ranking, command routing, file collision protection and model override were restaged after the desktop walkthrough.

Passed 519 extension, 615 Studio and 13 context tests, all three type checks and extension, webview and MCP builds. The separate native flow and service run in E:/CFStage/guided-smoke/team-native.mjs used gpt-6-luna on an empty lab, verified two subnet references, six checks, one pending receipt and unchanged revision. See E:/CFStage/studio-team-native.log. Claude Code via the approved FreeLLMAPI auto route also passed with a pre-existing guided.tf, one builder retry and receipt prop-504b4647b2790d760038cb040a62249d in E:/CFStage/final-claude-review.log. This run preceded the last planner and reviewer prompt refinements. The route may choose different providers. Both team integrations used the production controller, installed CLI and staged service, separate from the desktop walkthrough. Neither required Ollama or an adapter.

After earlier malformed outputs and rejected drafts, the final populated-project gpt-6-luna run passed with one new group, one VNet and two subnets, preserving the existing group in guided.tf. Verified the new filename, all six checks, unchanged revision and one pending receipt prop-200423ded7926c554d8ea79904d023d3 in E:/CFStage/studio-parents.log. This is one bounded example. The roles are separate calls on one provider, inspired by Orca orchestration. Orca is not invoked. The token indicator estimates the graph excerpt only.

Next, reproduce the earlier fixture change under file monitoring across focus transitions and shutdown. Reconcile the isolated branches with origin/main (8eb3e3f530d, 2392 commits beyond the merge base) and origin/dev before release. Repeat the full desktop matrix on the integrated build including Claude team mode and outstanding checklist scenarios. No installer was built or changed.

## Native guided providers, 21 December 2026

Codex owns the desktop integration in E:/CFStage/guided-studio-design on codex/guided-studio. Revision 4a50ef78fef follows 69accb9a2c8. Changes cover the design spec, aiStudio.ts, aiStudioView.ts, guidedFlow.ts, nativeModels.ts, GuidedPreview.tsx and the guidedDesign and nativeModels tests. No new service or agent changes.

In the staged Windows CloudForge desktop E:/CFStage/guided-smoke/app, fresh profiles nativeQA21 and nativeCodex21 used installed Claude Code through the approved FreeLLMAPI auto route and signed-in Codex respectively. The gateway must be running and can route to other providers. Direct Anthropic sign-in was not tested. Neither workflow used an adapter or Ollama. Both completed the probe, synthetic brief, clarification, scoped consent, explained canvas, Terraform diff, six checks and pending receipt. Learning Studio showed both pending on AgentFixture at 77ffd173. No apply or deployment. The sole main.tf SHA-256 remained BC6E1A6DBAA30B1F0640CF1E0409CD46A4B4B5F14D07DF8EAB91B24D4E1A7C73.

Extension and Studio type checks and builds passed with 510 and 615 tests respectively. See E:/CFStage/guided-native.log and guided-native-studio.log. The Claude pass preceded the explicit initial selector placeholder. The Codex pass verified that change and revealed a clipped preview, corrected by mounting after showModal. After Windows restarted, the rebuilt desktop remembered Codex. A fresh preview centered the full resource automatically in a narrow editor with all six checks passing. Left that preview unsubmitted. FreeLLMAPI was restarted and listening. Next release step is to integrate this branch and package through the normal release process. No installer or personal installation changed.

## Guided AI Studio implementation and verification, 20 December 2026

Codex owns integration. The approved [design](docs/superpowers/specs/2026-12-18-guided-studio-design.md), [plan](docs/superpowers/plans/2026-12-18-guided-studio.md) and [checklist](tasks/guided-studio-todo.md) are on the local codex/guided-studio branches. No push, merge, installer, deployment or user installation update.

| Repository | Worktree and revisions | Ownership |
| --- | --- | --- |
| CloudForge-Code | E:/CFStage/guided-studio-design, e3127bf00bb through 5c04c0885ae | extensions/cloudforge package contributions, src/aiStudio, canvas protocol and panel, extension host, Studio App, webview bridge, GuidedPreview, guidedDesign and aiStudio tests, Claude session event mapper and its tests |
| cloudforge-agent | E:/CFStage/agent-guided, 5c10587588 through 0450b6f3b4 | packages/cloudforge engine policies, Studio session adapter, Windows smoke and tests, packages/cloudforge-context MCP lease and tests |
| CloudForge-Backend | E:/CloudForge-Backend, 57859b0451ba31bbb97c11b14910c601782ed2e2 | Unchanged. Used protocol 1 and x64 service SHA-256 82ef7b2235ddc37fd4e9ebf518ab9e242f0809a70f132036003ac45008dfadae |

The Windows agent build at E:/CFStage/agent-guided/packages/cloudforge/dist is 2f0cf606ca5b39e8422682ae8d438414501ddb88, SHA-256 c5c031f6ec8110199c4e7d1e066ef5c22ab5460a3b14f6cd2021a47feaf8e54f. The subsequent agent commit changes only the smoke assertion to compare parsed config paths on Windows. Use the matching Studio, plugin and MCP bundles with the exe. The isolated test app at E:/CFStage/guided-smoke/app used an existing Workbench b0b124d570f with the new built-in extension, Studio assets and replacement agent. It is a test fixture, not a release.

### Behavior and verification

- Open AI Studio and select Design with AI. First use guides the user through a minimal provider test, plain language brief, clarification, consent, scoped preview and review. Guided calls use the selected model through the existing CloudForge bridge without workspace tools. The preview uses Rust's ephemeral projection, a read-only diagram and text alternatives. Normal chat uses separate scope consent. A saved brief can be resumed for 30 minutes. No provider credentials are requested in chat.
- The independent review led to fixes for cross-project fallback directories, late chat creation, stale model, scope and draft actions, unsaved buffer state, and restoring a previous draft. Context sharing publishes an MCP launch command only after consent. Sharing expires, can be stopped, and is revoked when the scope changes.
- Fresh checks passed with Node 24.22.1 and pnpm 12.16.0. Extension tsc6, esbuild and 503 tests, Studio type check, webview build and 615 tests, engine and context type checks, 11 engine tests, 12 context tests and 4 plugin tests passed. The Windows executable passed all six smoke assertions. The packaged context server pinned and read a comment and refused access after revocation. A local fixture model verified search, fork and rewind across an engine restart.
- Windows extension-host tests in disposable projects used real local Ollama models and the service. The latest run on profile20093359 used Ministral 3 8B. The Pilot and AI Studio tabs opened, the controller verified and projected a resource, submitted a pending proposal once, and read the same disk revision afterward. Detach returned with both tabs listed. Earlier Llama 3.1 tests included a network change from 10.20.0.0/16 to 10.42.0.0/16 and rejected an invented resource. A fixture replay rechecked the revision and double submission guard with draft IDs. Browser checks used the actual webview and React preview with fixture messages and a recorded network graph, including selection, dependency rationale, dirty buffer warning and Escape.
- Local evidence lives under E:/CFStage in guided-*.log and guided-smoke/windows.log. The controller test captured preview callbacks separately from the rendered component test. It did not automate every action through a single desktop UI session.

### Windows desktop follow-up, 20 December 2026

Codex tested the isolated staged Workbench with development SDK roots and Agent Host chat enabled in a test profile. This is separate from an installer verification. New user checks began on Welcome with no project, reached Create project and resumed testing in an existing disposable Pilot workspace. In profile desktop20150033 the built-in extension ran all six guided steps with Llama 3.1 over Ollama. The reviewer inspected the resource explanation, alternative, file diff and six passing checks, returned to the original canvas, reopened the preview, submitted once and opened Proposals. Receipt prop-aaa968a09e109d01cccb41dd4123c30d was pending. Pilot still reported c1c7aeef and zero resources. Only main.tf existed on disk. The combined window opened. No proposal was applied or deployed.

- Fixed the competing sidebar, preserved a confirmed brief across manual model changes with a fresh minimal probe and sharing confirmation, and tightened questions. Llama produced incomplete drafts twice on a different brief. They were blocked. Qwen connected and cancellation worked during a slow turn. Model questions still require user judgement. Later changes protect the selected model during empty startup polls and omit Terraform labels from clarification only. The exact addresses stay in generation.
- Signed-in Codex in Workbench Chat answered the synthetic Azure question using ChatGPT. In a separate CLI run with automatic review it used the bundled MCP server to identify a randomly named synthetic resource and pin a matching comment. Ordinary noninteractive execution rejected approval requests. See E:/CFStage/guided-pair.log. These chat agents are separate from the guided model selector.
- Claude in Workbench Chat and the CLI both failed with ECONNREFUSED. The configured gateway at 127.0.0.1:31415 had no listener. Excluding user settings reported no direct Claude sign-in. No credentials or gateway settings were changed. The SDK reported subtype success with is_error set. The source mapper now reports execution error. That change was tested with the mapper suite, not rebuilt into the staged Workbench.
- Extension suite 504 passed in E:/CFStage/desktop-ux-final.log. All 31 Claude mapper tests passed using an esbuild bundle and Mocha. After the final prompt, validation and startup changes, 22 focused extension tests, tsc6 and extension build passed. The rebuilt extension was staged in the disposable app.

- Final controller replay with Llama and Rust rejected a missing draft ID in the old harness. The model also echoed example rationale literally, so the final prompt leaves those values blank and the parser rejects the placeholder phrases. With the current draft ID the fresh live run generated a specific explanation, discarded and regenerated, verified twice and submitted exactly one pending proposal from concurrent clicks. Disk revision stayed unchanged. See E:/CFStage/guided-real-final.log (PASS 5 1). Fixture replay and packaged MCP pin, read and revocation checks passed again. The last live run used the controller outside the UI.

### Desktop integration retest, 20 December 2026

Codex tested the Windows desktop in E:/CFStage/guided-smoke using the same isolated profile and SDK roots. The approved Claude Code route uses FreeLLMAPI auto on 127.0.0.1 port 31415. Starting the installed gateway restored connectivity. It must be running. No startup policy, Claude credentials or user routing settings changed. Auto may choose other providers and does not establish direct Anthropic authentication.

Desktop commit 5c04c0885ae updates the built-in extension's aiStudio.ts, aiStudioView.ts and aiStudio.test.ts. Claude skipped a server with a separate working directory and Codex rejected a server name containing spaces. Both now use cloudforge_architecture with explicit absolute scope files and a time-limited grant. Studio shows the exact permission and how to stop sharing. The older, separate architecture service is outside this grant.

- On the synthetic AgentFixture architecture, cancelling sharing left the graph private. The graph-only grant allowed Codex to identify the resource but refused its comment. A fresh graph-and-comments grant let signed-in ChatGPT Codex pin cmxwaj330goe1. Claude Code read the brief and replied to the same thread using FreeLLMAPI auto. One-time tool approvals were used. The Studio thread and canvas badge showed both messages. Stop sharing removed the context file. The detached window retained the thread and keyboard focus switched between both editors. The service source revision stayed b82da69c.
- The final extension type check, bundle, git diff check and 506 extension tests passed. Evidence is in E:/CFStage/guided-final-remote.log and guided-claude-recheck.log. The live desktop used the same behavior before a final internal change to carry the chosen permission by value instead of comparing its visible label.

- The guided picker and Workbench Chat are separate. In the detached desktop, Auto (copilotcli) returned no response. The custom provider recovered from that failure and from cancelling a slow Claude Code clarification. Temporary test-only adapters in E:/CFStage/guided-smoke exposed Claude Code and then the signed-in Codex CLI through the custom model endpoint. They were restricted to the synthetic test, stopped after use, and the profile settings were restored. Neither adapter ships in the extension. No Ollama requests were made during this retest.
- The Codex CLI adapter completed the six desktop steps. The plain-language brief requested an empty Azure training group. The model asked for its location. The reviewer entered East US and checked the sharing disclosure, canvas, trade-off about shared quotas and policies, Terraform diff and all six passing checks. Proposals displayed prop-4b4b315dd07c916d6fa56a45cbc323f6 pending. Only main.tf remained on disk at b82da69c. The thread survived review. Evidence is in E:/CFStage/qa-codex.log. No deployment or install occurred.
- For release, verify the approved SDK distribution and signing in a clean package. Recheck the separate Copilot CLI provider with a working Copilot account before claiming its availability. A native Claude or Codex chat session alone does not register a guided language model.

## Guided AI Studio design for review, 18 December 2026

Codex owns integration on codex/guided-studio at E:/CFStage/guided-studio-design from desktop e3127bf00bb. Only HANDOFF.md and [the design and capability map](docs/superpowers/specs/2026-12-18-guided-studio-design.md) changed. No product, protocol, dependency or installer changes. Agent remote HEAD 5c10587588 includes the comment and rule pack merges. Its Studio adapter lacks explicit history search, rewind and fork methods. Local backend HEAD 57859b0 was unchanged.

Browser checks on a standalone simulated Azure example covered setup, brief, refinement, SQL rationale, global routing increasing the service count from four to five and a simulated review receipt. No live model, desktop or service run. Builder review identified context disclosure and submission thresholds, now addressed as proposed safeguards. Next action is user review of the design and capability map before implementation planning.

## Test VM with fewer inputs; use existing Azure resources — 21 December 2026

Follow-up (same day, 15:45):
- `referenceInference.ts`: provider-form fields that list `refTypes` without `refAttr` defaulted to `.id`, so Studio wrote `resource_group_name = azurerm_resource_group.main.id` and `virtual_network_name = azurerm_virtual_network.main.id` (seen in Dale's project). AzureRM `*_name` string fields now reference `.name`. Test in `existingCloud.test.ts`. Existing projects keep the wrong `.id` until the field is re-picked or edited in main.tf.
- `styles.css` (end): the inspector ends 8px above the window edge, level with the library pane's footer.
- Checks: studio `pnpm test` 657/657, tsc clean, preview layout checked (both panes end at y=992).

Follow-up (16:10) — required variables get a value box:
- Dale: after adding a template, its required inputs had no values, and the variable editor showed no input for Required (switching to Optional was the only way to type; Sensitive flipped it back and the box vanished).
- `StudioInputs.tsx` `DeployValueField`: under Required, "Value when deploying" reads the auto-loaded .tfvars that assigns the input (terraform.tfvars otherwise) and saves with the existing `studioInput` read/set/clear (backend `inputs.rs` creates the file if missing; host still asks for one confirmation). Sensitive strings without a default get Set/Replace/Forget secret (Windows Credential Manager via `store`). Unsaved changes to name/type/sensitive/default show "Save your changes first".
- `VariablePanel.tsx`: "N inputs need a value before deploying" list (required, used, not in any auto-loaded .tfvars, not stored, not a project secret) with Set value buttons; cards say "Needs a value".
- Template add path (`libraryPanel.buildAddPlan`) leaves blank required parameters unset by design; the list above now surfaces them. Next idea (not done): give template name inputs automatic defaults from the prefix so templates work without typing.

Follow-up (17:05) — automatic layout removed (Dale: "remove the layout auto… it's messing things up rather than fixing it"):
- Removed the canvas "Arrange diagram" button and the `layout` canvas command (+ its step label), the reopen-time repair of template-origin layouts (`serviceAdapter` canRepairSavedLayout), the template-import re-arrange when an authored layout overlapped (`templateLayout.ts`), and `hasLayoutViolations`. A saved canvas or an authored template layout is never moved now.
- Kept: `arrangeArchitecture` only places resources that have no position yet (first open of code with no saved canvas, resources new since the last refresh). Ask Dale before removing that too: without it new resources would stack at one point.
- Tests: Arrange test replaced by a locked-resource test; the template-origin repair test now asserts nothing moves; one template test gets an authored child position. studio `pnpm test` 657/657, tsc clean.

Dale (15:03): a test VM stopped on os_disk "Storage account type" (empty, flagged required). It is the disk SKU, not a storage account; it is required unless `os_managed_disk_id` boots from an existing OS disk (pick-one rule, which is why the schema says optional but the form shows a red dot). Dale also wanted existing cloud resources (disks, storage…) selectable through the SDK and referenced from Terraform. Branch `claude/project-thread-b12d8r` (code + backend).

- `studio/src/quickStartDefaults.ts` (+test): quick-start values per type/path (VM: size Standard_B2s, admin user, `os_disk.caching` ReadWrite, `os_disk.storage_account_type` StandardSSD_LRS with the provider's list and a note, Ubuntu 24.04 / Windows Server 2022 image; VMSS, managed disk, NIC ip_configuration, public IP, storage account, AKS pool, service plan, key vault, Log Analytics, ACR, aws_instance, google_compute_instance). Folded in by the provider-rules enhancer and by `liveSchemaAttributes`/`liveSchemaBlocks` (`default` seeds new resources/blocks, `options` makes a dropdown, `riskGuidance` shows the note). `App.addCatalogueResource` seeds top-level ones. Empty fields with a value show "Suggested for a test deployment. Use X"; a block with 2+ shows "Use suggested values".
- Existing resources: backend `listAzureExistingResources` (`az resource list --resource-type`, 14 allow-listed ARM types, 200 cap, read-only) → `src/canvas/existingCloudResources.ts` (shared allow-list + payload parser) → `requestAzureExistingResources` / `azureExistingResources` messages → `ExistingCloudResourcePicker.tsx` under any azurerm field whose reference type is listed (`existingCloud.ts`). Choosing one adds `data "<type>" { name, resource_group_name }` once (reused if already there) and binds the field to `data.<type>.<label>.id` (or `.name`). Attached disks / other regions are listed but marked restricted.
- `os_managed_disk_id`: azurerm 4.x/5.x CAN boot a Linux/Windows VM from an existing OS disk. Choosing one clears admin user/password, source image, admin_ssh_key, `os_disk.storage_account_type`/name/size (`existingOsDiskPatch`). Existing data disks still go through `azurerm_virtual_machine_data_disk_attachment`.
- `referenceInference.ts`: `os_managed_disk_id` → azurerm_managed_disk, `source_image_id` → azurerm_image. `formBuildTerraform.ts`: the fill pass skips a pick-one member that clashes with a value the form starts with.
- Checks (cloud): studio tsc clean, 656/656; extension `node --test test/*.test.ts` 499 pass; extension esbuild bundle ok; backend new parser/allow-list test passes standalone (crate is Windows-only, `cargo test` not run here). Not run: Windows app, live `az` listing.
- Needs a backend build with this commit for the picker to list anything (older service answers "method not found" → the picker shows a failure line).
- Checklist: project files `test-vm-quick-start/TEST-CHECKLIST.md`.

## Status checkpoint: everything merged — 21 December 2026, 13:00

Dale (12:43): "merge all work and hand off and build installer". All open work is now on `main`:

- cloudforge-code `main` 16b9b774 = PR #97 (Quick add, Miro-style editing, corner handles, resources follow their resource group / network), which also carried #95 (upstream VS Code 1.152 sync, Electron 45, violet accents, Studio speed pass), #98 (picker spacing), #93 (deploy blockers + engine picker), #92 (templates into main.tf/variables.tf/outputs.tf) and #91 (AI Studio with a Claude or ChatGPT subscription). GitHub closed those as merged.
- cloudforge-backend `main` 44904124 = #42 (template store cache) + #43 (subscription_id line accepted, init report fix).
- cloudforge-agent `dev` 5a0aa2ce = #8 (Claude and ChatGPT accounts for AI Studio).
- Conflicts resolved while combining: Studio `package.json` test list (union), `App.tsx` `onAddCatalogue` (palette fallback inside the new `Suspense`), `protocol.ts` / `webviewBridge.ts` (both `selectPaletteVersion` and `setEngineChoice`), `editor-refinement.css` and this file (both sides kept).
- Checks on the combined tree (cloud): Studio tsc clean, 651/651, build ok; extension tsc clean, `node --test test/*.test.ts` 498 pass, 0 fail. Not run: full Code OSS compile, Rust tests (Windows), Windows app.
- #95 changes Electron and node modules: the installer build needs a fresh `pnpm install` / `npm ci` at the repo root.
- Open elsewhere: cloudforge-templates dependabot #2–#4 (Actions bumps, Actions are off).
- Windows test lists in project files: quick-add/, miro-editing/, container-follow/, deploy-blockers/, studio-pickers/, identity-roles/.

## Resources follow a changed resource group / network — 21 December 2026

Dale (11:14): switching a resource to another resource group should jump it into that group on the canvas instead of staying put; the same for other providers. Same branch and PR (#97).

- `studio/src/containerFollow.ts` (+test, 6): `followContainerField` runs after every `bindResourceRef` and `update` (wrapper around `editArchitecture` in `model.ts`). For each curated inherit rule (`resource_group_name`, `virtual_network_name`, `subnet_id`, `vpc_id`, `network`, one-level block paths like `ip_configuration.subnet_id`) and each typed setting reference that points at a container (catalogue types have no curated rules): a single reference to another container reparents the resource there; curated rules turn the reference into inheritance (same HCL), others keep it. A literal equal to exactly one canvas container's name (after "Use own value") moves only the drawing (`visualParentId`). The resource and its visual descendants shift together to `freeSlotInside` (row-by-row grid that clears existing children), then `fitResourceContainers`. One undo step.
- Checks: tsc clean, 645/645. Not run: Windows app, browser preview of this flow.
- Checklist: project files `container-follow/TEST-CHECKLIST.md`.

## Miro-style editing pass — 21 December 2026

Dale (21 Dec 10:41, 10:44): more Miro-like editing; Appearance should be a long one-line edit bar, not a panel; line colours not working; the top + on notes was hidden under the selection bar; no dark box when editing note text; every clickable control needs hover/press feedback and animation. Same branch and PR as Quick add (`claude/project-thread-vl4ww3`, PR #97).

- `studio/src/AppearanceStrip.tsx`: one-line strip in the selection bar for drawings (type, font, size, B/I/U, alignment cycle, text colour, fill, border, More). Colour menus are `StripMenu` panels (close on outside pointerdown/Escape). `ElementAppearance` gained `extrasOnly` (size presets, vertical alignment, opacity, rotation, W/H) for More; icons keep the full panel.
- `DrawingText.tsx`: transparent in-place editor (`field-sizing: content`, no border/background), Enter = new line, Escape/Ctrl+Enter/blur commit, caret at end, empty text boxes removed on exit, focus retried for ~20 frames because React Flow hides new nodes until measured. New notes/text start empty and open for typing (`editNew` in DesignCanvas; `onAddItem` now returns the id); shapes start empty; connected copies open for typing too.
- Line colour bug: overlay lines (`ConnectionOverlays.tsx`, used for selected/free-end/bent lines) set `stroke` as an SVG attribute, which React Flow's `.react-flow__edge-path` CSS overrides, so the chosen colour never showed. Now inline style; halo uses the line colour; focus glow no longer replaces the colour.
- `SelectionResizeHandle.tsx`: top + handle; `SelectionAnchor` takes `offset` (46 px when + handles show) so the bar clears it.
- `styles.css`: strip styles; global hover/press (`scale .94`)/focus-visible/transition rules for studio and canvas controls; pop/fade animations for selection bar, menus, Quick add, swatch panels; + handles grow on hover; all off under `prefers-reduced-motion`.
- Checks: studio tsc clean, 639/639 tests, build ok; Chromium preview light/dark: note typing in place, strip panels, connected copy typing, orange line stroke computed `rgb(232, 89, 12)` while selected. Not run: Windows app.
- Gap pass (11:00): right-click on empty canvas never opened a menu (React Flow prevents the pane's contextmenu when right-drag pans, `panOnDrag` [1, 2]); a right click without movement now re-dispatches `contextmenu` on the canvas, and `CanvasActionMenu` shows "Add here" choices (`addHere`) plus Paste/Select all. Edit bar no longer wraps (font family moved into More, pencil removed). Drawing inspector shows the kind, full `ElementAppearance`, a how-to and a labelled delete.
- Checklist: project files `miro-editing/TEST-CHECKLIST.md` (items 1–22).

## Quick add on the Studio canvas — 21 December 2026

Dale (21 Dec): continue refining the UI and workflow gaps. Quick add was first on the design-gap list (quick add, cloud-neutral blocks, free connector ends, multiple views, pinned comments, draw.io import, environments, present mode). Branch `claude/project-thread-vl4ww3` (from main 18145f11). Studio only.

- `studio/src/quickAdd.ts` (+test): ranking over the palette entries of all three providers plus drawings (note, text, frame, rectangle, ellipse, diamond). Every typed word must match a label, type or service word; aliases (vm, vnet, nsg, k8s, aks, kv, s3, vpc, rg, pip, law and others) count only when a whole phrase matches; an exact Terraform type always wins; recent picks (webview localStorage `cloudforge.quickAdd.recent`, 8) come first on an empty search.
- `studio/src/QuickAdd.tsx`: floating combobox (search, All/Azure/AWS/Google chips, Tab cycles provider, arrows/Page keys, Enter, Esc, click outside closes). Footer names the container the resource will go into.
- `DesignCanvas.tsx`: `/` opens it at the pointer, double-click on empty canvas opens it there (`zoomOnDoubleClick` now off in Architecture view only), new `+` button in the tool rail. Resources go through the existing `onAddCatalogue` path centred on the point, into the container under it (`containerAt`); drawings through `onAddItem`. Listed in View > Keyboard shortcuts.
- `App.tsx`: `onAddCatalogue` also finds types that only a downloaded schema has (`paletteEntries`), so Quick add can place them.
- Checks (cloud): studio `tsc --noEmit` clean, `pnpm test` 639/639 (8 new), `node build.ts` ok, Chromium preview: double-click > `vm` > Enter put a Linux VM inside snet-applications; `/` > `sticky` placed a note at the pointer. Not run: Windows app.
- Checklist: project files `quick-add/TEST-CHECKLIST.md`.
- Next gap: cloud-neutral blocks or free connector ends.

## Speed pass: .terraform exclusions, provider forms per service, lazy Studio panels — 20 December 2026

- Asked by Dale (20 Dec 22:29): speed up Electron and the application. Same branch and PR as the upstream sync (`claude/project-thread-3agrld`, code#95).
- What was measured (cloud, headless Chromium, Studio production preview): the Studio fetched and parsed a whole provider's `provider-forms/<provider>/resources.json` the first time a form was used (azurerm 7.9 MB, google 12.5 MB, aws 23.6 MB) and kept every definition in memory. The main `studio.js` was 2.17 MB.
- Changes:
  - `studio/providerFormShards.ts` (run by `build.ts` for `--stage-media` and `--production`): the shipped webview gets one file per documentation service (`provider-forms/<p>/shards/<service>.json`) and an index that points each type at it; the staged `resources.json` is removed. The catalogue's existing shard loader then reads only the services in use. The Azure sample now loads about 1.1 MB instead of 7.75 MB. Source assets are unchanged, so tests and scripts still read `resources.json`. `providerCatalogue.ts` accepts `shards/<slug>.json` paths. Test: `providerFormShards.test.ts` (every resource lands in exactly the shard its index entry names).
  - Configuration view (`TechnicalGraph`), Deployment Centre and the policy editor load on first use (`React.lazy`). Main `studio.js` 2.17 MB to 1.43 MB (about 160 KB less code parsed in total on open).
  - `extensions/cloudforge/package.json` `configurationDefaults`: `files.watcherExclude` and `search.exclude` for `**/.terraform` and `**/.terragrunt-cache` (provider binaries are hundreds of MB). `extension.ts` `isTerraformUri` ignores those folders, so `terraform init` no longer triggers canvas refreshes.
- Looked at and left alone: CloudForge extension load (36 ms to require the 1.4 MB bundle) and `onStartupFinished` (runs after the window is up); the Agent Host only starts when AI features are on (CloudForge turns them off); Copilot is not packaged. The service SHA-256 check runs for every window; caching it would weaken a security check, so it stays.
- Checks: studio tsc clean, extension tsc clean, `node --test providerFormShards.test.ts` 3 pass, catalogue/providerForms/policyDocuments/technicalGraph/deploymentCentre tests 68 pass. Playwright: the preview opens, a form shows the same 29 fields as before, Configuration view loads its chunk with no errors.
- Next: Dale to run Help > "Developer: Startup Performance" on Windows with this build and share it, to pick the next target from real timings.

## Upstream VS Code sync (1.148 to 1.152) and violet workbench accents — 20 December 2026

- Asked by Dale (20 Dec 20:33): pull upstream VS Code into the fork, check for breaking changes, improve the workbench and replace the default blue buttons with CloudForge branding.
- Branch `claude/project-thread-3agrld`. Upstream `microsoft/vscode` main `7c72ad73f` (20 Dec 2026, version 1.152.0) merged over our baseline `a3cabfed1` (1.148.0): 2,355 upstream commits. AGENTS.md records the new pinned baseline.
- Conflicts (3): `.gitattributes` (kept both rules), `AGENTS.md` (kept our sections), `src/vs/sessions/browser/workbench.ts` (upstream's new session activity bar layout plus our `workbenchGrid` startup guard).
- Breaking changes to know about:
  - Electron 43.8.9 to 45.8.2, Node 24.22.1 to 24.23.0, pnpm 12.16 to 12.26. The Windows build needs `corepack pnpm install --frozen-lockfile` again on a clean `E:\CFStage\code-<sha>` checkout (new native modules for Electron 45).
  - JavaScript Debugger is pinned to 1.151.0 upstream. Our `product.json` vsix path, `build/cloudforge/package-win32-x64.ps1` (version check and download) and the docs now say 1.151.0. SHA-256 `d2192e1d…a4a1` checked against the GitHub release.
  - Upstream dropped `@anthropic-ai/sdk` and `@github/copilot-sdk` from the root package (now `@microsoft/copilot-sdk`). Only upstream agent-host code used them; the CloudForge extensions do not.
  - Stable `vscode.d.ts` only gained APIs; the CloudForge extensions use no proposed APIs.
- Branding: the default themes (Tokyo Night, Storm, Light) now use the CloudForge violet instead of Tokyo blue for buttons, extension buttons, badges, progress bar, active tab/panel/activity bar borders, focus ring, input toggles, links, remote status item, checkboxes and settings headers. Dark: button `#6d4aff` (hover `#7c5cff`), accents `#8b5cf6`, links `#a48bff`. Light: button `#5937d5` (hover `#4a2bbd`), accents `#6d4aff`. Editor, git, terminal and syntax colours are unchanged. `COLOR_THEME_*_INITIAL_COLORS` match, so the first paint is violet too. Template Library CSS fallbacks moved from `#005fb8` to violet.
- Checks (cloud, Node 24.23.0): `tsc -p src/tsconfig.json --noEmit --skipLibCheck` clean after the merge (with `.build/typings/electron.d.ts` for Electron 45); `extensions/cloudforge` and `extensions/cloudforge/studio` tsc clean. `build/tsconfig.json` only reports the generated `policyDto.ts` that `copyPolicyDto` writes (same as before). Theme JSON parses. No Windows build or Playwright run.
- Next: build an installer from this branch on `E:\CFStage` and run the test checklist (project files `upstream-sync/TEST-CHECKLIST.md`).
## Studio pickers, version picker and Deploy layout — 20 December 2026 (evening)

Dale (20:56, screenshots): fix the Deploy panel layout, the provider version chip that "never worked", the Value/Variable pill alignment, and the VM size picker (no repeated Browse sizes list; an enlarge icon opening a modal with Select on the right), and use the same method for other resources. Branch `claude/project-thread-6thiaz` (from main 5ef67df3).

- `studio/src/LiveOfferingPicker.tsx` + `liveOfferings.ts` (+test): one dropdown, an enlarge button that opens a modal browser (search, Hide restricted, sortable columns, Select per row, double-click), and refresh. Replaces the inline lists and `VmSkuPicker.tsx` (removed) for all 16 live lists in `ResourceFields.tsx` (VM size, AKS/EKS/GKE versions, disk, EC2, GCP machine, PostgreSQL SKU/version, RDS class/version, Cloud SQL tier, Storage replication/tier, AWS AZ, GCP zone, resource groups, VPCs, networks). The separate selected-price line is gone (price is in the dropdown and the browser).
- Provider version chip (`ProviderVersionPicker.tsx`): lists downloaded schema versions and the bundled catalogue; picking one posts `selectPaletteVersion` and the host (`extension.ts`, workspace state `cloudforge.paletteVersions`, `paletteSnapshots` in `serviceAdapters.ts`) lists that version's types. Also "Change this architecture's version…" (existing `cloudforge.upgradeProvider`) and "Download another version…" (new host action `openProviderLibrary`). Forms still follow the lock file.
- Deploy: pre-flight rows are a two-column grid (labels never wrap); targets show name, detail and action buttons on separate rows. Value/Variable pill segments share one box height.
- Checks: studio tsc, 631/631 tests, build; extension tsc; `test/serviceAdapters.test.ts` 18/18 (palette version + message parsing). Checklist: project files `studio-pickers/TEST-CHECKLIST.md`.
- 21 Dec follow-up (Dale: "too much space here"): the picker row now sits 4px under its field with no divider, and the dropdown/enlarge/refresh row is 28px high (`editor-refinement.css`, end of file).

## Identity: role library and "Grant access" on services — 20 December 2026

- Asked by Dale (20 Dec 15:44): finish the identity work Codex started, add a full library, attach roles to services, audit and test. Codex's `codex/identity-dec14` work (Entra provider, Identity & Access view, typed ports, review, discovery, federation) was already on main; nothing newer was left in `C:/Users/dalep/.codex/worktrees/identity-dec14` (checked by file times).
- Branch `claude/project-thread-6thiaz` (cloudforge-code), from main `e3127bf0`. Studio only; no Rust or protocol change.
- Gaps found and filled:
  - No role catalogue. New `studio/src/roleLibrary.ts`: about 110 service roles (Azure, AWS, Google) mapped to the services they apply to, least privilege first, plus all 507 Azure built-in roles with their fixed role definition ids in `studio/src/azureBuiltInRoles.ts`, generated from Microsoft Learn by `studio/scripts/build-azure-roles.mjs` (`node scripts/build-azure-roles.mjs` refetches; it also writes `azureIdentityWorkloads.ts`, the 131 AzureRM types with an `identity` block).
  - No way to attach a role to a service. New inspector section **Access** (`studio/src/AccessGrants.tsx`): on a service, "who can access this" plus Grant (identity + role); on an identity, "what it can access" plus Grant (resource + role, or identity-wide AWS managed policies / Google project roles). Each grant is one real resource with typed references in one undoable edit: Azure `azurerm_role_assignment` (scope ← target.id, principal_id ← UAI `principal_id`, service principal `object_id`, a workload's `identity[0].principal_id` with SystemAssigned added if missing, AKS `kubelet_identity[0].object_id`); AWS inline `aws_iam_role_policy` limited to the target ARN (ECR adds `GetAuthorizationToken` on `*`) or `aws_iam_role_policy_attachment`; Google resource-level `google_*_iam_member` (bucket, topic, subscription, secret, dataset, Artifact Registry, KMS key, Cloud Run, Functions, service account) or `google_project_iam_member`.
  - Role assignment scope accepted only 6 Azure types, principal only UAI and SP: ports now come from the library (`identityPorts.ts`). Storage container scope now uses `id` (AzureRM 5.x has no `resource_manager_id`). More AWS attachment ports (EKS cluster/node group/pod identity, CodeBuild, Step Functions, Glue, SageMaker, Batch) and Cloud Functions v1 `service_account_email`.
  - Only three workload patterns: added Key Vault secret reader, ACR pull, Lambda execution role, ECS task execution role.
  - Review (`identityReview.ts`): Key Vault data roles on a vault without `rbac_authorization_enabled = true`, a library role on a service it is not designed for, role assignments missing scope, principal or role, grants pointing at a removed identity.
  - Identity & Access palette: new **Role library** section (search by role, service or action, copy role id), "Users and groups" and more permission types (resource IAM members, PIM, Cosmos SQL roles, app role assignment, AWS user/group policies).
- Checks (cloud): studio `tsc --noEmit` clean; full studio suite 624/624 pass incl. new `src/roleLibrary.test.ts` (9 tests); `node build.ts` ok; Terraform 1.17.3 `validate` with AzureRM 5.16.0, AWS 6.75.0, Google 8.12.0 on 161 generated grants (every library role on a representative target): zero diagnostics on any grant block (a deliberately wrong attribute was caught, so the check is live). Not run: Windows app, live plan/apply, real tenants.
- Icons and grouping (Dale, 20 Dec 16:08): `studio/src/identityIcons.ts` gives identity types icons from the official Azure/AWS/Google sets in the icon library (Entra app registrations, enterprise apps, groups, users, tenant, roles, PIM; AzureRM managed identity and custom role; AWS IAM role, permissions, STS/federation, credentials, MFA; Google IAM and workload pools), applied through `coreIcon` so the palette and canvas agree. The provider picker shows an Entra ID mark (`assets/provider-azuread.svg`) and an Identity & Access mark (`assets/provider-identity.svg`) instead of the plain shield. Identity & Access groups in a fixed order (Workload identities, Directory applications, Users and groups, Permissions, Trust and federation, Existing references) with a provider sub-heading in each; lookups no longer mix with created types. Google resource IAM `_binding` types left out of Permissions (members only). Test `src/identityIcons.test.ts`; suite 626/626.
- Docs and links (Dale, 20 Dec 16:21): `docs/cloudforge/identity-and-access.md` rewritten as the guide (pieces with registry links, how they fit diagram, where things are, Grant access with HCL, which identity attribute is used, checks, patterns, federation, troubleshooting, maintenance). `docs/cloudforge/identity-role-reference.md` is generated by `studio/scripts/build-identity-docs.ts` (every library role, its id, level, target types and grant resource, with Learn/AWS/Google and Terraform registry links); rerun it after changing `roleLibrary.ts`. `terraformDocsUrl` / `roleDocsUrl` in roleLibrary.ts drive the in-app links in the Access section and Role library. `roleLibrary.test.ts` now audits every grant type, field, target export and port attribute against the bundled provider schemas (AzureRM 5.16.0, AWS 6.75.0, Google 8.12.0): 0 mismatches. Suite 628/628.
- Cosmos DB data and Entra directory roles (Dale, 20 Dec 20:36): the library now grants the Cosmos DB for NoSQL built-in data roles (Data Reader `...0001`, Data Contributor `...0002`) as `azurerm_cosmosdb_sql_role_assignment` (resource group copied from the account, `role_definition_id = "${account.id}/sqlRoleDefinitions/<id>"`), and all 139 Microsoft Entra directory roles (`src/entraDirectoryRoles.ts`, generated by `studio/scripts/build-entra-roles.mjs` from MicrosoftDocs/entra-docs) as `azuread_directory_role_assignment` + one `azuread_directory_role` per role (template_id). Directory roles are offered on an identity with Resource = Whole tenant; 11 suggested, the rest by search. Review flags missing fields and Global/Privileged Role/Privileged Authentication Administrator on a workload. Validated with Terraform 1.17.3, AzureRM 5.16.0 + AzureAD 3.10.0 (clean config valid; a bad reference is caught). Suite 630/630.
- Next: Windows check with the list in project files `identity-roles/TEST-CHECKLIST.md`; Cosmos DB data-plane roles (`azurerm_cosmosdb_sql_role_assignment`) and Entra directory roles are not in the library yet.
## Deploy blockers: own provider line refused, "invalid init report" — 20 December 2026

- Dale (20 Dec 10:14): Deployment Center and Studio Deploy tab showed "Unresolved deployment targets: Provider `azurerm` sets `subscription_id` using an expression that cannot be verified statically (providers.tf:4)" on a fresh Azure project; Init Providers showed "The CloudForge service returned an invalid init report."
- Cause 1: Studio writes `subscription_id = var.azure_subscription_id != "" ? var.azure_subscription_id : null` (cloudlab-core/terraform.ts, quickSketch.ts) and the engine's target check (cloudforge-backend `deployment_targets.rs`) classed any conditional as an unverifiable expression. Fix on cloudforge-backend branch `claude/project-thread-cjv88g`: that exact null-fallback form is kind `variableOrUnset`; inputs.rs skips it when the value is empty (provider falls back to the linked account's ARM_SUBSCRIPTION_ID) and checks it against the linked account otherwise. Other conditionals still block. Workaround on old builds: delete the line.
- Cause 2: online `runEngineInit` returned `ok` but no `status`; `parseEngineInitOfflineReport` requires `status`. Fixed both sides (service adds `status`, parser derives it from `ok`).
- Follow-ups (same branches): the empty-value shortcut applies only to the default provider (an unset alias would fall back to the default account's ARM_SUBSCRIPTION_ID) and only when no stored input or project secret feeds the variable. A typed subscription id is compared with the linked account (case-insensitive): match passes, anything else is `targetMismatch`. Deployment Center/Studio now label the stored tenant as `tenant …xxxx` (it looked like a second subscription id).
- Engine: CloudForge bundles neither CLI. The service finds `tofu`/`terraform` on PATH or standard install folders and picks by `.terraform.lock.hcl` (registry.terraform.io only → Terraform, otherwise OpenTofu).
- Engine picker (Dale chose 20 Dec 14:08): per-architecture `Auto | OpenTofu | Terraform` in workspaceState `cloudforge.engineChoice.<architectureId>` (`src/deploy/engineChoice.ts`). A fixed choice overrides the engine of every validate/plan/init/init-offline/prepareDeployment/coordinator call (`effectiveEngine`); Auto sends no engine from the Studio, so the service reads the lock file (before, the Studio always sent the first installed engine). UI: Studio Deploy tab "Engine" select (`setEngineChoice` webview message, `engineChoice` in deployContext), Deployment Center Engine row "Change" button, command `cloudforge.deploy.chooseEngine`. Changing it drops a reviewed plan. A chosen engine that isn't installed shows "<engine> not installed". Switching engines may need Init Providers (lock entries are per registry).
- Providers with the picker: `inspectDependencies` (Providers view project rows), `checkOfflineMirrorReadiness` and `downloadProviderPackage` now pass the chosen engine, so unqualified sources (`hashicorp/azurerm`) resolve to that engine's registry (registry.terraform.io vs registry.opentofu.org); the Providers view refreshes on a change. Broker bug fixed: `inspectDependencies` only accepted lowercase `opentofu`, which the service rejects (camelCase `openTofu`). Remove/cleanup already work per explicit host/version/platform. Known gap: offline readiness takes hosts from the lock file, so after switching engine use online Init Providers once (it adds the new registry's lock entries) before relying on offline init.
- Checks: extension `test/serviceAdapters.test.ts` 17 pass; null-fallback matcher checked against hcl-edit 0.10 in a scratch crate. Rust tests (`null_fallback_subscription_*`, `other_conditionals_*`) need `cargo test` on Windows.
## Template import end to end: merged files, typed ranges, canvas values, library speed — 20 December 2026

- Asked by Dale (20 Dec 09:40): an added template landed as `template-azure-basic-vnet.tf` with its variables at the bottom; the 10.10.0.0/16 typed in the wizard never showed on the canvas (subnets showed 10.20.1.0/24 and clashed); the library loads slowly. Wanted a Brainboard-style layout: template code merged into the architecture's own files.
- Branch `claude/project-thread-40j35c` here and in cloudforge-backend. Revisits the locked "`<name>.tf` on clash" rule: Dale asked for this.
- Desktop:
  - `src/templates/importPlan.ts`: Add to architecture appends resources/data/modules to `main.tf`, variables to `variables.tf`, outputs to `outputs.tf`, locals to `locals.tf` only when one exists, each under one `# <template> (template <id> <version>)` comment. Existing files are extended (`change: 'update'`), missing ones created. Comments above a block travel with it. No `template-*.tf` any more. `templateDraftFiles` (Create architecture) sorts blocks into versions.tf, providers.tf, main.tf, variables.tf, outputs.tf and keeps a template's own purpose files (network.tf) for resources.
  - CIDR clash check now reads ranges written as `var.NAME`/`[var.NAME]` on both sides. A template default moves to a free range as before. A value the user typed, or a variable the architecture already declares, is reported with a free range, never moved.
  - `extension.ts` `applyNewArchitectureFiles`: accepts `update` files but refuses any preview where an updated file loses lines or a planned new file already exists. Restore checkpoint still runs first. The post-add "Organise Terraform files" prompt is gone.
  - `resources/templates/library.js`: review lists each file as new or "added to".
  - Studio `resourceValues.ts`: when the file sets a field with an expression, the canvas's own value (palette defaults such as 10.20.1.0/24) is blanked. That was why both subnets showed 10.20.1.0/24, the overlap warning and the 1 error. `networkAddressing.ts` evaluates mixed lists (`[var.address_space]`), extras lists (`[cidrsubnet(var.address_space, 4, 1)]`) and a variable's tfvars value before its default. `summaryValue.ts` + `ArchitectureOverview.tsx` show the value Terraform will use with the expression under it.
- Backend: `service/src/templates/service.rs` keeps the opened local store and online catalogue until a file under the template store changes (path/size/mtime fingerprint). Before, every list and every card preview re-opened, re-verified and re-scanned every package, about N² package loads per library open.
- Checks (cloud): studio `npm test` 618 pass, studio tsc clean; extension `node --test test/*.test.ts` 495 pass, extension tsc clean; backend `cargo clippy --tests --target x86_64-pc-windows-gnu` clean, rustfmt clean on the changed file. Not run: Windows `cargo test` (new `store_fingerprint_changes_only_when_a_store_file_changes`), the built app.
- Follow-up (Dale 10:08, subnets both followed one range): `ConfiguredValue.tsx` (Calculated by Terraform box) no longer offers an inline value box for a variable more than one resource uses. It shows the value, "shared by N resources" and which ones, and points to Set value in form instead. The box's "→ Value" now evaluates `cidrsubnet(var.x, n, k)`. Audit of all 30 built-in and 30 catalogue templates: no two subnets share a range; each carves its own netnum from the network variable, so the template rule is right and the bug was in the Studio.
- Windows checklist: project files `template-import/TEST-CHECKLIST.md`.
## AI Studio: Claude and ChatGPT (Codex) subscriptions — 16 December 2026

- Next phase after the 20:15 checkpoint. Instead of the Code OSS Agent Host (needs Microsoft's `product.agentSdks` CDN and the Copilot chat UI, which CloudForge hides), Claude and Codex run inside AI Studio as model sources of our own engine, so every CloudForge agent, tool, canvas comment and the .tf edit guard apply unchanged.
  - Claude: the engine's Claude Agent provider runs the user's Claude Code login (`claude` on PATH) through the Claude Agent SDK with `tools: []` and only `mcp__opencode__*` allowed, so Claude Code's own Bash/Edit tools are off.
  - ChatGPT: "Sign in with ChatGPT" (OAuth through the engine; CloudForge never sees the token) gives the Codex models. An OpenAI key in the environment does not count.
- cloudforge-agent branch `studio-accounts`: `Studio.accounts()`, `connectClaude()`, `signInChatGPT()/signInStatus()/completeSignIn()/cancelSignIn()`; notices include installed peer dependencies (the bundled Claude Agent SDK, licence "© Anthropic PBC, all rights reserved", which Dale should confirm is fine to ship, as upstream OpenCode does).
- This repo: `allowedModels()` (bridge + connected, problem-free subscriptions; setting `cloudforge.aiStudio.subscriptions`, default on), picker labels "Claude · …" / "ChatGPT · …", account chips in the empty and "Connect a model" states, commands `cloudforge.aiStudio.useClaude` and `signInChatGPT`, a terminal with `claude auth login` when Claude needs a login.
- Checks (cloud): extension tsc clean; `node --test test/canvasComments.test.ts test/aiStudio.test.ts` 14 pass; engine `bun test test/studio.test.ts` 2 pass (accounts against a real engine, env OpenAI key not counted). Not run: a real Claude or ChatGPT login (needs Dale's accounts on Windows).
- Windows checklist: project files `agent-studio/PHASE-G-TEST-CHECKLIST.md`.

## Status checkpoint — 16 December 2026, 20:15

- MERGED on Dale's ask: cloudforge-code#89 (AI Studio Improve/Teach/Challenge/What-if, engine notices in the installer, canvas comments, detachable AI Studio, Choose AI Assistant) into main 2e2f3967; cloudforge-agent #4 (Windows test fixes), #5 (rule packs + impact), #6 (THIRD-PARTY-NOTICES.txt) and #7 (canvas comment tools) into dev 5c105875. Engine tests on merged dev: cloudforge-context 12, cloudforge-plugin 4, cloudforge 10 pass.
- Next installer: build from desktop main 2e2f3967 + agent dev 5c105875 (`bun run build && bun run bundle` in packages/cloudforge, then `package-win32-x64.ps1 -AgentEngineDir <dist>`). Not built yet.
- Open decision: @opentui/core native packages are LGPL-2.1-or-later (listed in the notices file).
- Next phase: Claude and Codex inside CloudForge (Code OSS Agent Host) with the same context MCP, comment tools and safety as AI Studio.

## AI Studio: canvas comments, detachable window, assistant choice — 16 December 2026

- Asked by Dale (16 Dec 19:58): users choose AI Studio or Copilot; agents share the canvas so comments land on it; a detachable AI Studio together with the canvas.
- cloudforge-agent PR from branch `canvas-comments` (stacked on `rule-packs`): `cloudforge_comment` (pin a note on a block that exists in the graph, or reply) and `cloudforge_comments` (list, including the user's). Store: one JSON file per architecture (`commentsFile` plugin option, `--comments`/`--author` on the context MCP server for Claude/Codex). Open comments capped at 200; duplicates collapse; Reviewer pins high/medium findings.
- This repo:
  - `src/aiStudio/canvasComments.ts`: same file format at `globalStorage/agent/comments/<architectureId>.json`; AI Studio passes it to the plugin, watches the folder (`fs.watch`, 120 ms debounce) and pushes open comments to the canvas tab (`canvasComments` host message, kept and re-sent on webview ready like `costBadges`). Comments are presentation state: never in the model, the .tf files or undo history.
  - Canvas (`studio/src/canvasComments.ts`, `ResourceNode.tsx`): one violet/amber/red speech-bubble pin per resource with the count; the tooltip lists the comments; a click sends `canvasComment {action:'open'}` and AI Studio opens on it.
  - AI Studio panel: "Canvas comments (n)" list above the chat with Ask agent, Reply, Resolve, Add a comment. Commands `cloudforge.aiStudio.addComment`, `openInEditor` (AI Studio as an editor tab sharing the same conversation), `detachWithCanvas` (moves the canvas tab to a new window with `workbench.action.moveEditorToNewWindow` and opens AI Studio beside it there), `chooseAssistant`.
  - Assistant choice: `cloudforge.aiStudio.chooseAssistant` sets `chat.disableAIFeatures` (user setting). With Copilot on, both buttons show: the workbench item now shows unless `cloudforge.aiStudio.titleBar` is false; Ctrl+Alt+I goes to Copilot then.
- Checks (cloud): extension tsc clean; studio tsc clean; `node --test test/canvasComments.test.ts test/aiStudio.test.ts` 13 pass; studio `src/canvasComments.test.ts`, `canvasProjection`, `costBadges` pass; agent `cloudforge-context` 12 and `cloudforge-plugin` 4 pass. Not run: Windows app, the move-to-new-window step.
- Not yet: Claude/Codex in the Agent Host get the comment tools only once those harnesses are wired with the context MCP.
- Windows checklist: project files `agent-studio/PHASE-F-TEST-CHECKLIST.md`.

## CloudForge AI Studio phase D (notices) and phase E (Improve and Teach) — 16 December 2026

- Installer with AI Studio built 16 Dec: E:\CFStage\CloudForgeSetup-x64.exe, SHA-256 dbd34276c1945136ea1ba3a02d6d3a315ff7e677a0ab9f0beea2a6299c8f8ada. Inputs: desktop f132cb1, service 57859b0, agent engine dev 183fd95 (exe SHA-256 87db35f1…b8e5). Not installed.
- cloudforge-agent PRs, all on dev and open:
  - `engine-notices`: `bun run bundle` also writes `dist/THIRD-PARTY-NOTICES.txt` (OpenCode MIT plus 516 runtime packages, walked from the lockfile). It includes `@opentui/core-*` native packages (MIT AND LGPL-2.1-or-later), which need a licence decision.
  - `rule-packs`: `cloudforge_review` (20 fixed rules for security, reliability, cost, naming and tags across Azure, AWS and Google Cloud; scope it to a block, area or file) and `cloudforge_impact` (what-if: transitive dependents and the files involved). Agent prompts use them: Architect runs the review first, Teach builds challenges from real findings, Reviewer runs the review.
  - `windows-test-fixes` (#4): the two Windows-only test failures.
- This repo: AI Studio quick actions (Improve, Teach, Challenge, Security review) and commands `cloudforge.aiStudio.improve|teach|challenge|whatIf`. The packaging script now requires and copies the engine notices.
- Signing: the engine exe is unsigned, like the service. Signing needs a certificate (`-SignCertificateThumbprint`).
- Next: phase F polish (rewind and fork, prompt queue, session search, wide editor-tab view); Agent Host harnesses (Claude/Codex) with the context MCP.
- Windows checklist: project files `agent-studio/PHASE-E-TEST-CHECKLIST.md`.

## CloudForge AI Studio phase C: Studio panel and chat entry points — 16 December 2026

- Branch `claude/project-thread-29r313` (this repo) + `fXrazor/cloudforge-agent` branch `cloudforge-studio`, PR #3 (stacked on #2, #1). Merge the agent PRs first; this side only needs the engine files at run time.
- Engine side (`packages/cloudforge`): `src/studio.ts` (agents, models, sessions, prompt, interrupt, permission reply, event feed mapped to busy/idle/failed/text/reasoning/tool/permission), `Engine.start({ extras: { plugin, mcp, providers } })`, `bun run bundle` writes `dist/studio/cloudforge-agent-studio.cjs`, `dist/plugin/`, `dist/context/cloudforge-context-mcp.mjs` next to the exe from `bun run build`.
- Extension `extensions/cloudforge/src/aiStudio/`:
  - `aiStudio.ts`: webview view `cloudforge.aiStudio` (first view in the CloudForge Agent container), commands `cloudforge.aiStudio.open|newChat|restartEngine`, status bar button. Starts the engine per open architecture: cwd = architecture folder (via `_cloudforge.sourceFileUris`), plugin with `engineFile` = `globalStorage/agent/context/<architectureId>.json` (rewritten from `readArchitecture` on every new revision), MCP server `cloudforge` from a 24 h `issueMcpGrant` (label `cloudforge-ai-studio`, revoked when the engine stops) so agents get `cloudforge_submit_proposal` (pending proposal, never written). Switching architecture or connecting models restarts the engine at the next message or New chat.
  - `modelBridge.ts`: loopback OpenAI-compatible endpoint with a per-launch key that answers with VS Code language models (CloudForge AI Providers and other installed providers). API keys never reach the engine. The picker shows only these bridge models, so env credentials (for example AWS keys) never route prompts to Bedrock and so on.
  - `aiStudioModel.ts` / `aiStudioView.ts`: pure parts, `test/aiStudio.test.ts` (10 tests).
  - Engine location: setting `cloudforge.aiStudio.enginePath`, else `<appRoot>/cloudforge-agent` (phase D puts it there in the installer). Missing engine shows a clear panel state.
- Entry points: `configurationDefaults` sets `chat.disableAIFeatures: true` (hides Copilot chat, setup prompts and the Agents control). `src/vs/workbench/electron-browser/cloudForgeAiStudio.contribution.ts` adds a chat-sparkle item to the command center (and the title bar when the command center is off) that opens AI Studio while AI features are off. Ctrl+Alt+I (Cmd+Ctrl+I) opens AI Studio with the same `when`. Turning `chat.disableAIFeatures` off brings Copilot back unchanged. `product.json` `defaultChatAgent` left as is: with AI features off nothing reads it; replacing it needs the Agent Host work in phase E.
- Checks (cloud): extension tsc clean; `node --test test/aiStudio.test.ts` 10 pass, `test/agentStudio.test.ts` 14 pass; the new workbench file typechecks alone; the bridge wire format was run against the real Linux engine binary with the bundled plugin (architect session, `cloudforge_brief` via code mode, streamed answer). Not run: Windows app, full Code OSS compile.
- Next: phase D packaging (exe + `dist/studio|plugin|context` into `resources/app/cloudforge-agent`, notices), then Agent Host harnesses (Claude/Codex with the context MCP).
- Windows checklist: project files `agent-studio/PHASE-C-TEST-CHECKLIST.md`.

## CloudForge AI Studio phase B: context graph + plugin — 16 December 2026

- Repo `fXrazor/cloudforge-agent` (local `E:\cloudforge-agent` since the 16 Dec move off Z:), branch `cloudforge-context`, PR #2 stacked on PR #1. Not merged.
- `packages/cloudforge-context`: one JSON graph of the architecture (engine graph from `read_architecture_context` when given, `.tf` scan otherwise), variables/outputs/providers, areas and `SKILL.md` sections. Six read-only tools (`cloudforge_brief`, `_search`, `_node`, `_neighbors`, `_path`, `_skill`) with token budgets and "already sent" per conversation; stdio MCP server bundled for Node (`bun run build`) for the Claude/Codex harnesses. `bun run measure` compares with loading everything (15x on a 397-block folder, 66x on 2,000 blocks, 2.4x on a 15-block fixture).
- `packages/cloudforge-plugin`: registers the tools, Architect/Teach agents + Reviewer subagent (no file edits), grounding added to OpenCode's own agents, `permission.evaluate` guard denies direct `.tf/.tfvars/.tfstate/.tf.json` edits, ships the 8 CloudForge built-in skills (generated from backend `service/src/skills.rs`; keep in step).
- `Engine.start({ plugin: { dir, options } })` loads it.
- Still to do (phase C): Studio writes the engine context JSON for `engineFile`; register the context MCP server for Claude and Codex in the Agent Host; proposal tool so agents can change Terraform through the review queue. Phase D ships the plugin dir with the exe.
- Windows checklist: project files `agent-studio/PHASE-B-TEST-CHECKLIST.md`.

## Read-only live integration, 16 December 2026

Codex verified desktop `017e8555c46` and backend `918e24b` on `codex/forge-e-dec16` under `C:/Users/dalep/.codex/worktrees/forge-e-dec16/`. Only the two handoffs changed. The locked debug service from the matching clean E: backend used protocol 1 and disposable grants, roots and service data under `E:\CFStage`. The debug handshake uses a zero revision. Account, sign-in, region and offering responses passed through the desktop TypeScript parsers in Node. All disposable roots were removed. No plan, apply, account default change or cloud write.

- Azure listed six subscriptions in one tenant. Switching A to B and back preserved an independent alias for A. Both returned 65 regions. Managed identity inventory succeeded with zero rows on the two sampled subscriptions. Graph returned two applications and a partial list of 200 service principals.
- AWS verified one profile, 17 live regions and 40 IAM roles. With both cloud links present, sequential Azure, AWS and Azure requests returned 65, 17 and 65 live regions. Removing the default links returned unlinked status.
- Azure East US and UK South returned different sets of VM sizes, as did AWS us-east-1 and eu-west-1 for instance types. Each response was truncated at 1,000 entries. These checks establish switching, not catalogue completeness.
- Google reported a missing CLI. The desktop parsed 14 explicitly offline regions. No live Google, second tenant or second AWS account was available. The 604 Studio tests passed, including simulated switching and identity tests.

Next, use a paired current desktop with an isolated profile for hosted picker, alias-only and stale-response checks. The installed desktop `860806cd5e56` and service `7b3764f` predate the identity merge. Repeat with signed-in Google and a second Azure tenant when available. No installed app or installer was changed.

## E drive workspace and release staging, 16 December 2026

Use `E:\CloudForge-Code`, `E:\CloudForge-Backend` and `E:\CloudForge-Templates`. All new packaging, release builds, smoke tests, upgrades, logs and installers use `E:\CFStage`. Older drive paths in release evidence and archived worktree records describe past runs only.

Codex coordinated `codex/forge-e-dec16` in `C:/Users/dalep/.codex/worktrees/forge-e-dec16/` against desktop `3b3bd3142ea` and backend `5a13bd43cf2`. Desktop changes cover agent instructions, setup and test guides, packaging and development service updates. Backend changes cover agent instructions, release commands, plans and research script paths. The archived index-cache experiment requires the optional `tauri-final` checkout. No protocol change.

Verified 464 desktop extension tests, backend protocol fixtures, JavaScript syntax, PowerShell parsing, packaging path rejection and simulated Cargo paths for development and release. No installer was built or copied. Next time, stage a clean `E:\CFStage\code-<shortsha>` checkout, build the paired service under `E:\CFStage\service-<shortsha>` and confirm the installer destination before copying.

## Globe polish — 16 December 2026

- Branch `claude/project-thread-yu1ro5` (off main f132cb1b), follow-up to PR #86.
- Google Cloud is red `#EA4335` (`PROVIDER_COLORS` in `studio/src/globe/cloudRegions.ts`); its blue looked like Azure. Arc palette moved off provider hues (violet/teal/amber/magenta).
- New `studio/src/globe/RegionPicker.tsx`: glass popover region picker (search, "In this architecture" with counts, then all regions per provider, keyboard arrows/Enter/Escape) with provider logos on white tiles (`ProviderLogo`). Logos also in the provider switch, hover card, side-panel rows and badge.
- Markers: glow beacons (`globeScene.ts`, sprites with a radial texture) that breathe, pulse faster while deploying/failed, swell on hover/selection and act as a larger hit target.
- Cursor: pointer over the globe canvas, grabbing while dragging (`is-dragging` class from the orbit controls).
- Dale's follow-up (20:03): the picker lists every region per provider (full catalogue, used ones carry a count; the side panel already lists the used ones). The selected location shows a ping (provider-coloured dot, two fixed rings, three ripples). Dale found the HTML version distracting, so it is now a flat WebGL disc on the surface (`pingMesh`/`drawPing` in `globeScene.ts`, canvas texture redrawn per frame, sRGB) that lies under spikes, arcs, glow and labels; the selected region's glow is dimmed so the ping keeps its colour.
- Checks: studio `tsc` clean, `pnpm test` 614/614. Screenshots in project files `deployment-globe/` (tg-*, dp-*).
- Next: Windows check of the picker in the real webview and the beacon animation cost on large estates.

## Deployment globe (Technical Graph "Globe" layout + Deployment Studio globe view) — 15 December 2026

- **Branch:** `claude/project-thread-yu1ro5` (cloud session, base main `82aa01eb`). Desktop only; no backend change.
- **What:** a 3D globe (`globe.gl` 2.46.2 + `three` 0.187, Natural Earth `world-atlas` 110m dots) showing where resources deploy, per provider region and availability zone. Dark = GitHub-style night globe (indigo sphere, dotted land, provider-coloured spikes, pink/violet arcs); light = white page, porcelain globe.
  - **Technical Graph:** new layout `globe` (rail button "Globe"). Provider switch (All / AWS / Azure / Google Cloud), region jump (regions in the architecture, then every region of the provider), click a region to fly to it, zone chips (Azure 1/2/3, AWS `a/b/c`, Google `-a/-b`), resource list, cross-region arcs (reference / replication / failover / peering), unplaced list with reasons. Actions through the graph edit gate: **Use as default region** (`setDefaultRegion`, now allowed by `graphEditAllowed`) and **Move <selected resource> here** (region `update`, only when the region value is plain text, never a reference).
  - **Deployment Studio:** header switch **Graph | Globe**. Pins coloured by live status (planned → queued → deploying → deployed / failed), pulsing rings where something deploys, faster arcs, a "Deploying now" feed. Host adds `placements` + `accountRegions` to `PlanGraphPage` (`src/deploy/deployPlacements.ts`, from `readResourceValues` like FinOps; AWS/Google fall back to the linked account's region, else listed as "No region in the files").
- **Files:** `studio/src/globe/*` (cloudRegions.ts = 39 AWS / 59 Azure / 42 Google regions with coordinates and AZ counts; globeModel.ts pure model + tests; globeScene.ts WebGL, lazy chunk; DeploymentGlobe.tsx; TechnicalGlobe.tsx; globe.css; globeFixture.ts preview `?sample=globe`), `studio/src/deployPlan/DeployGlobe.tsx`, `TechnicalGraph.tsx`, `technicalGraph.ts` (`zone` on nodes), `graphPresentation.ts`, `technicalGraphLayout.ts`, `build.ts` (`splitting: true`, chunks in `media/studio/chunks/`), `src/deploy/deployPlanPanel.ts` (script-src adds `cspSource` for chunks), `src/extension.ts`, `test/deployPlacements.test.ts`.
- **Known:** h3-js 4.5 throws on North Korea's 110m outline, so a simplified outline is used. WebGL failure shows a message; lists still work.
- **Checks (cloud, 15 Dec):** studio `tsc --noEmit` pass; studio tests **609 / 609**; `test/deployPlacements.test.ts` 2/2; extension `tsc --noEmit` pass; Chromium (SwiftShader) screenshots in project files `deployment-globe/`. Not run: Windows build/installer, extension full test suite.

## CloudForge AI Studio phase A: OpenCode engine — 15 December 2026

Plan: Claude Docs "CloudForge AI Studio: our own OpenCode inside CloudForge" (https://claude.ai/artifact/DPu4CkWfefVyajHy91Nitw). Dale chose "Start phase A now" on 15 Dec. The Studio will front Code OSS's built-in Agent Host (`src/vs/platform/agentHost`, already has Claude and Codex harnesses, off in CloudForge because `product.json` has no `agentSdks`), plus a new OpenCode harness driving our engine.

- Engine lives in **fXrazor/cloudforge-agent** (Dale's OpenCode fork, renamed from fXrazor/opencode on 15 Dec; local clone Z:\cloudforge-agent), branch `cloudforge-engine`, PR fXrazor/cloudforge-agent#1 (base `dev`, OpenCode 2.5.1 at aca7662f). Its upstream CI needs Blacksmith runners, so checks stay queued on the fork; run `bun test` in `packages/cloudforge` instead.
- Only `packages/cloudforge` (`@cloudforge/agent-engine`) is added. `src/engine.ts` (plain Node, importable from the extension) starts `cloudforge-agent serve --stdio --port 0` with a per-launch password, all OpenCode folders under CloudForge's data root, and CloudForge config via `OPENCODE_CONFIG_CONTENT`: no updates/sharing/pairing/Zen/OpenCode web search, no project `opencode.json` or `~/.claude`, and `tool.use` policy denies terraform/tofu/terragrunt apply, destroy, import, state edits, force-unlock and any `-auto-approve`.
- Build: `cd packages/cloudforge && bun run build` → `dist/cloudforge-agent.exe` (~252 MB, windows-x64, cross-builds from Linux) + `dist/cloudforge-agent.json` (SHA-256). `bun run smoke` checks a built engine without a model. Needs Bun 1.4.4.
- `--port 0` matters: without it the engine takes 4096 and fails beside a separate OpenCode install.
- Next (phase B): CloudForge plugin (agents, grounded tools over `cloudforge.mcp`, permission hooks, skill pack); then the Agent Host OpenCode harness and Studio entry points (phase C).

## Agent Studio phase 1: grounded agent — 15 December 2026

Branch `claude/project-thread-29r313` (desktop) paired with backend branch `claude/project-thread-29r313` (service methods). Plan: Claude Docs "CloudForge Agent Studio plan" (https://claude.ai/artifact/NzcbF37S4KMFVYwvFCJwri), Dale approved phase 1 on 15 Dec.

What it is: CloudForge's own agent, in a new **CloudForge Agent** activity bar view (`cloudforge.agent`), independent of VS Code's chat view and of Copilot. The model proposes; the Rust service decides.
- `src/agent/agentModel.ts` (pure): tool definitions, system prompt (grounding rules + engine Architecture Brief + skills from `selectTerraformSkills`), verifier parsing, evidence check (addresses cited in backticks that exist neither in the brief nor in the proposed files are flagged), safe Markdown.
- `src/agent/agentLoop.ts` (pure): tool loop. Tools: `read_architecture_brief`, `read_resource`, `read_file`, `search_resource_types`, `describe_resource_type`, and in Build mode only `propose_changes`. Every change set goes through `agentVerifyChangeSet`; failures go back to the model with exact findings; stops after 3 failed verifications or 14 steps.
- `src/agent/agentView.ts` (pure): panel HTML (nonce CSP), items: messages, tool cards, verification card with checks, Send to review / Discard.
- `src/agent/agentStudio.ts`: WebviewView provider, adapts any `vscode.lm` chat model (CloudForge AI Providers first, then others) with tool calling. Ask mode (default) never offers a change tool. "Send to review" calls the existing `submitProposal` (origin `agent:cloudforge`), so applying stays in Learning Studio → Proposals. Wired from `activateLearning`.
- Commands: `cloudforge.agent.open`, `cloudforge.agent.improve`, `cloudforge.agent.explain`.
- Core change (small, unavoidable): broker allowlists for the 6 new service methods in `src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts` (param validation, `CLOUDFORGE:` marker) and `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts` (architecture-scoped vs catalogue-like). Test added in `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts`.
- Checks here: `node --test test/agentStudio.test.ts` 14/14, `editorTabIcons`, `learning`, `aiProviders` pass; extension type check (tsc 6, vscode.d.ts) clean; core files show no type errors in a targeted tsc run. Not run: the electron-main mocha suite, a Windows build, a live model.
- Not in phase 1 (next phases): ghost nodes on the canvas, per-turn Restore Center checkpoints, `@resource` mentions, Plan/Review/Teach modes, vendored full Skill Pack, Rust rule packs for Improve, `tofu validate` inside the verifier (today: syntax, secrets, duplicates, references, provider schema).
- Test checklist: project files `agent-studio/TEST-CHECKLIST.md`.

## Deploy panel refinement, Template Library speed/stability/guides & 10 new templates — 15 December 2026

- **Desktop worktree & branch:** `E:\Orca\CloudForge-Code\doliolid`, branch `fXrazor/doliolid` (base `d93093851b45`).
- **Paired Backend worktree & branch:** `E:\Orca\CloudForge-Backend\doliolid-templates`, branch `fXrazor/templates-expansion` (base `7b3764f`; preserves uncommitted changes in `Z:\CloudForge-Backend`).
- **Deploy panel (`extensions/cloudforge/studio/src/DeployPanel.tsx`, `deployCopy.ts`, `deployCopy.test.ts`, `editor-refinement.css`):**
  - Added status-toned header pill and pre-flight row tones (`deployPreflightStatus`), explicit no-engine and linked-repository callouts, separated primary actions (`Deploy…`, preview plan, Deployment Centre) from maintenance/destructive actions (`Init Providers`, danger-tinted `Destroy…`), stale preview plan detection (`isPlanStale` against `sourceRevision`), and colored resource-change chips with explicit zero-change copy.
- **Template Library speed, ordering stability, guides & verified docs (`extensions/cloudforge/src/templates/{model.ts,libraryProtocol.ts,store.ts,libraryPanel.ts}`, `resources/templates/{library.js,library.css}`, `studio/src/App.tsx`, `studio/src/templateLayout.test.ts`, `test/templateLibraryModel.test.ts`):**
  - **Fast load:** `retainContextWhenHidden: true` on the Template Library panel, synchronous `TemplateStore.cachedView()` + batched `previewBatch` delivery, deduplicated `sentPreviews` per panel session (avoiding full preview restarts on background online catalogue updates), preserved immutable built-in views across `store.load(true)` refreshes, `cardSvgCache`, no-flicker list updates when the template set is unchanged, and `content-visibility: auto` on `.card`.
  - **No shifting after restarts/refreshes:** Added deterministic tie-breakers (`name`, `id`, `version`, `source`) in `library.js` `sorted()` / `latestPerId()` (paired with deterministic Rust `list_templates` sorting), immediate `viewState` flush (`flushViewStateNowRef`) in Studio `App.tsx` right after `applyTemplateLayout` commits, and a 40-template reopen audit + permanent 0px-shift regression test.
  - **Guides & verified links:** Parsed `manifest.source.references` (strictly `https://` via `isSafeDocsUrl`), forwarded `references`, `estimatedCost`, and `levelMetrics` in `pageDetails()`, added strict `openExternal` webview message handling, made Markdown links clickable, added a collapsible "Quick guide & official docs" disclosure in the library header (canvas-first), and added an "Official documentation & guides" card in Overview and Docs tabs. All 20 official documentation URLs verified HTTP 200.
- **Fresh checks (15 December 2026):**
  - `corepack pnpm --dir extensions/cloudforge/studio check`: pass (`tsc --noEmit`).
  - `corepack pnpm --dir extensions/cloudforge/studio build:webview`: pass.
  - `corepack pnpm --dir extensions/cloudforge/studio test`: **589 / 589 pass**.
  - `node --test extensions/cloudforge/studio/src/deployCopy.test.ts`: **3 / 3 pass**.
  - `corepack pnpm exec tsc --noEmit -p extensions/cloudforge/tsconfig.json` & `node extensions/cloudforge/esbuild.mts`: pass.
  - `extensions/cloudforge/test/*.test.ts` (with `CLOUDFORGE_REPO=E:\Orca\CloudForge-Backend\doliolid-templates`): **442 / 442 pass**.
  - 40-template reopen audit: **40 / 40 templates, 0px shift, 0 layout violations**.

## Optional Entra and Identity & Access · 15 December 2026

Codex is integration owner for `codex/identity-dec14`. Paired source revisions in the isolated worktrees are below.

- Desktop `C:/Users/dalep/.codex/worktrees/identity-dec14/CloudForge-Code` at `cceffbb83e9e837af3e9ba020b5fc2ccee73c2c6` based on `860806cd5e56`. Owns Studio catalogue, schema selection, typed relationships, projections, review, optional discovery picker, federation helpers, broker routing, specs and documentation.
- Backend `C:/Users/dalep/.codex/worktrees/identity-dec14/CloudForge-Backend` at `a095e452c48314ff57f1f35ef9821bcc2b9346a3` based on `7b3764f`. Owns directory configuration metadata, credentials, bounded identity inventory, protocol v1 and service tests. The IAM clients extend the narrower region SDKs. Microsoft Graph and ARM use different audiences.

[Operator guide](docs/cloudforge/identity-and-access.md) · [Approved modules](spec/capability-map.md#independent-identity-providers-and-identity--access) · [Task record](tasks/identity-todo.md)

### Fresh checks

- Studio typecheck, preview build, 603 Studio tests and 442 extension tests passed. The host check used Studio's installed Node types with library declaration checking skipped. Electron broker tests were extended but the full Code OSS test harness was not run.
- Rust passed 425 tests with one ignored manual performance baseline. Strict all-target Clippy and protocol fixture checks passed. The catalogue integration check uses synthetic snapshots with different releases and modes. Local AWS and Google mock servers exercise paged SDK reads. Microsoft checks cover response projection, pagination restrictions and session validation.
- `node extensions/cloudforge/studio/scripts/verify-identity-engines.mjs` compared generated requirements in 12 disposable configurations on each of Terraform 1.15.8 and OpenTofu 1.13.9. AzureRM-only management and RBAC added no AzureAD dependency. Existing explicit declarations were retained. The check uses provider inventories, not authenticated plans or installed-provider validation.
- Chromium preview confirmed that directory mode hides region controls, three workload patterns insert and undo, and the AWS-to-Google trust preset accepts a scoped role. Node tests cover 100 and 1,000-node graph restore and membership checks. No installed desktop or live account smoke, infrastructure changes, packaging or push.

### Local merge on 15 December

The local `main` branches at `Z:/CloudForge-Code` and `Z:/CloudForge-Backend` include the paired identity work. Desktop integration revision `b14e22a8e664` includes upstream `d93093851b45`. Backend `72ad9540843f` includes upstream `7b3764ffa1a1`. The handoff commits only update this record.

After integration, both desktop typechecks, the Studio preview build, 603 Studio tests, 442 extension tests and 24 Terraform/OpenTofu provider checks passed.

### Deployment target blocker resolved on 15 December

Codex integrated the seven pending deployment files and the fix on `codex/identity-dec14` in the worktrees above. Backend source `c00e6c6430b1` pairs with desktop `7a4d29e42e33` on protocol v1. The desktop already requests linked providers in the graph. No broker field changed.

The service rejects a requested cloud with no saved root target before sign-in or engine launch, even in a mixed request. It checks the configurations the root uses and skips unused aliases. A request without providers retains the offline path. This supersedes the earlier uncommitted deployment notes. The affected code covers cloud connections, credentials, inputs, resource values and the plan and deployment handlers. Shared test data isolation also covers workspace access records and project secrets.

Verified 434 Rust tests including all 11 Stage 11 tests, one ignored manual benchmark, 360 active library tests repeated on four threads, strict all-target Clippy, protocol fixtures, 442 extension tests and 603 Studio tests. No live deployment, installer or hosted account checks.

### Remaining integration work

Identity discovery is explicit, read-only and limited to the default linked account. Supported lists include public Azure managed identities, Graph applications and principals, AWS roles and Google service accounts. There is no full permissions inventory, alias-specific discovery or automatic adoption. Check directory consent and the target principal separately. The overlay and planning summary are not proof of effective permissions. Retain unsupported configurations in source. Next, run the paired desktop and service with authorized test accounts. Verify an alias-only root, an unused alias and a stale provider request before release. Leave the existing installer unchanged.

## Module 4 — Architecture deployment batches (`startDeploymentBatch`, Stage 13 Task 7) · 15 December 2026

- **Integration owner & paired worktrees:** Branch `codex/build-20261213` across Desktop `C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code` (base `00d8ed45c1f7`, uncommitted local implementation covering Modules 1–4) and Backend `C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend` (base `c685007`, uncommitted local implementation covering Modules 1–4). Preserved all unrelated local work (`.forgejo/`, `.superpowers/`, `spec/SPEC-identity-*.md`, `docs/cloudforge/terraform-workspace/research/identity-library-review.md`, `spec/capability-map.md`, unrelated `tasks/*`) and existing per-window sidecars & Stage 15 UI.
- **Approved scope:** Completed **Module 4 (`architecture-batches` — Stage 13 Task 7)** across Electron-main broker and Shared Deployment Center UI, completing all 13 tasks of the Stage 13 deployment orchestration plan.
- **Desktop files modified for Module 4:**
  - Electron main & Workbench IPC: `src/vs/code/electron-main/cloudForgeService.ts`, `src/vs/code/electron-main/cloudForgeServiceChannel.ts`, `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts`, `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts` (added `'startDeploymentBatch'` / `'coordinatorStartBatch'`, multi-child & multi-window trusted main-process scope resolution with rollback on partial registration failure and window-close revocation, exclusive `{ runId }` / `{ batchId }` validation for `coordinatorGetRun` / `coordinatorPollRun` / `coordinatorCancelRun`, and app-shutdown cancellation of active batches alongside active runs).
  - Extension & Shared Deployment Center UI: `extensions/cloudforge/src/deploy/{coordinatorClient,deploymentCenterModel,deploymentCenterHtml}.ts`, `extensions/cloudforge/src/extension.ts`, `extensions/cloudforge/test/{coordinatorClient,deploymentCenter}.test.ts` (strict bounded batch parsers matching `deployment-batch-lifecycle.json`, `childStateChanged` + `cursorGap` authoritative batch snapshot reconciler with terminal immutability, batch entries alongside runs in Shared Runs, collapsible **Start architecture batch** composer with explicit dependency selectors & per-child approval notice, dirty-buffer save prompt across selected architectures, selected batch detail view with `dependsOn`, blockers, per-child `Open run / review plan` buttons, activity timeline, and `Cancel Batch` with non-rollback warning).
- **Fresh verification results (15 December 2026, paired with Backend `c685007` + local edits):**
  - Full extension suite (`node --experimental-strip-types --test extensions/cloudforge/test/*.test.ts`): **418 passed, 0 failed, 1 skipped** (419 total, incl. `coordinatorClient.test.ts`, `deploymentCenter.test.ts`, and `cloudTerminal.test.ts` IPC allowlist parity).
  - Extension `tsc --noEmit`: **0 errors**.
  - Studio `check`: **0 errors**; `test`: **577 passed, 0 failed**; `build`: **passed**.
  - Electron-main Mocha (`cloudForgeService.test.ts` + `cloudForgeServiceChannel.test.ts` bundled via Studio `esbuild` + `mocha --ui=tdd`): **77 passing, 0 failed**.
  - `git diff --check`: **0 errors**.
  - Backend (paired): `node docs/protocol/fixtures/check-fixtures.mjs` (**passed**); `cargo clippy --locked --all-targets -- -D warnings` (**0 warnings**); `cargo test --locked -- --test-threads=1` (**468 passed, 0 failed, 1 ignored**, incl. **17/17** `stage13_coordinator`, **7/7** `state_safety_deploy`, **7/7** `deployment_engines_comparison`, **9/9** `stdio`).
- **Remaining limitations & next action:** No live cloud operations, remote state changes, installer build, commit, merge, or push were performed under this handoff. **Next action:** Owner review and decision on committing/merging Modules 1–4 across `d3f9` and `inputs-d3f9` (or packaging a fresh Windows installer under `E:\CFStage` once approved).

## Module 3 — App-scoped single-run deployment coordinator & Shared Deployment Center (Stage 13) · 14 December 2026

- **Integration owner & paired worktrees:** Branch `codex/build-20261213` across Desktop `C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code` (base `00d8ed45c1f7`, uncommitted local implementation) and Backend `C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend` (base `c685007`, uncommitted local implementation). Preserved all unrelated local work (`.forgejo/`, `.superpowers/`, `spec/SPEC-identity-*.md`, `docs/cloudforge/terraform-workspace/research/identity-library-review.md`, `spec/capability-map.md`, unrelated `tasks/*`) and existing per-window sidecars & Stage 15 UI.
- **Approved scope:** Implemented Module 3 (`deployment-coordinator`, Stage 13 single-run coordinator across Electron-main broker + Shared Deployment Center UI — Backend `tasks/plan.md` Tasks 8–9 and single-run 10–12 + Task 13 verification). **Module 4 (`architecture-batches` / `startDeploymentBatch`, Task 7)** remains explicitly deferred.
- **Desktop files created / modified:**
  - Electron main & Workbench IPC: `src/vs/code/electron-main/cloudForgeService.ts`, `src/vs/code/electron-main/cloudForgeServiceChannel.ts`, `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts`, `src/vs/code/test/electron-main/cloudForgeService.test.ts`, `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts` (lazy app-scoped `--deployment-coordinator` child process on `CloudForgeServiceBroker`, trusted main-process scope resolution & per-window `revokeDeploymentScope` on window close without stopping coordinator/runs, app-shutdown cancellation of nonterminal runs, 6 renderer-safe commands `coordinatorStartRun` / `coordinatorApprovePlan` / `coordinatorListRuns` / `coordinatorGetRun` / `coordinatorPollRun` / `coordinatorCancelRun`, native OS confirmation dialog bound to exact `planDigest`, and `-32018 IDEMPOTENCY_CONFLICT` / `-32019 PLAN_MISMATCH` / `-32020 DEPLOYMENT_UNSAFE` error mapping).
  - Extension & Shared Deployment Center UI: Created `extensions/cloudforge/src/deploy/coordinatorClient.ts`, `extensions/cloudforge/test/coordinatorClient.test.ts`; modified `extensions/cloudforge/src/deploy/{deploymentCenterModel,deploymentCenterHtml}.ts`, `extensions/cloudforge/src/extension.ts`, `extensions/cloudforge/test/deploymentCenter.test.ts` (strict bounded Stage 13 parsers rejecting local paths/forbidden keys/oversized payloads, monotonic poll reconciliation with `cursorGap` snapshot recovery and terminal immutability, dirty Terraform buffer modal save prompt before starting shared runs, Shared Runs app-wide list, captured-vs-live revision drift banner, cursor-paged operations plan review with exact-digest `Approve & Apply`, indeterminate active progress with no percentage/ETA, explicit cancellation non-rollback warning, and `interrupted`/`failed` reconciliation guidance).
- **Fresh verification results (14 December 2026, paired with Backend `c685007` + local edits):**
  - Full extension suite (`node --experimental-strip-types --test extensions/cloudforge/test/*.test.ts`): **412 passed, 0 failed, 1 skipped** (413 total, incl. `coordinatorClient.test.ts` and extended `deploymentCenter.test.ts`).
  - Extension `tsc --noEmit`: **0 errors**.
  - Studio `check`: **0 errors**; `test`: **577 passed, 0 failed**; `build`: **passed**.
  - Electron-main Mocha (`cloudForgeService.test.ts` + `cloudForgeServiceChannel.test.ts` bundled via Studio `esbuild` + `mocha --ui=tdd`): **75 passing, 0 failed**.
  - `git diff --check`: **0 errors**.
  - Backend (paired): `node docs/protocol/fixtures/check-fixtures.mjs` (**passed**); `cargo clippy --locked --all-targets -- -D warnings` (**0 warnings**); `cargo test --locked -- --test-threads=1` (**462 passed, 0 failed, 1 ignored**, incl. **11/11** `stage13_coordinator`, **7/7** `state_safety_deploy`, **7/7** `deployment_engines_comparison`, **9/9** `stdio`).
- **Remaining limitations & next action:** No live cloud operations, remote state changes, installer build, commit, merge, or push were performed under this handoff. **Next action:** Wait for owner sign-off to commit/merge Modules 1–3 or proceed to Module 4 (`architecture-batches` / Task 7 `startDeploymentBatch`).

## Deployment targets & local state safety implementation · 14 December 2026

- **Integration owner & paired worktrees:** Branch `codex/build-20261213` across Desktop `C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code` (base `00d8ed45c1f7`, uncommitted local implementation) and Backend `C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend` (base `c685007`, uncommitted local implementation). Preserved all unrelated work (`.forgejo/`, `.superpowers/`, `spec/SPEC-identity-*.md`, `docs/cloudforge/terraform-workspace/research/identity-library-review.md`, unrelated `tasks/*`, and Backend Stage 13 `tasks/plan.md`).
- **Approved scope & artifacts:** Plan [tasks/deployment-safety-plan.md](tasks/deployment-safety-plan.md) and checklist [tasks/deployment-safety-todo.md](tasks/deployment-safety-todo.md) implementing Module 1 ([SPEC-deployment-targets.md](spec/SPEC-deployment-targets.md)) then Module 2 ([SPEC-deployment-state-safety.md](spec/SPEC-deployment-state-safety.md)) with owner-approved additive Protocol v1 updates, `stage15` fixtures, `<service_data_dir>/state-ownership/` durable ownership storage, and Option A for interrupted-run reconciliation (`reconciliationRequired` stays blocked with guidance).
- **Desktop files changed:**
  - `src/vs/code/electron-main/cloudForgeServiceChannel.ts`, `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts` (added `DEPLOYMENT_UNSAFE`, enriched `buildDeploymentConfirmation` with all verified destinations/directory/role/locations/engine/workspace/state/freshness/inputs, refused holding confirmation tokens on `unresolved` targets or blocked `stateSummary`).
  - `extensions/cloudforge/src/extension.ts`, `extensions/cloudforge/src/sidePanel/model.ts`, `extensions/cloudforge/src/deploy/{deployment,deploymentCenterModel,deploymentCenterHtml,deploymentCenterView}.ts` (unified per-architecture `selectedVarFileByArch` across Studio, Deployment Center, Deployment Studio, replan, destroy, and Command Palette; `deployTargetGeneration` stale-response guard; raised target cap 8 → 64; grouped expandable provider-config rows with `Verified`/`Local-only`/`Unresolved`, masked identity/directory/role, locations, operation counts, blockers, keyboard open & focus restore; Local State readiness & reuse warnings).
  - `extensions/cloudforge/src/canvas/{protocol,canvasPanel}.ts`, `extensions/cloudforge/studio/src/{webviewBridge,IssuesPanel,App,DeployPanel}.tsx` (synced `selectedVarFile`, `autoVarFiles`, `targetSummary` with `signedInAs` stripped, and `stateSummary` into Studio `DeployPanel`).
  - Tests: `extensions/cloudforge/test/{cloudAccounts,deployment,deploymentCenter}.test.ts`.
- **Fresh verification results (14 December 2026, paired with Backend `c685007` + local edits):**
  - `node --test extensions/cloudforge/test/cloudAccounts.test.ts extensions/cloudforge/test/deployment.test.ts extensions/cloudforge/test/deploymentCenter.test.ts extensions/cloudforge/studio/src/outputs.test.ts`: **44 passed, 0 failed**.
  - Full extension suite (`node --experimental-strip-types --test extensions/cloudforge/test/*.test.ts`): **405 passed, 0 failed, 1 skipped**.
  - `corepack pnpm --dir extensions/cloudforge/studio run check`: **0 errors**; `run test`: **577 passed, 0 failed**; `run build`: **passed**.
  - Extension `tsc --noEmit` & direct strict `tsc` on `cloudForgeServiceChannel.ts` / `cloudForgeServiceChannel.test.ts`: **0 errors**.
  - Electron-main Mocha runtime (bundled via Studio `esbuild` + `mocha --ui=tdd`): `cloudForgeServiceChannel.test.ts` **38/38 passed** (incl. `DEPLOYMENT_UNSAFE`, multi-target/local-only/unverified confirmation, and blocked `stateSummary` token refusal); `cloudForgeService.test.ts` **32/32 passed**.
  - Backend (paired): `node docs/protocol/fixtures/check-fixtures.mjs` (**passed**, incl. 6 new `stage15` fixtures); `cargo clippy --locked --all-targets -- -D warnings` (**0 warnings**); `cargo test --locked -- --test-threads=1` (**451 passed, 0 failed, 1 ignored**, incl. 7/7 `state_safety_deploy` fake-worker & two-process `LockFileEx` tests and 7/7 `deployment_engines_comparison` tests on real **Terraform v1.15.8** and **OpenTofu v1.13.9**).
- **Remaining limitations & boundaries:** Pre-existing unattributed local state and interrupted `reconciliationRequired` states remain intentionally blocked pending operator reconciliation (approved Option A). No live cloud operations, remote state changes, installer build, merge, or push were performed under this handoff. Shared orchestration (Stage 13) and architecture batches remain deferred.

## Identity library review · 14 December 2026

[Audit, capability matrix and proposed decisions](docs/cloudforge/terraform-workspace/research/identity-library-review.md). Codex reviewed desktop `00d8ed45c1f7` in `d3f9/CloudForge-Code` and backend `c685007` in `inputs-d3f9/CloudForge-Backend` on `codex/build-20261213`. Desktop research, identity specifications, capability map and this handoff only. No application, service or protocol changes. Existing deployment safety work has separate ownership and approval.

100 focused desktop tests passed. Synthetic schema checks on the older debug service and direct desktop selection probes are documented in the review. Actual provider and live discovery verification remain open. The owner approved all six capabilities and their order. [Written identity specifications](spec/capability-map.md#independent-identity-providers-and-identity--access) await the separate specification review. All 24 provider inventory checks passed on hand-authored fixtures. The existing Studio generator drops the AzureAD constraint in a mixed project. Start with that regression after review. Keep AzureAD optional and independent of AzureRM. Use one registry for provider libraries and the Identity & Access view.

## Installer build — 14 December 2026

### FinOps product gaps (14 December late, branch `claude/project-thread-do628f-finops`, stacked on PR 77)

Dale chose "Local gaps first, stacked on PR 77". Rules kept: never show a missing price as zero, never sum currencies silently, no data about the person leaves the machine except where they ask.
- **Canvas cost badges**: `protocol.ts` `costBadges` message, `canvasPanel.setCostBadges` (replayed on ready), `pushCanvasCostBadges` in `extension.ts` (only when the FinOps estimate revision equals the graph revision). Studio `src/costBadges.ts`, `ResourceNode` `.node-cost-badge` (containers sum descendants). Setting `cloudforge.finops.canvasCostBadges`.
- **Plan cost change vs last deploy**: `src/finops/deployedBaseline.ts`; baseline stored per architecture name in workspaceState after a successful apply (cleared on failure; destroy stores empty). `planCost(..., before)` adds `delta`; shown in the Deployment Center sidebar and the Studio cost chip.
- **Usage-based estimates**: `ComponentSpec.usage` / `CostLine.usage`, `rules.ts` `metered()` for Azure blob storage (StorageV2 Standard), Log Analytics ingestion, S3 Standard, CloudWatch Logs ingestion. Amounts entered with the dashboard "Add GB stored/ingested" button, kept in workspaceState `cloudforge.finops.usage.<architectureId>` (`src/finops/usage.ts`), part of the estimate cache key. `pickAzureItem` now picks the first paid tier (was picking free allowances/volume rates on tiered meters).
- **Labelled currency conversion**: `src/finops/fx.ts` (ECB daily euro reference rates). Off by default (`cloudforge.finops.convertCurrencies`); the dashboard/sidebar offer "Show an approximate combined total". Adds one "≈ … converted" total with date and source; line items and charts are never converted; a currency without an ECB rate (TWD, RUB) gives no combined total. Rates cached 24 h in globalState, usable up to 7 days.
- **Observed billing (Azure)**: `src/finops/billing.ts` + `loadBilling` in `view.ts`. "Show billed cost" panel; one-time modal consent per subscription; `az account get-access-token` + Cost Management Query (api-version 2023-11-01, ActualCost, MonthToDate, by ResourceGroupName; PreTaxCost fallback; same-endpoint paging; one short 429 retry). Host `azureSubscription()` resolves the masked linked subscription through `listCloudAccounts`. Matched to an architecture only by literal resource group names; compared with the Azure share of the estimate for the same days. Memory only, 1 h.
- Not done: AWS Cost Explorer / Google billing export; canvas badges show "No price"/partial for lines priced in another currency (no conversion there); ECB and Cost Management live calls are untested (both hosts blocked in the cloud container).
- Tests: `test/deployedBaseline.test.ts`, `finopsUsage.test.ts`, `finopsFx.test.ts`, `finopsBilling.test.ts`, studio `costBadges.test.ts`. Screenshots: project files `finops/gaps/`. Checklist steps 45-60 in project files `finops/TEST-CHECKLIST.md`.

### Deployment Center review aids (14 December pm, branch `claude/project-thread-guyxdz`)

Researched HCP Terraform (run pipeline, structured plan), Spacelift/env0 (approval policies, cost in the run), Pulumi and Argo CD (dependency impact). Added, using only plan and design data:
- `deploymentCenterModel.ts`: `planCheck` (engine summary vs listed operations), `riskyChanges` / `reviewGate` (each replace/delete marked reviewed before Deploy; destroy plans keep their own flow), `runStats` (recorded runs only).
- `deployPlanModel.ts`: `riskImpact` (transitive design dependents of each replaced/destroyed resource; `untouched` = not in this plan). `PlanGraphPage` gains `check`, `review`, `impact`, `stats`.
- `extension.ts`: `deployAcks` bound to the plan id, `onDeployAck` from both webviews (`{type:'ack', value, on}`), `canApprove` and the `confirm` action both enforce the gate; sidebar state carries `acknowledged`, `impact`, `cost` (same-revision FinOps only).
- Sidebar (`deploymentCenterHtml.ts`) and Studio (`DeployPlanApp.tsx` Review drawer, inspector toggle, Run facts). Screenshots: project files `deployment-center/review/`. Checklist steps 48-53.

### FinOps currencies, responsive dashboard, number checks (14 December pm, branch `claude/project-thread-guyxdz`)

- `src/pricing/azureRetailPrices.ts`: `SUPPORTED_PRICE_CURRENCIES` is now the 17 Azure Retail Prices currencies (+ `PRICE_CURRENCY_NAMES`); used by the FinOps menu, `cloudforge.pricing.currency` enum and the VM picker. Google takes any ISO code; AWS stays USD (separate total).
- `money()` uses each currency's own minor digits (JPY/KRW whole units).
- Bug fixed in `totalsOf`: services were keyed by name only, so AKS node pools ("Virtual Machines" under Containers) merged with Compute VMs and the outer donut ring overran its category. Now keyed by category + service; categories sorted largest first.
- `reconcile()` in `html.ts` re-adds priced lines per currency and checks categories/services; shown as a footer row under Line items.
- Layout: body up to 2400 px, donut scales with its column (`clamp(240px, 30vw, 520px)`), new "By service" bars, details panels auto-fit. Screenshots: project files `finops/responsive/`.

### Resource form layout pass (14 December, branch `claude/project-thread-guyxdz`)

- `studio/src/ResourceFields.tsx`: Basics "Required X of Y" is now a compact pill with a progress track (`.required-progress`, jumps to the next empty required field, says "Required done" when complete). Missing required blocks show a warning callout (`.required-block-callout`) with an "Add <block>" button instead of a disabled-looking text button.
- `studio/src/editor-refinement.css` (end of file): Name field aligned to the section edge (14 px in the inspector, 0 in Configure), "Review Terraform" no longer wraps, Configure columns give parameters more room (code max 38vw, params min 420 px), Value/Variable toggle is a light pill.
- Screenshots before/after: project files `forms/`. Studio 572 pass, tsc clean.

### Codex carry: palette, regions and forms (14 December, branch `claude/project-thread-guyxdz`)

Carried from Codex's uncommitted worktree `C:\Users\dalep\.codex\worktrees\d3f9\CloudForge-Code` (pushed as-is to `claude/project-thread-0pwmil` ef32c20). Taken: resource palette per downloaded schema, per-architecture region defaults and library provider in view state, deferred catalogue/icon loading with shared in-flight reads, form field distinctions (cloud names, block labels, expressions), Check live regions (desktop side), and `invalidateOfferings` replacing `clearLiveOfferings`. Left out: the duplicate in-canvas Deployment Centre from 0pwmil (Dale chose the Deployment Studio on 13 Dec). **Check live needs the backend `listLiveCloudRegions` method, which is still uncommitted in Codex's backend worktree (`inputs-d3f9`, base f6256227).** Until that lands, Check live falls back to the offline list and says the lookup failed. Codex's notes follow.

#### Native SDK region discovery — 14 December 2026

Codex coordinated the same two codex/build-20261213 worktrees listed below. Desktop base 6012865b7945e43603e6358808899afb250f3b67 includes the pending merge in the working files. Backend base f6256227c0a86836806f92a5f35eeeaba11f5485 has uncommitted protocol 1, Cargo, credentials and test changes. The native SDK request is listLiveCloudRegions. The offline listCloudRegions contract remains read-only and unchanged.

Studio's Default region control offers **Check live** in an open architecture. Explicit provider changes and linked account changes request live regions. The native Rust clients use Azure Resource Manager subscription locations with a linked app and stored secret, AWS Account ListRegions with a named SDK profile and Google Compute Regions with a matching service account or Application Default Credentials. Browser sign-in alone does not supply an Azure app credential. No CLI region lookup runs. Projects without SDK access can use the labelled offline picker. Reported regions do not guarantee that a SKU is available.

The broker restricts input to workspace and provider. The extension and canvas invalidate stale responses after account changes. Studio keeps the saved default marked unavailable if it cannot be used in the new account. Cloud Ops clears affected inventories and quotas. Existing explicit resource and SKU lookups retain their own adapters and permissions. The provider catalogue still comes from Terraform schemas.

Verification passed for the extension and Studio TypeScript checks, production browser preview, 576 Studio tests including the bundled broker and panel race tests, 395 extension tests, and 406 Rust tests. The manual Rust graph benchmark was ignored. Native SDK tests use loopback HTTP fixtures with synthetic credentials. Browser tests use simulated host messages. No customer account, infrastructure change or signed installer was exercised. The new recovery copies are under C:/Users/dalep/.codex/cloudforge-source-20261214/native-regions. Keep packaging paused pending storage recovery and verify with real linked accounts in a trusted desktop before release.

#### Studio integration and provider audit — 14 December 2026

Codex coordinated both codex/build-20261213 branches. Desktop C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code is at 6012865b7945e43603e6358808899afb250f3b67 with d4da431af24e resolved in source. The merge index on Z remains pending. Backend C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend is at f6256227c0a86836806f92a5f35eeeaba11f5485. Both desktop deployment views use the protocol 1 cursor stream. The service includes duplicate declaration diagnostics and a corrected Windows path fixture in service/src/deploy.rs that verifies diagnostic redaction.

Both TypeScript checks passed. Studio passed 573 tests, the extension passed 394 and the service passed 402 with the manual graph performance test ignored. Windows reported disk and NTFS delayed write failures on Z during release compilation and dependency installation. The user paused packaging. No new installer was published. Leave Z:/CFStage/CloudForgeSetup-x64.exe untouched. Recovery patches in C:/Users/dalep/.codex/cloudforge-source-20261214 target desktop 75e3464714327192e947456a31dcd92e557db779 and Backend 45c4f18942b5f9a484463d0864330287569bc415. Once storage is stable, check both repositories and finish the desktop merge. When packaging resumes, rebuild both components cleanly under Z:/CFStage.

##### Findings and changes

- The fixed resource palette mixed downloaded schemas with bundled types. The canvas host, service adapters, catalogue and ResourceCatalogue now replace inventory across tabs, list downloaded AzureRM, AWS and Google schemas separately from bundled options and filter resource types by the newest downloaded schema. Switching changes the library and module context. Existing blocks, cloud accounts, provider constraints and lock files stay unchanged. Other providers still require code.
- Placement used a different list from the default region picker. The fixture helpers, service adapter, Terraform projection, App and view state now retain explicit region defaults and provider choices per architecture. Azure uses an unambiguous project region or asks for a choice. A parent region takes priority. The service call has no account scope, so the UI identifies offline regions. No subscription availability check was added.
- The Azure sample preview loaded 5,078,393 fewer bytes of JSON after deferring the other catalogues and icon index. The extension shares in-flight catalogue reads. Desktop startup was not benchmarked.
- ResourceFields, SchemaField and ConfiguredValue distinguish cloud names, block labels and expressions. Panel widths are unchanged.
- The production browser preview passed simulated host checks at 1360×820 and 1040×700. Tested schema replacement, cloud switching, architecture isolation, reopening, adding an Azure resource group and switching between the form and generated HCL containing swedencentral. No live account or apply was used.

#### Studio checkbox alignment — 13 December 2026

### FinOps architecture switcher (14 December, branch `claude/project-thread-guyxdz`)

Dale: "an architecture context switcher tab to switch between architectures".
- Dashboard header has architecture tabs (from the project's architecture list) plus "All architectures". The violet dot marks the one open on the canvas; each tab shows its known monthly total, with "+" when part is not estimated.
- Each architecture is estimated from its own saved files (`readArchitecture` for the revision, then `readResourceValues`), cached per architecture, revision, currency and AWS region (`src/finops/view.ts`). Background reads are quiet: a failure shows "Could not estimate" in the switcher.
- "All architectures" (`projectOverview` in `model.ts`): totals per currency only (never summed across currencies), coverage across the project, and an "At least this much" note while any resource or architecture is not estimated. Rows sort by cost with a share and a "+ USD" pill for other currencies.
- Showing a resource from another architecture opens that architecture's canvas first. The sidebar and the Deployment Studio still follow the open architecture.

### Restore layout fix, restore dialog and violet tabs (14 December, branch `claude/project-thread-guyxdz`)

Dale restored the revision recorded at a template import and every template resource ended up outside its resource group, VNet and subnet boxes.
- Cause, found from his history store: "Added a template" was recorded 0.8 s after the import with the canvas from *before* the template; the placed layout only arrived in the next revision ("Changed the canvas layout"). `ChangeRecorder.schedule()` reset the import's 12 s layout wait to the 0.7 s of the service save that follows an import. Fixed with `Pending.layoutDue`: a later write never shortens an import or canvas-made write's wait for its layout. Test in `test/restoreCenter.test.ts`.
- Restore now reads the restored files before it reopens the canvas (`restoreCenterPanel.apply`), so resources the restore brings back take their saved place instead of being laid out as new against the old graph.
- The host view-state sanitiser dropped `layoutOrigin` and every `data.` address (the address pattern had no `data.` prefix), so data sources lost their saved box. Both are kept now, and `layoutOrigin` is part of the history canvas document and restorable keys.
- Revisions recorded before this fix can still hold the pre-template canvas. Restoring the "Changed the canvas layout" revision after an import (Canvas only is enough) puts the layout back.
- The Studio restore dialog was rebuilt on the shared dialog header/body/footer: scope cards, a warning when files are removed, file rows with Add/Rewrite/Remove badges and line counts.
- Icon standard (see AGENTS.md): Deployment Studio, Cost estimate and Provider Library tabs use violet `-purple.svg` marks; activity bar marks are cropped square to the glyph.

### FinOps refinement (14 December, branch `claude/project-thread-guyxdz`)

Dale: "well integrated with architecture cost and gives true representation".
- `finops/inputs.ts`: each input has a deploy `scope` (module, resource group by reference or literal name, AWS VPC directly or through its subnet, Google project, else provider account).
- `finops/model.ts`: lines carry `scope`; `scopeTotals`, `unpricedReasons`, `costByAddress` (one currency, never mixed; partial when any part is unpriced).
- `finops/html.ts`: dashboard hero "Known monthly cost" + coverage bar + "At least this much" note; "By where it deploys"; "Not in the total" by reason; friendly names; click any resource to reveal it on the canvas (`reveal` → `host.revealAddress` → `cloudforge.revealNodeInCanvas`). Sidebar matches.
- `activateFinOps` now returns a `FinOpsService` (`latest`, `ensure`, `onDidChange`). After a plan, the Deployment Studio asks for an estimate and shows `planCost` (deployPlanModel): what the plan creates per month, changes, destroys; and "List price" per resource. Shown only when the estimate's source revision matches the open architecture.
- Screenshots: project files `finops/refined/`. Checklist steps 25-30.
## Bug and upgrade pass — 14 December 2026

Branch `claude/project-thread-do628f` (cloudforge-code, off main `75e34647`), paired with cloudforge-backend `claude/project-thread-do628f` (PR #40). Explored with grep/git in a cloud container; CodeGraph is only on Dale's PC.

- **Validate and Plan recover a stale canvas like saves do** (open gap from the 25 Nov Rust spec checklist, section 8). `runArchitectureEngineValidate` and `runArchitectureEnginePlan` in `src/extension.ts` now go through `callWritable`, so a `SCOPE_DENIED` after the service reconnected maps the canvas to the architecture's new ids, selects it and retries once. If that still fails, the message says to reopen the architecture instead of "could not complete".
- **Deployment Center Plan asks for a variables file** (gap noted on PR #75). `src/deploy/varFileChoice.ts` lists the architecture folder's `.tfvars` / `.tfvars.json` files, minus the auto-loaded ones (`terraform.tfvars`, `*.auto.tfvars`). With none, Plan runs as before. With some, a picker offers "No extra variables file" first and preselects the last choice (workspaceState `cloudforge.deploy.varFile.<architecture name>`). Dismissing the picker cancels the plan. Studio's own Deploy button already passed a file and is unchanged.
- Backend PR #40: the 4 `project_secrets` test failures seen on Windows were parallel tests racing on `CLOUDFORGE_SERVICE_DATA_DIR`; a shared test-only lock fixes them.
- Checks (Linux): extension `tsc --noEmit` clean; `node --test extensions/cloudforge/test/*.test.ts` 393 pass, 0 fail (new `varFileChoice.test.ts`). Backend `cargo clippy --tests --target x86_64-pc-windows-gnu` clean. Not run: Windows `cargo test`, the built app.
- **Deployment log redaction** (`src/deploy/deployObservability.ts` `redact`): values in quotes with spaces (`password = "a b"`, `sas='a b'`), JSON keys (`{"client_secret":"x"}`, which is how raw log lines are written) and quoted values escaped inside JSON text were not masked, so part or all of a secret reached the console, raw log and run export. Fixed with tests. Note: stored run history (workspaceState, newest 300 events) keeps events as the service sent them, not passed through `redact`.
- PR tidy-up (Dale chose on 14 Dec): closed code #64, #66 and backend #34, #35 as superseded; merged main `75e34647` into #70 (`9804440d`, conflicts kept both sides: sketches/setup beside `adoptProject`, `runHostAction` keeps `varFile`) and #71 (`282cab1b`, clean). Both: extension tsc clean and tests pass; Studio tsc clean, Studio 570 (#70) / 566 (#71) pass. #70, #71 and this PR merge together with only a HANDOFF.md conflict.
- Branches with commits not on main (14 Dec, left alone; ahead/behind main):
  - cloudforge-code: `claude/flush-view-state-on-close` (1/149), `claude/layout-survives-reconnect-1796599800` (2/201), `claude/merge-editable-forms-final` (2/109), `claude/merge-yellowtail` (1/394), `claude/new-project-plus` (4/187), `claude/project-thread-0pwmil` (8/7), `claude/project-thread-7ls60b` (6/405), `claude/project-thread-do628f` (2/0), `claude/project-thread-epgf04` (1/30), `claude/project-thread-gqeq3v` (8/99), `claude/project-thread-guyxdz` (7/0), `claude/project-thread-jaxrcu` (10/99), `claude/project-thread-m6m9oi` (3/110), `claude/project-thread-tvkh1z` (2/0), `claude/project-thread-x4fucq` (17/144), `claude/project-thread-xbfneh` (2/0), `claude/reopen-nesting-layout-1796569343` (5/231), `claude/stable-canvas-layout-1796595592` (1/220), `codex/studio-performance` (14/272), `fxrazor-small-incremental-improvement` (1/353), `fxrazor/broker-window-reload` (1/760), `integrate/2026-12-08` (4/99)
  - cloudforge-backend: `claude/architecture-folder-name-1796656707` (1/34), `claude/editor-save-history` (2/23), `claude/live-sync-rollback-1796568794` (1/73), `claude/pending-handoff-docs` (1/312), `claude/project-thread-0pwmil` (3/10), `claude/project-thread-7ls60b` (4/129), `claude/project-thread-96auw9` (1/14), `claude/project-thread-do628f` (1/0), `claude/project-thread-gqeq3v` (2/15), `claude/stable-project-ids` (2/45), `between` ({"message":"No/common), `integrate/2026-12-08` (1/15)
- 66 fully merged branches: Dale approved deletion; this session cannot delete refs, so the commands are in project files `bug-pass-2026-12-14/delete-merged-branches.ps1` (SHAs in `MERGED-BRANCHES.md`).
- Still open: PR #77 (FinOps/Deployment, awaiting Dale's review), #70 and #71 (Windows test), backend #38 (Windows cargo test). Upgrades still to do: AWS/Google prices in the SDK pickers, cancel during apply, live regions (`listLiveCloudRegions` only exists in Codex's uncommitted backend worktree), KQL (on hold).
## Start flow: Quick sketch, New project setup page, Documents\CloudForge default — 8 December 2026

- **Branch:** `claude/project-thread-xbfneh` on `fXrazor/cloudforge-code`, from `main` `0b6741e9`. Desktop only; no Rust or protocol change (the broker still never takes a path from the extension). Plan: Claude Doc "CloudForge: starting from scratch, quick sketches and design gaps"; Dale chose "Start flow first".
- **What changed:**
  - **Quick sketches kept by the host (`src/sketches/sketchStore.ts`):** one JSON file per sketch in `<globalStorage>/sketches/<id>.json`, write-then-rename, 8 MB cap, 200 sketches, auto-named "Sketch, 8 Dec 20:41", rename, Delete moves to a Deleted list purged after 30 days, "moved to <project>" note once saved into a project. Replaces the single localStorage slot (`startCanvasDraft.ts`); a drawing left there is recovered once and becomes a sketch. The sketch open when the canvas closed reopens next time (`cloudforge.openSketchId` in globalState).
  - **Canvas protocol (`canvas/protocol.ts`, `canvasPanel.ts`):** `sketchSave/Open/Rename/Delete/Restore/Close`, `createProjectFromSetup` (validated: Windows folder name, `location` is `documents` or `choose`, files via the save-all validator), host → webview `sketchList`, `sketchSaved`, `sketchSaveFailed`, `sketchLoaded`, `startIntent`, `projectSetupResult`. `CloudForgeCanvasTabs.startWith('newProject' | 'newSketch')`.
  - **Studio:** new `StartScreen` (Quick sketch / New project cards, Open project folder, Recent sketches, Deleted list with Restore), `SketchBar` (name, "Saved on this computer HH:MM", Make it a project or Save to <project>, back to start), `NewProjectDialog` (name, Documents › CloudForge or another folder, folder preview, start from This sketch / Blank / Template / Existing Terraform, optional cloud with versions.tf + providers.tf + variables.tf from `quickSketch.ts`, "How your work is kept"). Save on a sketch with no project opens the setup page.
  - **Commands:** `cloudforge.createProject` opens the setup page (old input-box flow kept as `cloudforge.createProjectQuick`); new `cloudforge.newSketch`.
  - **Controller (`project/controller.ts`):** `createProjectFromSetup` asks the window choice first, then creates; `PendingNewProject.then` (`template` opens the Template Library, `existing` offers folder / clone / bundle) and `starterFiles`; a sketch of drawings only carries its layout with no files; one-time "saved in <folder>" notification with Open Folder.
  - **Broker (`src/vs/code/electron-main/cloudForgeServiceChannel.ts`, `app.ts`):** `createProject` accepts `location: 'documents'`; the broker creates `Documents\CloudForge` (Electron `app.getPath('documents')`) and uses it as the parent without a picker, falling back to the picker if it cannot. Any other location value is refused.
- **Checks run here (Linux cloud container):** Studio `tsc --noEmit` clean; Studio tests 518/518 (+4 new in `quickSketch.test.ts`); Studio `node build.ts` clean; extension `tsc -p extensions/cloudforge --noEmit` clean; extension tests 329 pass / 0 fail (new `sketchStore.test.ts` 7, `quickSketchProtocol.test.ts` 2). Broker unit tests (`cloudForgeServiceChannel.test.ts`, 2 new) were written but **not run** here (no Code OSS node_modules/Electron); run them on Windows.
- **Known limits:** pen (ink) strokes are not carried from a sketch into a project (template layouts skip ink, as before). Two windows editing the same sketch: last save wins. The setup page's "How your work is kept" text does not mention the unsaved-canvas backup because that lands with Restore Center (PR #69); add a line when it merges.
- **Rebased 13 Dec 2026** onto main `e42eba9a` (after Restore Center #69, forms and provider work). Conflicts in `extension.ts`, `canvasPanel.ts`, `App.tsx`, Studio `package.json` kept both sides: canvas backups and sketches share one `CloudForgeCanvasTabs` host.
- **Next:** Windows test with `/mnt/project-files/start-flow/TEST-CHECKLIST.md`, then gaps 1 and 2 from the plan (quick add, cloud-neutral blocks).

## FinOps cost estimate (activity bar + dashboard tab) — 13 December 2026

Installer Z:\CFStage\CloudForgeSetup-x64.exe (342,307,522 bytes, also at C:\CFStage), SHA-256 866f8189b9267ec7816dafc78727a351ad882cdbca9d825fb0fdaaa353b8ccd9. Desktop e1d3be20a235add3b7e50ffcee008be481424a46 (main after PR #80), staged in C:\CFStage\code-e1d3be20. Service c685007e119f85bc39addae53771ee37c950ab9b, protocol 1, x64, unsigned, 27,812,352 bytes, SHA-256 aa83908a310d28f8d1843fa5c977af6eb6d5e9c71b5ce807331a277f408b7520. Built on C: (Z: had disk errors) with a clean CARGO_HOME and target dir; bundled js-debug 1.140.1, JSON Crack 5.1.0 and cloudforge. Packaging gates passed. Not installed; installed smoke test not run. Logs: C:\CFStage\svc-c685007-release.log, code-e1d3be20-install.log, code-e1d3be20-package.log. The previous Z: installer was kept at C:\CFStage\previous-installer-20261214\ (SHA-256 763d68bf…).

## Canvas cost badges

Opening the Cost view puts the catalogue monthly estimate in the inspector, not on the canvas. The architecture list shows the amount on each priced resource, and the open resource shows it under its name. Free and unpriced resources stay blank. The amount is the same estimate as the FinOps center, in the selected currency only, and it says it is not a bill. Switching architecture clears the amounts until that architecture is estimated. Observed billing, usage estimates, the plan-review delta, and currency conversion are still open.

Not clicked through. The studio webview has to be rebuilt before a running window shows the amounts.

## Issues linked to resources and form fields — 14 December 2026

Branch `claude/project-thread-zcoafn` (cloudforge-code), from main `192d4288`. Dale asked for issues in the VS Code panel to match the resource they are about, and for a click on an issue to show the form field, with a red dot next to it.

- Problems panel: every CloudForge row now has a code that names the resource and field (`azurerm_subnet.app › address_prefixes`). The code is a link: clicking it opens Studio on that resource's form, scrolls to the field and outlines it briefly. The same action is a quick fix (Ctrl+. on the line in the .tf file: "Show address_prefixes in the Studio form"). Canvas checks send their field path to the host (`canvasChecks` finding `path`, validated, max 256). Graph diagnostics find their resource by file and line (the last block starting on or before the line); CLI validate diagnostics by address, then by file and line. Pure helpers: `extensions/cloudforge/src/canvas/issueLinks.ts` (+ `test/issueLinks.test.ts`). Command `cloudforge.showIssueInStudio` (args: architectureId, resourceId, fieldPath?), not in the palette.
- Host to Studio: `selectNode` takes an optional `fieldPath`; Studio opens the form and runs the existing `focusResourceField`.
- Studio form: a dot after the label of each field with an open check (red error, amber warning), with the messages as its accessible name and tooltip. A block heading gets the dot when a field inside it has one, so a collapsed block still shows it. `studio/src/fieldIssues.ts` (+ test), `FieldIssueMarker.tsx`, context provided around `ResourceFields` in `App.tsx`.
- Studio Issues panel: inside Errors and Warnings, issues are grouped under a heading per resource with a count. Each card is titled with the field it is about.
- Code OSS core (2 lines): Problems hover on a `command:` code link shows its label, not the encoded command (`markersTable.ts`, `markersTreeViewer.ts`).
- Checks (Linux container): Studio `tsc --noEmit` clean, Studio `pnpm test` 569/569; extension `tsc --noEmit` clean, extension `node --test test/*.test.ts` 395 pass, 1 skipped. Code OSS core not compiled here. Not clicked through in the Windows app.
- Overlaps: PR #77 touches `SchemaField.tsx`, `ResourceFields.tsx`, `App.tsx`, `styles.css`; whichever merges second may need a small conflict fix at the field label line.
- Not done: draft resources with no .tf file still have no Problems row (VS Code needs a file); issues of another architecture say "open this architecture" instead of switching to it.

## Deployment scope audit · 14 December 2026

Codex owns integration on `codex/build-20261213`. Desktop `C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code` at `c417c3d269352c3c83b58517c0ed5c86aecf46b3` owns the audit, capability map, two review specs, and desktop handoff. Backend `C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend` at `a13cf00d3a51dc2226600401a03eadcd9d1dfb1e` owns this service boundary and backend handoff. Only documentation changed. No protocol, runtime, merge or installer change in this audit.

[Deployment audit](docs/cloudforge/deployment-scope-audit.md) · [Approved order and review documents](spec/capability-map.md#deployment-targets-and-state-safety)

Current Stage 15 runs one writable architecture per window service. Stage 13 has an approved design and fixture baseline only. Before resuming `tasks/plan.md` in Backend, reconcile effective provider/alias selection, omitted input review fields in the Stage 15 table, ordered file precedence in Stage 13, and physical state ownership. A label or selected tfvars file cannot isolate a deployment.

36 desktop tests and the protocol fixture checker passed. Disposable probes on Terraform 1.15.8 and OpenTofu 1.13.9 reproduced a missing linked alias in review and file precedence over an environment binding. Local default, custom path and qa workspace plans reached ready, stale input and declared S3 cases were rejected. The debug service carried stamp `7ddaee2b4deaeb7056c0d081da8afc3b6b02999c`. No cloud execution, apply or cross-window recovery testing. Local evidence in `C:/Users/dalep/.codex/cloudforge-source-20261214/deployment-audit`.

Integration included desktop main `23b9d706587d` and backend main `50db06c`. Both handoff histories were retained. Fresh checks passed for 398 extension tests with paired fixtures, 577 Studio tests, Studio typechecking, the backend protocol fixture checker, document links and Git whitespace. No new installer or live deployment.

The owner approved the map and both desktop specifications on 14 December 2026. Implement `spec/SPEC-deployment-targets.md` first, then `spec/SPEC-deployment-state-safety.md`. The next agent owns implementation planning and verification across both worktrees. Plan review and any required protocol or durable storage approval remain open. Shared orchestration and architecture batches are deferred.

[Copy the handoff prompt for the implementation agent](docs/cloudforge/deployment-safety-agent-prompt.md). Start from the current `main` of both repositories. The worktree paths and revisions above identify the audit baseline. Local probe scripts are optional.

## Azure subscription switching and Studio handoff — 14 December 2026

Codex integrated the desktop and Rust service on codex/build-20261213 for local main. The paired source commits are ec0111e24918ab3eb5164e2d0c843a8acb97527d in CloudForge-Code and 7d87263467bfc95ca3706def26e8d900a343b7d3 in CloudForge-Backend. They include desktop upstream 57a7d278eb30 and backend upstream 90a74cb. The previous merge conflicts are resolved. Protocol 1 adds the signInRequired status to listLiveCloudRegions.

### Using Azure in Studio

Open a trusted project and an architecture, choose Azure in Resources, then choose **Subscription…**. Select a subscription from the native picker. This changes the project's default Azure deployment target. Sign in with `az login` first if needed. For a user account, no app registration or client secret is required. The subscription picker does not change the Azure CLI global default. Use **Check live** or **Refresh** to retry.

- Desktop ownership covers the Studio catalogue, webview protocol, extension command routing, account picker, stale inventory handling and broker tests. The selected subscription's name replaces the old label. Studio cannot supply a subscription ID or command.
- Rust ownership covers service/src/credentials/live_regions.rs, service/src/main.rs, the Cargo manifest and lock, and docs/protocol/cloudforge-service-v1.md. The pinned Azure Resource Manager client receives a request-scoped TokenCredential. The guarded CLI obtains a short-lived ARM token for the chosen subscription. Rust checks tenant, subscription, token type and expiry before the native SDK requests locations. Explicit service-principal links retain their own credentials. The token never goes to Studio.
- The integration also includes provider-aware catalogues, region defaults, deployment events and both deployment views, Restore Center, FinOps and the Terraform review fix. Existing SKU and inventory actions remain separate from region discovery.

### Verification and next action

Both TypeScript checks, the production Studio preview build, 577 Studio tests, 396 extension tests and 408 Rust tests passed. One manual Rust graph benchmark was ignored. Native SDK HTTP fixtures tested two subscriptions and rejected mismatched or expired session tokens. Browser checks exercised the subscription button, unavailable regions, expired sign-in guidance and provider switching with a simulated host. No real Azure credentials, deployment, installed desktop or installer were used for these checks.

Before release, verify the signed-in workflow against two authorized Azure subscriptions in a trusted desktop, including the unchanged global default. Packaging remains paused after earlier disk errors. Leave E:/CFStage/CloudForgeSetup-x64.exe untouched. The source recovery folder is C:/Users/dalep/.codex/cloudforge-source-20261214/azure-session. Desktop integration checkout is C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code. Backend integration checkout is C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend.

## Windows Verification of Merged Main (PRs #74–#76) & ID-Multiplexed Electron-Main Broker — 14 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail` (`main`, off `75e346471432`), paired with `cloudforge-backend` `main` (off `90a74cb`). Zero overlap with open PRs (#70, #71, #77, #78).
- **Task 1 — Full Windows Verification of Merged `main` (`75e346471432`):**
  - Extension tests (`node --experimental-strip-types --test extensions/cloudforge/test/*.test.ts`): **391/391 passed** (0 failed, 0 skipped).
  - Studio tests (`npm --prefix extensions/cloudforge/studio test`): **566/566 passed** (0 failed, 0 skipped).
  - Extension `tsc --noEmit`, Studio `tsc --noEmit`, and Studio bundle build (`node build.ts`, including Deployment Studio `deploy-plan.js/.css`): **0 errors**.
- **Task 2B — ID-Multiplexed Electron-Main Broker (Eliminating Head-of-Line Blocking):**
  - `src/vs/code/electron-main/cloudForgeService.ts`: Kept synchronous `initialize` handshake, then replaced head-of-line FIFO `requestQueue` with a continuous response pump (`pumpResponses`) + `pendingRequests: Map<string, PendingRpc>` (cap 64 → `LIMIT_EXCEEDED`) + bounded `timedOutRequestIds` (cap 128) + bounded `CloudForgeResponseReader` queue (cap 192) for coalesced multi-frame stdout chunks. Single-request `REQUEST_TIMEOUT` now isolates and rejects only that caller without killing the service; malformed envelopes or unknown IDs still fail-closed (`INVALID_RPC_RESPONSE` + stop).
  - `src/vs/code/test/electron-main/cloudForgeService.test.ts`: Added 7 concurrency/timeout/isolation tests (out-of-order replies, coalesced chunks, timeout isolation + late reply ignore, unknown/malformed ID fail-closed, `LIMIT_EXCEEDED` cap, shutdown cleanup).
- **Checks run here (fresh):**
  - `tsc --noEmit -p src/tsconfig.json --incremental false` (`cloudForgeService*`): **0 errors**.
  - Mocha (`cloudForgeService.test.ts` via esbuild): **32/32 passed** (clean natural exit, zero leaked timers).
  - `node --experimental-strip-types --test extensions/cloudforge/test/cloudTerminal.test.ts`: **2/2 passed**.
- **Next:** Pair with Backend CLI worker pool on `main`; rebuild `E:\CFStage\CloudForgeSetup-x64.exe` when the user confirms (either now or after PRs #77/#78 merge).

## Template store folder (Q10)

Open templates folder now asks the service for the directory it already uses. `templateStorePath` returns `<service_data_dir>/templates` (created when missing) and the library opens that path. The extension does not guess the Rust cache path. If the running sidecar does not have the method, the button still opens the local data folder and says so. The library button says "Open templates folder".

Not clicked through. The installed sidecar does not include this method until the service is rebuilt.

## Save-hold and review fixes merged onto current main

`fXrazor/snipefish` was one commit ahead of an older main and far behind `origin/main` `75e346471432` (FinOps, Deployment Studio, live canvas sync). That commit is now merged in.

Current main already holds history and deploy while a canvas save is in flight (`bd6a0e7`). This merge keeps that, plus session steps, canvas backup, Deployment Studio, and FinOps. From the older branch it keeps two things main did not have: "Apply reviewed changes" follows the reviewed Terraform source and the editor text, not the architecture object (`extensions/cloudforge/studio/src/codeReview.ts`). The template library button says "Open data folder" and does not claim to open the service package store.

Checks this merge: extension `tsc --noEmit` clean, Studio `tsc --noEmit` clean, `codeReview.test.ts` passed. The full suites were not rerun. Not clicked through in the app.

Next code, in this order:

1. Template packages (Q10) still have no user-visible store. Do not guess the Rust cache path. Next step is a service method that returns the store path, or a chosen export folder.
2. FinOps still has no observed billing, no usage-based estimates, no plan-review cost delta, and no currency conversion. The catalogue estimate is shown in the inspector, not on the canvas.
3. Q15–Q18 stay manual: the caret case, a live save, a screen reader pass, and the Windows installer. The old Auto/Restricted check is stale. Main removed that sync mode.

## Earlier SDK checkpoint — superseded by Azure session support

Codex coordinated the same two codex/build-20261213 worktrees listed below. Desktop base 6012865b7945e43603e6358808899afb250f3b67 includes the pending merge in the working files. Backend base f6256227c0a86836806f92a5f35eeeaba11f5485 has uncommitted protocol 1, Cargo, credentials and test changes. The native SDK request is listLiveCloudRegions. The offline listCloudRegions contract remains read-only and unchanged.

Studio's Default region control offers **Check live** in an open architecture. Explicit provider changes and linked account changes request live regions. The native Rust clients use Azure Resource Manager subscription locations with a linked app and stored secret, AWS Account ListRegions with a named SDK profile and Google Compute Regions with a matching service account or Application Default Credentials. Browser sign-in alone does not supply an Azure app credential. No CLI region lookup runs. Projects without SDK access can use the labelled offline picker. Reported regions do not guarantee that a SKU is available.

The broker restricts input to workspace and provider. The extension and canvas invalidate stale responses after account changes. Studio keeps the saved default marked unavailable if it cannot be used in the new account. Cloud Ops clears affected inventories and quotas. Existing explicit resource and SKU lookups retain their own adapters and permissions. The provider catalogue still comes from Terraform schemas.

Verification passed for the extension and Studio TypeScript checks, production browser preview, 576 Studio tests including the bundled broker and panel race tests, 395 extension tests, and 406 Rust tests. The manual Rust graph benchmark was ignored. Native SDK tests use loopback HTTP fixtures with synthetic credentials. Browser tests use simulated host messages. No customer account, infrastructure change or signed installer was exercised. The new recovery copies are under C:/Users/dalep/.codex/cloudforge-source-20261214/native-regions. Keep packaging paused pending storage recovery and verify with real linked accounts in a trusted desktop before release.

## Earlier Studio integration and provider audit — merge now resolved

Codex coordinated both codex/build-20261213 branches. Desktop C:/Users/dalep/.codex/worktrees/d3f9/CloudForge-Code is at 6012865b7945e43603e6358808899afb250f3b67 with d4da431af24e resolved in source. The pending merge was completed on 14 December. Backend C:/Users/dalep/.codex/worktrees/inputs-d3f9/CloudForge-Backend is at f6256227c0a86836806f92a5f35eeeaba11f5485. Both desktop deployment views use the protocol 1 cursor stream. The service includes duplicate declaration diagnostics and a corrected Windows path fixture in service/src/deploy.rs that verifies diagnostic redaction.

Both TypeScript checks passed. Studio passed 573 tests, the extension passed 394 and the service passed 402 with the manual graph performance test ignored. Windows reported disk and NTFS delayed write failures on Z during release compilation and dependency installation. The user paused packaging. No new installer was published. Leave Z:/CFStage/CloudForgeSetup-x64.exe untouched. Recovery patches in C:/Users/dalep/.codex/cloudforge-source-20261214 target desktop 75e3464714327192e947456a31dcd92e557db779 and Backend 45c4f18942b5f9a484463d0864330287569bc415. When packaging resumes, rebuild both components cleanly under Z:/CFStage.

### Findings and changes

- The fixed resource palette mixed downloaded schemas with bundled types. The canvas host, service adapters, catalogue and ResourceCatalogue now replace inventory across tabs, list downloaded AzureRM, AWS and Google schemas separately from bundled options and filter resource types by the newest downloaded schema. Switching changes the library and module context. Existing blocks, cloud accounts, provider constraints and lock files stay unchanged. Other providers still require code.
- Placement used a different list from the default region picker. The fixture helpers, service adapter, Terraform projection, App and view state now retain explicit region defaults and provider choices per architecture. Azure uses an unambiguous project region or asks for a choice. A parent region takes priority. The service call has no account scope, so the UI identifies offline regions. No subscription availability check was added.
- The Azure sample preview loaded 5,078,393 fewer bytes of JSON after deferring the other catalogues and icon index. The extension shares in-flight catalogue reads. Desktop startup was not benchmarked.
- ResourceFields, SchemaField and ConfiguredValue distinguish cloud names, block labels and expressions. Panel widths are unchanged.
- The production browser preview passed simulated host checks at 1360×820 and 1040×700. Tested schema replacement, cloud switching, architecture isolation, reopening, adding an Azure resource group and switching between the form and generated HCL containing swedencentral. No live account or apply was used.

## Published Windows x64 Installer (`Z:\CFStage\CloudForgeSetup-x64.exe`) — 13 December 2026

- **Installer path (overwritten per user request):** `Z:\CFStage\CloudForgeSetup-x64.exe` (`338,585,358` bytes)
- **Installer SHA-256:** `5f5cbbd6bd2c279e315a20105ca8e5b431dc52f5659489e87a4ec7b6ed13c11c`
- **Desktop commit (`cloudforge-code:main`):** `ecbca87b88f404d665ff301358732066dd51e267` (`ecbca87b88f4`, staged in `Z:\CFStage\code-1c230e4`, log: `Z:\CFStage\code-ecbca87-package.log`)
- **Service commit (`cloudforge-backend:main`):** `45c4f18942b5f9a484463d0864330287569bc415` (`45c4f18`, protocol `cloudforge-service-v1` version `1`, x64, staged at `Z:\CFStage\service-45c4f18\cloudforge-service.exe`, `12,174,848` bytes, log: `Z:\CFStage\svc-45c4f18-release.log`)
- **Service SHA-256:** `196e4c0723c311b557f282ba2ce4545f7898e4cd751c422bfe75f230c63abf21`
- **Bundled extensions:** `ms-vscode.js-debug@1.140.1` (`7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`), `AykutSarac.jsoncrack-vscode@5.1.0` (`7c7bb618e8e7834b9674953206d1e44a1fcb94c10676e2c4ab97121342134753`), plus built-in `cloudforge`.
- **Includes:** All 13 Dec merged work — CF-SDK-002 (Phases 1–8), Existing Terraform / Brainboard ZIP Import, Same-Folder Adoption, Detection Fidelity, True ZIP Export, Guarded Init/tfvars (Slices 1–5), Studio inputs & form refinement, checkbox alignment, Restore Center, and 0.1.0 release identity.

## Studio checkbox alignment — 13 December 2026

Same desktop worktree and base revision as below. CSS only in `editor-refinement.css` and `cloudlab-layout.css`. Shared native choice sizing prevents the inspector and resource workspace text-field rules stretching checkboxes. Browser measurements on representative markup in light and dark at 320, 480 and 900 px confirmed 15 px squares and aligned labels. Built variable configurator checks confirmed three 15 px checkboxes at each width, Space and label toggling. Impeccable reported pre-existing policy status borders. No backend change. Next verify native high-DPI rendering in the paired desktop.

## Studio inputs and form refinement — 13 December 2026

Integration owner Codex. Desktop worktree `C:\Users\dalep\.codex\worktrees\d3f9\CloudForge-Code` on `codex/studio-inputs` based on `c9b96250a97709c3c0ae900e78e718869401578a`. Paired Rust checkout `C:\Users\dalep\.codex\worktrees\inputs-d3f9\CloudForge-Backend` on `codex/studio-inputs` at `9897393a47f38d8a59caf1e5bfd08796d6204bf8`. User approved the [map and five specs](spec/capability-map.md#studio-inputs-and-form-refinement), [plan](tasks/studio-inputs-plan.md), scoped protocol extension and implementation. Existing untracked directories left alone.

Desktop owns Studio forms, selection menu, variable source hydration, public file editor, SSH validation, extension host prompts and file watcher, deployment review, Electron broker and tests. Rust owns guarded input operations, local credentials and deployment invalidation. Pair these changes for any build. See [verification checklist](tasks/studio-inputs-todo.md).

Before integration, checks passed with pinned toolchain, Studio build and type check, 544 Studio tests, extension type check and 347 host tests (one skipped). Bundled Electron validator smoke accepted the six operations and rejected a path escape. Impeccable changed-file scan returned no findings. Browser test used built Studio, a test webview transport and real debug service on disposable roots. Verified declaration creation, refresh without duplicates, external declaration, file load, reviewed update, clean reload and conflicting draft preservation. Checked variable panel widths 320, 480 and 900 px and light/dark renders. The Rust suite passed 382 tests, one ignored, with isolated data. Both local engines reached ready with synthetic protected input and no resource changes. Rotation invalidated the prior review.

Next verify in a full Code OSS window with the paired service, including native dialogs, canvas keyboard placement, 200% zoom and project switching. No package, installer, live deployment or apply. JSON assignments are read-only. Managed deployment includes the selected custom variable file. Architecture bindings are reserved for deployment plans. Complex expressions remain in source. Base IDs are not release hashes.

Integration with current main preserved live schema hydration, region handling, project secrets and custom variable file selection. The deployment review includes the selected file and project bindings. Desktop checks passed with 556 Studio tests and 356 extension tests, one skipped, plus build, both type checks, broker validation and browser round trips with the debug service. Both local engines reached ready using prod.tfvars and a temporary project secret. Run merged Rust tests with isolated service data and one test thread because project secret tests share process environment.
## Deployment Center (rocket in the activity bar) — 13 December 2026

Branch `claude/project-thread-guyxdz` (cloudforge-code, off `main` `b9dff4b0`). Desktop only; the backend Stage 15 methods (`prepareDeployment`, `startDeployment`, `pollDeployment`) are unchanged. Stage 13 (app-scoped coordinator) is still not implemented; this view is list-first so it can move onto Stage 13's paged operations later.

- New activity bar container `cloudforge-deploy` with Dale's rocket (`resources/deploy/deploy-mark.svg`, viewBox cropped) and webview view `cloudforge.deploy` ("Deployments").
- Flow split in `extension.ts`: `planDeployment` (refresh plan with locking, kept for review) then `applyReviewedPlan` (native confirm in Electron main, apply, poll every 3 s). The view shows readiness (architecture, canvas saved, editors saved, linked account per cloud), the plan (Create/Update/Replace/Destroy tiles that filter, risk-first operation list with search, plan expiry countdown, destroy/replace warning), live per-resource progress, the result, and run history (last 30 per project in workspace state: counts, duration, engine, account display name; never the signed-in user or outputs). Destroy lives in a collapsed Danger zone.
- Command Palette Deploy/Destroy and the Studio Deploy tab still run plan + confirm in one go, and now report into the view.
- Files: `src/deploy/deploymentCenterModel.ts`, `deploymentCenterHtml.ts`, `deploymentCenterView.ts`, `test/deploymentCenter.test.ts`, `package.json`/`package.nls.json`, `extension.ts`.
- Checks (Linux container): extension `node --test test/*.test.ts` 357 pass, 1 skipped; extension `tsc --noEmit` clean. Not run in the Windows app. Test list: project files `deployment-center/TEST-CHECKLIST.md`.
- Next: Windows test; then Stage 13 coordinator (shared runs across windows, cursor-paged operations) when approved.


### Deployment Studio tab (same branch, 13 December evening)

Dale picked "add graph + steps" for the 1 Dec v5 mockup (copy in project files `deployment-center/mockups/`; written design in backend `docs/superpowers/specs/2026-12-01-app-scoped-run-orchestration-design.md`) and asked for his control-tower reference styling.
- `src/deploy/deployPlanModel.ts` (no `vscode`): `deploySteps` (Plan → Approve → Apply → Verify), `buildPlanGraph` (changed resources + direct neighbours from the architecture graph, dependencies left of dependents, longest-path layout, live status per resource, module/data resources listed but not drawn), `planTiles`, `runActivity` (only reported events, no made-up percentages).
- `studio/src/deployPlan/` React Flow page, built as a second Studio entry (`media/studio/deploy-plan.js/.css`, `studio/build.ts`). `src/deploy/deployPlanPanel.ts` opens it as the "Deployment Studio" editor tab; actions go back through the same guarded host flow as the sidebar.
- Sidebar: step bar and an "Open Deployment Studio" link; command `cloudforge.deploy.openPlanGraph` (view title button).
- Checks: extension 360 pass (1 skipped), tsc clean; Studio 545/545, Studio tsc clean, bundle built.

### Deployment Studio redesign (same branch, 13 December late)

Dale: "less cramped, better layout and visibility", circular nodes, blocks for what Terraform deploys into. Dale chose PR 75 + backend #39 over the PC branch `claude/project-thread-0pwmil` (not merged; its "Show in design", per-block progress, Collapse all and engine per-resource times were ported here).
- `deployPlanModel.ts`: default `groupBy: 'scope'`; lanes (`PlanLane`) for module / resource group, VPC, project (nearest container among dependencies; a tie stays in the provider lane) / provider account. Layout is lane-major, then barycenter sweeps inside each lane. ROW_HEIGHT 132, COLUMN_WIDTH 230, NODE_WIDTH 168.
- `studio/src/deployPlan/DeployPlanApp.tsx` + `deployPlan.css` rewritten: full-height graph, top bar, stage rail with counts, banner strip, floating toolbar, legend, inspector / history drawer, console dock. Readable-zoom fit (0.9 floor). Container-to-member edges hidden unless the container is selected.
- `onReveal` (panel message `reveal`) runs `cloudforge.revealNodeInCanvas`.
- Resource results may carry `elapsedSeconds`; `resourceTimings(events, resources)` fills gaps.
- Screenshots: project files `deployment-center/redesign/`. Checklist steps 32–34, 36, 46–47.

### Live observability (same branch, 13 December night)

Dale's "Advanced Deployment Centre and Real-Time Infrastructure Observability" brief. Findings, rules and gaps: `docs/cloudforge/deployment-observability.md`. Paired backend PR cloudforge-backend #39 (branch `claude/project-thread-guyxdz`): `pollDeployment` streams `apply -json` events with `afterSeq` / `nextSeq` / `cursorGap`.
- Electron main (`cloudForgeServiceChannel.ts`) allows `afterSeq` / `maxEvents` on `pollDeployment`.
- `src/deploy/deployObservability.ts` (no `vscode`): job status, stage timeline, resource timings, structured/raw/diagnostic log views, redaction, export. `deployment.ts` parses events. `deploymentCenterModel.ts`: history keeps events/operations for the 10 newest runs, Cancelled runs.
- `extension.ts`: `followDeployment` (2 s cursor polling, falls back without events on an older service), reconnect after reload (`cloudforge.deploy.active`), history view, export.
- `deployPlanModel.ts`: barycenter crossing reduction, group by module/service with collapse, `countCrossings`. Last step renamed Result (no post-apply verification exists).
- Studio page rebuilt: stage timeline, icons, inspector, console, history, minimap.
- Not done: cancel during apply, SDK enrichment adapter, durable runs across service restarts (Stage 13). Windows `cargo test` for #39 not run.

## Existing Terraform Import, Same-Folder Adoption, Brainboard ZIP, Detection Fidelity, ZIP Export & Guarded Init (Slices 1–5) — 13 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail` (`main`), paired with `cloudforge-backend` `main`. Protocol `cloudforge-service-v1` version `1` (additive).
- **What changed:**
  - **Slice 1 — Same-Folder Adoption & `Open Folder` Auto-Setup (`d799177cf30f`):** Allowlisted `adoptProject` across `cloudForgeService.ts`, `cloudForgeServiceChannel.ts` (trusted active-window scope or native folder picker), and `cloudForgeService.contribution.ts`. Added `cloudforge.adoptProject` command; `ProjectController.doConnect()` now detects Terraform (`.tf`/`.tf.json`/`.tofu`/`.tofu.json`) in raw folders and prompts **"Set Up Project & Open Canvas"**; `createProject()` on `ALREADY_EXISTS` offers 1-click adoption of the existing folder.
  - **Slice 2 — Generic / Brainboard `.zip` Import (`d799177cf30f`):** Allowlisted `importArchitectureFiles` (1..=256 files, <= 8 MiB total, Zip-Slip safe); added `readTerraformZipArchive` in `extensions/cloudforge/src/project/projectBundle.ts` auto-detecting `.cloudforge.zip` vs plain/Brainboard Terraform `.zip` (strips single wrapper dir, keeps nested modules & companion assets `.tftpl`/`.tpl`/`.sh`/`.ps1`/`.yaml`, separates `.tfvars` for opt-in, skips state/secret/metadata files).
  - **Slice 3 — Detection Engine & Canvas Fidelity (`9cfe4e8d8ee1`):** First-class `blockKind?: 'resource' | 'data'` in `studio/src/` (`model.ts`, `serviceAdapter.ts`, `resourceHierarchy.ts`, `resourceIdentity.ts`, `terraformProjection.ts`) so `data` sources keep their identity, never turn into container groups, and round-trip as `data` blocks; `dominantCloudProvider` inference + neutral icons for third-party providers (`random_*`, `tls_*`, `kubernetes_*`, `helm_*`, `cloudflare_*`); `liveSchemas` fallback hydration in `resourceValues.ts` for uncatalogued imported resources.
  - **Slice 4 — True ZIP Export (`d799177cf30f`):** Fixed `VisualTopbar.tsx` tooltip and updated `cloudforge.exportPortableBundle` with QuickPick for **Portable Terraform ZIP (`.zip`)**, **CloudForge Project ZIP (`.zip`)** (`includeCloudForgeProject: true`), and **Portable Terraform Folder**.
  - **Slice 5 — Guarded `Init Providers` & `.tfvars` Selection (`d799177cf30f`):** Allowlisted `runEngineInit` and optional `varFile` on `runEnginePlan` / `prepareDeployment`; added user-confirmed **Init Providers** button, optional `.tfvars` selector, linked-repo remediation guidance, and non-blocking heuristic warnings in `DeployPanel.tsx`.
- **Checks run here (fresh):**
  - Extension tests: **356/356 passed** (including IPC parity test & Brainboard/Zip-Slip tests).
  - Studio tests: **552/552 passed**.
  - `tsc --noEmit` (core `src/tsconfig.json` `cloudForgeService*`, extension, Studio): **0 errors**.
- **Next:** Stage a clean Windows x64 installer in `E:\CFStage` when the user confirms the destination.

## CF-SDK-002: Cloud Intelligence Optimisation, Unified Secret Management, Workflow Completion & Security Hardening — 13 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail` (`main`), paired with `cloudforge-backend` `main` (`fb7ce22` + handoff). Protocol `cloudforge-service-v1` version `1` (additive).
- **What changed (Phases 1–8):**
  - **Phase 1 (Audit) & Hotfix (`fc7a561b6d3`):** Audited all SDK, auth, secret, Studio, AI/MCP, and IPC paths; fixed missing 13 V4–V7 & `prepareCloudTerminal` RPCs in `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts` with a permanent Electron-main ↔ workbench bridge parity regression test in `extensions/cloudforge/test/cloudTerminal.test.ts`.
  - **Phase 2 (`0b6741e9ade` — Critical Security Remediation):** Sanitized `startCanvasDraft` via `exportableArchitecture` before `localStorage` write; expanded unanchored `isSensitiveProperty` + `liveSchemas` projection in `terraformProjection.ts` + Studio sensitive-field guard (`SchemaField.tsx`/`ResourceFields.tsx`, blocking plaintext literals from React state/undo history with 1-click `var.<name>` binding); switched MCP grant handoff from CLI `--grant` argv to `CLOUDFORGE_MCP_GRANT` env var (`mcpProvider.ts`); added outbound secret redaction to BYOK AI (`providerRuntime.ts`); aligned `storeCloudKey` 16 KiB limit in `cloudForgeServiceChannel.ts`.
  - **Phase 4 (`63f5dabf5d66` — Workflow, Account Linking, Caching & Schema Coverage):** Auto-load `listCloudAccounts` when opening Cloud Accounts for an unlinked provider with CLI found; added 1-click **`Link <CLI default>`** button on Cloud Ops cards, renamed `Sign In` → `CLI Sign-In`, and disambiguated `Cloud: Not linked` / `Cloud: CLI ready`; added `TimedCache<T>` (5 min SKUs / 60 s inventory & quotas, in-flight deduplication, generation invalidation) + Studio `clearLiveOfferings` invalidation + Request-ID race guards + per-field `skuQueries` + stale-region warnings + Cloud Ops `usedProviders` diff guard; preserved `writeOnly`, `optionalComputed`, and `deprecated` badges through `serviceAdapters.ts` → `SchemaField.tsx`; wired VMSS (`azurerm_*_virtual_machine_scale_set`) to `azureVmOfferings` & `azureVmImageOfferings`.
  - **Phases 3, 5, 6 & 7 (Unified Project Secrets, External Secrets & Security Diagnostics):** Allowlisted all 7 new Backend RPCs (`listProjectSecrets`, `saveProjectSecret`, `deleteProjectSecret`, `listAzureKeyVaults`, `listAzureKeyVaultSecrets`, `listAwsSecrets`, `listGcpSecrets`) across `cloudForgeService.ts`, `cloudForgeServiceChannel.ts`, and `cloudForgeService.contribution.ts`; added **Project Secrets (Encrypted Local Store)** card in Cloud Accounts using native `showInputBox({ password: true })` (plaintext never enters webview DOM); added metadata-only **Azure Key Vaults / AWS Secrets / GCP Secrets** tables with `Copy data` Terraform blocks in `CloudForge Cloud` bottom panel; added deterministic `CF-SEC-001`..`CF-SEC-010` secret-safety & multi-cloud posture checks in `studio/src/diagnostics.ts` (feeding existing `Checks & validation` tab & `Security` lens, zero redundant panels).
- **Checks run here (fresh):**
  - Extension tests (`node --experimental-strip-types --test extensions/cloudforge/test/*.test.ts`): **354/354 passed**.
  - Studio tests (`npm --prefix extensions/cloudforge/studio test`): **549/549 passed**.
  - `tsc --noEmit` (extension, Studio, and core `cloudForgeService*`): **0 errors**.
- **Remaining backlog / next action:** Optional async worker pool for slow CLI RPCs in Rust `main.rs`, provider-alias-aware Studio offerings, and clean Windows x64 installer packaging in `E:\CFStage` (confirm destination with user before building/overwriting).

## FinOps cost estimate (activity bar + dashboard tab) — 13 December 2026

Branch `claude/project-thread-guyxdz-finops` (cloudforge-code), stacked on PR #74 (`claude/project-thread-96auw9`, Azure VM prices in the picker). Dale asked for a Datadog/Cloudcraft-style cost center with a graph estimate and a price breakdown from the cloud price APIs. Layout Dale chose: sidebar summary in its own activity bar item (Dale's dollar-cycle icon) plus a full dashboard in an editor tab.
- Codex's cost-data contract carried from his local worktree (`98eb351`, `Z:/CloudForge-Code.worktrees/finops-cost-data-contracts`): `studio/src/costData.ts` + tests + fixtures (fixture SHA-256 match his record with CRLF). Every export from the estimate passes its strict parser (`test/finops.test.ts`).
- `extensions/cloudforge/src/finops/`: `inputs.ts` (reads `readResourceValues`: literals, variable defaults, resource group location, zone→region, count/for_each; redacted values never read), `rules.ts` (Azure/AWS/Google resource → priced components; usage-billed types are "Not estimated" with a reason, never zero), `sources.ts` (Azure Retail Prices, AWS Price List via `aws pricing get-products` with the linked profile, Google Cloud Billing Catalog via `gcloud auth print-access-token`), `engine.ts` (dedupe, 4 workers, 24 h price cache in global state), `model.ts` (per-currency totals, never summed across currencies; CSV export formula-safe), `records.ts` (contract `estimate` records + collection outcome), `html.ts` (sidebar + dashboard: category budget table, two-ring donut category/service, top resources, filterable line items, skeleton loading), `view.ts`.
- Commands `cloudforge.finops.openDashboard`, `.refresh`, `.clearPriceCache`; settings `cloudforge.pricing.aws`, `cloudforge.pricing.google`, `cloudforge.pricing.awsRegion` (plus #74's `currency`, `retailPrices`). Only catalogue queries leave the machine (service, SKU, region); no resource names, paths, credentials or billing data.
- Not done: observed/actual billing costs (Cost Management / CUR / BigQuery export), usage-based estimates (storage GB, egress, Log Analytics ingestion) need user-entered usage, Studio canvas cost badges per node, plan-review cost delta (`planReview.ts` still static rates), currency conversion (AWS is USD only; mixed currencies show separately). Live calls to the three price APIs not run here (prices.azure.com and cloudbilling blocked in the container).
- Checks (Linux container): extension `node --test test/*.test.ts` all pass (finops 10/10), extension tsc clean; Studio costData + vmPrices tests pass (full Studio suite needs its node_modules, not installed here).

## VM size list prices in the Studio picker — 13 December 2026

Branch `claude/project-thread-96auw9` (cloudforge-code, off `main` `b9dff4b035`). Dale asked for prices beside SKUs when choosing sizes (FinOps audit FO-01–03, regional and SKU-specific rates). Azure VMs first.
- `extensions/cloudforge/src/pricing/azureRetailPrices.ts`: reads the public Azure Retail Prices API for one region (`serviceName eq 'Virtual Machines'`, `priceType eq 'Consumption'`), all pages up to 25, next links only back to prices.azure.com, drops Spot/Low Priority/non-hourly meters, one Linux and one Windows rate per SKU (primary meter, then lowest). Amounts stay decimal strings. Failure gives `partial` or `unavailable`, never zero prices.
- Host: `loadAzureVmPrices` in `extension.ts` (in-flight dedupe, 24 h cache in global state keyed by region and currency, nothing in the project). Message `requestAzureVmPrices` → `azureVmPrices` (`protocol.ts`, `canvasPanel.ts`). Settings `cloudforge.pricing.retailPrices` (default on) and `cloudforge.pricing.currency` (USD/GBP/EUR).
- Studio: `vmPrices.ts` (exact hourly × 730 with BigInt, cheapest-first sort, notice text), `VmSkuPicker.tsx` (price column, Cheapest first, note), `ResourceFields.tsx` (fetches once per region when a VM is shown; price of the chosen size under the field, also without az sign-in; Retry prices).
- Boundary note: this is a public, unauthenticated catalogue call from the extension host, not the Rust service the FinOps baseline proposes for provider adapters. No credentials, account or project data are involved; only the region and currency leave the machine. Moving it behind a service method is a later protocol change if wanted.
- Not done yet: AWS and Google Cloud prices (AWS Price List needs signed requests, Google Billing Catalog needs an API key), disks/AKS/other SKUs, and feeding these rates into the plan cost estimate (`planReview.ts` still uses static type-level rates).
- Checks (Linux container): Studio 549/549, Studio tsc clean, Studio bundle (`node build.ts`) ok; extension 359 pass (1 skipped), extension tsc clean. Not run: a live call to prices.azure.com (blocked here), Windows app.

## Carry-over from integrate and unmerged branches — 13 December 2026

Branch `claude/project-thread-96auw9` (cloudforge-code, off `main` `e42eba9a1f`) and the same name in cloudforge-backend (off `main` `adfe6d5`). Audit of `integrate/2026-12-08`, every branch ahead of `main`, and the local branches and worktrees in `Z:\CloudForge-Code` (Codex's work): everything Codex did locally is already on `main` under other commits. Not yet on `main` and carried here:
- `a836177e` (was PR #66): the last canvas move is sent at once on window close or reload.
- `8c751de6` (last commit of PR #64): Templates from an unsaved drawing opens the library in create mode.
- `e675c047` (`claude/project-thread-gqeq3v`): graph diagnostics keep the service's file and line. Adapted to `main`: a diagnostic without a resolvable file is counted but gets no Problems row, as `main` already does (no main.tf fallback). Plus an import fix (`./protocol.ts`) so `node --test` can load it.
- `3bb27416` + `d103960e` (`claude/project-thread-jaxrcu`): long Architecture card values show two lines with View/edit (was in the 9 Dec installer only).
- Backend `dabd6f9` (`claude/project-thread-gqeq3v`): `DUPLICATE_DECLARATION` code for a block declared twice.
- Already on `main` (no action): `80a7e00` canvas checks in Problems (Codex reworked it), `claude/project-thread-m6m9oi` (superseded by #69), the `integrate` handoff notes. PRs #70 and #71 were rebased onto `main` separately on 13 Dec.
- Checks (Linux container): Studio `node --test src/*.test.ts` 543/543, Studio `tsc --noEmit` clean; extension `node --test test/*.test.ts` 347 pass (1 skipped), extension `tsc --noEmit` clean. Backend: not built here (Windows-only service code); run `cargo test` on the PC.

## 13 December 2026 — CloudForge 0.1.0 release identity and Kubernetes follow-up

Same desktop worktree, branch, integration owner and base as the audit below. 0.1.0 is the working pre-release product number chosen for this change. The former installed 1.148.0 label came from Code OSS. The old installed binary remains unchanged. Product identity now comes from product.json cloudforgeVersion. The root package and the extension host retain the engine version. See [packaging](build/cloudforge/README.md) before any upgrade.

Changes cover product metadata, Gulp packaging and Windows staging checks, About, CLI, issue reporting, diagnostics, the shared Kubernetes type-to-icon mapping, gallery, Studio rendering, technical graph and regression tests. Entra is recorded for later evaluation in [provider coverage](docs/cloudforge/PROVIDER-COVERAGE-COMPARISON.md). The Rust and template trees were read only.

Fresh checks supersede the initial counts below. Extension 351 and Studio 542 passed, plus 12 About tests run through a Node harness with Electron globals supplied. Client, build, extension and Studio TypeScript checks passed, as did layer checks, JS syntax, PowerShell parsing, Studio and extension bundles. Development extension loaded in the installed shell with a disposable profile. Six Kubernetes cards displayed six previews, including provider logos. All 49 Kubernetes resource blocks across 16 types resolved to staged artwork. See [template audit](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md). Expanded lint across 48 files still fails with 889 warnings and one no-new-JavaScript error on the existing library.js. No lint rule was disabled.

Next release check is a clean short-path Windows package in Z:/CFStage, followed by an isolated upgrade from the previously mislabeled 1.148.0 installer. Verify About, CLI, the executable, installed apps entry and extension activation together. No installer was built or copied here. Live cloud, cluster and model checks below remain open.

## 13 December 2026 — desktop workflow audit, functionally partial

Codex owns the integration in CloudForge-Code at C:/Users/dalep/.codex/worktrees/1682/CloudForge-Code, branch `codex/cloudforge-audit-1213`, base `e42eba9a1f40483a4d8cc5a8bb31c9771c18c3b9`. The installed 1.148.0 desktop reports 11 December and the same base. Its x64 protocol 1 service matches Z:/CloudForge-Backend main `d950a55e7b81ad5215b5665688e049b3d7ba282d`, SHA-256 `85bd5308d79456f4ac68218b69baf00f9ae5e22d2de46759f0f5f65f24240ffa`. No release, installer or service change. Existing backend service/target-esh/ and template checkout AGENTS.md left alone.

Desktop ownership covers extensions/cloudforge package settings, AI runtime and Learning panel, Cloud Accounts, canvas host and protocol, cost reports, template parameters, Studio picker, region state, bridge and tests. See [verification and gaps](docs/cloudforge/app-audit-2026-12-10.md). Node 24.22.1 and pnpm 12.16.0. Studio 542 and extension 350 passed. Backend library 311 passed, one manual benchmark ignored, stdio 8 passed. Both TypeScript checks and extension, webview and Studio builds passed. Full frozen install failed in remote windows-process-tree with MSB6003 path length even via subst. Targeted oxlint reported 558 warnings. No clean full-shell build claimed.

Next, use a disposable signed-in subscription in the development extension, open the Linux VM template and change the location after loading sizes. Switch the subscription during discovery, verify old prices and offerings cannot be used, inspect generated Terraform, then reopen the project. Obtain a regional price source before using cost to approve an architecture.

## VM Disk Chain Fix Across All Providers — 11 December 2026

Branch `fXrazor/particle-2` (pushed to origin). Fixes the complete VM → disk → snapshot → image → encryption chain for Azure, AWS, and Google Cloud in the curated catalogue (`extensions/cloudforge/studio/src/cloudlab-core/catalog/`).

**Azure** (`azure.ts`):
- `azurerm_linux_virtual_machine`: `os_disk` gains `managed_disk_id` (→ `azurerm_managed_disk`), `disk_encryption_set_id` (→ `azurerm_disk_encryption_set`), `source_image_id` (→ `azurerm_image`); new repeatable `data_disk` block with `managed_disk_id`, `disk_encryption_set_id`, `source_snapshot_id`
- New resources: `azurerm_managed_disk` (refs to snapshot/image/encryption set), `azurerm_snapshot` (ref to managed disk), `azurerm_image` (ref to VM), `azurerm_disk_encryption_set` (ref to Key Vault key)

**AWS** (`aws.ts`):
- `aws_instance`: new required `root_block_device` with `kms_key_id` (→ `aws_kms_key`), `snapshot_id` (→ `aws_ebs_snapshot`); new repeatable `ebs_block_device` with same refs
- New resources: `aws_ebs_volume` (refs to snapshot/encryption key), `aws_ebs_snapshot` (ref to volume), `aws_ami` (ref to instance), `aws_kms_key`

**Google Cloud** (`google.ts`):
- `google_compute_instance`: `boot_disk.initialize_params` gains `source_image` (→ `google_compute_image`), `source_snapshot` (→ `google_compute_snapshot`), `disk_encryption_key.kms_key_self_link` (→ `google_kms_crypto_key`); new repeatable `attached_disk` with `source` (→ `google_compute_disk`)
- New resources: `google_compute_disk` (refs to snapshot/image/encryption key), `google_compute_snapshot` (ref to disk), `google_compute_image` (ref to disk), `google_kms_crypto_key` (ref to key ring), `google_kms_key_ring`

All attributes include full 10-field metadata (`refTypes`, `refAttr`, `refInferred`, etc.) matching the NIC pattern. Validation: `pnpm check` clean, 318/318 Studio tests pass. Icon search in resource sidebar also delivered (separate commit).

---

## Canvas containers across providers — 11 December 2026

Follow-up to local desktop main `27b7f5eca180`, verified in the `canvas-code-sync` Studio preview. The shared marquee behavior was checked against Azure resource groups, virtual networks and subnets, AWS VPCs and subnets, Google Cloud networks and subnetworks, Kubernetes namespaces, drawing Group boxes, and a resource displayed as a custom-sized container. An inside drag selects the covered child, an outside drag can select both the container and child, and an outline-only drag selects the container. `cloudlab-layout.css` resets the bottom inset on drawing titles so their rendered text has a selectable area. Studio type check and all 533 tests passed. Windows installer verification is pending.

## Studio restore, variables and container hit targets — 11 December 2026

Desktop worktree `canvas-code-sync`, branch `codex/app-audit-dec10`, was based on `aa24a6f745fe` before the follow-up fixes. Studio owns the restore modal, variable entry points, and canvas hit targets. The desktop history host owns guarded restore planning and application. See [verification and remaining native checks](docs/cloudforge/app-audit-2026-12-10.md#studio-restore-variables-and-nested-selection).

## Studio save status, session steps and template imports — 10 December 2026

Desktop branch `codex/app-audit-dec10` in the canvas-code-sync worktree, based on `de63c9e2e14c`. Studio owns live-save feedback and the session list. The desktop extension owns template file planning and routes the post-import Organise action to the existing Studio dialog. See the [audit and remaining Windows checks](docs/cloudforge/app-audit-2026-12-10.md#studio-live-save-session-steps-and-template-imports).

## Revision breakdown and history retention — 10 December 2026

Desktop branch `codex/app-audit-dec10` in the canvas-code-sync worktree, based on `230130b86cb4`. `restoreCenterPage.ts` separates changed files and resource values from stored revision content. `historyExplorer.ts` exposes the existing retention setting, with its effective target supplied by `revisionService.ts`. See the [verification and Studio follow-up](docs/cloudforge/app-audit-2026-12-10.md#revision-breakdown-and-retention).

## Restore Center graph and History Explorer — 10 December 2026

Desktop branch `codex/app-audit-dec10`, based on layout rollback `c6e4f4178235`. The [audit handoff](docs/cloudforge/app-audit-2026-12-10.md#graph-clarity-and-history-explorer) records the graph rendering changes, Explorer revision navigation, and browser checks. The original column order and backend restore sequence remain in use.

## Restore Center layout rollback and Terraform form audit — 10 December 2026

Desktop branch `codex/app-audit-dec10` in `C:/Users/dalep/.codex/worktrees/canvas-code-sync/CloudForge-Code`, based on main `c8be90cda1e6`. The Restore Center page is restored to its version at `a6361fe27aff`. The Terraform form and live-save changes from `4bc7641d39c6` are still present. See the [audit and Windows verification checklist](docs/cloudforge/app-audit-2026-12-10.md#restore-center-and-terraform-forms). The paired Backend source is `adfe6d5126e4`.

## Restore Center: architecture history, revision graph and restore (Stage 17) — 8 December 2026

Branch `claude/project-thread-tvkh1z` (from main fc7a561b), paired with cloudforge-backend `claude/project-thread-tvkh1z`. Spec: [docs/cloudforge/restore-center.md](docs/cloudforge/restore-center.md). Protocol: Stage 17 in the backend protocol.

- 10 Dec, after #69 (merged c8be90cd) and backend #37 (adfe6d5) merged: branch restarted from main. Added Open File History, a history status bar entry (spec 11.18) and the user guide [docs/cloudforge/user-guide/restore-center.md](docs/cloudforge/user-guide/restore-center.md). Checklist items 102–104.
- 9 Dec (spec 11.11): folded in 9767260 from claude/project-thread-jaxrcu (icon, full-height History tab and History Explorer, day groups, restore guide); added Restore Center guide button, activity minimap and Open File at Revision.
- 10 Dec (spec 11.13): template/canvas revisions wait for the canvas layout before recording; canvas restore replaces layout keys outright (`restoredViewState`); session pins in the step list.
- Session step list (8 Dec night, spec 11.10): Studio History tab starts with "Steps this session", a Photoshop-style list of every canvas step; click to jump (`jumpTo`). Names come from `studio/src/stepLabels.ts`; metadata rides in `History.steps`. Not saved; saved history stays in the Restore Center.
- Replaces the old Restore sidebar (`restoreCenter.ts`, `restoreHtml.ts`, `restoreModel.ts`, deleted) with: the **History Explorer** view (`history/historyExplorer.ts`) in the `cloudforge-restore` container, and the **Restore Center** editor (`history/restoreCenterPanel.ts`, `restoreCenterPage.ts`): virtualised revision graph, Revision Inspector, compare, plan → confirm → restore. Ctrl+Alt+H opens it.
- `history/revisionService.ts`: typed Stage 17 calls and `ChangeRecorder` (one revision per finished operation; writes 0.7 s, layout 4 s). `intentForServiceWrite` labels guarded writes. `history/intents.ts`: AI and template imports note their intent and take a checkpoint first (`learningPanel.ts`, template apply in `extension.ts`).
- `canvasPanel.ts`: `onViewStateSaved` feeds layout changes to the recorder; `restoreLayout` closes the canvas tab, writes the restored layout into view state and lets the panel reopen it.
- Bridge: 10 methods added to the renderer allowlist (`cloudForgeService.contribution.ts`), the method union (`cloudForgeService.ts`) and `validateHistoryParams` (`cloudForgeServiceChannel.ts`). Plan/apply/recover only for the active architecture.
- Settings: `cloudforge.history.maxRevisions` (500), `cloudforge.history.recordLayoutChanges` (true).
- Studio History tab now lists Restore Center revisions (`studioHistorySteps` in `revisionModel.ts`, `onListRecoveryHistory` in `extension.ts`), with tags (Snapshot, AI, Restore, Checkpoint, Import, Layout) and a Restore Center button. A revision's Restore… opens its plan in the Restore Center (`openRestoreCenter` webview message, `revertHistoryStep` with a 32-hex id); a file click diffs that revision's file with disk. With no Stage 17 history it falls back to the old ForgeHistory steps and one-step Undo.
- Kept as is: ForgeHistory for the VS Code Timeline view, and Stage 16 file backups ("Older file backups" link in the explorer).
- Checks (Linux container): extension `tsc --noEmit` clean; `node --test extensions/cloudforge/test/*.test.ts` 324 pass, including the new `restoreCenter.test.ts`. The channel test in `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts` was added but not run (no node_modules here).
- Not run: Windows build, the installed Workbench, Playwright. Dale's checklist: project files `restore-center/TEST-CHECKLIST.md`.
- Save lifecycle (spec section 11): history records only what is on disk, so unsaved or discarded text never becomes a revision. VS Code hot exit and Studio drafts keep unsaved work. One status vocabulary (Unsaved changes / All changes saved / Everything is in history) in the toolbar, the History Explorer and a GitLens-style working row. Auto-save writes group into one revision after 15 s of quiet (at most 2 min). Pending history flushes on canvas close and on deactivate; the panel survives reload through a serializer.
- GitLens look (from Z:\vscode-gitlens): 24 px rows; columns Graph / Tags / Revision / By / Lines / When / Id; lane palette per theme; carved nodes, dotted WIP ring and restore links; ref-pill tags; author avatars; changes bar.
- Diff view: Open changes (revision vs its parent), Compare with current files, and Open all in diff view (any two revisions) use VS Code's multi-file diff editor (`vscode.changes`) with read-only `cloudforge-history:/rev/...` URIs (`historyDiff.ts`, LRU 64). Double-click a row also opens its changes.
- Unsaved canvas backup (spec 11.7): `canvas/canvasBackup.ts` + `canvasBackupModel.ts`; Studio posts `canvasBackup`, the host offers *Review and save* / *Discard* on reopen and sends `recoverCanvasBackup`, which opens Save All. A save in flight blocks restore, undo and deploy (`saveActivity`, ported from branch `claude/project-thread-m6m9oi`). That branch's other fixes (history for closed architectures, per-architecture caps, rename) are covered by the Stage 17 store; leave it and its backend branch `claude/editor-save-history` unmerged.
- Recovery hardening (spec 11.8): Timeline on Stage 17 (`history/revisionTimeline.ts`, `revisionTimelineModel.ts`), Load older revisions paging, Check history (`verifyArchitectureHistory`, repairs from current files, Damaged tag), Stage 17 fixtures in the backend.
- Backend robustness (spec 11.9): history error kinds pass through `safeServiceError` and the channel; the recorder retries `HISTORY_BUSY`.
- Next: Dale's Windows test; then move the VS Code Timeline onto Stage 17 and add Stage 17 fixtures.

The "Restore graph: lane, side inspector, and activity icon" entry below describes the replaced sidebar; its icon is still used.

## Published Windows x64 Installer (`Z:\CFStage\CloudForgeSetup-x64.exe`) — 8 December 2026

- **Installer path (overwrote latest per user instruction):** `Z:\CFStage\CloudForgeSetup-x64.exe`
  - **Size:** `337,987,233` bytes
  - **Installer SHA-256:** `de2c6e98e3d37692c0b86362453356995e9baea547ffeb28d68b4a227bcfcc1a`
- **Packaged commits & artifacts (all staged in `Z:\CFStage`):**
  - **Desktop (`fXrazor/cloudforge-code:main`):** `6f5635e235f1d5bb0db448c2dd1c933ed70d6f5a` (staged in `Z:\CFStage\code-1c230e4`, log `Z:\CFStage\code-6f5635e-package.log`)
  - **Backend (`fXrazor/cloudforge-backend:main`):** `269bf5c0c9a84e4cfd11b629fb5d88f3b1f12cfc` (protocol `1`, `x64`, staged at `Z:\CFStage\service-269bf5c\cloudforge-service.exe`, SHA-256 `66e65e74a38725d57ca4aa120ec03b4f6385e8a746861159ff124c374d8c897b`)
  - **Bundled extensions:** `cloudforge` VSIX SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`, `jsoncrack` VSIX SHA-256 `7c7bb618e8e7834b9674953206d1e44a1fcb94c10676e2c4ab97121342134753`.
- **Includes:** Full CF-SDK-001 V1–V8 (21 hardened live Cloud SDK & Cloud Operations RPCs, Guarded Cloud Terminal, `CloudForge Cloud` bottom panel, Status Bar sign-in + PROD safety badges, Studio inline RG/VPC/Network pickers, 1-click account linking) plus all latest `main` merges (Studio performance sweep, Restore graph lane/inspector, local `delete_architecture` fix, subnet header alignment).
- **Upgrade note:** Close any running CloudForge Desktop window and run `Z:\CFStage\CloudForgeSetup-x64.exe` directly — no uninstall needed (Inno Setup user-setup upgrades cleanly in place and preserves your settings & linked cloud accounts).

## Studio Hot-Path, Alignment, Reference-Picker & TechnicalGraph Performance Sweep — 8 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\doliolid`, branch `fXrazor/doliolid` (atop `21b0d545773`, rebased onto `origin/main` `d2ec28625ed`). Desktop Studio only; zero Rust backend or canonical protocol changes, and zero overlap with active sibling worktrees (`murex`, `swordtail`, `danio`, `snipefish`).
- **What changed:**
  - **Diagnostics (`diagnostics.ts`):** Resolve `inheritedReferences` into a `Set` once per resource instead of re-walking ancestors per editable field.
  - **Alignment guides (`alignmentGuides.ts`, `alignmentGuides.test.ts`):** Replaced O(n²) slice-and-sort equal-spacing gap scans with an O(n log n) row-endpoint sweep while preserving exact tie order for overlapping spans with matching ends.
  - **Reference picker cycle detection (`fieldBindings.ts`, `resourceRefs.test.ts`):** Compute reachable downstream dependents once per picker invocation (`cyclicReferenceTargets`) instead of rebuilding the dependency graph for every candidate resource.
  - **Hierarchy index reuse (`resourceHierarchy.ts`):** Switched `visualResourcePlacement`, `resourcePlacement`, and `reparentResource` from linear `resources.find(...)` scans to the cached `resourceById` map.
  - **TechnicalGraph & Overview scaling (`TechnicalGraph.tsx`, `technicalGraphForce.ts`, `ArchitectureOverview.tsx`):** Added `nodesById` map lookup across badges/ports/edges/focus/spotlight, counted scope members in one pass, skipped tree descendant counting outside `tree` layout, fixed refit on returning from `force`/Network layout, capped default MiniMap rendering above 400 nodes with an explicit toggle, switched force-layout collision buckets to index-based pairs (eliminating per-tick `order` map allocations), and paginated `ArchitectureOverview` in chunks of 50 with a **Show more** button.
- **Checks run fresh here:**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **514 / 514 passed, 0 failed**.
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **319 / 319 passed, 0 failed**.
  - `git diff --check`: clean (exit 0).
- **Remaining / next:** Branch `fXrazor/doliolid` now holds two clean, verified Studio commits (`21b0d545773` + this performance sweep) ready for PR/merge into `main` whenever requested.

## Older Studio Canvas, Copy, Frame & Terraform Save Backlog Sweep (`#40`, `TF-01`–`TF-07` / Plane `CF-055`–`CF-061`) — 7 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\doliolid`, branch `fXrazor/doliolid` (rebased onto `origin/main` `e24d10f28dc`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **Tasks & defects resolved:**
  - **GitHub Issue #40 (Canvas container sync & Azure RG nesting rejection):** `visualResourcePlacement` (`resourceHierarchy.ts`) now rejects direct or transitive visual nesting of `azurerm_resource_group` inside another `azurerm_resource_group` and resolves imported visual ancestors when deriving compatible Terraform `parentId` inheritance; `commitDrag` (`DesignCanvas.tsx`) preserves `placement.target` on rejected drops so the invalid red container outline renders consistently.
  - **Canvas Find initial navigation & storage/identity labels:** `DesignCanvas.tsx` starts `findIndex` at `-1` so the first `Enter` focuses match `1/N` (instead of skipping to `2/N`); `fieldLabel.ts` preserves `OIDC`, `IOPS`, and `GB`.
  - **Locked-descendant frame drag & mixed frame reopen membership:** `applyCanvasCommand` (`canvasOperations.ts`) checks `pinnedContainers` when moving a frame so locked container descendants are respected; `restoreDrawingItems` (`drawingItems.ts`) resolves drawing members in a second pass after all drawing IDs are known so mixed resource + drawing frames survive reopen when graph node IDs renumber.
  - **`TF-06` / `CF-060` & `TF-07` / `CF-061` (Canvas duplicate remapping):** `applyCanvasCommand` (`canvasOperations.ts`) remaps `meta.dependsOn` entries only when their targets were copied in the selection and recursively retargets `terraformExtras` `resourceBlockId` associations across cloned nested blocks.
  - **`TF-01` / `CF-055`, `TF-04` / `CF-058`, `TF-05` / `CF-059` & Restricted preview suspension (`autoSaveQueue.ts`, `App.tsx`):** Bound queued/active Auto-save requests to `workspaceId|architectureId` (`noteAutoSaveScopeChanged`), recovered from `refresh` when a watcher skips past the awaited revision while still ignoring the pre-apply revision, added `suspendAutoSavePreview` on switching to `Restricted`, and rechecked source conflicts and target-file dirty/invalid editor buffers (`shouldBlockAutoSaveApply`) immediately before `applyDraftSave`.
  - **`TF-02` / `CF-056` (Single-file emptied payload safety):** `buildDraftSavePayload` (`serviceAdapter.ts`) emits empty contents `''` when saving a project file whose last declaration was moved or deleted on a multi-file architecture (instead of dumping the entire architecture), while keeping whole-draft export for an explicitly chosen brand-new filename on a single-file draft.
  - **`TF-03` / `CF-057` (Save All >16-file accounting):** Removed silent `.slice(0, 16)` truncation from `changedFilePayloads`, added `planSaveAllBatch` (`serviceAdapter.ts`), and surfaced deferred files (`> 16`) in `SaveAllDialog.tsx` and the post-save status message.
  - **Main-branch test alignment (`providerForms.test.ts`):** Updated the uncurated hosted-placeholder probe from `azurerm_linux_virtual_machine_scale_set` (now curated in A2) to `azurerm_orchestrated_virtual_machine_scale_set` while keeping all `vmssType` curated assertions.
- **Checks run fresh here:**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **490 / 490 passed, 0 failed**.
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **296 / 296 passed, 0 failed**.
  - `git diff --check`: clean (exit 0).
- **Remaining / next:** Verify GitHub Issue #40 and multi-file Save All / Auto-save transitions interactively in the packaged desktop app before closing `#40` (`TF-08` / `CF-062` live form-autosave remains separate).

## CF-SDK-001 Environment Safety: Production Account Warning Badges & Terminal Confirmation Guard — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-environment-safety` (based on `origin/main` `6d9ecd69dd4b`). No installer build run.
- **What changed:**
  - **Production account detection (`cloudTerminal.ts`, `cloudOpsPanel.ts`):** Added `isProductionLabel`, `isProductionTerminalPrep`, and `isProductionConnection` — flags `prod` / `production` / `prd` / `live` in non-secret account labels, AWS profiles, GCP project IDs, or target names while excluding `nonprod` / `non-prod` / `preprod` / `pre-prod`.
  - **Status Bar warning (`cloudOpsPanel.ts`, `extension.ts`):** When any linked cloud account is Production, the Status Bar item switches to `ThemeColor('statusBarItem.warningBackground')` with `$(shield) PROD · ...` and a production warning tooltip.
  - **Bottom Panel `PROD` badge (`cloudOpsPanel.ts`):** Shows an amber `PROD` pill on provider cards linked to Production accounts.
  - **Guarded Cloud Terminal confirmation & banner (`cloudTerminal.ts`, `extension.ts`):** Prompts for an explicit modal confirmation (*"Open Production Terminal"*) before launching a Guarded Cloud Terminal against a Production account and prepends a `⚠ PRODUCTION ACCOUNT LINKED` warning line in the terminal banner.
- **Checks run here (fresh):**
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - CF-SDK extension tests (`azureVmOfferings`, `cloudOpsPanel`, `cloudTerminal`): **12/12 passed**.
- **Next:** All three roadmap passes (#1 Quick Wins, #2 Studio Live Inventory Bridge, #3 Environment Safety) and CF-SDK-001 V1–V8 are complete on both `main` branches. Ready whenever the user wants to cut a staged Windows x64 installer in `E:\CFStage` (remember to ask installer destination before publishing).

## Restore graph: lane, side inspector, and activity icon (8 December 2026)

The activity bar has a Restore icon at `extensions/cloudforge/resources/history/restore-mark.svg`, on the `cloudforge-restore` container and on the `cloudforge.restore` view. Reload the window to see it. It is not in the installed app until that extension is rebuilt.

Each architecture on that page is a lane plus a side inspector. The newest saved step is selected. The inspector shows the label, the word count, the clock, the file names, and Undo. “You are here” and the dashed working-copy dot have no Undo. Click a file on a saved step to compare the saved copy with the file on disk. That compare does not write. Undo still writes that one step. How Restore works and How History works are collapsed guides on those views. `packages/plus` in `Z:\vscode-gitlens` was not copied. The layout is our own markup in `restoreHtml.ts`.

`previewRestoreSnapshot` returns the saved text of that one file as `restoredContents`. `listRecoverySnapshots` returns `sourceRevision` and still no file contents. An older service that omits the text says so and opens the current file.

## CF-SDK-001 Studio ↔ Live Inventory Bridge (Inline Azure RG, AWS VPC & GCP Network Pickers) — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-studio-inventory-bridge` (based on `origin/main` `7b3fc3727652`). Reuses Backend `7416eb1` (`listAzureResourceGroups`, `listAwsVpcs`, `listGcpNetworks`). No installer build run.
- **What changed:**
  - **Extension host (`canvas/protocol.ts`, `canvas/canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added `requestAzureResourceGroups`, `requestAwsVpcs`, and `requestGcpNetworks` canvas messages, handlers, and session-only in-memory caches (`cachedAzureResourceGroups`, `cachedAwsVpcs`, `cachedGcpNetworks` — all invalidated automatically by `clearLiveOfferingsCaches` on connection or workspace change).
  - **Studio webview (`inventoryOfferings.ts`, `inventoryOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceWorkspace.tsx`, `ResourceFields.tsx`):** Added explicit user-initiated **"Use existing …"** inline searchable pickers right in the resource inspector:
    - Any `azurerm_*` resource's `resource_group_name` → live Azure Resource Groups (`name · location · state`)
    - Any `aws_*` resource's `vpc_id` → live AWS VPCs in the resource's region (`vpcId · Default · name · CIDR`)
    - Any `google_*` resource's `network` → live GCP VPC Networks (`name · routingMode · Auto/Custom subnets`)
- **Checks run here (fresh):**
  - Extension `tsc --noEmit` + `node esbuild.mts` + CF-SDK extension tests (`azureVmOfferings`, `cloudOpsPanel`, `cloudTerminal`): **12/12 passed**.
  - Studio `pnpm run check` + `pnpm run build:webview` + CF-SDK Studio tests (`azureVmOfferings`, `awsOfferings`, `gcpOfferings`, `dbOfferings`, `storageZonesOfferings`, `inventoryOfferings`): **17/17 passed**.
- **Next:** Ready for **#3 (Per-Architecture Environment Safety / Dev-Prod badges)** or a staged Windows x64 installer build in `E:\CFStage` whenever you say go.

## CF-SDK-001 UX Quick Win Pass: 1-Click Account Linking, Guarded Terminal Reuse, Freshness & Used-Here Badges — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-ux-quick-wins` (based on `origin/main` `181331f900fe`). No installer build run.
- **What changed:**
  - **1-click account linking (`sidePanel/sidePanel.ts`):** Selecting a live Azure subscription, AWS profile, or GCP project from the CLI list now links immediately with auto-populated label and zero extra modal prompts (manual entry still preserves the full wizard).
  - **Guarded Cloud Terminal reuse (`extension.ts`):** `openGuardedCloudTerminal` still runs `workspace.isTrusted`, `cloudforge.cloudTerminal.enabled`, and Rust `prepareCloudTerminal` every time, then focuses an existing `CloudForge · <Provider> CLI` terminal if already open instead of spawning duplicate tabs.
  - **Bottom Panel polish (`cloudOpsPanel.ts`, `cloudOpsPanel.test.ts`, `extension.ts`):** Added `"Used here"` architecture badges (reacting live to `provider.onDidChangeGraph`) and `"Checked just now / Xm ago / Xh ago"` sign-in freshness timestamps (`formatCheckedAge`). Kept the 3 provider Activity Bar icons intact because `sidePanel.test.ts` explicitly tests them.
- **Checks run here (fresh):**
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - Extension full test suite (`node --experimental-strip-types --test test/*.test.ts`): **311/311 passed** (0 failures).
- **Next:** Ready for **#2 (Studio ↔ Live Inventory Bridge: inline RG/VPC/Network pickers in `ResourceFields.tsx`)**, **#3 (Per-Architecture Environment Safety)**, or a staged Windows installer build in `E:\CFStage` when you say go.

## CF-SDK-001 V8: Audit Hardening & Cloud Operations Polish — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-v8-audit-fixes` (based on `origin/main` `623f06eceef8`). Paired with Backend `7416eb1` (`fXrazor/cloudforge-backend:main`, added Windows junction CLI refusal test `ensure_outside_rejects_junction_resolving_into_workspace`, 28/28 `credentials::tests` passed). No installer build run.
- **What changed (all 6 audit findings resolved):**
  1. **Untrusted workspace guard (`extension.ts`):** `openGuardedCloudTerminal` now fails closed when `!workspace.isTrusted`.
  2. **Closed legacy unguarded terminal bypasses (`sidePanel.ts`):** Both legacy `window.createTerminal` paths now enforce `workspace.isTrusted` + `cloudforge.cloudTerminal.enabled` and route through `host.openCloudTerminal` (`prepareCloudTerminal`).
  3. **Unlinked provider sign-in detection (`extension.ts`):** `checkCloudOpsSignIn` falls back to read-only `listCloudAccounts` for unlinked providers so the `CloudForge Cloud` bottom panel accurately reports which CLIs are signed in even before linking.
  4. **Sign-in state sync (`sidePanel.ts` → `extension.ts`):** Added `onSignInChecked` callback so Side Panel & Command Palette sign-in checks immediately update the Status Bar and Bottom Panel.
  5. **Persisted regions & one-click Inventory copy (`cloudOpsPanel.ts`, `cloudOpsPanel.test.ts`, `extension.ts`):** Region inputs persist across re-renders; Azure RG, AWS VPC, and GCP Network rows now include **Copy** and **Copy data** (Terraform `data` source block) buttons with strict input validation.
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - Extension full test suite (`node --experimental-strip-types --test test/*.test.ts`): **311/311 passed** (0 failures).
- **Next:** CF-SDK-001 V1–V8 is thoroughly completed, audited, and hardened across both repos; ready whenever the user wants a staged Windows installer build in `E:\CFStage` (remember to ask installer destination before publishing).

## CF-SDK-001 V7: GCP Compute Quotas & Read-Only Multi-Cloud Inventory in CloudForge Cloud Bottom Panel — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-v7-inventory-gcp-quotas` (based on `origin/main` `d6a52225e9aa`). Paired with Backend `775bdab` (`fXrazor/cloudforge-backend:main`, additive protocol `cloudforge-service-v1` v1). No installer build run (held per user instruction until thoroughly refined).
- **What changed:**
  - **Electron-main broker:** Allowlisted and validated `'listGcpComputeQuotas'`, `'listAzureResourceGroups'`, `'listAwsVpcs'`, and `'listGcpNetworks'` in `src/vs/code/electron-main/cloudForgeService.ts` and `cloudForgeServiceChannel.ts`.
  - **CloudForge Cloud Bottom Panel (`extensions/cloudforge/src/cloudOpsPanel.ts`, `test/cloudOpsPanel.test.ts`, `extension.ts`):**
    - Completed the 3-cloud quota triad with **GCP Compute Quotas** (`us-central1` default, highlights `>= 80%` usage).
    - Added **Read-Only Live Inventory** actions & tables for **Azure Resource Groups**, **AWS VPCs**, and **GCP VPC Networks** (all explicit user-initiated, session-only, cleared automatically on workspace switch).
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - Extension full test suite (`node --experimental-strip-types --test test/*.test.ts`): **311/311 passed** (0 failures).
- **Next:** Ready for user review or further Cloud Operations refinements before cutting any installer build.

## CF-SDK-001 V6: VS Code Bottom Panel ("CloudForge Cloud" Sign-In Tracker + Live Regional Quotas), Status Bar & Workspace Cache Isolation — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-v6-cloud-ops-panel` (based on `origin/main` `48b465035b79`). Paired with Backend `7b00575` (`fXrazor/cloudforge-backend:main`, additive protocol `cloudforge-service-v1` v1). No installer build run (held per user instruction until thoroughly refined).
- **What changed:**
  - **Electron-main broker:** Allowlisted and validated `'listAzureComputeQuotas'` and `'listAwsComputeQuotas'` in `src/vs/code/electron-main/cloudForgeService.ts` and `cloudForgeServiceChannel.ts`.
  - **VS Code Bottom Panel (`CloudForge Cloud`) & Status Bar:** Added `viewsContainers.panel` (`cloudforge-cloud-ops`) + `cloudforge.cloudOps` webview view in `extensions/cloudforge/package.json` and `package.nls.json`. Implemented pure CSP-strict panel renderer, quota parsers, message validator, and status bar formatter in `extensions/cloudforge/src/cloudOpsPanel.ts` + `test/cloudOpsPanel.test.ts`.
  - **Wired in `extensions/cloudforge/src/extension.ts`:**
    - Tracks live sign-in status for Azure, AWS, and Google Cloud in the bottom panel and compact Status Bar item (`$(cloud) Azure ✓ · AWS !` — clicking focuses `CloudForge Cloud`).
    - Explicit user-initiated regional Compute quota checks for Azure (`az vm list-usage`, highlights `>= 80%` utilization) and AWS (`aws service-quotas` EC2).
    - Inline Guarded Terminal & Sign-In buttons (respecting `cloudforge.cloudTerminal.enabled`).
    - Workspace-switch cache isolation: `projectChanged.event` now clears all 14 session-only live offering caches and refreshes Cloud Ops state.
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - Extension full test suite (`node --experimental-strip-types --test test/*.test.ts`): **311/311 passed** (0 failures).
- **Next:** Continue refining CloudForge Desktop Cloud Operations & security before cutting any installer build.

## CF-SDK-001 Security Hardening, Cache Invalidation & Guarded Cloud Terminal — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-security-hardening-and-terminal` (based on `origin/main` `d36accd3e234`). Paired with Backend `c9ef867` (`fXrazor/cloudforge-backend:main`, additive protocol `cloudforge-service-v1` v1). No installer build run (held per user instruction until thoroughly refined).
- **What changed:**
  - **Electron-main broker:** Allowlisted and validated `'prepareCloudTerminal'` (`workspaceId`, `provider`, optional `intent` in `'shell' | 'signIn'`) in `src/vs/code/electron-main/cloudForgeService.ts` and `cloudForgeServiceChannel.ts`.
  - **Opt-in Guarded Cloud Terminal:** Added `cloudforge.cloudTerminal.enabled` setting (default `true`, can be turned off in strict environments) and commands `cloudforge.openCloudTerminal` ("Open Guarded Cloud Terminal…") and `cloudforge.signInCloudTerminal` ("Sign In to Cloud CLI in Terminal…") in `extensions/cloudforge/package.json` + `package.nls.json`.
  - **Defense-in-depth terminal sanitizer (`extensions/cloudforge/src/cloudTerminal.ts` + `test/cloudTerminal.test.ts`):** Strictly parses Rust `prepareCloudTerminal` responses, enforces an explicit non-secret env allowlist (`ALLOWED_TERMINAL_ENV_KEYS` + `isForbiddenSecretEnvKey` rejecting any `*SECRET*`, `*TOKEN*`, `*KEY*`, `*PASSWORD*`, `*CREDENTIAL*`, `*AUTH*`), validates fixed sign-in commands, prepends only the Rust-verified external `cliDir` to `PATH` (refusing in-project CLIs via `SCOPE_DENIED`), and displays the masked context summary + security notice banner.
  - **Side Panel & cache invalidation (`sidePanel/model.ts`, `sidePanel/sidePanel.ts`, `extension.ts`):** Added "Open Guarded <Provider> Terminal" button to Cloud Accounts, routed standard sign-in actions through `prepareCloudTerminal`, updated the "How CloudForge keeps your credentials safe" section, and wired `onCloudConnectionsChanged` → `clearLiveOfferingsCaches(provider)` so linking, unlinking, storing keys, or re-checking sign-in immediately invalidates session-only live offering caches.
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts`: clean (exit 0).
  - Extension full test suite (`node --experimental-strip-types --test test/*.test.ts`): **309/309 passed** (0 failures, including `cloudTerminal.test.ts` and `azureVmOfferings.test.ts`).
- **Next:** Continue refining CloudForge Desktop cloud operations & security before cutting any installer build.

## CF-SDK-001 V5: Azure Storage SKUs & AWS/GCP Availability Zones (`listAzureStorageSkus`, `listAwsAvailabilityZones`, `listGcpZones`) — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-v5-storage-and-zones` (based on `origin/main` `d509f3d6ef86`). Paired with Backend `3a7a792` (`fXrazor/cloudforge-backend:main`, additive protocol `cloudforge-service-v1` v1).
- **What changed:**
  - **Electron-main broker:** Allowlisted and validated `'listAzureStorageSkus'`, `'listAwsAvailabilityZones'`, and `'listGcpZones'` in `src/vs/code/electron-main/cloudForgeService.ts` and `cloudForgeServiceChannel.ts`.
  - **Extension host:** Added V5 protocol types, validators, capped response parsers, message handlers, and session-only in-memory caches in `extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, and `extension.ts` + unit tests in `extensions/cloudforge/test/azureVmOfferings.test.ts` (8/8 passed).
  - **Studio webview:** Added `extensions/cloudforge/studio/src/storageZonesOfferings.ts` + `storageZonesOfferings.test.ts` (wired into `studio/package.json`), updated `webviewBridge.ts`, `App.tsx`, `ResourceWorkspace.tsx`, and `ResourceFields.tsx` with explicit user-initiated pickers for:
    - `azurerm_storage_account` (`account_replication_type` and `account_tier`)
    - `aws_subnet`, `aws_ebs_volume`, `aws_instance`, `aws_db_instance` (`availability_zone`)
    - `google_compute_instance`, `google_compute_disk`, `google_compute_instance_template` (`zone`)
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts` + `test/azureVmOfferings.test.ts`: **8/8 passed**.
  - Studio `pnpm run check` + `pnpm run build:webview` + CF-SDK unit tests (`azureVmOfferings`, `awsOfferings`, `gcpOfferings`, `dbOfferings`, `storageZonesOfferings`): **16/16 passed**.
- **Next:** Live-smoke `E:\CFStage\service-3a7a792\cloudforge-service.exe` across the V5 RPCs.

## CF-SDK-001 V4: Multi-Cloud Managed Database Offerings (`listAzurePostgresSkus`, `listAwsRdsOfferings`, `listGcpSqlTiers`) — 8 December 2026

- **Worktree & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/cf-sdk-v4-managed-db-offerings` (based on `origin/main` `3035af4aa598`). Paired with Backend `1738962` (`fXrazor/cloudforge-backend:main`, additive protocol `cloudforge-service-v1` v1).
- **What changed:**
  - **Electron-main broker:** Allowlisted and validated `'listAzurePostgresSkus'`, `'listAwsRdsOfferings'` (strict 10-engine allowlist), and `'listGcpSqlTiers'` in `src/vs/code/electron-main/cloudForgeService.ts` and `cloudForgeServiceChannel.ts`.
  - **Extension host:** Added V4 protocol types, message validators, strict response parsers (capped at 200), handlers, and session-only in-memory caches in `extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, and `extension.ts` + unit tests in `extensions/cloudforge/test/azureVmOfferings.test.ts`.
  - **Studio webview:** Added `extensions/cloudforge/studio/src/dbOfferings.ts` + `dbOfferings.test.ts` (wired into `studio/package.json`), updated `webviewBridge.ts`, `App.tsx`, `ResourceWorkspace.tsx`, and `ResourceFields.tsx` with explicit user-initiated live pickers for `azurerm_postgresql_flexible_server` (`sku_name` + `version`), `aws_db_instance` (`instance_class` + `engine_version`), and `google_sql_database_instance` (`tier` + `settings.tier` preset). Manual entry preserved; session-only notices shown; never auto-runs on mount.
- **Checks run here (fresh):**
  - Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Extension `tsc --noEmit` + `node esbuild.mts` + all `extensions/cloudforge/test/*.test.ts`: passed (including 7/7 in `azureVmOfferings.test.ts`).
  - Studio `pnpm run check` + `pnpm run build:webview`: clean (exit 0).
  - Studio `node --test src/dbOfferings.test.ts src/azureVmOfferings.test.ts src/awsOfferings.test.ts src/gcpOfferings.test.ts`: **14/14 passed** (full Studio suite 490/491; 1 unrelated pre-existing `providerForms.test.ts:44` failure on `origin/main` `3035af4aa598` where `azurerm_linux_virtual_machine_scale_set` now has 9 curated fields instead of 0).
- **Next:** Stage and live-smoke the V4 release `cloudforge-service.exe` in `E:\CFStage` against all 11 CF-SDK-001 RPCs.

## Local lists are read after the first paint (7 December 2026)

The resource palette, the icon library, and History were blank until their file or the service answered, and the palette said it was loading even when that file was already in memory. The canvas still draws first. The three provider catalogues and the icon index are then read while the machine is idle, one catalogue at a time. Opening a list that has already been read shows it on that paint. History is asked for when the architecture opens, so the History tab is usually filled before it is clicked. A plan, a check, or a live cloud list still waits, because that work is not on this machine. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `catalogue.test.ts` passed (7 pass, 0 fail). Studio `tsc --noEmit` exited 0.

## Opening a diagram does not download the provider catalogues (7 December 2026)

The bundled icon map already has every type's icon. Opening an architecture was still fetching the Azure, AWS, and Google catalogue files, and each node marked as a fallback fetched them again. That parse is what made the canvas wait. A diagram now draws from the map. A catalogue file loads when the palette opens, when a resource is added from it, or when the icon picker opens. A type the map does not know keeps the neutral icon until one of those loads records it. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `serviceAdapter.test.ts` passed (37 pass, 0 fail). Studio `tsc --noEmit` exited 0.

## Live canvas sync: Phase 0 is on main, Phase 1 is next — 7 December 2026

Design: "CloudForge: canvas-first live Terraform sync" in Claude Docs (its "Phased plan" section is the source of truth). Before you start, fetch and check `origin/main`, open PRs and recent branch commits in **both** repos, because several agents work here in parallel.

- **Done (Phase 0, recovery):** Backend `main` (PR #22, `dce4779`) snapshots a `.tf` file before every guarded replace into `<service_data_dir>/recovery/<SHA-256 of folder path>/` and fails closed. It also exposes `listRecoverySnapshots`, `previewRestoreSnapshot` and `applyRestoreSnapshot` (protocol Stage 16, fixtures in `docs/protocol/fixtures/stage16`). Retention is 200 per folder and IDs are stable (Gate C, approved 5 December). Desktop `main` has the broker allowlist, "CloudForge: Restore File from History…", the Studio History tab, and a guard that refuses a restore while Studio or editor buffers are unsaved (`c926cdf`, `ffcbbd9`, `ac91c12`).
- **Verified on Windows (7 December):** Backend `main` `e8e4fcf` release build + desktop `main` `69bf032`, end to end through `CloudForgeServiceProcess`, `validateCloudForgeServiceParams` and the extension parsers. 15/15 checks passed: list, stale and unknown refusals, byte-exact CRLF restore with comments, one-shot token, backup before restore, and undo. Service suite: 327 passed, 0 failed. The rerun script is at `C:\Users\dalep\AppData\Local\Temp\claude\s\222617746416\scratchpad\e2e-restore.mjs` (args: code root, app root, project folder; set `LOCALAPPDATA` to a scratch folder).
- **Still open in Phase 0 (make these edits first):**
  1. Gate check "an outside edit survives a conflict": `tests/draft_save.rs` already covers `STALE_SOURCE`. Extend it, or add a test, so that an outside edit to `main.tf` between preview and apply leaves the outside text on disk, and no recovery snapshot is taken for the refused write.
  2. Gate check "a failed save stays recoverable": add a service integration test where the recovery folder cannot be written. Assert the save is refused and the `.tf` file is unchanged. The unit test covers this in `recovery.rs` but no RPC-level test does.
  3. Dale still has to say who signs off the Phase 0 gate (him or a tester on a clean Windows install). Ask; don't assume.
- **Next (Phase 1, one writer):** add Rust `applyEdits { baseRevision, txId, label, ops[] }` and `previewEdits` using `hcl-edit`. The ops are `setAttribute`, `removeAttribute`, `addBlock`, `removeBlock`, `renameBlock`, `moveBlock`, `setNestedBlock`, `addListItem` and `removeListItem`, each with an `expect` hash precondition. Route every write through the existing guarded path, so the recovery snapshot still runs. Gate: a round-trip corpus passes byte for byte, plus an inverse-op test. The Studio TypeScript generator stops writing files only after that gate passes. This needs a protocol stage, so draft it for review the way Stage 16 was (`docs/superpowers/specs/`).
- **Not started:** Phase 2 (Restricted/Auto live modes, conflict cards) and Phase 3 (Terraform address as the shared id). Keep Auto opt-in until Phase 2's gate passes.

## Forge History follows the open architecture (7 December 2026)

One architecture, one Timeline. Click a step to undo that step. Other steps stay. Ctrl+Z undoes unsaved canvas edits (the webview shell no longer swallows it). After a saved-step restore, Ctrl+Z starts from the restored files. If files change while you are working, the canvas updates itself, keeps those edits, and asks you to try the action again. Unsaved text in a Terraform editor shows on the canvas and is not treated as the saved file. A save, check, plan, or file move that was in flight when the files changed still gets an answer, and the canvas reloads instead of spinning. The same sentence is used for save, checks, plan, init, and deploy. The inspector History tab draws those steps as one line, newest at the top, with the time on each step. The activity bar Restore view lists every architecture as its own graph, open one first. Each open architecture has its own graph. The active Terraform file narrows that graph to the file, and another architecture's file does not. Undo of a step in an architecture that is not open asks you to open it. Unsaved editor text is one open dot above the line. Saving the editor drops that dot and does not add a step. Undo reverts only the step you click. Renaming the architecture keeps its Timeline steps. A stale state summary, dependency check, or export check reloads the canvas once for that revision and does not keep asking. Not clicked through in the installed app.

Check: `node --experimental-strip-types --test extensions/cloudforge/test/forgeHistory.test.ts`.

## Restore from history: what is left (7 December 2026)

- **Shipped on main.** Backend: Stage 16 `listRecoverySnapshots`, `previewRestoreSnapshot`, `applyRestoreSnapshot`, and backups before every guarded save (PR #22, merge `dce4779`). Desktop: the "CloudForge: Restore File from History…" command, the unsaved-edits guard and the Studio History tab (`c926cdf`, `ffcbbd9`, `ac91c12`). Protocol: `docs/protocol/cloudforge-service-v1.md` (Stage 16); fixtures in `docs/protocol/fixtures/stage16`.
- **Checked.** End to end on a release build of backend main, 15 of 15 (list, stale and unknown refusals, byte-exact CRLF restore, one-shot token, backup before restore, undo). Extension parser tests 5 of 5. Studio tests pass.
- **Still to do:**
  1. **History panel has no styling.** Classes are `history-panel`, `history-panel-*` and `inspector-history-tab` in `extensions/cloudforge/studio/src/HistoryPanel.tsx`. Match the Issues and Deploy panels.
  2. **Not yet clicked through in the app:** the file picker, the confirm dialog, the History tab Restore button, and the refusal warning when the canvas has unsaved edits. Test on a throwaway project.
  3. **The guard refuses for the whole canvas, not per file.** Dale chose "warn and refuse". Dropping unsaved canvas edits on restore is not built.
  4. **Live two-way sync is not built:** canvas edits writing `.tf` directly, and editor changes showing on the canvas. Design: "CloudForge: canvas-first live Terraform sync" in Claude Docs. Restore is its safety net.
- **Rule for agents:** fetch `main` and check the PR state before you merge, resolve conflicts or push. Other agents land work on `main` in parallel.

## The canvas draws each node's icon on the first paint (7 December 2026)

The diagram no longer waits for the catalogues or for icon files to decode. A generated map (`extensions/cloudforge/studio/src/catalogueIconSeed.ts`) is registered when the catalogue module loads, so a node already has its icon path. The full Azure, AWS, and Google catalogues still load only for the palette. After those snapshots change, regenerate with `node scripts/build-catalogue-icon-seed.ts` from `extensions/cloudforge/studio`. The catalogue test fails if the map is stale. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `catalogue.test.ts` passed (6 pass, 0 fail). Studio `tsc --noEmit` exited 0.

## Staged Windows x64 Installer in `Z:\CFStage` (`1c230e4` + `e8e4fcf`) — 7 December 2026

- **Installer (overwrote latest per user confirmation):** `Z:\CFStage\CloudForgeSetup-x64.exe`
  - **Size:** `337,850,226` bytes (~322.2 MiB)
  - **Installer SHA-256:** `12041c69ff6308f45a6b8b0dc77a31b67bddefaddd121faec299d9eec47f2bab` (unsigned local build)
  - **Packaging worktree & payload:** `Z:\CFStage\code-1c230e4` → `Z:\CFStage\VSCode-win32-x64` (logs: `Z:\CFStage\code-1c230e4-install.log`, `Z:\CFStage\code-1c230e4-package.log`)
- **Paired revisions:**
  - **Desktop (`fXrazor/cloudforge-code:main`):** `1c230e4b22d95255091e0fe68159251e2a662117` (includes CF-SDK-001 V1 Azure + V2 AWS + V3 GCP, start-canvas persistence, online templates browse/download, icon preloading, Organise/History/Project board updates)
  - **Bundled `cloudforge-service.exe` (`Z:\CFStage\service-e8e4fcf\cloudforge-service.exe`):** Backend `e8e4fcfca36da1f94580dd54fea2a9b5b350e408`, protocol `1`, `x64`, `10,891,264` bytes, SHA-256 `f48571f2eb56bb899c1207a506d5b1ce1d4c205c07a4ddf2b12b674f47755c37`
- **Fresh verification on packaged payload (`Z:\CFStage\VSCode-win32-x64\resources\app`):**
  - `node build/cloudforge/serviceArtifact.ts --verify` (all flags pinned): passed (exit 0).
  - Framed JSON-RPC live smoke across all 8 `CF-SDK-001` RPCs against packaged `cloudforge-service.exe`: pre-init (`-32003`), wrong `workspaceId` (`-32004`), and metacharacter/flag-injection (`-32602`) all passed; live Azure ARM (`listAzureVmSizes=1000`, `listAzureAksVersions=37`, `listAzureDiskSkus=7`, `listAzureVmImages=18`), live AWS (`listAwsInstanceTypes=1000`, `listAwsEksVersions=6`), GCP (`listGcpMachineTypes=cliMissing`, `listGcpGkeVersions=cliMissing`); `stderr` 0 bytes; clean exit `0`.
  - Post-copy SHA-256 of `Z:\CFStage\CloudForgeSetup-x64.exe` verified byte-identical.
- **Next:** Manual installed Workbench click-through of `E:\CFStage\CloudForgeSetup-x64.exe`, then Stage 13 app-scoped deployment coordinator if approved.

## The diagram waits only for the icons it shows (7 December 2026)

The first pass held the diagram until every Azure, AWS, and Google icon file had decoded. A view with a few resources waited on the whole palette. The catalogues still load during the connecting status, and the palette keeps loading after that. The diagram is drawn once the icons on that architecture are ready. A missing file is skipped. After eight seconds the diagram is shown anyway. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `catalogue.test.ts` passed (7 pass, 0 fail). Studio `tsc --noEmit` exited 0.

## Provider icons load before the diagram is shown (7 December 2026)

The canvas is a webview. A resource from Terraform only knows its type, so the diagram used to appear first and then swap in each icon after that cloud’s catalogue file arrived. Opening the canvas now reads the Azure, AWS, and Google catalogues and the icon files they name while the bottom status still says it is connecting. The diagram is drawn once those icons are ready. The status says “Loading provider icons…” if the architecture arrives first. A file that does not load is skipped. After eight seconds the diagram is shown anyway. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `catalogue.test.ts` passed (6 pass, 0 fail). Studio `tsc --noEmit` exited 0.

## Organise checks the files itself, and the library closes onto the canvas (7 December 2026)

Opening Organise while the canvas still looked dirty stopped at “Save first”, even when a template add had already written those files. Organise now runs the same save check. When the check would write nothing, the baseline catches up and the move buttons enable. A real unsaved edit still has to be saved. After a template is added to the open architecture, or a new architecture is created from one, the Template Library closes. The canvas is what is left on screen, and the same notice is shown in the editor. A second catalogue Refresh now waits for the library list to reload, not only for the download. Not clicked through. Not in the installed app.

## An empty save still unlocks Organise after the canvas object is replaced (7 December 2026)

Adding a template writes the Terraform, then a layout pass or a catalogue-icon refresh replaces the canvas object while Save is asking whether those files would change. The preview comes back with nothing to write. Save stays disabled, and Organise still says to save first, because the baseline was only caught up when the canvas object was the exact one that was checked. The baseline is now caught up when the canvas on screen still generates the same Terraform as that check. An edit made while the preview is in flight keeps the old baseline. Not clicked through. Not in the installed app.

Check: `node --experimental-strip-types --test` on `serviceAdapter.test.ts` passed (36 pass, 0 fail).

## One catalogue download, and removal returns the package to Available (7 December 2026)

The library page ignored a second click on the same package. The Templates view did not, and the two screens did not share a download, so both could fetch the same package. The store now keeps one in-flight download per template and version. A click after that download finishes, including after a failure, starts again. Removing a downloaded package reloaded the library list and left the Available index as it was, so the package did not come back until the view was opened again. Removal now reads that index again. A forced library reload also waits for a read already in flight, then reads again, so it does not keep the list from before the download or the removal. Not clicked through. Not in the installed app.

## Catalogue calls reach the service (7 December 2026)

The library and the Templates view already called `refreshTemplateCatalogue`, `listOnlineTemplatePackages`, `downloadOnlineTemplatePackage`, and `removeOnlineTemplatePackage`. The desktop command and the Electron-main broker dropped those names, so Refresh, the Available shelf, a one-package download, and online removal stopped before the service. The command now forwards them. The broker accepts only an empty refresh, a page of `offset` and `limit` (limit 1–200), or a template id plus version. A client URL or path is refused. Refresh waits 15 minutes: the service fetches the index, then up to 200 packages one at a time, and skips a package it has already verified. One download waits 90 seconds. List and remove stay on the 30 second default. The same command was also dropping live Azure, AWS, and GCP offering calls and the unsaved-buffer projection (`projectEphemeralSnapshot`). Those now pass the existing workspace check. Not clicked through. Not in the installed app.

## Templates view reads the catalogue index once (7 December 2026)

Opening the Templates view asked for the catalogue index on every tree refresh, then asked again with force after the catalogue check. Each read announces a change, so the view refreshed itself in a loop. A failed library read did the same, because a missing page was treated as "not loaded yet". The view now loads the library and the index once. It reads the index again only when a catalogue refresh wrote packages. While that read is in flight the Available section says it is checking, not that nothing is waiting. The library page uses the same refresh rule. Not clicked through in the installed app.

Check: `node --experimental-strip-types --test` on `templateLibraryModel.test.ts` passed (12 pass, 0 fail). Extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0.

## Main is restored onto the product history (7 December 2026)

GitHub `main` had been moved onto a side history (`7e51517`) and no longer contained the 55 commits after `645188a`, including the catalogue shelf, the no-op save fix, live Azure/AWS/GCP offerings, and the start-canvas draft. This merge puts that history back and keeps the six commits from the side history: graph traversal indexing, the performance baseline, and the editable-forms expansion. The graph-performance handoff text lives with [the baseline](docs/cloudforge/graph-performance-baseline.md). Not an installer build.

## Templates sidebar can download a catalogue package (7 December 2026)

The library page lists packages that are not on this PC. The Templates view did not. It now has an **Available to download** section, filled from the same verified index, capped at 48 rows. Choosing a row, or the inline Download action, calls `downloadOnlineTemplatePackage`. After that the package moves to Downloaded. Refresh reloads the index. Not clicked through in the installed app.

Check: extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0.

## Template Library lists packages that are not downloaded yet (7 December 2026)

The service could already list the verified online catalogue (`listOnlineTemplatePackages`) and download one package (`downloadOnlineTemplatePackage`). The Template Library never called either of them, so Available packages had no shelf and no Download button. Refresh still only refreshed the whole catalogue. The library now reads that index when it opens and after Refresh, shows up to 48 not-downloaded packages, and downloads the one the user chooses. A package already on this PC stays in Downloaded. A missing catalogue does not blank the library. Search matches the shelf by name. Provider and level chips do not, because the index has no provider. Not clicked through in the installed app.

Checks: `node --experimental-strip-types --test` on `templateLibraryModel.test.ts` (12 pass) and `templateLibraryUi.test.ts` (20 pass). Extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0. `node --check` on `resources/templates/library.js` exited 0. Not clicked through in the app.

## Start Canvas Persistence Across Restart & All-8-RPC Multi-Cloud Release Smoke — 7 December 2026

- **Desktop (`fXrazor/cloudforge-code:main`, branch `fXrazor/persist-start-canvas-draft`):**
  - Added `extensions/cloudforge/studio/src/startCanvasDraft.ts` + `startCanvasDraft.test.ts` and wired `App.tsx` so an unsaved drawing started from the start screen (no architecture open) is debounced to `localStorage` (`cloudforge.startCanvasDraft.v1`, max 2 MiB, schema-validated), automatically restored on reopening/restarting the app with a status notice, and cleared once saved into a project (`incoming.clear`) or emptied.
  - Studio `check`, `build:webview`, and **471/471 tests passed** (0 failed).
- **Backend (`fXrazor/cloudforge-backend:main`, `e8e4fcfca36da1f94580dd54fea2a9b5b350e408`):**
  - Fixed Clippy warnings (`recovery.rs`, `workspace.rs`, `workspace/project.rs`) and kept read-only `open_workspace` from mutating architecture folders on disk (`align_folders: false` on `open_workspace`, `true` on `open_project`).
  - `cargo clippy --locked --all-targets -- -D warnings`: clean; `cargo test --locked -- --test-threads=1`: **338/338 passed** (1 ignored).
- **Staged release service & all-8-RPC live smoke (`Z:\CFStage\service-e8e4fcf\cloudforge-service.exe`):**
  - Commit: `e8e4fcfca36da1f94580dd54fea2a9b5b350e408`, Protocol `1`, `x64`, `10,891,264` bytes, SHA-256 `f48571f2eb56bb899c1207a506d5b1ce1d4c205c07a4ddf2b12b674f47755c37`.
  - Live framed JSON-RPC smoke across all 8 `CF-SDK-001` RPCs: pre-init (`-32003`), wrong `workspaceId` (`-32004`), and metacharacter/flag-injection (`-32602`) all passed; live Azure ARM (`listAzureVmSizes=1000`, `listAzureAksVersions=37`, `listAzureDiskSkus=7`, `listAzureVmImages=18`), live AWS (`listAwsInstanceTypes=1000`, `listAwsEksVersions=6`), GCP (`listGcpMachineTypes=cliMissing`, `listGcpGkeVersions=cliMissing` — `gcloud` not installed on this host); `stderr` 0 bytes; clean exit `0`.
- **Next:** Build a fresh paired Windows x64 installer in `E:\CFStage` (asking user for installer destination/overwrite first). The online-template shelf (`Q08`/`Q09`) is the section above.

## A no-op canvas save no longer blocks Organise (7 December 2026)

Adding a template writes its `.tf` file, then the canvas can still look dirty: Save lists those files and the guarded merge reports every one unchanged (disk revision and preview revision match, “0 of N files will change”). Organise treated that as unsaved work and refused to run. When a save-all preview changes nothing and the canvas is still the one that was checked, Studio adopts that canvas as the saved baseline and says nothing will be written. Organise can then split files. A real edit that arrives while the preview is in flight is not adopted. Terraform still loads every `.tf` file in the architecture folder as one configuration; moving a block between files in that folder does not change what it applies when the address stays the same. Not in the installed app. The installer was not rebuilt.

Checks: `node --experimental-strip-types --test src/serviceAdapter.test.ts` passed (35 pass, 0 fail). Studio `tsc -p extensions/cloudforge/studio/tsconfig.json --noEmit` exited 0. Not clicked through in the app.

## Adding a template reselects the open architecture (7 December 2026)

The Template Library can show the open project while the service has a different architecture selected, or still has the ids from before a reconnect. Adding the template then failed with "This canvas lost its link to the open project". The add now uses the same one-time recovery a canvas save uses: select the architecture again and retry the write. Not in the installed app. The installer was not rebuilt.

Check: extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` after this edit.

## CF-SDK-001 V3: GCP Live Offerings (`listGcpMachineTypes` & `listGcpGkeVersions`) — 7 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v3-gcp-live-offerings` (based on `origin/main` `3a9f5f33d63`), paired with `CloudForge-Backend` PR #33 merged on `origin/main` at `4bfa672ce421687ea3678426b14c39e4c6875587` (protocol v1 additive `listGcpMachineTypes` & `listGcpGkeVersions`, zero new Cargo dependencies).
- **What changed:**
  - **Electron-main broker (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`):** Allowlisted `'listGcpMachineTypes'` and `'listGcpGkeVersions'` with fail-closed validation (`workspaceId`, `location` `4..=40` lowercase alphanumeric + hyphen without `--`, optional `projectId` `6..=30` lowercase letter-start alphanumeric + hyphen without `--`).
  - **Extension host (`extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added on-demand `requestGcpMachineTypes` / `gcpMachineTypes` and `requestGcpGkeVersions` / `gcpGkeVersions` messages, strict parsers (capped at 1,000 machine types / 100 GKE versions), and session-only in-memory caches (`cachedGcpMachineTypes`, `cachedGcpGkeVersions`, never persisted to disk, never sent to AI).
  - **Studio webview (`extensions/cloudforge/studio/src/gcpOfferings.ts`, `gcpOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceFields.tsx`, `ResourceWorkspace.tsx`, `package.json`):**
    - Added explicit user-initiated **Load live machine types / Refresh** searchable picker on `google_compute_instance.machine_type` and `google_compute_instance_template.machine_type` showing vCPU / RAM / Shared specs, honest *"session-only · does not guarantee deployment capacity"* notice, and manual entry fallback.
    - Added explicit user-initiated **Load live GKE versions / Refresh** picker on `google_container_cluster.min_master_version` showing `Default` and release channel (`RAPID` / `REGULAR` / `STABLE`) tags, non-blocking `RAPID` channel warning, and manual entry fallback.
- **Checks run here (fresh across BOTH repos):**
  - Backend (`4bfa672`): `rustfmt --check` on changed files clean, `cargo test --locked credentials::tests::` **22/22**, `stage11_state_connections` **8/8**, protocol fixtures consistent.
  - Desktop Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Desktop Extension: `tsc`, `esbuild.mts`, and all extension tests passed (6/6 in `test/azureVmOfferings.test.ts`).
  - Desktop Studio: `check`, `build:webview`, and **468/468** passed (3/3 in `src/gcpOfferings.test.ts`).
- **Next:** All 3 major clouds (Azure V1 + AWS V2 + GCP V3) now have live SDK offerings wired end-to-end. Ready to stage a fresh paired release service + Windows x64 installer in `E:\CFStage` (asking user for installer destination/overwrite first).

## Plan initializes an incomplete lock, and Deploy names both engines (7 December 2026)

The Deploy panel named only OpenTofu. OpenTofu remains the engine when the configuration requires `registry.opentofu.org`. The help text now names every installed engine and says which one this plan uses. The preview button still names the engine that will run.

A plan that fails because a required provider has no selected version now runs offline init once from the local mirror and plans again. Init may write `.terraform.lock.hcl` only when the file is absent or a required provider has no selected version. A complete lock is not rewritten. A hash mismatch does not take this path. Protocol stays 1. The running app needs the matching service. The installer was not rebuilt.

Checks: `node --experimental-strip-types --test` on `serviceAdapters.test.ts` and `deployCopy.test.ts` passed (18 pass, 0 fail). Extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0. Studio `tsc -p extensions/cloudforge/studio/tsconfig.json --noEmit` exited 0. Not clicked through in the app.

## CF-SDK-001 V2: AWS Live Offerings (`listAwsInstanceTypes` & `listAwsEksVersions`) — 7 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v2-aws-live-offerings` (based on `origin/main` `b6d06fa646e`), paired with `CloudForge-Backend` PR #32 merged on `origin/main` at `e71eee3447971859a569efae9a0877ba9c9372b4` (protocol v1 additive `listAwsInstanceTypes` & `listAwsEksVersions`, zero new Cargo dependencies).
- **What changed:**
  - **Electron-main broker (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`):** Allowlisted `'listAwsInstanceTypes'` and `'listAwsEksVersions'` with fail-closed validation (`workspaceId`, `region` `4..=32` lowercase alphanumeric + hyphen without `--`, optional non-flag `profile` `1..=64` `[A-Za-z0-9_.-]`).
  - **Extension host (`extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added on-demand `requestAwsInstanceTypes` / `awsInstanceTypes` and `requestAwsEksVersions` / `awsEksVersions` messages, strict parsers (capped at 1,000 instance types / 100 EKS versions), and session-only in-memory caches (`cachedAwsInstanceTypes`, `cachedAwsEksVersions`, never persisted to disk, never sent to AI).
  - **Studio webview (`extensions/cloudforge/studio/src/awsOfferings.ts`, `awsOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceFields.tsx`, `ResourceWorkspace.tsx`, `package.json`):**
    - Added explicit user-initiated **Load live instance types / Refresh** searchable picker on `aws_instance.instance_type` and `aws_launch_template.instance_type` showing AZ count, honest *"session-only · does not guarantee deployment capacity"* notice, and manual entry fallback.
    - Added explicit user-initiated **Load live EKS versions / Refresh** picker on `aws_eks_cluster.version` showing `Default` / `Extended` tags, non-blocking Extended Support / Unsupported warnings, and manual entry fallback.
- **Checks run here (fresh across BOTH repos):**
  - Backend (`e71eee3`): `rustfmt --check` on changed files clean, `cargo test --locked credentials::tests::` **20/20**, `stage11_state_connections` **7/7**, protocol fixtures consistent.
  - Desktop Electron-main `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Desktop Extension: `tsc`, `esbuild.mts`, and all extension tests passed (including 5/5 in `test/azureVmOfferings.test.ts`).
  - Desktop Studio: `check`, `build:webview`, and **465/465** passed (including 3/3 in `src/awsOfferings.test.ts`).
- **Next:** **CF-SDK-001 V3 (GCP Live Offerings: `listGcpMachineTypes` & `listGcpGkeVersions`)**, or build a fresh release service + installer in `E:\CFStage` (asking user for destination/overwrite first).

## Project board shows health, provider and last edit (7 December 2026)

The gallery cards and the Projects tree already knew pieces of an architecture (errors on the tree, providers and last edit on the cards) and neither surface showed all of them. Both now use the same summary the service already returns, plus the diagnostics the open canvas already tracks.

- The tree row description is active / errors / warnings, then up to two providers, then `edited …`. The tooltip lists every provider.
- Gallery cards show the same error and warning counts on the existing status line, including while details are still loading. Search matches "error" and "warning".
- Card titles wrap onto two lines instead of one clipped line. Meta text wraps. The grid shrinks to the panel. The delete control stays visible when the device has no hover.
- Summaries load with the project, so the tree has them even when the gallery is closed. A failed summary still shows the cards as unavailable.

Checks: `node --experimental-strip-types --test` on `architectureStatus.test.ts` and `projectGallery.test.ts` passed (10 pass, 0 fail). Extension `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0. Not clicked through in the app.

## Open PR Sweep, Windows x64 Installer Build & `Z:\CFStage` Staging Rule — 7 December 2026

- **Paired revisions (0 open PRs across both repos):**
  - Desktop (`fXrazor/cloudforge-code:main`): `1adef2ad68205711a4908757428949f53493e585`
    - PR #61 (`938fa3199bb`): New Project `+`, reconnect-safe rename/save, and template target routing (`291/291` extension + `462/462` Studio tests).
    - PR #43 (`ac91c124af9`, PR closed): Unsaved-changes restore guard + Studio History tab (`HistoryPanel.tsx`; commit `7d6aaf1e` was already on `main`).
    - PR #21 (`1adef2ad682`, PR closed): Superseded on `main` except for the resizable Technical Graph details card (`TechnicalGraph.tsx`, `technical-graph.css`), which was landed and verified (`462/462` Studio tests).
  - Backend (`fXrazor/cloudforge-backend:main`): `76fbf9be77275a42369bedb7e06a33670f9bace5`
    - PR #31 (`76fbf9be`): Fixed missing `select_architecture` in `reopening_the_same_project_keeps_workspace_and_architecture_ids`, verified `328/328` Windows Rust tests (1 ignored), and merged.
- **Packaged Windows x64 installer & live-smoked payload:**
  - Installer: `E:\Orca\CloudForge-Code\swordtail\.build\win32-x64\user-setup\CloudForgeSetup-x64.exe` (`337,793,551` bytes, SHA-256 `54a3154b8eb07c26134e4e1dbbdb31adeb19f810636130f19ea4c6c4d1cce803`, unsigned local build).
  - Bundled `cloudforge-service.exe`: commit `76fbf9be77275a42369bedb7e06a33670f9bace5`, protocol `1`, `x64`, `10,407,936` bytes, SHA-256 `af5d6f6116b075ceba795db88eef83158b2d3d7694c574a5dfc2f1db703c0d44`.
  - Verification on packaged payload (`VSCode-win32-x64\resources\app`): `serviceArtifact.ts --verify` passed (all flags pinned); framed JSON-RPC live smoke against the packaged service passed in 12 s (pre-init/pre-workspace/wrong-workspace/metacharacter fail-closed checks OK; live Azure ARM returned `listAzureVmSizes=1000`, `listAzureAksVersions=37`, `listAzureDiskSkus=7`, `listAzureVmImages=18`; `stderr` 0 bytes; exit code 0).
- **Important staging rule (`AGENTS.md` updated in both repos):** This one-off installer was left at `E:\Orca\CloudForge-Code\swordtail\.build\win32-x64\user-setup\CloudForgeSetup-x64.exe` per user direction. **All future builds, upgrades, service release builds, and installers MUST be staged in `E:\CFStage`**, and agents must **always ask the user** before copying/publishing an installer whether to place it at a specific path/name or overwrite `E:\CFStage\CloudForgeSetup-x64.exe`.
- **Next:** Manual Workbench click-through of the installed app, or start `CF-SDK-001` V2 (AWS Live Offerings).

## Architecture rename prompt matches the Explorer folder (7 December 2026)

The rename dialog used to say the folder and Terraform files are not moved. The service now moves a local `architectures/<name>/` folder with the display name (backend `6d772fa`, protocol 1). The dialog and the folder-matching comment say that. Files inside the folder stay put. A linked repository folder is not moved. The project folder itself is not renamed. Comment and prompt only; not clicked through in the app. The installed CloudForge still runs the earlier debug service until the next release build.

## New Project "+" in the Project views (7 December 2026)

Dale's ask: a + to create a new project wherever there is a project tab.

- `cloudforge.createProject` now has the `$(add)` icon and sits first in the title bar of both Project views (Explorer and the CloudForge panel), with or without a project open.
- The no-project welcome now leads with New Project and Open Project buttons (`cloudforge.openWorkspace`, folder picker), then the clone links.

Only `package.json` and `package.nls.json` changed; JSON checked. Not clicked through in the app.

Also: renaming an architecture from the Studio title box failed with "Open a CloudForge project architecture before renaming it." the first time in a new project. The project had reloaded under new service ids while the canvas still held the old ones. `onRenameArchitecture` (extension.ts) now reuses `recoverWritableTarget` to follow the canvas's architecture by name before renaming (and reloads the project first if none is loaded). Host `tsc --noEmit` clean; not clicked through.

Also: templates go into the open architecture. After a reconnect the controller forgot the active architecture (its old id was not in the reloaded project), so "Add to …" was disabled and "Use template" made a new architecture. `setProject` now carries the active id across by name (`carryArchitectureId` in model.ts, tested). In the library page, "Use template" on cards and Quick look becomes "Add to <architecture>" when one is open; the details page leads with "Add to <architecture>" and keeps "New architecture" as the secondary choice. Tests: projectModel + templateLibraryUi 35 pass; host tsc clean; not clicked through.

The library's main buttons now depend on where it was opened. From an architecture's canvas (Studio Templates link, runHostAction `openTemplateLibrary` passes `'architecture'`): "Add to <architecture>" leads, "New architecture" is secondary. From the activity sidebar, Add Architecture or anywhere else: "Use template"/"Create architecture" leads and makes a new architecture in its own canvas tab, with "Add to …" as the secondary choice on the details page. Hover help on all of them.

Save after a fresh template could still fail with SCOPE_DENIED: the service had reconnected (new ids) but the project view had not reloaded yet, so `recoverWritableTarget` matched the stale id. It now reloads the project first when it still holds the stale workspace, then follows the architecture by name and retries. Host tsc clean; not clicked through.

Organise files said "Save first" after a save because it used the canvas-changed flag, which also counts moved or resized shapes. It now checks only for Terraform the files don't have yet (`changedFilePayloads`, the same check as the tab's dirty dot). Studio tsc clean.

Backend root cause (fixed in `cloudforge-backend` PR #31 `76fbf9be`): `openProject` now keeps the workspace id and each architecture's id by folder identity when reopening the same project root.

## CF-SDK-001 V1.4: Live Release Service Binary Staging & Framed JSON-RPC Smoke — 7 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v1-4-release-smoke` (docs-only, based on `origin/main` `788e875e3ed7f1782703d3bf57f3b5856545e1e5`), paired with `CloudForge-Backend` `origin/main` `14900fd52ca462c436a79d999d2563f98f59f88e` (PR #28 dispatch gate fix + PR #29 server-side regional SKU filtering via `az rest`, protocol `cloudforge-service-v1` version `1`).
- **Staged & verified release binary:**
  - Service commit: `14900fd52ca462c436a79d999d2563f98f59f88e`
  - Protocol version: `1`, Architecture: `x64`, Size: `10323968` bytes
  - SHA-256: `875b3efbb26f14d139ece005b6c28809d7332d8c5704bc1be411177e5567c049`
  - `node build/cloudforge/serviceArtifact.ts` staging + `--verify` (all flags pinned to Desktop `788e875e3ed7f1782703d3bf57f3b5856545e1e5`): passed (exit 0).
- **Live framed JSON-RPC stdio smoke against staged `cloudforge-service.exe` (13 s total, signed-in `az` CLI):**
  - `initialize` (`protocolVersion=1`, `serviceCommit=14900fd52ca462c436a79d999d2563f98f59f88e`) and `openWorkspace`: OK
  - Pre-`initialize` (`-32003`), pre-`openWorkspace` (`-32003`), wrong `workspaceId` (`-32004`), and invalid parameter rejection (`-32602`, 16 checks across all 4 RPCs): OK
  - `listAzureVmSizes` (`eastus`): `status=ok`, `skus=1000`
  - `listAzureAksVersions` (`eastus`): `status=ok`, `versions=37`
  - `listAzureDiskSkus` (`eastus`): `status=ok`, `skus=7`
  - `listAzureVmImages` (`eastus`): `status=ok`, `images=18`
  - Service `stderr`: empty (0 bytes); clean shutdown `exitCode=0`.
- **Paired Backend checks (`14900fd`):** `cargo test --locked` **315/315** (1 ignored), Clippy `-D warnings`, `rustfmt --check` clean.
- **Next:** Package Windows proof installer with `14900fd52ca462c436a79d999d2563f98f59f88e` / `875b3efbb26f14d139ece005b6c28809d7332d8c5704bc1be411177e5567c049`, or begin the next `CF-SDK-001` cloud provider slice (AWS / GCP live offerings once gated).

## Draw first, save into a project in one step (7 December 2026)

Dale's ask: a more streamlined way to start, so people can build an architecture freely and save it later.

- Save on the start canvas with no project open now asks "Save in a new project" or "Save in an existing project" and opens that project in the same window (no second window). The drawing (files from `newArchitectureFiles` + layout seed) is kept in globalState under `cloudforge.pendingCanvasDraft` across the reload, then:
  - new project: `startNewProject` creates the first architecture from the draft instead of the empty starter, with the layout seeded as-is;
  - existing project: `savePendingCanvasDraft` asks for the architecture name and creates it from the draft.
- The draft is used once, only within 15 minutes, and only by the project it was meant for (`src/project/pendingCanvasDraft.ts`, test `test/pendingCanvasDraft.test.ts`). Drafts over 4 MB are not carried (warning shown).
- `openProjectInNewWindow` and the new flow share `pickProjectToOpen`.

Tests: extension `tsc --noEmit -p extensions/cloudforge` clean; `node --experimental-strip-types --test test/pendingCanvasDraft.test.ts` 3 pass. Not clicked through in the app.

Open: the start canvas itself is not yet kept across an app restart without Save (next slice).
## Draw first, save later (7 December 2026)

Dale asked for a simpler way to start: build an architecture freely, then save it.

- The start screen has a **Start drawing** button, both with and without a project. It hides the start screen so you can draw on a blank canvas.
- If the host refreshes the start screen while you draw (for example, the project changes), the drawing is kept. The canvas only resets to blank when the drawing has been saved as an architecture (the `empty` message's new `clear` flag) or when you leave an architecture.
- **Save with no project open:** CloudForge asks for a project name and folder, creates the project and opens it in this window. The drawing (files and layout) is carried across the window reload in the pending-new-project note, and becomes the project's first architecture, with its layout kept (`createProject(explicitNewWindow, draft)`, `startNewProject`).
- **Save with a project but no architecture:** this is unchanged from PR #56. It asks for a name and creates the architecture from the drawing.

Tests: Studio tsc is clean and `npm test` passes 462/462. `tsc -p extensions/cloudforge --noEmit` on the extension host is clean. Not checked in the running app.

## Smoother project start, template redirect, one dev-update script (7 December 2026)

Dale's report: in a new project, Save on a drawn canvas failed ("Guarded draft save is not available") and sent him to the Projects view; adding a template to an architecture left him on the library; updating the installed app for a test needed the installer.

- Save with no architecture open now creates one from the canvas: Studio sends `saveAsNewArchitecture` (every file from `newArchitectureFiles` plus `buildTemplateLayout`), the host asks for a name (default: the project's), creates `architectures/<name>/` through the service with those files, seeds the layout as-is, opens its tab and puts the start canvas back to blank. With no project open it offers New Project / Open Project (in a new window, so the drawing stays). `controller.ts` `createArchitectureFromCanvas`, `promptArchitectureName` (shared with Create Architecture), `protocol.ts`, `canvasPanel.ts`, `extension.ts`, `App.tsx` `openSave` and Ctrl+S.
- A canvas tab left on old ids after a reconnect no longer says "Open this architecture from the current project to reconnect its tab": when it becomes active it finds its architecture in the reconnected project by name, rebinds to the new ids and opens it (`activate` in extension.ts; `ensureActiveScope` re-checks the rebound graph).
- Opening an architecture from the Projects view after a reconnect reuses its open tab instead of opening a second copy with a re-arranged layout: `CloudForgeCanvasTabs.entryFor` matches a tab on old ids by architecture name and rebinds it (used by `show` and `updateIfOpen`).
- Adding a template to the open architecture now brings that architecture's canvas tab forward (`canvas.show` instead of `updateIfOpen` in `applyNewArchitectureFiles`).
- `build/cloudforge/dev-update.ps1` replaces `sync-extension.ps1` and `sync-service.ps1`. It finds the install from its uninstall entry, builds the extension and Studio into a staging folder and swaps it in by renames, so a failed build or a file in use changes nothing. It keeps the installer's copy as `cloudforge.installer` (`-Restore` puts it back), stamps `dev-update.json` (`-Status`), and with `-Service` builds and stages the backend using the protocol version the installed app already has. It refuses the service update while CloudForge runs. Desktop core (`src/vs`) or protocol changes still need the installer.

Tests: Studio tsc clean, `npm test` 457 pass; host extension `tsc -p extensions/cloudforge --noEmit` clean. `dev-update.ps1` parses, `-Status` works against the installed app, and the folder swap was checked in a temp folder (normal, repeated, and with a file in use). I did not run a real build-and-swap into the installed app.

## Template layout kept after save (6 December 2026, late)

Dale's report: after importing the Azure zone-redundant web app template, saving moved resources out of their boxes on the canvas.

Cause: creating an architecture from a template writes its marker file, the project watcher reconnects, and the service mints a new workspace id on every `openProject`, so every architecture id changes. The save recovers the tab (`recoverWritableTarget` → `canvas.rebind`), but the refreshed graph then reaches Studio under a new id. Studio treated it as a different architecture and auto-arranged it, and the host found no saved layout under the new id.

Fix (desktop only, no service change):
- `canvasPanel.ts`: the canvas view state is also stored under `name:<architecture name>` and read from there when the id is new. The cap is raised to 64 entries because each architecture now uses two.
- `serviceAdapter.ts` `continuesArchitecture` and `App.tsx`: a graph with a new workspace id and the same architecture name is treated as the same canvas (layout, edits and baseline kept).
- Test: "a reconnect that gives the same architecture new ids keeps the canvas" in serviceAdapter.test.ts.

Tests: Studio `npx tsc --noEmit -p .` clean; `npm test` 456 pass, 0 fail. The host change (canvasPanel.ts) was not type-checked here. Run `pnpm run gulp compile-extensions` before the next installer.

Open: the cleaner fix is in the service, which could reuse the workspace id when it reopens the same folder. No installer was built for this.

## Non-subnet fixes on main (Dale's go, 6 December 2026, evening)

Built on main 8c5db0e6 (PR #48). Dale asked for the non-subnet parts of PR 42 only; the address planner and Azure reserved-subnet checks stay out because main already has them (networkAddressing.ts, providerFormRules.ts, diagnostics.ts).

Merged in this branch:
- Region matching: a stored region code (`uksouth`, `francecentral`) maps onto the listed label (`UK South`, `France Central`). Fixes the false "Choose a listed value" on a valid region. `src/regionMatch.ts` (+ test), used in diagnostics.ts, ResourceFields.tsx and resourceValues.ts.
- Saved resources keep their Terraform identifier: the identifier is read-only once saved and the canvas writes no `moved` blocks. Renaming a label in the code view still produces one; that needs a backend change.
- Subnets stay in their VNet after reopen: `appearance()` in serviceAdapter.ts saves the effective visual parent (`visualParentId ?? parentId`). Test: "a subnet nested by its Terraform parent stays in its VNet after reopen".
- Responsive code view: header wraps and stacks below 420px (`container: inspector`), Monaco wraps lines and resets horizontal scroll after reveal, `.inspector` overflow-wrap is break-word.

Not merged (in PR 42's history, dropped on purpose): addressPlanner.ts + its component, reservedSubnets.ts + its test, and the planner CSS. Use main's planner and reserved-subnet code.

Tests: `npx tsc --noEmit -p .` clean; `npm test` 453 pass, 0 fail (in the cloud container).

Open:
- Windows check and a new installer build (needs Dale's go).
- Dale's region error on his installed build should be gone with this; confirm on the new build.
## CF-SDK-001 V1.3: Azure Live Managed Disk SKUs & Popular VM Images (`listAzureDiskSkus` & `listAzureVmImages`) — 6 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v1-3-azure-disks-images` (based on `origin/main` `509964b2d30`), paired with `CloudForge-Backend` PR #27 merged on `origin/main` at `f98ff55117150cc9a5e5af76624b6d0ef706473f` (protocol v1 additive `listAzureDiskSkus` & `listAzureVmImages`, zero new Cargo dependencies).
- **What changed:**
  - **Electron-main broker (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`):** Allowlisted `'listAzureDiskSkus'` and `'listAzureVmImages'` sharing the fail-closed `workspaceId` / `location` (`^[a-z0-9]{2,40}$`) / optional UUID `subscriptionId` validator.
  - **Extension host (`extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added on-demand `requestAzureDiskSkus` / `azureDiskSkus` and `requestAzureVmImages` / `azureVmImages` messages, strict parsers capped at 100 entries each, and session-only in-memory caches (`cachedAzureDiskSkus`, `cachedAzureVmImages`, never persisted to disk, never sent to AI).
  - **Studio webview (`extensions/cloudforge/studio/src/azureVmOfferings.ts`, `azureVmOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceFields.tsx`, `ResourceWorkspace.tsx`):**
    - Added explicit user-initiated **Load live disk SKUs / Refresh** picker on `azurerm_managed_disk.storage_account_type` (SKU name, tier, zones, `Restricted` badge, non-blocking restriction warning, honest *"session-only · does not guarantee deployment capacity"* notice).
    - Added collapsible **VM image presets (Optional)** picker on `azurerm_linux_virtual_machine` and `azurerm_windows_virtual_machine` (`applyVmImageToBlocks`) where clicking a live popular image (e.g. `Ubuntu2204`, `Win2022Datacenter`) populates `source_image_reference` (`publisher`, `offer`, `sku`, `version`) in one click.
- **Checks run here (fresh across BOTH repos — 1,059 / 1,059 passed, 0 failed):**
  - Backend (`f98ff55`): `cargo test --locked` **314/314** (1 ignored), Clippy `-D warnings`, `rustfmt --check`, 52 protocol fixtures clean.
  - Desktop Electron-main root `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Desktop Extension (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): `tsc`, `esbuild.mts`, and **287/287** passed (including **4/4** in `test/azureVmOfferings.test.ts`).
  - Desktop Studio: `check`, `build:webview`, and **458/458** passed (including **5/5** in `src/azureVmOfferings.test.ts`).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through against a signed-in `az` session.
- **Next:** Build & live-smoke release `cloudforge-service.exe` (`f98ff55`) over framed JSON-RPC stdio against real `az` CLI (V1.4), or begin AWS/GCP live offerings once gated.

## CF-SDK-001 V1.2: Azure Live AKS Kubernetes Versions (`listAzureAksVersions`) — 6 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v1-2-azure-aks-versions` (based on `origin/main` `38a1460c104`), paired with `CloudForge-Backend` PR #26 merged on `origin/main` at `6afa5782b1b86466455910d9b5af5c4491275fe4` (protocol v1 additive `listAzureAksVersions`, zero new Cargo dependencies).
- **What changed:**
  - **Electron-main broker (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`):** Allowlisted `'listAzureAksVersions'` sharing the fail-closed `workspaceId` / `location` (`^[a-z0-9]{2,40}$`) / optional UUID `subscriptionId` validator.
  - **Extension host (`extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added on-demand `requestAzureAksVersions` / `azureAksVersions` messages, strict `parseAzureAksVersionsPayload` (200-version cap), and session-only in-memory cache `cachedAzureAksVersions` keyed by `workspaceId|location` (never persisted to disk, never sent to AI).
  - **Studio webview (`extensions/cloudforge/studio/src/azureVmOfferings.ts`, `azureVmOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceFields.tsx`, `ResourceWorkspace.tsx`):** Added explicit user-initiated **Load live AKS versions / Refresh** picker on `azurerm_kubernetes_cluster.kubernetes_version` showing `Default` / `LTS` / `Preview` tags, non-blocking warning when a preview release is selected, honest *"session-only · regional availability may change"* notice, and full manual entry preservation.
- **Checks run here (fresh across BOTH repos — 1,052 / 1,052 passed, 0 failed):**
  - Backend (`6afa578`): `cargo test --locked` **310/310** (1 ignored), Clippy `-D warnings`, `rustfmt --check`, 52 protocol fixtures clean.
  - Desktop Electron-main root `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Desktop Extension (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): `tsc`, `esbuild.mts`, and **285/285** passed (including **3/3** in `test/azureVmOfferings.test.ts`).
  - Desktop Studio: `check`, `build:webview`, and **457/457** passed (including **4/4** in `src/azureVmOfferings.test.ts`).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through against a signed-in `az` session.
- **Next:** Rebuild/stage `cloudforge-service.exe` from `6afa578` for live smoke testing against a signed-in `az` session, or continue with the next `CF-SDK-001` V1 slice (Azure Managed Disk SKUs / VM images).

## CF-SDK-001 V1: Azure Live VM Offerings (`listAzureVmSizes`) — 6 December 2026

- **Workspace & paired Backend revision:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/cf-sdk-v1-azure-vm-offerings` (based on `origin/main` `ac9ba96a750`), paired with `CloudForge-Backend` PR #25 merged on `origin/main` at `06219f18290162b8fe2190df78cacd1a3767c1a6` (protocol v1 additive `listAzureVmSizes`, zero new Cargo dependencies). Specification in [SPEC-cf-sdk-v1-azure-vm-offerings.md](spec/SPEC-cf-sdk-v1-azure-vm-offerings.md).
- **What changed:**
  - **Electron-main broker (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`):** Allowlisted `'listAzureVmSizes'` with strict fail-closed validation (`workspaceId` opaque ID, `location` `^[a-z0-9]{2,40}$`, optional UUID `subscriptionId`).
  - **Extension host (`extensions/cloudforge/src/canvas/protocol.ts`, `serviceAdapters.ts`, `canvasPanel.ts`, `extension.ts`, `test/azureVmOfferings.test.ts`):** Added on-demand `requestAzureVmSizes` / `azureVmSizes` protocol messages, strict `parseAzureVmSizesPayload` (capped at 1,000 SKUs), and a session-only in-memory cache keyed by `workspaceId|location` (never written to disk, never sent to AI).
  - **Studio webview (`extensions/cloudforge/studio/src/azureVmOfferings.ts`, `azureVmOfferings.test.ts`, `webviewBridge.ts`, `App.tsx`, `ResourceFields.tsx`, `ResourceWorkspace.tsx`, `editor-refinement.css`, `package.json`):** Added explicit user-initiated **Load live SKUs / Refresh** picker on `azurerm_linux_virtual_machine` and `azurerm_windows_virtual_machine` `size` fields (searchable SKU list with vCPUs, memory, zones, and `Restricted` badge; non-blocking restriction warnings; honest *"session-only · does not guarantee deployment capacity"* notice; automatic `zone` dropdown constraint from the selected SKU's available zones; manual free-text entry always preserved).
- **Checks run here (fresh across BOTH repos — 1,047 / 1,047 passed, 0 failed):**
  - Backend (`06219f1`): `cargo test --locked` **307/307** (1 ignored), Clippy `-D warnings`, `rustfmt --check`, 52 protocol fixtures clean.
  - Desktop Electron-main root `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean (exit 0).
  - Desktop Extension (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): `tsc`, `esbuild.mts`, and **284/284** passed (including **2/2** in `test/azureVmOfferings.test.ts`).
  - Desktop Studio: `check`, `build:webview`, and **456/456** passed (including **3/3** in `src/azureVmOfferings.test.ts`).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through against a signed-in `az` session.
- **Next:** Rebuild/stage `cloudforge-service.exe` from `06219f1` when ready for live click-through, or proceed to the next `CF-SDK-001` V1 slice (e.g. Azure VM images / disk SKUs / AKS Kubernetes versions, or AWS/GCP live offerings once gated).

## Template Wizard Input Height Fix & Unsaved-Progress Close Guard — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/template-wizard-height-and-close-guard`, based on `origin/main` (`645188a7042`). Desktop Extension template library UI only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/resources/templates/library.css`, `library.js`, `extensions/cloudforge/test/templateLibraryUi.test.ts`):**
  - **Uniform 32px wizard input heights (`library.css`):** Added `.m-body > * { flex-shrink: 0; }` and `width: 100%; height: 32px; min-height: 32px; flex-shrink: 0;` on `.field .input, .field select.input` (and `width: 100%; flex-shrink: 0;` on `textarea.input`) so Chromium's vertical flex overflow inside `.m-body` can no longer crush individual parameter inputs to uneven heights.
  - **Unsaved-progress close guard (`library.js`, `library.css`):** Added `modalHasProgress()`, `requestCloseModal()`, and an inline `.m-confirm-close` confirmation bar (`role="alert"`, **Keep editing** / **Discard & close**) whenever a user accidentally clicks the backdrop (`data-scrim`), clicks Close/Cancel (`data-close-modal`), or presses `Escape` while the Create or Add Template wizard has progress (past Step 1 or any entered value). Clean modals with no progress still close immediately.
  - **Regression test (`test/templateLibraryUi.test.ts`):** Verifies the CSS flex-shrink/height rules and the JS close-guard wiring.
- **Checks run here (fresh after final edits):**
  - `node --check extensions/cloudforge/resources/templates/library.js`: clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - Extension unit tests (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): all passed, 0 failed (including **2/2** in `test/templateLibraryUi.test.ts`).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Ready for next Studio feature or `CF-SDK-001` Gates B–E specification.

## Multi-AZ Subnet Helper, Azure Delegation Presets, AWS SG Inline Conversion & SQL/RDS/EKS/Firewall Rules — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/studio-multicloud-rules-and-helpers`, based on `origin/main` (`8c5db0e6439`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/studio/src/networkAddressing.ts`, `networkAddressing.test.ts`, `providerFormRules.ts`, `providerFormRules.test.ts`, `ResourceFields.tsx`, `App.tsx`, `NETWORK-ADDRESSING-PLAN.md`):**
  - **Multi-AZ Subnet Layout Helper (`networkAddressing.ts`, `ResourceFields.tsx`, `App.tsx`):** Added `planMultiAzSubnets(architecture, network, count, prefix)` and one-click `+ 2 zones` / `+ 3 zones` actions in the expandable Network Subnets section (pre-filling non-overlapping aligned CIDRs and AWS `availability_zone` `<region>a/b/c`), completing **all 8 slices** of `NETWORK-ADDRESSING-PLAN.md`.
  - **Guided Azure Service Delegation Presets (`networkAddressing.ts`, `ResourceFields.tsx`):** Added `buildDelegationBlock` + a collapsible **Service delegation (Optional)** preset picker on `azurerm_subnet` listing common Azure PaaS delegations with their minimum CIDR sizes (`App Service /28`, `Container Apps /27`, `SQL MI /27`, `PostgreSQL /28`, `MySQL /28`, `ACI /29`, `NetApp /28`).
  - **AWS Security Group Inline Rule Conversion (`providerFormRules.ts`, `ResourceFields.tsx`, `App.tsx`):** Added `inlineAwsSgRulesToConvert` + one-click **Convert N inline rules to separate resources** turning inline `ingress {}` / `egress {}` blocks on `aws_security_group` into separate `aws_vpc_security_group_ingress_rule` / `aws_vpc_security_group_egress_rule` resources wired to `security_group_id`.
  - **Expanded Cross-Cloud Form Rules (`providerFormRules.ts`, `providerFormRules.test.ts`):** Added local provider validation for `azurerm_mssql_server` / `azurerm_postgresql_flexible_server` (naming), `aws_db_instance` (identifier naming + `backup_retention_period` `0..35`), `aws_eks_cluster` (naming), and `google_compute_firewall` (`priority` `0..65535` + public `0.0.0.0/0` SSH/RDP ingress warning).
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **453/453 passed, 0 failed** (including **16/16** in `src/networkAddressing.test.ts` and **4/4** in `src/providerFormRules.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **280/280 passed, 0 failed**.
  - Impeccable mechanical detector (`impeccable detect --json src/ResourceFields.tsx src/App.tsx`): `[]` (0 findings).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** All slices in `NETWORK-ADDRESSING-PLAN.md` (0–8) and inline→separate conversions across Azure/AWS networks, NSGs, SGs, and route tables are complete. Ready for `CF-SDK-001` Gates B–E specification or next Studio feature.

## Expandable Multi-Cloud Subnets, Custom/Variable Subnet Creation, Attach Existing & Route Table Conversion — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/expandable-subnets-multicloud-ux`, based on `origin/main` (`544eb77c4ed`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/studio/src/childResources.ts`, `childResources.test.ts`, `networkAddressing.ts`, `networkAddressing.test.ts`, `providerFormRules.ts`, `providerFormRules.test.ts`, `ResourceFields.tsx`, `App.tsx`, `editor-refinement.css`):**
  - **Expandable Subnets section & flat Address Planner (`ResourceFields.tsx`, `editor-refinement.css`, `networkAddressing.ts`):** Converted the static nested-card Subnets box into a collapsible `<details className="form-section separate-child-section" open>` matching `Links`/`Outputs`, replaced wrapped bullet lists with single-line flex rows (`subnet_name` left, tabular-nums `CIDR · N usable` or `var.<name>` right), flattened `.address-planner` with a hairline divider (eliminating the nested card), used an aligned auto-fill chip grid, and added `formatUtilizationLabel` so small subnets in large `/8` spaces display `<1% used` instead of `0% used`.
  - **Manual CIDR, Variable Binding & Attach Existing Subnets (`ResourceFields.tsx`, `App.tsx`, `networkAddressing.ts`, `childResources.ts`):** Added a compact **Custom / Variable…** composer inside the expandable Subnets section supporting optional custom name, live-validated manual IPv4/IPv6 CIDR, or binding to an existing architecture variable (`subnetRangeFieldBinding`, fixing JSON `bindingKey` parsing in `addressRanges`), plus an **Attach existing** picker (`separate.attachable`) to reparent standalone subnets on the canvas into the network in one click.
  - **Multi-Cloud Parity across Azure, AWS & GCP (`childResources.ts`, `providerFormRules.ts`, `ResourceFields.tsx`, `App.tsx`):** Extended `separateChildResources` to `aws_vpc` → `aws_subnet` (`cidr_block`) and `google_compute_network` → `google_compute_subnetwork` (`ip_cidr_range`), and added `inlineRoutesToConvert` + one-click **Convert N inline routes to separate resources** for `azurerm_route_table` (`azurerm_route`) and `aws_route_table` (`aws_route`), matching Azure NSG inline rule conversion.
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **451/451 passed, 0 failed** (including **2/2** in `src/childResources.test.ts`, **15/15** in `src/networkAddressing.test.ts`, and **3/3** in `src/providerFormRules.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **280/280 passed, 0 failed**.
  - Impeccable mechanical detector (`impeccable detect --json src/ResourceFields.tsx src/App.tsx src/editor-refinement.css`): 0 findings on all changed lines.
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Ready for `CF-SDK-001` Gates B–E specification (V1 Azure Live Offerings) or additional cross-cloud form polish whenever directed.

## IPv6 Dual-Stack Validation (Slice 8), NSG Rule UX & Cross-Cloud Provider Form Rules — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/ipv6-nsg-ux-and-form-rules`, based on `origin/main` (`e8ed318f3a6`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/studio/src/networkAddressing.ts`, `networkAddressing.test.ts`, `providerFormRules.ts`, `providerFormRules.test.ts`, `diagnostics.ts`, `ResourceFields.tsx`, `App.tsx`, `package.json`, `NETWORK-ADDRESSING-PLAN.md`):**
  - **Network Addressing Slice 8 (IPv6 / Dual-Stack):** Added 128-bit `BigInt` `ipv6Range` & `formatIpv6Cidr` (RFC 4291/5952 `::` compression) and wired IPv6 CIDR syntax, host-bit alignment, subnet-inside-network containment, intra-network overlap, and peered-network overlap checks into `networkAddressing.ts` and `diagnostics.ts` (replacing the previous "IPv6 range checks are not available locally" warning).
  - **NSG Rule UX Polish (`providerFormRules.ts`, `ResourceFields.tsx`, `App.tsx`):** Added `nextNsgRulePriority(architecture, nsg, direction)` (computes next free Inbound/Outbound priority in `100..4096` across inline and separate rules) and `inlineNsgRulesToConvert(nsg)` + one-click **Convert N inline rules to separate resources** action (creates separate `azurerm_network_security_rule` resources wired to the NSG via `network_security_group_name` and removes the inline blocks).
  - **Cross-Cloud Provider Form Rules (`providerFormRules.ts`, `providerFormRules.test.ts`, wired into `diagnostics.ts`):** Added deterministic local validation (independent of live Cloud SDKs) for `azurerm_storage_account` (3–24 lowercase alphanumeric name, `min_tls_version >= TLS1_2`), `azurerm_key_vault` (naming + `soft_delete_retention_days` `7..90`), `azurerm_container_registry` (5–50 alphanumeric name), `azurerm_kubernetes_cluster` (`default_node_pool` autoscaler `min_count <= max_count`), `aws_s3_bucket` (DNS/IPv4 bucket naming), `aws_vpc_security_group_*_rule` / `aws_security_group_rule` (`from_port <= to_port` in `0..65535` + public `0.0.0.0/0` SSH/RDP warning), and `google_storage_bucket` (naming & `goog`/`google` prefix ban).
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **449/449 passed, 0 failed** (including **14/14** in `src/networkAddressing.test.ts` and **3/3** in `src/providerFormRules.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **280/280 passed, 0 failed**.
  - Impeccable mechanical detector (`impeccable detect --json src/ResourceFields.tsx src/App.tsx`): `[]` (0 findings).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Network Addressing Slices 0–8 (all IPv4 & IPv6 checks) are complete; only the optional per-AZ layout helper remains. Ready to design/align live SDK-backed form pickers once `CF-SDK-001` gates open.

## Network Addressing Slices 5 & 7 + NSG Rule & Association Validation Overhaul — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/network-slice-7-and-nsg-rules`, based on `origin/main` (`5eacf862e0f`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/studio/src/networkAddressing.ts`, `networkAddressing.test.ts`, `diagnostics.ts`, `resourceLinks.ts`, `ResourceLinks.tsx`, `attributeBlocks.test.ts`, `resourceLinks.test.ts`, `formBuildTerraform.ts`, `NETWORK-ADDRESSING-PLAN.md`):**
  - **Network Addressing Slice 7 (Azure Subnet Delegations):** Added `AZURE_SUBNET_DELEGATIONS` / `subnetDelegationRule` enforcing minimum subnet sizes for common Azure service delegations (`Microsoft.Web/serverFarms` `/28`, `Microsoft.App/environments` `/27`, `Microsoft.Sql/managedInstances` `/27`, `Microsoft.DBforPostgreSQL/flexibleServers` `/28`, `Microsoft.DBforMySQL/flexibleServers` `/28`, `Microsoft.ContainerInstance/containerGroups` `/29`, `Microsoft.Netapp/volumes` `/28`) and Azure's single-delegation-per-subnet limit.
  - **Network Addressing Slice 5 (AWS/GCP Secondary CIDRs):** Extended `addressRanges` to include `aws_vpc_ipv4_cidr_block_association` secondary VPC CIDR blocks and extended `addressFindings` to validate GCP `secondary_ip_range` CIDR alignment and overlap against primary and sibling secondary ranges.
  - **NSG Rules & Association Rules Overhaul (`diagnostics.ts`, `resourceLinks.ts`, `ResourceLinks.tsx`, `formBuildTerraform.ts`):**
    - Extended `securityRuleFindings` to validate **separate `azurerm_network_security_rule` resources** (priority `100..4096`, unique priority per direction, unique rule name per NSG) in addition to inline `security_rule {}` blocks.
    - Enforced Azure's singular vs. plural exclusivity (`source_port_range`/`source_port_ranges`, `destination_port_range`/`destination_port_ranges`, `source_address_prefix`/`source_address_prefixes`, `destination_address_prefix`/`destination_address_prefixes`) and added public admin-port exposure warnings (Inbound `Allow` from `*`/`Internet`/`0.0.0.0/0` to ports `22`, `3389`, `5985`, `5986`, or `*`).
    - Added 1-to-1 single-slot association conflict checks (`azurerm_subnet_network_security_group_association`, `azurerm_network_interface_security_group_association`, `azurerm_subnet_route_table_association`), forbidden NSG association errors on `AzureFirewallSubnet` / `AzureFirewallManagementSubnet` / `RouteServerSubnet`, and unassociated NSG warnings when an NSG has rules but no subnet/NIC association.
    - Added `associationConflictReason` in `resourceLinks.ts` and wired it into `ResourceLinks.tsx` so the **Associate with** picker prevents creating duplicate 1-to-1 NSG/route-table associations or associating NSGs with forbidden reserved subnets.
    - Updated `formBuildTerraform.ts` to seed `priority` fields with `'100'` instead of `'1'` so generated Azure NSG rules satisfy the `100..4096` rule.
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **445/445 passed, 0 failed** (including **13/13** in `src/networkAddressing.test.ts`, **6/6** in `src/attributeBlocks.test.ts`, and **4/4** in `src/resourceLinks.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **280/280 passed, 0 failed**.
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Remaining items in `NETWORK-ADDRESSING-PLAN.md` are per-AZ subnet layout helper (Slice 5 remainder) and IPv6/dual-stack validation (Slice 8).

## Project board: delete architecture (spec-driven, option A) — Claude, 6 December 2026

Spec [SPEC-project-board-delete.md](spec/SPEC-project-board-delete.md) (approved, deletion authority = new Rust method). Plan [project-board-delete-plan.md](docs/cloudforge/tasks/project-board-delete-plan.md). Cross-repo: Backend `deleteArchitecture` + guarded `remove_child` (CloudForge-Backend `c16dc2e`), desktop wiring here.

- **What (desktop):** added `controller.deleteArchitecture` (confirmation naming the architecture → service `deleteArchitecture` → on success reload project + clear an open canvas for it + truthful message; on failure leave board unchanged), registered `cloudforge.deleteArchitecture` command (palette + tree context menu on readable architecture rows, nls title), and added a per-card delete control to the gallery/board webview (posts a `delete` message). Strict parsing preserved; the extension reads no files — the Rust service deletes.
- **Files:** `src/project/controller.ts`, `src/project/index.ts`, `src/project/galleryPanel.ts`, `src/project/galleryHtml.ts`, `package.json`, `package.nls.json`, `test/projectGallery.test.ts`.
- **Checks:** extension `tsc` clean, full suite **281/281**, esbuild exit 0, manifests valid JSON. Backend `c16dc2e`: build, 244 tests, clippy, fmt clean. Not run: live Workbench delete (needs a rebuilt service with `deleteArchitecture`).
- **Remaining (capabilities 2–3):** board-view health surfacing and layout CSS fixes still to do per the plan.

## Network Addressing Slices 1 & 6: Visual Address Planner & Inline Subnet Conversion — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/network-addressing-slices-1-6`, based on `origin/main` (`1598eee05bd`). Desktop Studio only; zero Rust backend or canonical protocol changes. Paired Backend docs cleanup merged in `CloudForge-Backend` PR #24 (`78457e7`).
- **What changed (`extensions/cloudforge/studio/src/networkAddressing.ts`, `networkAddressing.test.ts`, `ResourceFields.tsx`, `App.tsx`, `editor-refinement.css`, `NETWORK-ADDRESSING-PLAN.md`):**
  - **Slice 1 (Visual Address-Planner Bar):** Added pure `networkAddressPlan(architecture, network, targetPrefix, maxCandidates)` partitioning each VNet/VPC IPv4 space into contiguous used/free segments with utilization percentage and bounded aligned free-block discovery (`MAX_PLAN_SCAN_STEPS = 4096`). Rendered contextually inside the Network **Subnets** card (`ResourceFields.tsx`, styled in `editor-refinement.css`) with a proportional bar (clicking a used segment reveals that subnet), `/24 /26 /27 /28` size selector (`aria-pressed`), and clickable free-block chips that create a subnet pre-filled with the exact chosen CIDR.
  - **Slice 6 (One-Click Inline Subnet Conversion):** Added pure `inlineSubnetsToConvert(network)` extracting inline `subnet {}` blocks from `azurerm_virtual_network` (name with fallback, `address_prefixes`/`address_prefix`, optional `security_group`), wired to **Convert N inline subnets to separate resources** in `ResourceFields.tsx` + `App.tsx` (creates matching `azurerm_subnet` resources inside the VNet preserving their names and CIDRs, and removes the inline blocks cleanly).
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **441/441 passed, 0 failed** (including **11/11** in `src/networkAddressing.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **279/279 passed, 0 failed**.
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Remaining slices in `NETWORK-ADDRESSING-PLAN.md` are Slice 5 remainder (AWS/GCP secondary ranges & per-AZ helper), Slice 7 (subnet delegations & service endpoints), and Slice 8 (IPv6).

## Network Addressing Slices 2–4 & Multi-Cloud Subnet Parity — 6 December 2026

- **Workspace & branch:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/network-addressing-slices-2-3`, based on `origin/main` (`a6943d8008d`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **What changed (`extensions/cloudforge/studio/src/networkAddressing.ts`, `networkAddressing.test.ts`, `diagnostics.ts`, `ResourceFields.tsx`, `App.tsx`, `NETWORK-ADDRESSING-PLAN.md`):**
  - **Slice 2 (Reserved Azure subnets & usable host counts):** Added `usableHostCount(prefix, provider)` (Azure/AWS reserve 5, GCP reserves 4), `reservedSubnetRule` enforcing exact names and minimum CIDRs (`GatewaySubnet` `/27`, `AzureFirewallSubnet` `/26`, `AzureFirewallManagementSubnet` `/26`, `AzureBastionSubnet` `/26`, `RouteServerSubnet` `/27`), near-miss reserved name warnings, provider minimum subnet size checks (Azure `/29`, AWS `/28`, GCP `/29`), and usable host count display in `addressHint` and the Network **Subnets** card (`ResourceFields.tsx`).
  - **Slice 3 (Peered/connected cross-network overlap):** Added `peeredNetworkPairs` detecting directly connected networks and peering resources (`azurerm_virtual_network_peering`, `aws_vpc_peering_connection`, `google_compute_network_peering`) and flagging overlapping CIDR ranges as an `error`.
  - **Slice 4 (CIDR expressions & variable defaults):** Added `evaluateCidrExpression` supporting `var.<name>` (non-sensitive defaults only; sensitive variables never expanded) and `cidrsubnet(prefix, newbits, netnum)`, integrated into `addressRanges` and `diagnostics.ts` so expression-built CIDRs participate in overlap, containment, and reserved-subnet checks.
  - **Slice 5 (partial AWS/GCP parity):** Added `subnetSeedSettings` seeding `cidr_block` (`aws_subnet`) and `ip_cidr_range` (`google_compute_subnetwork`) alongside `address_prefixes` (`azurerm_subnet`) in `App.tsx`.
- **Checks run here (fresh after final edits):**
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite: **438/438 passed, 0 failed** (including **9/9** in `src/networkAddressing.test.ts`).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`), bundle (`esbuild.mts`), and full Extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`): **279/279 passed, 0 failed**.
  - Cross-repo audit check: verified all 8 `ponytail-audit` Must-Fix items (and Should-Fix #9–#17) are already fixed and passing on `CloudForge-Backend` `origin/main` (`afc629f`, **303/303** Rust tests + Clippy + `rustfmt` + 52 protocol fixtures clean).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through.
- **Next:** Merge PR into `main`; remaining Network Addressing slices in `NETWORK-ADDRESSING-PLAN.md` are Slice 1 (visual address-planner bar on the network form), Slice 5 remainder (secondary ranges / per-AZ layout), Slice 6 (convert inline subnets), Slice 7 (delegations/service endpoints), and Slice 8 (IPv6).

## 2026-12-06 afternoon (Claude, thread 3g35jq): reopen nesting and side-panel layout

- Subnets fell out of their VNet after reopening when the box came from the Terraform parent (parentId) and not a visual override: the view state only saved visualParentId. `appearance()` in serviceAdapter.ts now saves the effective parent. Test: "a subnet nested by its Terraform parent stays in its VNet after reopen without reference edges".
- Code view header (CodePanel.tsx + cloudlab-layout.css) wraps instead of squashing; the caption is one line with an ellipsis and a title. The inspector is a size container (`container: inspector`) and stacks the header under 420px.
- Monaco (CodeEditor.tsx) wraps lines (`wordWrap: on`) and resets horizontal scroll after revealing a value, so the start of each line is never cut off.
- `.inspector` overflow-wrap is now break-word, not anywhere (anywhere let flex text shrink to one letter per line).
- Dale (6 Dec 15:20): no moved blocks from the canvas until rename is a full feature. The Terraform identifier of a saved resource is now read-only under Advanced (ResourceFields.tsx); the Name field never changed it. A label edited by hand in the code view still goes through the service's rename path.
- Open: the resource group "choose region" error Dale saw is not reproduced; need the Issues text.

## 2026-12-06 later (Claude, thread 3g35jq): forms fixed against the provider check

- Provider run on Dale's PC (clean clone Z:\CFStage\form-build-check, OpenTofu 1.13.9) found `name` written on every resource (fixed c0929bc8) and that the check used the flat catalogue instead of the provider-schema forms the app loads (fixed c3b6e9cc).
- New resources start with their required blocks; required blocks can't be removed (93470545). Pick-one rules per provider version (src/providerRules.ts, data file learnt with `--learn-rules`, 25029e0e). Provider upgrade diff (scripts/provider-schema-diff.ts). Plan + upgrade runbook: extensions/cloudforge/studio/FORM-BUILD-TERRAFORM.md. 421 tests pass.
- Next: re-run `form-build-terraform.ts --learn-rules` for azure, aws, gcp on Dale's PC and commit the learnt providerRules.data.ts; then value checks (ids, ARNs, IAM members).

## 2026-12-06 (Claude, thread 3g35jq): Form Build Terraform

- `extensions/cloudforge/studio/src/formBuildTerraform.ts` builds every catalogue resource form (Azure, AWS, Google; 4,271 forms) the way a palette click does, fills it, projects it to Terraform and reports blank "" values, required fields not flagged, required fields not written, curated fields wrongly optional, and filled forms that still show errors. `formBuildTerraform.test.ts` fails on any of these (needs-required-block excluded until phase 4). 416/416 Studio tests pass.
- Provider half: `node scripts/form-build-terraform.ts --engine tofu --provider azure|aws|gcp` writes output/form-build-terraform/<provider>/main.tf pinned to the catalogue version, runs init -backend=false + validate -json, writes report.md/json. Not run yet: needs OpenTofu on Dale's PC (Dale's OK first). No plan or apply.
- Plan: Claude Doc "Form Build Terraform" (https://claude.ai/artifact/9wZJFXaY53BQWx4wf5gKyp), copy in project files first-deploy/FORM-BUILD-TERRAFORM-PLAN.md. Next: phase 2 provider run, then requiredInPractice from its findings, auto-added required blocks (14 types), per-field value checks.

## 2026-12-05 late (Claude, thread 3g35jq): network addressing, false errors, subnets

- New `studio/src/networkAddressing.ts`: subnet range checks (empty, misaligned, outside space, overlaps), next free range, hints. Plan for the rest: `extensions/cloudforge/studio/NETWORK-ADDRESSING-PLAN.md`.
- Network form "Subnets" card (`childResources.ts`): lists subnet resources and ranges, hides inline subnet blocks when subnet resources exist, removes inline ones, adds a subnet resource pre-filled with the next free /24.
- `diagnostics.ts` skips fields set by a Terraform expression (no false "Required value").
- "Set value in form instead" on Configured-in-Terraform cards (`withoutExtraFieldValue`).
- Code editor waits for JetBrains Mono before Monaco measures (cursor offset fix).

## 2026-12-05 (Claude, thread 3g35jq): Deploy tab, top-bar rocket, one Name field

- Studio right panel: new Deploy tab (rocket) after Issues (`DeployPanel.tsx`). Deploy, Destroy, plan preview and workspace readiness moved there; Issues only lists issues.
- Top bar: rocket button (hosted only) opens the Deploy tab. New host action `destroyDeployment`.
- Resource form: one "Name" field at the top (`resourceNaming.ts`). While unsaved the Terraform identifier follows the name (collisions get `_2`). The identifier is under "Advanced: Terraform identifier", editable after save; saving a renamed identifier writes a `moved` block.
- Changing the cloud `name` of a deployed resource makes Terraform replace it; the moved block only covers identifier renames.

## Stage 15 guarded first deploy (Deploy / Destroy commands) — Claude, 5 December 2026

Paired with backend branch `claude/project-thread-3g35jq` (`prepareDeployment`, `startDeployment`, `pollDeployment`). Branch **claude/project-thread-3g35jq** from `origin/main` `c55496b7`.

- **Flow:** `CloudForge: Deploy Architecture to Cloud…` (and `Destroy Deployed Resources…`) refuses while Studio or a `.tf` editor has unsaved changes, plans with the linked, signed-in cloud accounts (normal refresh and locking, plan kept outside the project), writes the plan to the **CloudForge Deploy** output, then Electron main shows a native warning naming the account and every change, with an "I understand…" checkbox. Only Deploy plus the ticked box sends the one-time token; the renderer and extensions never see it. Apply runs in the service background and is polled every 3 s.
- **Files:** `src/vs/code/electron-main/cloudForgeServiceChannel.ts` (validation, timeouts, `buildDeploymentConfirmation`, token hold + native dialog), `cloudForgeService.ts`, `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts` (active-architecture scope), `extensions/cloudforge/src/deploy/deployment.ts` (+test), `extension.ts` (commands), `canvas/canvasPanel.ts` (`hasUnsavedChangesFor`), `package.json`/`package.nls.json`.
- **Limits (by design for this slice):** local state only (remote `backend`/`cloud` blocks refused), project architectures only, one deployment at a time, no cancel, the window must stay open during apply. Stage 13's app-scoped coordinator supersedes this when built.
- **Checks (cloud container):** extension `tsc --noEmit` clean; `node --test test/deployment.test.ts` 3/3; core files type-check with no errors in changed files (unrelated missing-dependency errors only, no `npm install` here). Not run: Electron-main mocha suite (new broker test added), live Windows deploy.
- **Entry points (second commit):** Studio Issues panel **Deploy…** button (host action `deployArchitecture`), and Deploy/Destroy in the Resources view `…` menu. Studio `tsc` clean, Studio tests 404/404.
- **Next:** Windows test pass, then Dale's first deploy into a test Azure subscription.
## Studio: template subnet keeps its container when added to an existing VNet — Claude, 5 December 2026

Bug: a template-created subnet ended up outside its VNet after the template was applied. Root cause: `applyTemplateLayout` resolved a resource's `visualParent` address only against `target` (the resources the template *placed*), so a template that nests a new subnet into an **already-present** VNet (the VNet not in the placement set) never set the subnet's `visualParentId` — it fell to the top level. Fix: `idOfAddress` now falls back to `byAddress` (the current canvas resources, keyed by address), so a parent that already exists on the canvas resolves. Added three guard tests (template subnet survives live refresh, close/reopen with renumbered ids, and nests into a pre-existing VNet). First reproduction attempt (a from-scratch derivation pass) was wrong and reverted — it overrode the deliberate "top level" default and broke container-deletion semantics.

## Dev tooling: backend service hot-swap script (rolling updates) — Claude, 5 December 2026

Companion to `sync-extension.ps1` for Rust service changes. Added `build/cloudforge/sync-service.ps1` — runs `cargo build --release --locked` with `CLOUDFORGE_SERVICE_COMMIT` set to the backend checkout's HEAD, then re-stages the exe + a matching manifest into the installed app via `build/cloudforge/serviceArtifact.ts` (which verifies the staged bytes). Restart CloudForge fully (child process — Ctrl+R is not enough). Flags: `-ServiceRepo` (default `E:\Orca\CloudForge-Backend`), `-InstallDir`, `-Protocol` (default 1), `-SkipBuild`, `-DryRun`. Same self-documenting style with a **Removal / rollback** section (delete the file; nothing references it; undo an applied swap by reinstalling the released installer). Hard limit: a protocol-version bump needs a desktop core rebuild + reinstall — this cannot bridge it.

## Dev tooling: extension hot-swap script (rolling updates) — Claude, 4 December 2026

Extension/Studio changes do not need a full installer rebuild. Added `build/cloudforge/sync-extension.ps1` — rebuilds only `extensions/cloudforge` (esbuild) + the Studio webview (`build.ts --stage-media`) and copies the runtime artifacts (`dist`, `media`, `resources`, `scripts`, `syntaxes`, `package.json`, `package.nls.json`, `terraform.language-configuration.json`) over an installed CloudForge at `%LOCALAPPDATA%\Programs\CloudForge`. Reload the window (Ctrl+R) to pick up the change. Flags: `-InstallDir`, `-SkipBuild`, `-DryRun`. The file is standalone and self-documenting, including a **Removal / rollback** section (delete the file; nothing references it; to undo an applied swap, reinstall the released installer). This is a dev convenience, not a release mechanism; the desktop core and bundled Rust service are untouched. True background auto-update is inert because `product.json` has no `updateUrl`/`win32InnoUpdateUrl`.

## Studio: record layout origin, stop auto-reordering user canvases (Q21) — Claude, 4 December 2026

Last open code item from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md) (policy call: **record layout origin**). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** a reopened saved diagram could be auto-rearranged when geometry looked tangled, even if the person had deliberately overlapped two bare resources — geometry alone can't prove a layout is defective. Added `layoutOrigin?: 'template' | 'user'` to `Architecture` and to the persisted `HostViewState`. A template/import stamps `'template'` (in `applyTemplateLayout`); a user move on a template-origin canvas downgrades it to `'user'` (in `applyCanvasCommand`); `buildHostViewState` persists it and the projection restores it across refresh and reopen. The reopen auto-repair (`canRepairSavedLayout`) now runs **only** when the saved origin is explicitly `'template'`; user-arranged and legacy/unmarked canvases are never reordered. Updated the legacy-repair test to the new policy and added a test asserting user/unmarked layouts keep their saved positions and containment.
- **Files:** `studio/src/model.ts`, `studio/src/webviewBridge.ts`, `studio/src/canvasOperations.ts`, `studio/src/templateLayout.ts`, `studio/src/serviceAdapter.ts`, `studio/src/serviceAdapter.test.ts`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **402/402** (legacy history no-op-drop test still green; +1 new Q21 test), `build.ts --stage-media` exit 0. Not run: live Workbench reopen of a user-arranged vs template layout.

## Studio: persist drawing items across close/reopen (Q20) — Claude, 4 December 2026

Next open P1 from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** drawings (frames/notes/text/shapes/ink/icons) were lost on reopen — `buildHostViewState` wrote empty `frames`/`annotations` and the projection only restored items from the in-memory `previousArchitecture` (live refresh). Added a pure `drawingItems.ts`: `serializeDrawingItems` splits `architecture.items` into `frames`/`annotations` (capped 4096), and `restoreDrawingItems` validates each persisted item against the `BoardItem` shape, drops malformed/duplicate entries, and follows each saved member id to its current resource id (via the saved addresses map) while dropping members that no longer resolve. Wired `buildHostViewState` to serialize items and the projection to restore them on reopen (no `previousArchitecture`), with member resolution through `savedAddresses` → `idByAddress`. Close/reopen now retains drawings, identities, parent/member links and positions.
- **Files:** `studio/src/drawingItems.ts` (+new), `studio/src/drawingItems.test.ts` (+new), `studio/src/serviceAdapter.ts`, `studio/package.json`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **401/401** (incl. 8 new drawingItems tests; existing reopen/layout-repair tests still green), `build.ts --stage-media` exit 0. Not run: live Workbench close/reopen of an architecture with frames and notes.

## Studio forms: resolve nested-field impact guidance by exact path (Q13) — Claude, 4 December 2026

Next open item from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md) (Editable Forms E4). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** `fieldImpact` read only top-level `schema.attributes`, so a nested block attribute (e.g. `security_rule.destination_port_range`) never matched its real description and could fall through to an unrelated one. Extracted a pure `resolveFieldDescription(schema, field)` that searches top-level attributes first (exact `path`/`name`), then each block's nested attributes by full path, returning `''` for an unknown path rather than a wrong description. `fieldImpact` now uses it before the flat catalogue fallback. Version-pinned replacement/restart rules are unchanged (still evidence-gated).
- **Files:** `studio/src/fieldImpact.ts`, `studio/src/fieldImpact.test.ts` (+new), `studio/package.json`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **393/393** (incl. 4 new fieldImpact tests). Not run: live Workbench hover of a nested block field's impact hint.

## Studio forms: progressive 4-tier disclosure (Essential → Recommended → Advanced → Technical) (Q12) — Claude, 4 December 2026

Next open item from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md) (Editable Forms E1/E3). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** replaced the single "Main Parameters" section with metadata-driven tiers. Added a pure `formTiers.ts` (`classifyFieldTier` buckets a field strictly from existing catalog/live metadata: read-only/computed → **technical**, required → **essential**, risk-flagged or medium/high sensitivity → **recommended**, every other optional → **advanced**; `groupFieldsByTier` preserves order and never drops a field). `ResourceFields.tsx` now renders Essential Parameters (open), then Recommended Configuration (open, only when present), then Advanced Configuration (collapsed, only when present). The classifier invents no security recommendation and hides no configured field — every setting renders exactly once; the existing "Advanced properties" add-a-property section and Technical metadata/outputs sections are unchanged.
- **Files:** `studio/src/formTiers.ts` (+new), `studio/src/formTiers.test.ts` (+new), `studio/src/ResourceFields.tsx`, `studio/package.json`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **389/389** (incl. 6 new formTiers tests), `build.ts --stage-media` exit 0. Not run: live Workbench click-through of the tiered sections on a resource with required + risk-flagged + optional fields.

## Studio forms: expose field risk guidance + validated doc/tutorial links (Q11) — Claude, 4 December 2026

Next open item from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** the catalog already populates `riskGuidance`, `helpUrl`, and `tutorialUrl` per attribute, but no TSX consumed them. Added a pure `fieldHelp.ts` (`safeHttpsUrl` accepts only absolute https URLs — drops http/relative/`javascript:`/`data:`/malformed; `fieldHelpLinks` returns validated `{ docs?, tutorial? }`), and extended the `SchemaField` help popover to show risk guidance (with a warning icon) and the validated Provider documentation / Tutorial links (`target="_blank" rel="noopener noreferrer"`). Canvas stays free of persistent extra UI — it's all inside the existing contextual popover.
- **Files:** `studio/src/fieldHelp.ts` (+new), `studio/src/fieldHelp.test.ts` (+new), `studio/src/SchemaField.tsx`, `studio/src/styles.css`, `studio/package.json`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **383/383** (incl. 3 new fieldHelp tests), `build.ts --stage-media` exit 0. Not run: live Workbench hover of the help popover on a field with risk guidance/links.

## Templates: online package listing + single download core (Q08–Q09) — Claude, 4 December 2026

Next open items from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md), node-verifiable core. Branch **claude/merge-editable-forms-final**. Desktop extension only.

- **What:** wired the two online-package operations the desktop previously lacked. Added strict parsers `parseOnlineTemplatePackagePage` (`listOnlineTemplatePackages` → `{ templateId, version, name, summary, availability: 'downloaded' | 'notDownloaded' }`, malformed entries skipped) and `parseOnlineTemplateDownload` (`downloadOnlineTemplatePackage` success/failure shapes), plus `client.listOnline()` / `client.downloadOnline()`. `TemplateStore` gained `loadOnline(force)` (reads the verified cached index only — no network; `INVALID_STATE` surfaces as `onlinePackagesError`) and `downloadOnline(id, version)` (downloads one not-downloaded package, then reloads both the usable list and availability on success). Browse (`listOnline`) stays separate from the usable `page` list and from download.
- **Files:** `src/templates/model.ts`, `src/templates/store.ts`, `test/templateLibraryModel.test.ts`.
- **Checks:** extension `tsc --noEmit` clean, esbuild bundle exit 0, full extension suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`) **276/276** (incl. 3 new Q08/Q09 tests). Not run / remaining: the Template Library webview "browse not-downloaded" shelf + per-row Download button (live-host UI), and live download against a paired Rust binary.

## Templates: route downloaded-template removal to the online operation (Q07) — Claude, 4 December 2026

Next open item from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md). Branch **claude/merge-editable-forms-final**. Desktop extension only.

- **What:** `client.remove()` always called `removeCachedTemplate`, which deletes the private cached file but records no removal intent — so `refreshTemplateCatalogue` silently redownloaded the exact `id@version`. Added a strict `client.removeOnline()` → `removeOnlineTemplatePackage` (persists durable removal intent in `state.json`; only the newest indexed official version is eligible, else `TEMPLATE_NOT_FOUND`), and the Remove command now routes `source === 'remote'` templates to it while local imports still use `removeCachedTemplate`. Downloaded shelf refreshes after removal as before.
- **Files:** `src/templates/model.ts`, `src/templates/index.ts`, `test/templateLibraryModel.test.ts`.
- **Checks:** extension `tsc --noEmit` clean, esbuild bundle exit 0, full extension suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`) **273/273** (incl. 1 new Q07 routing test). Not run: live Workbench removal of a downloaded template against the paired Rust binary that implements `removeOnlineTemplatePackage`.

## Auto-save queue: per-file coalescing, revision-ordered drain, mode gating (Q02–Q04) — Claude, 4 December 2026

Small Studio slice from the [outstanding-work backlog](docs/cloudforge/outstanding-work.md). Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** replaced the single global `latest` Auto-save slot with a pure per-file queue (`studio/src/autoSaveQueue.ts`, `autoSaveQueue.test.ts`), fixing three defects:
  - **Q02** — a queued edit to file B is no longer clobbered by a later edit to file A while one guarded write is in flight; same-file edits coalesce in place, and a newer edit to the in-flight file queues behind it and supersedes the stale preview.
  - **Q03** — the queue advances to the next file only after the acknowledged disk `newSourceRevision` is observed (`noteAutoSaveRevisionObserved`), including out-of-order apply responses; the old code short-circuited to idle before the revision landed.
  - **Q04** — `startAutoCodeSave`/`autoApplyCode` now gate on `codeSyncMode === 'auto'`, so selecting Restricted retains queued drafts instead of draining them.
- **Files:** `studio/src/autoSaveQueue.ts` (+new), `studio/src/autoSaveQueue.test.ts` (+new), `studio/src/App.tsx`, `studio/package.json`.
- **Checks:** Studio `tsc --noEmit` clean, `node --test src/*.test.ts` **380/380** (incl. 12 new Q02–Q04 tests). Not run: live Workbench click-through of Auto/Restricted against the paired Rust binary (Q16).

## Studio fixes and backlog integration — 4 December 2026

- Integrated from `codex/studio-batch-integration` in `C:/Users/dalep/.codex/worktrees/canvas-code-sync/CloudForge-Code`, on desktop main base `0d37183719e`. The integrated fixes are `7a813da3556` (Technical Graph icon recovery), `51bc09be98c` (saved template containment repair), and `821a4a7ef72` (explicit Terraform review in Auto mode). The desktop Studio owns these changes.
- Combined Studio TypeScript check and 91 focused tests passed. Packaged UI verification remains open for all three fixes, including the Azure icon scenario and reopening an affected VNet/subnet template.
- Start with Auto-save queue ordering and mode changes (Q02–Q04), then verify guarded saves on a disposable multi-file project (Q16). See the [prioritized backlog](docs/cloudforge/outstanding-work.md) for drawing persistence, Template Library operations, and the remaining checks.

## Providers: pure providerMarkFile helper + test — Claude, 2 December 2026

Small follow-up on the registry marks. Branch **claude/merge-all-into-main**. Desktop only.

- **What:** extracted the Terraform-vs-OpenTofu mark choice into a pure `providerMarkFile(address)` in `providers/model.ts` (used by `ProvidersViewProvider.providerMark`), and added test assertions (terraform / opentofu / unknown→terraform).
- **Files:** `src/providers/model.ts`, `src/providers/providersView.ts`, `test/m7IntegratedVerification.test.ts`.
- **Checks:** extension `tsc` clean, esbuild bundle exit 0 (full suite pending). Applied to stage dist on reload.

## Focus mode: fire-and-forget settings writes (faster activation) — Claude, 2 December 2026

Dale wanted Focus Mode to activate faster. Branch **claude/merge-all-into-main**. Desktop only (extension code).

- **What:** `setCanvasFocusMode` no longer `await`s the `zenMode.centerLayout` / `zenMode.showTabs` settings writes on enter or restore — they're fire-and-forget (`.then(undefined, …)`), so the slow Zen transition isn't blocked on settings-file disk I/O. The Zen toggle + canvas re-render remain.
- **Files:** `src/extension.ts`.
- **Checks:** extension `tsc` clean, esbuild bundle exit 0. Applied to the `Z:\CFStage` stage build (dist). Reload (Ctrl+R) to use it. (The workbench-core Zen transition itself still needs a full product build to change.)

## Logos: F activity mark, cube Providers mark, official registry marks — Claude, 2 December 2026

Dale supplied a cube glyph and wanted official provider logos in the downloaded registry. Branch **claude/merge-all-into-main**. Desktop only.

- **Activity bar mark:** `resources/cloudforge-activity.svg` keeps the **F** glyph (`fill="currentColor"`, theme-adaptive), viewBox tightened to its bounds so it fills the 24px slot.
- **Providers activity mark:** `resources/providers/providers-mark.svg` uses the supplied **cube** glyph (`currentColor`).
- **Downloaded registry logos:** added `resources/providers/terraform.svg` and `opentofu.svg` (from theSVG); `ProvidersViewProvider` takes `context` and sets `providerMark(address)` (Terraform vs OpenTofu) on the installed/downloaded and browse rows, so packages aren't mixed up.
- **Files:** `resources/cloudforge-activity.svg`, `resources/providers/{providers-mark,terraform,opentofu}.svg`, `src/providers/providersView.ts`, `src/extension.ts`.
- **Checks:** extension `tsc` clean, `node --test` 272/272. Applied to the `Z:\CFStage` stage build (extension). macOS `code.icns` untouched.

## Templates mark: fill the slot + purple tab version — Claude, 2 December 2026

Dale wanted the Templates "T"/lightning mark to fill 100% of its space and a purple version in the template tab. Branch **claude/merge-editable-forms-final**. Desktop only.

- **Activity-bar Templates mark:** tightened `resources/templates/templates-mark.svg` viewBox to the glyph bounds (`182 263 907 726`) so it fills the 24px slot (was padded in a 1254² box).
- **Template tab icon:** new `resources/templates/templates-mark-purple.svg` (purple `#8B5CF6`, same tight viewBox); `libraryPanel.ts` `panel.iconPath` now uses it (editor tabs don't tint `currentColor`, so a fixed purple is used).
- **Checks:** extension `tsc` clean, esbuild bundle exit 0. Applied to the `Z:\CFStage` stage build (backup kept). Reload (Ctrl+R) to view.

## Studio: more field-label acronyms (CDN/WAF/DDoS/mTLS/…) — Claude, 2 December 2026

Continuing with small Studio slices. Branch **claude/merge-editable-forms-final**. Studio only.

- **What:** added common cloud acronyms to `fieldLabel` so form labels read correctly for the new 58-catalog resources — CDN, WAF, DDoS, SMTP, SFTP, VLAN, QoS, BGP, OSPF, mTLS, HCI, ToF (e.g. "enable_waf" → "Enable WAF", "mtls_mode" → "mTLS mode").
- **Files:** `studio/src/fieldLabel.ts`, `studio/src/fieldLabel.test.ts` (+3 assertions).
- **Checks:** Studio `tsc` clean, `node --test src/*.test.ts` 367/367.

## Templates: Open-folder button on My Library / Downloaded shelves — Claude, 2 December 2026

Dale asked for more small tasks. Branch **claude/merge-editable-forms-final**. Desktop only.

- **What:** added a compact **Open folder** button to the **My Library** and **Downloaded** shelf headers (the existing `data-openfolder` → `cloudforge.templates.openFolder` handler), so the PC templates folder is reachable right where the templates are listed, not only from the page hero.
- **Files:** `resources/templates/library.js`.
- **Checks:** `node --check library.js`, extension `tsc`, 231/231. Browser click-through to confirm the button opens the folder.

## UI fixes: F main mark, Lightning Templates mark, taller wizard fields — Claude, 2 December 2026

Dale reported the Templates activity mark had become a literal "T" and a create-architecture wizard field was too short. Branch **claude/merge-editable-forms-final**.

- **Marks:** the **F** stays as the main logo — `resources/cloudforge-activity.svg` (theme-adaptive `currentColor`) and editor tab `resources/brand/cloudforge-editor.svg` (purple). The **Lightning** glyph is on the **Templates** activity mark (`resources/templates/templates-mark.svg`, `currentColor`).
- **Wizard field height:** `.field .input, .field select.input { height: 32px }` in `resources/templates/library.css` (were 26px / cramped); search/sort unaffected.
- **Checks:** extension `tsc` clean, `node --test` 272/272. Resource/CSS/SVG only. Workbench click-through to confirm the marks and field height.

## Gate G Live Release-Binary, TFLint & Chromium Verification + T26 Asset Cleanup — 3 December 2026

- **Workspace & paired release binary:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/gate-g-live-smoke-and-polish` (based on `origin/main` `e78152b916da`), verified live against release `cloudforge-service.exe` built from `CloudForge-Backend` `e3db57778b56c501934c0266e7ab528a42609761` (**10,332,672 bytes**, SHA-256 `3bb72e0950d0dbfa67534e83a7f4dd4b97ea4b67d9c4b03f4dd1964f0e2caeb8`, protocol v1). Full record in [M7-VERIFICATION-REPORT.md](docs/cloudforge/terraform-workspace/M7-VERIFICATION-REPORT.md) and [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - Removed orphaned unused `extensions/cloudforge/resources/providers/terraform-mark.svg` (0 references; closes T26 advisory #1) and verified neutral `providers-mark.svg` `#8B5CF6` WCAG non-text contrast (**4.23:1** light `#ffffff`, **3.94:1** dark `#1e1e1e`, **4.96:1** high-contrast `#000000` — all > 3:1).
- **Live end-to-end smokes executed (zero mocks for Rust service, `tflint`, or Chromium):**
  - **Service artifact staging & verify:** `node build/cloudforge/serviceArtifact.ts` + `--verify` passed against the real 10.3 MiB release `cloudforge-service.exe` (`e3db57778b56c501934c0266e7ab528a42609761`).
  - **Live JSON-RPC stdio (`cloudforge-service.exe`):** `initialize` (protocol `1`), `openWorkspace`, `readArchitecture` (1 node), `readResourceValues` (`nullable: false`, `ephemeral: true`, `{ kind: "redacted" }` default, filename-only `prod.auto.tfvars`), Stage 14 `projectEphemeralSnapshot` valid overlay (2 nodes, disk untouched), invalid overlay fail-closed (`status: "invalid"`, `graph: undefined`, `resourceValues: undefined`), and stale revision (`-32005 STALE_SOURCE`) all passed with **0 canary secrets leaked**.
  - **Live opt-in linting:** Real `tflint.exe 0.66.0` returned `status: "ok"` with 4 real findings (`terraform_required_providers`, `terraform_required_version`, `terraform_unused_declarations`); missing `trivy` returned `{ status: "unavailable" }`.
  - **Live headless Chromium Playwright:** Provider Library (`providers-mark.svg` loaded, `alt=""`, 4 tabs `minTabHeight: 28px`, `aria-pressed` on `OpenTofu Registry` → `registry.opentofu.org` without download, taxonomy disclosure, 0 errors) and compiled production `media/studio/studio.js` fed with real Rust service responses (`staleBannerVisible`, `severityTablistVisible`, `guidanceVisible`, `varEphemeralVisible`, `tfvarsFilenameVisible`, `outputsPanelVisible`, `outputsRedactedAndUnavailable`, 0 console/page errors, 0 canary secrets in DOM).
- **Fresh automated suites after final edit:** Service artifact (**73/73**), Extension (44 files, **272/272**, `tsc`, `esbuild`), Studio (48 files, **371/371**, `check`, `build:webview`), plus Backend `e3db577` (`cargo test --locked` **298/298**, Clippy, `rustfmt`, 52 protocol fixtures).
- **Not run:** Full Inno Setup Windows `.exe` installer build (`package-win32-x64.ps1` — `iscc` is not installed on this machine) and native Windows screen-reader traversal inside an installed desktop binary.
- **Next:** Terraform/OpenTofu Workspace Milestones M2–M7 + Opt-In Linting are complete and verified on `main`; install Inno Setup (`iscc`) when ready to cut a signed/unsigned Windows installer via `package-win32-x64.ps1`, or begin the next separate initiative.

## Terraform/OpenTofu Workspace M7: Integrated Verification & Cross-Repo Handoff Reconciliation (T23–T27) — 3 December 2026

- **Workspace & paired revisions:** Desktop `E:\Orca\CloudForge-Code\swordtail` branch `fXrazor/m7-integrated-verification` (based on `origin/main` `03553c8f1c82`), reconciled with Backend `E:\Orca\CloudForge-Backend\gate-b-ephemeral-snapshot` (`origin/main` `589109a`, protocol v1 Stages 2–14). Reconciled Backend handoff updated on paired docs-only branch `fXrazor/m7-handoff-reconciliation`.
- **Verification artifacts:** Full M7 report in [M7-VERIFICATION-REPORT.md](docs/cloudforge/terraform-workspace/M7-VERIFICATION-REPORT.md) and updated capability matrix in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **T23 & T25 cross-repo contract suite (`extensions/cloudforge/test/m7IntegratedVerification.test.ts`):** Verifies real Backend `589109a` Stage 14 fixtures (`valid-overlay.json`, `invalid-syntax-fails-closed.json`, `rejected-inputs.json`) through `parseEphemeralSnapshotResponse` with fail-closed `graph`/`resourceValues` withholding and zero secret leakage, proves `.tfvars` redaction + dirty-buffer save blocking + `BufferSnapshotCoordinator` cancellation/newest-only delivery, and proves deterministic `registry.terraform.io` vs. `registry.opentofu.org` vs. `search.opentofu.org` separation, browse-without-download guard, and 4-way artifact taxonomy.
  - **T23 & T24 Studio single-model reconciliation suite (`extensions/cloudforge/studio/src/m7IntegratedReconciliation.test.ts`, `studio/package.json`):** Proves one `Architecture` + semantic undo history across valid live projection (0 undo steps), invalid-stale retention, out-of-order generation rejection, simultaneous same-field conflict preservation & secret redaction, one-step undoable conflict resolution, `T11` structured expression attribution, preserved unsupported HCL, fail-closed `buildChangeReviewSummary`, and `T20`–`T21` runtime-specific variable provenance & metadata-only outputs.
  - **T26 accessibility & brand-fallback audit + T27 handoff reconciliation:** Confirmed `cloudforge-providers` uses neutral `providers-mark.svg` (`terraform-mark.svg` has 0 references), explicit localized labels, WCAG ≥24 px target heights (`min-height: 28px` / `24px`), `:focus-visible` outlines, ARIA roles/landmarks, and theme CSS variables; recorded two non-blocking advisories (unused legacy `terraform-mark.svg` file; `#8B5CF6` stroke contrast check in light/dark/high-contrast webview).
- **Checks run here (fresh across BOTH repos — 1,014 / 1,014 tests passed, 0 failed):**
  - Backend (`589109a`): `cargo test --locked` (**298/298**: 238 lib + 60 integration), `cargo clippy --locked --all-targets -- -D warnings`, `cargo fmt --check`, `node docs/protocol/fixtures/check-fixtures.mjs` (52 fixtures across Stages 2–14): all clean.
  - Desktop service artifact tool (`build/lib/test/cloudforgeServiceArtifact.test.ts`): **73/73 passed, 0 failed**.
  - Desktop Extension (44 files, `CLOUDFORGE_REPO=E:\Orca\CloudForge-Backend\gate-b-ephemeral-snapshot`): **272/272 passed, 0 failed** (including **3/3** in `m7IntegratedVerification.test.ts`); `tsc --noEmit` and `esbuild.mts` clean.
  - Desktop Studio (48 files): **371/371 passed, 0 failed** (including **2/2** in `m7IntegratedReconciliation.test.ts`); `pnpm check` and `pnpm build:webview` clean.
  - Desktop root Electron-main/client `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`: clean.
- **Not run / Gate G release boundary:** Live Windows Code OSS Workbench click-through (including screen-reader/theme visual inspection for `T26`, live `tflint`/`trivy` lint run, and staged installer smoke packaging `CloudForge-Backend` `589109a`) and compiled `out/` Electron-main Mocha execution (`cloudForgeServiceChannel.test.ts`). **No release or installer build is authorized by this verification handoff alone.**
- **Next:** Merge M7 verification PRs in Code and Backend; next decision for maintainer is whether to authorize a **staged Windows installer build + live Workbench smoke** packaging Backend `589109a` + Code `main` (Gate G release sign-off).

## Opt-In Local Architecture Linting with TFLint & Trivy — 3 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/optin-tflint-trivy-linting`, base `origin/main` (`775807486e60`). Desktop extension only; zero Rust backend or canonical protocol changes.
- **Spec-driven artifacts:** Approved specification [SPEC-optin-tflint-trivy-linting.md](spec/SPEC-optin-tflint-trivy-linting.md), implementation plan [optin-tflint-trivy-linting-plan.md](tasks/optin-tflint-trivy-linting-plan.md), and completed checklist [optin-tflint-trivy-linting-todo.md](tasks/optin-tflint-trivy-linting-todo.md).
- **What changed:**
  - **Pure TFLint parser, combined severity normalizer & runner (`extensions/cloudforge/src/lint/tflintScan.ts`, `tflintRunner.ts`, `test/tflintScan.test.ts`):** Added shell-free `tflint --format=json --no-color` runner handling exit codes `0` (clean) and `2` (issues found) plus graceful `unavailable` on `ENOENT`, 8 MiB stdout safety cap, 120 s timeout, strict JSON parsing with 500-finding cap, path-traversal rejection (`sanitizeRelativeLintFile`), and HTTPS-only rule links. Added `normalizeLintFindings` pairing TFLint with existing `scanWithTrivy` under explicit error/warning separation (`TFLint error` + `Trivy CRITICAL/HIGH` → Error; `TFLint warning` + `Trivy MEDIUM/LOW` → Warning; `TFLint notice` + `Trivy UNKNOWN` → Info).
  - **On-demand commands, settings & Problems/Project integration (`extensions/cloudforge/package.json`, `package.nls.json`, `src/extension.ts`):** Added `cloudforge.lintArchitecture` (Command Palette + local architecture context menu) and `cloudforge.clearLintFindings`, plus opt-in settings `cloudforge.lint.tflint` and `cloudforge.lint.trivy` (both default `true`, never auto-downloading or running background timers). Published lint diagnostics into a dedicated `cloudforge-lint` Problems collection (`CloudForge (TFLint)` / `CloudForge (Trivy)` with clickable rule-doc links) and folded per-architecture lint error/warning counts into `getArchitectureDiagnostics` so Project panels show red error dots for lint errors without clearing graph/CLI validation diagnostics.
- **Checks run here (fresh after final edits):**
  - Manifest JSON validation (`package.json`, `package.nls.json`): clean.
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - Full Extension unit test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 43 files): **269/269 passed, 0 failed** (including **5/5** new TDD tests in `test/tflintScan.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Full Studio unit test suite (47 files): **369/369 passed, 0 failed**.
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through running `CloudForge: Lint Architecture (TFLint & Trivy)` with local `tflint`/`trivy` binaries on `PATH` and verifying red error-dot updates in `CloudForge Project` and `Project Status`.
- **Next:** Merge `fXrazor/optin-tflint-trivy-linting` into `origin/main`, then proceed to **M7 Integrated Verification & Release Readiness**.

## Terraform/OpenTofu Workspace M6 T19–T21: Secret-Safe Variable Provenance & Metadata-Only Source-Declared Outputs — 3 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/m6-t19-t21-variables-outputs`, integrated with `origin/main` (`339d9929b7d5`). Paired Backend `T19` merged in `CloudForge-Backend` PR #19 (`589109a`, commit `6c63612`; additive `nullable?`, `ephemeral?`, ephemeral default redaction, and filename-only `variableFiles[]` on `readResourceValues` & Stage 14 `projectEphemeralSnapshot`). Zero Rust edits in this Desktop branch.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-variables-outputs-provenance.md](spec/SPEC-variables-outputs-provenance.md), implementation plan [variables-outputs-provenance-plan.md](tasks/variables-outputs-provenance-plan.md), and checklist [variables-outputs-provenance-todo.md](tasks/variables-outputs-provenance-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md) (closes Milestone M6).
- **What changed:**
  - **Adapter & pure provenance model (`studio/src/resourceValues.ts`, `variableProvenance.ts`, `variableProvenance.test.ts`, `studio/package.json`):** Extended `parseResourceValues` backwards-compatibly to parse `nullable`, `ephemeral`, and filename-only `variableFiles[]`. Added `runtimeVariablePrecedence` (keeps Terraform and OpenTofu documented precedence strictly separate; never guesses an unknown runtime), `buildVariableProvenance` (declaration file vs. Studio draft origin, `required`/`defaulted`/`redacted-default`, observed disk `.tfvars` filenames + unsaved `.tfvars` buffer candidates, conservative `effectiveStatus: 'unknown'`, and `sensitive` non-persistence warning), and `buildOutputsProvenance` (strictly separated `declared` HCL outputs with sensitive redaction, existing `planChanges` with staleness/non-applied/unverified-input boundary, and explicit `runtimeState: unavailable`).
  - **Contextual Studio UI (`VariablePanel.tsx`, `OutputsPanel.tsx`, `ResourceOutputs.tsx`, `ResourceWorkspace.tsx`, `App.tsx`, `editor-refinement.css`):** Upgraded `VariablePanel` with per-variable source file & provenance badges, `nullable = false`/`ephemeral` chips, redacted labels, and a collapsed-by-default **Input sources & precedence** disclosure. Added an **Outputs** button beside Resources & Variables in `.inspector-categories` rendering metadata-only `OutputsPanel.tsx`, and clarified metadata-only declaration copy in `ResourceOutputs.tsx`.
- **Checks run here (fresh after final edits):**
  - Full Studio unit test suite (46 files): **367/367 passed, 0 failed** (including **3/3** new TDD tests in `src/variableProvenance.test.ts`).
  - Full Extension unit test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 42 files): **264/264 passed, 0 failed**.
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through against a staged build packaging `CloudForge-Backend` `589109a` (verifying `VariablePanel` precedence disclosure with disk `.tfvars` filenames and `OutputsPanel` 3-section metadata separation).
- **Next:** Merge `fXrazor/m6-t19-t21-variables-outputs` into `origin/main`, then draft the Phase 1 spec for the approved **opt-in free TFLint + Trivy architecture linting** slice before M7 integrated verification.

## CF-SDK-001: Cloud SDK product handoff — 3 December 2026

- **Start here:** [Cloud SDK status and public summary](docs/cloudforge/cloud-sdk/README.md); the detailed Code-side discovery snapshot is [here](docs/cloudforge/multicloud-sdk-discovery.md).
- **Approval status:** Requirements drafts are accepted as a baseline. Gate A remains incomplete pending Graphify. Gates B–E are open. Gate F is approved as planning direction with blockers open. Gate G, application implementation, is not authorized. Provider research is not an implemented capability.
- **Cross-workstream record:** [Backend public-safe entry](https://github.com/fXrazor/cloudforge-backend/blob/main/docs/cloudforge/cloud-sdk/public-entry.md); [canonical Backend dossier, for authorized readers](https://github.com/fXrazor/cloudforge-backend/blob/main/docs/cloudforge/cloud-sdk/README.md). The public summary links the current Code/Backend task crosswalk without reproducing private Backend evidence.
- **Existing work:** Preserve the separate [Terraform/OpenTofu workspace](docs/cloudforge/terraform-workspace/README.md) and [agent/learning](docs/cloudforge/agent-learning/README.md) handoffs and their incomplete plans.
- **Scope:** Documentation-only handoff. No application changes, dependency installation, cloud/IaC operation, or SDK/provider implementation is authorized by this entry.

## Terraform/OpenTofu Workspace M6 T17: Source-Backed Next-Step Guidance, Project Error Dots & Errors/Warnings Separation — 3 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/m6-t17-next-step-guidance`, base `origin/main` (`96db37b22b04`). Desktop Studio + Extension Project/Status views only; zero Rust backend or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-source-backed-guidance.md](spec/SPEC-source-backed-guidance.md), implementation plan [source-backed-guidance-plan.md](tasks/source-backed-guidance-plan.md), and completed checklist [source-backed-guidance-todo.md](tasks/source-backed-guidance-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Source-backed next-step guidance (`studio/src/nextStepGuidance.ts`, `nextStepGuidance.test.ts`, `NextStepGuidanceCard.tsx`, `IssuesPanel.tsx`, `ResourceWorkspace.tsx`, `App.tsx`, `editor-refinement.css`, `studio/package.json`):** Added pure deterministic `evaluateArchitectureGuidance` and `evaluateResourceGuidance` engines with strict evidence provenance (`source-fact`, `schema-fact`, `local-check`, `engine-result`, `unavailable`), freshness (`current`, `provisional-buffer`, `stale`, `unavailable`), explicit *"what this does not establish"* boundaries, zero secret leakage, zero network/AI calls, and navigation-only actions. Surfaced contextually at the top of `IssuesPanel` and inside `ResourceWorkspace`'s **Checks** tab.
  - **Clear Errors vs. Warnings separation (`VisualTopbar.tsx`, `IssuesPanel.tsx`, `ResourceWorkspace.tsx`, `App.tsx`, `editor-refinement.css`):** Replaced the lumped `Issues (N)` Inspector tab count with distinct red error and amber warning badges; added accessible **All / Errors / Warnings** segmented filter tabs inside `IssuesPanel`; wired clicking the topbar **`N errors`** vs. **`N warnings`** pills directly to the matching severity filter; and split `ResourceWorkspace` header counts into separate error and warning counts.
  - **Visual error-dot markers in Project panels & Project Status (`src/project/model.ts`, `controller.ts`, `projectsView.ts`, `extension.ts`, `src/sidePanel/sidePanel.ts`, `src/sidePanel/model.ts`, `test/architectureStatus.test.ts`, `test/sidePanel.test.ts`):** Added pure `describeArchitectureMarker` and tracked per-architecture graph + CLI validate error/warning counts in `extension.ts`. Both `CloudForge Project` trees (`cloudforge.projects` / `cloudforge.panel.projects`), the `Project Status` sidebar tree, and the `Project Status` webview now display a red error dot (`circle-filled` with `problemsErrorIcon.foreground` / `.arch-dot.is-error`) next to any architecture with errors (even when active), distinctly separated from amber warning indicators.
- **Checks run here (fresh after final edits):**
  - Full Studio unit test suite (45 files): **364/364 passed, 0 failed** (including **7/7** new TDD tests in `src/nextStepGuidance.test.ts`).
  - Full Extension unit test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 42 files): **264/264 passed, 0 failed** (including **3/3** new TDD tests in `test/architectureStatus.test.ts` and updated `test/sidePanel.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (verifying red error dots on project architectures in `CloudForge Project` and `Project Status`, clicking topbar Errors/Warnings pills into filtered `IssuesPanel`, and inspecting `NextStepGuidanceCard` in `IssuesPanel` and `ResourceWorkspace`).
- **Next:** Merge `fXrazor/m6-t17-next-step-guidance` into `origin/main`, then begin **M6 `T19`–`T21`** (Backend `T19` secret-safe variable provenance metadata + Studio `T20`/`T21` runtime-specific variable provenance & metadata-only source-declared outputs).

## Terraform/OpenTofu Workspace M4 T12 + M6 T22: Guarded Change Review with Source Provenance & Preserved Unsupported HCL — 3 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/m4-t12-m6-change-review`, base `origin/main` (`220cf9578b02`). Desktop Studio only; zero Rust backend or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-guarded-change-review.md](spec/SPEC-guarded-change-review.md), implementation plan [guarded-change-review-plan.md](tasks/guarded-change-review-plan.md), and completed checklist [guarded-change-review-todo.md](tasks/guarded-change-review-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Pure change-review provenance model (`extensions/cloudforge/studio/src/changeReview.ts`, `changeReview.test.ts`, `studio/package.json`):** Added `summarizeTargetFileChanges` (diffs Studio draft against baseline for target files, attributing `T11` structured expressions `varRef`/`resourceAttrRef`/`stringTemplate` vs. guided form fields vs. raw additional HCL, listing preserved unsupported HCL expressions/blocks as kept untouched, and redacting sensitive field values to `[Redacted sensitive value]`), `summarizeReviewDiagnostics` (strictly separates `buffer-parse`, `local`, `validation`, `cli`, and existing read-only `plan` previews with explicit revision/staleness and non-applied/unverified-input boundary notes), `evaluateSaveReadiness` (fail-closed gate blocking saves on `UNRESOLVED_CONFLICTS`, target-file `DIRTY_EDITOR_BUFFER`, `STALE_PREVIEW`, or `FILE_MISMATCH`), and `buildChangeReviewSummary`.
  - **Contextual guarded save UI (`ChangeReviewProvenance.tsx`, `DraftSaveDialog.tsx`, `SaveAllDialog.tsx`, `App.tsx`, `editor-refinement.css`):** Rendered compact disk vs. preview vs. live-buffer provenance, blocking alerts with **Review conflicts** / **Refresh preview** recovery actions, collapsible Studio edits, preserved unsupported HCL, and origin-grouped diagnostics inside both guarded save modals (memoized only while open — zero canvas overhead). When sensitive fields changed, `DraftSaveDialog` collapses the raw HCL `<details>` disclosure by default with an explicit *"Contains sensitive fields — review before expanding"* warning.
- **Checks run here (fresh after final edits):**
  - Full Studio unit test suite (44 files): **357/357 passed, 0 failed** (including **7/7** new TDD tests in `src/changeReview.test.ts`).
  - Full Extension unit test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 41 files): **261/261 passed, 0 failed**.
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (editing a `T11` structured expression on a resource that also contains unsupported HCL, opening `DraftSaveDialog` and `SaveAllDialog`, verifying stale-preview and dirty-buffer save blocks, and testing sensitive-field collapsed raw HCL disclosure).
- **Next:** Merge `fXrazor/m4-t12-m6-change-review` into `origin/main`, then draft the Phase 1 spec for **M6 `T17` (Source-Backed Next-Step Guidance)**.

## Terraform/OpenTofu Workspace M3: Live Editor-Buffer Projection & Stale Last-Valid Retention (T06–T08) — 3 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/m3-live-buffer-projection`, integrated with `origin/main` (`87609c50c652`; paired Backend Stage 14 `projectEphemeralSnapshot` merged in `CloudForge-Backend` PR #14 `f7db918`, commit `e9461cb`; `Z:\CloudForge-Backend` read-only reference). Zero Rust or canonical protocol edits in this branch.
- **Spec-driven artifacts:** Approved Gate C V1 specification [SPEC-live-buffer-projection.md](spec/SPEC-live-buffer-projection.md), implementation plan [live-buffer-projection-plan.md](tasks/live-buffer-projection-plan.md), and completed checklist [live-buffer-projection-todo.md](tasks/live-buffer-projection-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Electron-main broker allowlist & validation (`src/vs/code/electron-main/cloudForgeService.ts`, `cloudForgeServiceChannel.ts`, `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts`):** Allowlisted `projectEphemeralSnapshot` and validated opaque workspace/architecture IDs, 64-hex `expectedDiskSourceRevision` / `clientSnapshotKey`, positive `generation`, POSIX relative paths (`isEphemeralRelativePath`, depth 1–4, zero traversal/backslashes), mandatory `.tfvars` redaction (`redacted: true` + zero `text`), bounded arrays (<= 256), and `maxBatchBytes` (1.9 MiB).
  - **Extension host live projection adapter & coordinator (`extensions/cloudforge/src/canvas/protocol.ts`, `liveProjection.ts`, `canvasPanel.ts`, `extension.ts`, `test/liveProjection.test.ts`):** Added `liveProjection` messages, `postLiveProjection` + `isOpenFor` routing across `CloudForgeCanvasTabs` independent architecture tabs, `onCanvasReady`, pure `buildEphemeralSnapshotRequest` (sends dirty buffers + `.tfvars`/`.terraform.lock.hcl` metadata within 1.85 MiB cap with `omittedFiles` overflow reporting) and `parseEphemeralSnapshotResponse` (orients edges via `orientServiceEdgesForCanvas`, stamps `diskSourceRevision` on `graph` & `resourceValues`, and fails closed with `graph: undefined` / `resourceValues: undefined` on `status: 'invalid'`). Wired `BufferSnapshotCoordinator` (250 ms debounce while the architecture's canvas tab is open), `STALE_SOURCE` recovery refresh, and clean-buffer revert reset in `extension.ts` while retaining the fail-closed `DIRTY_EDITOR_BUFFER` save guard.
  - **Studio freshness provenance & last-valid retention (`extensions/cloudforge/studio/src/liveProjectionState.ts`, `liveProjectionState.test.ts`, `webviewBridge.ts`, `graphProvenance.ts`, `graphProvenance.test.ts`, `VisualTopbar.tsx`, `TechnicalGraph.tsx`, `App.tsx`, `styles.css`, `technical-graph.css`, `studio/package.json`):** Added pure `LiveProjectionState` reducer enforcing monotonic `generation` ordering and retaining `lastValidSnapshotKey` across `'invalid-stale'` errors; extended `EdgeFreshnessState` with `'provisional-buffer'` and `'stale-buffer'`; updated the topbar revision pill (`Live unsaved` / `Partial live` / `Stale · syntax error`); added a contextual `.live-projection-banner` naming invalid file/version with **Refresh**; and wired `case 'liveProjection':` into `App.tsx` using conflict-preserving `rebase` (`preserveConflicts: true`) with zero per-keystroke Studio undo entries.
- **Checks run here (fresh after `origin/main` integration at `87609c50c652`):**
  - Full Studio unit test suite (43 files): **350/350 passed, 0 failed** (including **3/3** in `src/liveProjectionState.test.ts` and **7/7** in `src/graphProvenance.test.ts`).
  - Full Extension unit test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 41 files): **261/261 passed, 0 failed** (including **4/4** in `test/liveProjection.test.ts` and **8/8** in `test/bufferSnapshot.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`) and production webview build (`build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and bundle (`node extensions/cloudforge/esbuild.mts`): clean (exit 0).
  - Client/Electron-main TypeScript (`tsc --project ./src/tsconfig.json --noEmit --skipLibCheck`): clean (exit 0).
  - `git diff --check`: clean.
- **Not run:** Runtime execution of `src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts` (requires compiled `out/` + `.build/electron` test runner, not built in this worktree) and live Windows Code OSS Workbench click-through against a staged build packaging `CloudForge-Backend` commit `e9461cb` (`f7db918`).
- **Next:** Merge PR #32 into `main`, then begin **M4 `T12` / M6 `T17`, `T19`–`T22`**.

## Architecture tabs, Project Status, and Configure

- **Worktree and revision** `C:/cf-tabs`, branch `codex/architecture-tabs-project-status`, based on `4b3e056cc821081143097286dbb0ee78fa1cbaaa`. Under `extensions/cloudforge`, Desktop changes are in `src/{canvas,project,sidePanel,templates}`, `src/extension.ts`, the manifest and brand assets. Under `studio/src`, the fixes are in `ResourceFields.tsx`, `additionalTerraform.ts`, and `editor-refinement.css`. The Backend repository and service protocol were used as read-only references.
- **Commits** `fa803149925` adds independent architecture tabs, Project Status diagnostics, and tab icons. `f76ea5f5ef5` restores Configure scrolling and shows applied additional Terraform blocks in the form.
- **Issue records** [Project tabs and diagnostics](docs/cloudforge/issues/project-architecture-tabs.md), [Configure scrolling](docs/cloudforge/issues/studio-configure-scroll.md), and [Additional block edits](docs/cloudforge/issues/studio-additional-block-form.md).
- **Verification** 257 extension tests and 347 Studio tests passed, along with both TypeScript checks, the extension bundle, the Studio production webview build, and `git diff --check`. Chromium reproduced and verified the Configure fixes in the inspector, focused resource workspace, and both Studio views. The canvas host test exercised dirty-draft isolation, active-tab save routing, and background refresh. The installed Workbench with the development extension and an isolated local project verified independent editor tabs, tab reuse, architecture reactivation, current, last-read, and pending diagnostics, and the F and T artwork in the native editor tabs.
- **Integration** [Desktop PR #31](https://github.com/fXrazor/cloudforge-code/pull/31) includes the current `main` base `fc4e5d0b9aea`. All 257 extension tests, 347 Studio tests, both TypeScript checks, and the Studio webview build passed on the integrated branch.
- **Workbench smoke** The isolated Windows check used the installed protocol 1 service at `460456e02f196e70cb41821a27c1c60c4d3386ed` and the development extension from this worktree.

## Terraform/OpenTofu Workspace M6 Studio: Technical Graph Relationship Provenance & Accessible Evidence List (T18) — 2 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/improve-spec-driven-cloudforge`, parent commit `0521c8893a0` (based on `a5ea542e501293db0e500e70b7dd43ddf26a4c54`; Backend read-only reference `2129722`). Desktop Studio only; no Rust or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-graph-relationship-provenance.md](spec/SPEC-graph-relationship-provenance.md), implementation plan [graph-provenance-plan.md](tasks/graph-provenance-plan.md), and completed checklist [graph-provenance-todo.md](tasks/graph-provenance-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Pure provenance & node evidence model (`studio/src/graphProvenance.ts`, `studio/src/graphProvenance.test.ts`):** Classifies every `GraphEdge` into `model-authored` (`Configured in Studio draft`), `source-backed` (`Source-backed Terraform`), `mixed` (`Studio + source`), or `unclassified` (`Unclassified source link`, never upgraded without evidence); qualifies freshness (`current`, `draft-modified`, `preview`) with short `sourceRevision`; redacts expressions on sensitive field names reusing `isSensitiveConflictField` (`[Redacted sensitive expression]`); separates explicit `depends_on` ordering boundary copy from value-reference copy; and derives deterministic sorted `uses` / `usedBy` node relationship evidence lists honoring `includeMembership`.
  - **Technical Graph UI & presentation wiring (`studio/src/TechnicalGraph.tsx`, `studio/src/technical-graph.css`, `studio/src/App.tsx`, `studio/package.json`):** Passed presentation-only `sourceRevision={hostSnapshot?.sourceRevision}` and `draftModified={canvasDirty}` into `TechnicalGraph`. Upgraded `WhyPanel` edge view with text provenance badges, revision/freshness notice, redacted evidence items, explicit narrow boundary statement, and **Edit consumer** / **Source** actions; redacted sensitive expressions in `Trace path to…` hops; and added a collapsed-by-default keyboard-accessible **Relationship evidence (N)** list on selected nodes to jump directly to any edge's provenance card.
- **Checks run here (fresh after final edits):**
  - Full Studio test suite (41 files): **343/343 passed, 0 failed** (including **5/5** new TDD tests in `src/graphProvenance.test.ts`, **34/34** in `src/technicalGraph.test.ts`, and **6/6** in `src/technicalGraphContract.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`): clean (exit 0).
  - Studio production webview build (`corepack pnpm --dir extensions/cloudforge/studio build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (switching to Technical Graph on a Terraform-backed project, inspecting edges before and after an unsaved draft edit, traversing **Relationship evidence** via keyboard, and verifying **Edit consumer** / **Source** navigation).
- **Next:** Merge `fXrazor/improve-spec-driven-cloudforge` (M5, M3 Desktop, M4 `T10`, M4 `T11`, M6 `T18`) into `main`, then open Backend Gate B (`ephemeral-buffer-snapshot`) in a separate `CloudForge-Backend` worktree when ready for live unsaved-buffer RPC projection.

## Terraform/OpenTofu Workspace M4 Studio: Structured Expression Control (T11) — 2 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/improve-spec-driven-cloudforge`, parent commit `ac338155f76` (based on `a5ea542e501293db0e500e70b7dd43ddf26a4c54`; Backend read-only reference `2129722`). Desktop Studio only; no Rust or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-structured-expression-builder.md](spec/SPEC-structured-expression-builder.md), implementation plan [structured-expression-plan.md](tasks/structured-expression-plan.md), and completed checklist [structured-expression-todo.md](tasks/structured-expression-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Pure bounded expression AST, parser, validator & formatter (`studio/src/structuredExpression.ts`, `studio/src/structuredExpression.test.ts`):** Round-trips `varRef` (`var.<name>`), `resourceAttrRef` (`<type>.<name>.<attribute>`), and `stringTemplate` (`"..."` with literal text + `${var.<name>}` / `${<type>.<name>.<attribute>}` segments, escaping `\`, `"`, and literal `${` → `$${`). Any construct outside this subset (`cidrsubnet(...)`, `merge(...)`, `local.*`, `data.*`, `[0]` indexing, ternaries, `for` loops, invalid syntax, plain literals) returns `{ kind: 'unsupported', raw }` untouched.
  - **Opt-in guided builder in `ConfiguredValue` (`studio/src/ConfiguredValue.tsx`, `studio/src/styles.css`, `studio/package.json`):** Added a collapsed-by-default **Edit expression** toggle for supported expressions inside `ResourceWorkspace` Parameters/Inspector, with keyboard-operable mode switching, segment add/edit/remove, deterministic local validation (`role="status"`), non-sensitive live preview via `expressionPreview`, **Apply expression** (one undoable Studio edit via `onChange`), and **Cancel**. Unsupported expressions display an explicit raw-only notice without altering HCL.
- **Checks run here (fresh after final edits):**
  - Full Studio test suite (40 files): **338/338 passed, 0 failed** (including **5/5** new TDD tests in `src/structuredExpression.test.ts` and **2/2** in `src/terraformExpression.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`): clean (exit 0).
  - Studio production webview build (`corepack pnpm --dir extensions/cloudforge/studio build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (opening `ResourceWorkspace` on a Terraform-configured field, composing a template, applying, undoing with Ctrl+Z, and verifying an unsupported expression stays raw-only).
- **Next:** Review/open PR for `fXrazor/improve-spec-driven-cloudforge` (containing Desktop M5, M3 capture/dirty-save guard, M4 `T10` same-field conflict resolution, and M4 `T11` structured expression control), or continue with **M6 `T18` Technical Graph relationship provenance** / **Backend Gate B (`ephemeral-buffer-snapshot`)**.

## Terraform/OpenTofu Workspace M4 Studio: Same-Field Source Conflict Resolution — 2 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/improve-spec-driven-cloudforge`, parent commit `4737eb3088e` (based on `a5ea542e501293db0e500e70b7dd43ddf26a4c54`; Backend read-only reference `2129722`). Desktop Studio only; no Rust or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-same-field-conflict-resolution.md](spec/SPEC-same-field-conflict-resolution.md), implementation plan [source-conflict-plan.md](tasks/source-conflict-plan.md), and completed checklist [source-conflict-todo.md](tasks/source-conflict-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Pure conflict detection & conflict-preserving rebase (`studio/src/sourceConflicts.ts`, `studio/src/sourceConflicts.test.ts`, `studio/src/historyRebase.ts`):** Added `detectRebaseConflicts`, `reconcilePendingConflicts`, `applyConflictResolutions`, `isSensitiveConflictField`, and `formatConflictValue`, aligned across opaque Rust node ID remaps. Extended `rebaseSnapshot`/`rebaseHistory` with opt-in `{ preserveConflicts: true }` so non-overlapping source edits still merge cleanly while same-field conflicts keep Studio's draft value on canvas pending user choice (closing Gate A #4). Sensitive field names (`password`, `secret`, `token`, `api_key`, `connection_string`, etc.) redact to `[Redacted sensitive value]`.
  - **Undoable resolution & canvas-first UI (`studio/src/model.ts`, `studio/src/SourceConflictDialog.tsx`, `studio/src/App.tsx`, `studio/src/styles.css`, `studio/package.json`):** Added `preserveConflicts` on `rebase` and an undoable `resolveSourceConflicts` semantic action in `model.ts` (one Ctrl+Z reverts **Use Source** cleanly). Wired conflict reconciliation on hosted `snapshot` and `resourceValues` refreshes, zero persistent chrome when empty, a compact contextual `N source conflict(s) to review` banner when non-empty, an accessible native `<dialog>` with focus return and per-item/bulk **Keep Studio** / **Use Source** / **Decide later** actions, and a Save/Save All gate that opens **Review conflicts** first when conflicts are unresolved.
- **Checks run here (fresh after final edits):**
  - Full Studio test suite (39 files): **333/333 passed, 0 failed** (including **6/6** new TDD tests in `src/sourceConflicts.test.ts` and **11/11** in `src/historyRebase.test.ts`).
  - Studio TypeScript (`corepack pnpm --dir extensions/cloudforge/studio check`): clean (exit 0).
  - Studio webview build (`corepack pnpm --dir extensions/cloudforge/studio build:webview`): clean (exit 0).
  - Extension TypeScript (`tsc -p extensions/cloudforge/tsconfig.json --noEmit`) and `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (triggering a same-field external `.tf` edit while Studio has an unsaved edit, reviewing in `SourceConflictDialog`, testing Ctrl+Z after **Use Source**, and keyboard/screen-reader pass).
- **Next:** Review/open PR for branch `fXrazor/improve-spec-driven-cloudforge` (containing Desktop M5, M3 capture/dirty-save guard, and M4 same-field conflict resolution), or open Backend Gate B (`ephemeral-buffer-snapshot`) in a separate `CloudForge-Backend` worktree for live unsaved-buffer RPC projection.

## Terraform/OpenTofu Workspace M3 Desktop: Coherent Buffer Snapshot & Dirty-Save Guard — 2 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/improve-spec-driven-cloudforge`, base `a5ea542e501293db0e500e70b7dd43ddf26a4c54` (Backend read-only reference `2129722`). Desktop-only; no Rust or canonical protocol changes.
- **Spec-driven artifacts:** Approved V1 specification [SPEC-live-buffer-capture.md](spec/SPEC-live-buffer-capture.md), implementation plan [live-buffer-capture-plan.md](tasks/live-buffer-capture-plan.md), and completed checklist [live-buffer-capture-todo.md](tasks/live-buffer-capture-todo.md); capability table updated in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md).
- **What changed:**
  - **Pure snapshot collector & coordinator (`extensions/cloudforge/src/canvas/bufferSnapshot.ts`, `test/bufferSnapshot.test.ts`):** Captures a deterministic, root-scoped, sorted, memory-only snapshot of open `.tf`/`.tf.json`/`.tofu`/`.tofu.json`/`.tfvars`/`.tfvars.json`/`.terraform.lock.hcl` buffers with a SHA-256 composite `snapshotKey` distinct from disk `sourceRevision` (Gate A #5). Redacts all `.tfvars`/`.tfvars.json` contents (`redacted: true`, `text: undefined`, Gate A #7), enforces 256-file / 2 MiB / 8 MiB bounds with typed `omittedFiles` and `incomplete: true` (Gate A #10), detects dirty save-target conflicts (`findDirtyTargetConflicts`), and implements `BufferSnapshotCoordinator` (configurable debounce, `AbortController` cancellation, out-of-order/stale rejection) behind an injectable transport ready for Backend Gate B.
  - **Extension wiring (`extensions/cloudforge/src/extension.ts`):** Observes `onDidChangeTextDocument`, `onDidOpenTextDocument`, `onDidCloseTextDocument`, and `onDidSaveTextDocument` for supported files; resolves local/standalone architecture roots conservatively (never guessing linked repo paths outside `workspaceFolders`); fails closed with `DIRTY_EDITOR_BUFFER` on `onPreviewDraftSave`, `onApplyDraftSave`, `onPreviewSaveAll`, `onApplySaveAll` (tracking batch targets per preview token), and `onPreviewBlockMoves` whenever a target file has unsaved native editor edits; appends sanitized relative dirty filenames to the status bar tooltip without touching disk or refreshing providers on keystrokes.
- **Checks run here (fresh after final source edits):**
  - Full extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 40 test files): **256/256 passed, 0 failed** (including **8/8** new TDD tests in `test/bufferSnapshot.test.ts` and **17/17** in `test/providersView.test.ts`).
  - `tsc -p extensions/cloudforge/tsconfig.json --noEmit`: clean (exit 0).
  - `node extensions/cloudforge/esbuild.mts`: clean bundle (exit 0).
  - `node --check extensions/cloudforge/resources/providers/library.js` and `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (editing a `.tf` file without saving, verifying status bar tooltip and `DIRTY_EDITOR_BUFFER` block on Studio Save / Save All / Organise files).
- **Next:** Commit/review M5 + M3 Desktop slices, then either (a) draft the Studio-scoped M4 same-field conflict resolution spec (`T10` in `studio/src/historyRebase.ts`, after installing Studio dependencies in this worktree) or (b) open Backend Gate B (`ephemeral-buffer-snapshot`) in a separate `CloudForge-Backend` worktree.

## Terraform/OpenTofu Workspace Gate A & Guided Provider Discovery (M5) — 2 December 2026

- **Workspace:** `E:\Orca\CloudForge-Code\swordtail`, branch `fXrazor/improve-spec-driven-cloudforge`, base `a5ea542e501293db0e500e70b7dd43ddf26a4c54` (Backend read-only reference `2129722`). Desktop-only; no Rust or canonical protocol changes.
- **Spec-driven artifacts:** Recorded all 10 approved Gate A decisions in [GATE-A-DECISIONS.md](docs/cloudforge/terraform-workspace/GATE-A-DECISIONS.md), approved V1 specification in [SPEC-provider-package-discovery.md](spec/SPEC-provider-package-discovery.md), implementation plan in [tasks/plan.md](tasks/plan.md), and task checklist in [tasks/todo.md](tasks/todo.md).
- **What changed:**
  - **Pure provider model (`extensions/cloudforge/src/providers/model.ts`):** Added canonical registry host helpers (`TERRAFORM_REGISTRY_HOST`, `OPENTOFU_REGISTRY_HOST`, `registryHostOf`, `registryDisplayName`, `registryPageUrl`), shared 18-provider curated catalog projected across both `registry.terraform.io` and `registry.opentofu.org` (`browseGroupsForRegistry`), accurate purpose and Studio-form boundary guidance (`providerGuidance`, distinguishing `hashicorp/azurerm`, `azure/azapi`, and HCL-only `hashicorp/azuread`), `classifyVersionConstraintFit` (`fits`/`outside`/`none`), `PROVIDER_ARTIFACT_TAXONOMY` (Provider archive, Provider schema, Terraform module, CloudForge template), and strict `browseOther.registry` message validation.
  - **Split sidebar views & neutral branding (`package.json`, `package.nls.json`, `resources/providers/providers-mark.svg`, `src/providers/providersView.ts`, `src/extension.ts`):** Replaced the single tree under `cloudforge-providers` with four collapsible views (`cloudforge.providers` "In This Architecture", `cloudforge.providers.installed` "Downloaded", `cloudforge.providers.terraformRegistry` "Terraform Registry", `cloudforge.providers.opentofuRegistry` "OpenTofu Registry") while preserving `cloudforge.providers.focus` backwards compatibility. Replaced uncleared `terraform-mark.svg` on the Activity Bar and Library hero with neutral `providers-mark.svg`. Wired host-scoped `Browse Another Provider…` (`browseOther` / `browseOtherOpenTofu`) and enabled `Show in Registry` on browse provider/version nodes (`registry.terraform.io` and `search.opentofu.org`).
  - **Provider Library 4-tab UI (`src/providers/libraryPanel.ts`, `resources/providers/library.js`, `resources/providers/library.css`):** Upgraded to four matching tabs (`In This Architecture`, `Downloaded`, `Terraform Registry`, `OpenTofu Registry`), registry host provenance pills, curated purpose & Entra/Studio boundary notes, `Fits constraint` / `Outside constraint` badges, `Latest listed` clarification, and a collapsible Artifact Guide preserving open state across re-renders.
- **Checks run here (fresh after final edits):**
  - Full extension test suite (`CLOUDFORGE_REPO=Z:\CloudForge-Backend`, 39 test files): **248/248 passed, 0 failed** (including **17/17** in `test/providersView.test.ts`, 7 new TDD tests).
  - `tsc -p extensions/cloudforge/tsconfig.json --noEmit`: clean (exit 0).
  - `node --check extensions/cloudforge/resources/providers/library.js`: clean (exit 0).
  - `node extensions/cloudforge/esbuild.mts`: clean bundle (exit 0).
  - `package.json` and `package.nls.json` JSON validation and `git diff --check`: clean.
- **Not run:** Live Windows Code OSS Workbench click-through (keyboard/screen-reader/theme pass across the four sidebar views and Provider Library tabs, and live `registry.opentofu.org` version fetch/download with the Rust service).
- **Next:** Review and commit this Desktop M5 slice, verify the four sidebar views and Provider Library in a staged Windows Code OSS build, then open Backend Gate B (`ephemeral-buffer-snapshot`) when ready for cross-repo live unsaved-buffer projection.

## Studio integration handoff — 2 December 2026

- **Integration:** [CloudForge Code OSS PR #25](https://github.com/fXrazor/cloudforge-code/pull/25) targets main. Worktree C:/cf-studio-fix, branch codex/studio-template-containment-hcl, base ac49a9d9748357bdad8669654b7a4ea1d653e42d, implementation c9fc494b5e459d809f7ec1b177358269fd7163f1. The CloudForge extension owns the Studio UI and canvas host protocol changes. This integration has no Rust changes.
- **Verified for integration:** 327 Studio tests and 240 extension tests passed, including the Stage 2 fixture with CLOUDFORGE_REPO pointed at the Backend checkout. Both TypeScript checks and webview staging passed. Simulated Chromium covered View dismissal, template duplication and reopen, the HCL editor fallback, Azure region bindings and undo, Kubernetes namespace placement, and panning with 54 visible resource markers and 19 outlines on the AKS minimap.
- **Next:** Stage the extension into Windows Code OSS with the matching Rust service. Reopen an affected project and verify template containment, first HCL paint, View dismissal, minimap navigation, namespace placement, and Azure region Save All with the live service before packaging.

## Studio Azure region inputs, Kubernetes namespaces, and minimap — 2 December 2026

- **Workspace:** `C:/cf-studio-fix`, branch `codex/studio-template-containment-hcl`, desktop base `ac49a9d9748357bdad8669654b7a4ea1d653e42d`. Desktop Studio owns all changes.
- **Azure inputs:** Variables now offers **Add Azure region**. `VariablePanel.tsx`, `VariableConfigurator.tsx`, `fieldBindings.ts`, `model.ts`, and `terraformProjection.ts` use canonical Azure region codes and existing Terraform string variables. Creating and binding selected writable Azure locations is one undo step. The UI lists resources before binding and when editing the input. New declarations use the existing Save All file review. Defaults already declared in Terraform are edited in source.
- **Namespaces:** `resourceValues.ts`, `serviceAdapter.ts`, `autoLayout.ts`, and the Studio catalogue resolve supported Kubernetes workloads by explicit `metadata.namespace` and provider configuration. Authored visual placement keeps precedence. The layout update changes canvas membership and coordinates.
- **Minimap:** `DesignCanvas.tsx` and `styles.css` retain the viewport indicator, panning, and zooming. Containers and frames use transparent outlines and resource markers retain their screen size.
- **Checks:** 327 Studio tests, Studio TypeScript, the production preview build, and webview staging passed. Chromium checked the AKS preview's 54 resource markers and 19 outlines, minimap panning, the bulk input and undo flow, and Studio rendering of an injected namespace graph. The 60-template audit resolved all 979 declared parent relationships with zero detected geometry violations.
- **Next:** Stage the extension into a Windows Code OSS build, exercise the region save review against a real architecture, and reopen a Terraform-backed Kubernetes project to verify namespace membership with the live service.

## Studio View menu refinement — 2 December 2026

- **Workspace:** `C:/cf-studio-fix`, branch `codex/studio-template-containment-hcl`, desktop base `ac49a9d9748357bdad8669654b7a4ea1d653e42d`. This pass changes `extensions/cloudforge/studio/src/DesignCanvas.tsx` and `styles.css`.
- **Behavior:** Grouped appearance, alignment, and visibility controls live in a non-modal View popover. A click outside dismisses it and still reaches the clicked control or canvas. Canvas touch gestures dismiss on pointer-down. Escape and the close button return focus to View. The keyboard shortcut list can expand and scroll in short windows.
- **Checks:** Studio TypeScript, 17 targeted canvas and panel tests, production preview build, and Chromium mouse, keyboard, and narrow touch interactions passed. The existing AKS review preview was rebuilt. Its host is simulated.
- **Next:** Include the refreshed Studio bundle in the next Windows Code OSS staging run and verify View dismissal in the hosted webview.

## Studio template containment and Terraform editor latency — 2 December 2026

- **Workspace:** `C:/cf-studio-fix`, branch `codex/studio-template-containment-hcl`, based on desktop `ac49a9d9748357bdad8669654b7a4ea1d653e42d`. The pinned upstream baseline `a3cabfed1ada486415b1d3b4fff66bb2d47771ac` remains identifiable. The Windows-managed worktree hit long paths, so this branch uses a short, attached local checkout.
- **Layout:** `studio/src/templateLayout.ts`, `resourceHierarchy.ts`, `autoLayout.ts`, and `serviceAdapter.ts` preserve template-defined nesting and provide sized visual boxes for authored parent resources. A template with overlapping resource-only geometry is arranged inside its own hierarchy. New resources in an existing graph use the first-open containment refinement. The desktop canvas host in `src/canvas/protocol.ts` stores sizes and address-keyed parent choices through refresh and reopen.
- **Editor:** `studio/src/terraformProjection.ts`, `CodePanel.tsx`, `CodeEditor.tsx`, `ResourceWorkspace.tsx`, and `App.tsx` project the selected resource on demand, reuse existing diagnostics, warm Monaco during idle time, and let the selected HCL paint before Monaco starts. See the [acceptance criteria and PR review notes](docs/cloudforge/studio-template-containment-and-hcl.md).
- **Evidence:** 325 Studio tests passed. The full desktop extension run passed 239 tests, and the Stage 2 fixture test passed on rerun with `CLOUDFORGE_REPO` pointing to the Backend checkout. Both TypeScript checks, the production preview build, and Studio webview staging passed. The synthetic catalogue audit covered the 30 built-ins at Backend `9bf399fca636034ac3c8f8a70bc1009ef6f538ed` and 30 online templates at `4327f901f7a986b7c0c4e58383adf012c898f16a`, resolving all 979 authored parent relationships with zero tested geometry violations. The browser fixture verified duplicate placement, reopen after opaque node IDs change, switching resources in the editor, and draft editing when Monaco fails.
- **Next:** Stage the extension into a Windows Code OSS build, reopen an existing affected diagram, and use **Arrange diagram** if its saved presentation predates this fix. Repeat the template and editor checks with the live service before packaging.
## Credential Problems: sort entries by line within each file — Claude, 2 December 2026

Dale asked to continue. Branch **claude/merge-all-into-main**, based on `origin/main` at `ac49a9d9748`. Desktop only; no Rust change.

- **What:** the credential check's Problems-panel entries are now ordered by line within each file (whole-file findings, line 0, first), so a file's issues read top-to-bottom in the editor.
- **Files:** `src/sidePanel/model.ts` (`credentialProblems`), `test/cloudAccounts.test.ts` (new sort test).
- **Checks run here:** extension `node --test` 240/240 (1 new), `tsc --noEmit` clean.
- **Not run:** installed Workbench. Extension-level.
- **Note:** the remaining handoff items (Save All repository path, canvas-layout-with-template, Studio polish) are medium and need the Studio canvas-host protocol / Studio deps; the small node-verifiable well is nearly dry.

## Trivy: sort findings worst-first in the add summary — Claude, 2 December 2026

Dale asked to continue. Branch **claude/merge-all-into-main**, based on `origin/main` at `8dcea82d36e`. Desktop only; no Rust change.

- **What:** the non-blocking Trivy warning after adding a template now lists findings worst-first (critical → high → medium → low → unknown), so the most serious surface first. New pure `sortTrivyFindings` in `src/templates/trivyScan.ts` (stable within a severity), used by `scanAfterAdd` in `libraryPanel.ts`.
- **Checks run here:** extension `node --test` 239/239 (1 new), `tsc --noEmit` clean, esbuild bundle exit 0.
- **Not run:** installed Workbench + a real Trivy binary. Extension-level (rebuild esbuild to see it).
- **Note:** the Save All repository-path item was investigated but is medium (Studio canvas-host protocol, not the Template Library channel); left for a bigger slice.

## Cloud connections: clearer wording + install hint in the tree — Claude, 2 December 2026

Dale asked to take on another small improvement. Branch **claude/merge-all-into-main**, based on `origin/main` at `ca617c08bea`. Desktop only; no Rust change.

- **What:** a provider that is not linked now reads clearly in the side panel / tree: a present CLI shows "Not linked · <CLI> ready to link", a missing one shows "Not linked · <CLI> not found — install it to link". The tree row tooltip gains the official install URL (`CLI_INSTALL_URLS`) when the CLI is missing, in both the Project Status connections and the Cloud Connections tree.
- **Files:** `src/sidePanel/model.ts` (`describeConnection`), `src/sidePanel/sidePanel.ts` (both tooltips), `test/sidePanel.test.ts` (updated + new ready-case assertion).
- **Checks run here:** extension `node --test test/*.test.ts` (238/238), `tsc --noEmit` clean.
- **Not run:** installed Workbench click-through. Extension-level change (rebuild esbuild + copy to a build to see it without a full product build).
- **Next:** pick the next small item (e.g. Save All repository path, or a Template Library polish).
- **Also (same slice):** `signInLabel('timedOut')` "No answer" → "Sign-in timed out" (clearer in the tree/status); test added.

## Merge: yellowtail integration into main — Claude, 1 December 2026

Merged the last outstanding branch `claude/yellowtail-integration-main` (yellowtail icons + Studio/Technical-Graph/serviceAdapter + save-selection) into `main` on branch **claude/merge-all-into-main**. Clean merge, no conflicts. `main` (`99fa7162431`) now has one line with all Template Library work (save-selection, Versions, Remove from Downloaded, Open folder, Download, Trivy scan + setting), the provider/azuread consistency fixes, the yellowtail icons/UI, and the new anvil launcher/sidebar logos. Verified post-merge: extension `tsc` clean + 238/238, Studio `tsc` clean + 323/323. Not built (per Dale). macOS `code.icns` still to regenerate on a Mac.

## CloudForge anvil logos (purple launcher, white sidebar) — Claude, 1 December 2026

Dale supplied new anvil logos and asked to implement them (purple = launcher, white = sidebar/blanked), easy to change later. Branch **claude/cloudforge-anvil-logos**, based on `origin/main` at `1022ec3297c`.

- **Centralized brand assets:** `extensions/cloudforge/resources/brand/` now holds `cloudforge-anvil-purple.svg` (purple `#5B21FF` tile), `cloudforge-anvil-white.svg` (white mark, transparent), a `README.md` manifest (which file is used where + how to regenerate), and `generate-icons.mjs` (renders the purple SVG to the raster launcher icons via `@resvg/resvg-js` + `to-ico`).
- **Sidebar / activity bar:** `extensions/cloudforge/resources/cloudforge-activity.svg` replaced with the anvil mark using `fill="currentColor"` (theme-adaptive "blanked" look, as before) — shows the new logo in the activity bar and adapts to light/dark.
- **Launcher icons regenerated from the purple anvil:** `resources/win32/code.ico` (16–256 multi-size), `code_70x70.png`, `code_150x150.png`, `resources/linux/code.png`, `resources/server/{code-192,code-512}.png`, `favicon.ico`. Valid ICO header confirmed.
- **Not done (macOS only):** `resources/darwin/code.icns` must be built on macOS with `iconutil` (the generator prints the exact steps). The extension marketplace icon `cloudforge-icon.png` was left as-is.
- **To change the logo later:** drop new SVGs into `resources/brand/` (keep names), run `node extensions/cloudforge/resources/brand/generate-icons.mjs` (needs `npm i -D @resvg/resvg-js to-ico` once), rebuild the product.
- **Checks:** generator exit 0, ICO header valid, file sizes sane. Product rebuild needed to see the new launcher/sidebar icons.

## Templates: Download a single package (slice 3) — Claude, 1 December 2026

Third slice of the [remove/delete + package-folder handoff](docs/cloudforge/template-remove-and-downloads-handoff.md). Branch **claude/downloaded-remove**, based on `origin/main` at `595f651ecc0`. Desktop only; no Rust change.

- **What:** a **Download…** details-menu item (for every template) saves that template's `.cftemplate.zip` to a chosen save dialog that **defaults to the user's Downloads folder** (easy to find), distinct from **Export package…** which defaults to the workspace. Reuses the existing `exportTemplatePackage` (now `kind: 'export' | 'download'`): Download uses the Downloads default + "Download" labels and a "Downloaded …" confirmation; both show the SHA-256 and note it can be re-imported. Wired via a new strict-parsed `download` webview message → `cloudforge.templates.download` → `downloadTemplatePackage`.
- **Files:** `src/templates/myLibrary.ts` (`downloadsFolder`, `kind` param, `downloadTemplatePackage`), `src/templates/libraryProtocol.ts` (download message), `src/templates/libraryPanel.ts` (case), `src/templates/index.ts` (command + import), `resources/templates/library.js` (menu item + handler), `test/templateLibraryUi.test.ts` (parse test), handoff doc.
- **Checks run here:** `node --check library.js`, extension `node --test test/*.test.ts` 231/231, `tsc --noEmit` clean, esbuild bundle exit 0.
- **Not run:** Chromium/installed-Workbench click-through (Download opens the save dialog and writes the package).
- **Note:** this saves a *stored/cached* package. A true "download a not-yet-cached online template" needs a service method (Rust) — follow-up. The "easy-to-find package folder path from the service" also remains a Rust/protocol follow-up.

## Trivy code scan when adding templates: scan core (slice 1) — Claude, 1 December 2026

Dale asked for an open-source tool that scans code when adding templates; chose **Trivy, non-blocking warnings**. Branch **claude/trivy-scan-core**, based on `origin/main` at `0a538895e08`. Desktop only; no Rust change. Trivy is optional/external (https://trivy.dev).

- **What (this slice):** the verifiable scan core. `src/templates/trivyScan.ts` — a strict parser for `trivy config --format json` (`parseTrivyReport` → findings with id/title/severity/message/file/line/resource/url, capped at `MAX_TRIVY_FINDINGS` = 500), `summariseTrivy`, `describeTrivySummary`, `trivyConfigArgs`. `src/templates/trivyRunner.ts` — `scanWithTrivy(folder, spawn?, timeoutMs?)` runs Trivy with an **injectable spawn**, returns `ok | unavailable (not installed) | failed`, never throws. `test/trivyScan.test.ts` — 10 tests (parse, malformed-drop, cap, summary, and the runner ok/unavailable/failed/bad-json via a fake child).
- **Checks run here:** extension `node --test test/*.test.ts` 231/231 (10 new), `tsc --noEmit` clean.
- **Next (slice 2, wiring):** DONE (same branch). `activeArchitectureFolder?()` added to the host (implemented in `extension.ts` as `…/architectures/<displayName>`); after a successful add-to-current, `applyAdd` fires `scanAfterAdd` (async, non-blocking) which runs `scanWithTrivy` and, on findings, shows a **non-blocking** `window.showWarningMessage` with `describeTrivySummary` and a "Show details" action listing up to 25 findings; `unavailable` (Trivy not installed) stays quiet. Verified: extension 231/231, `tsc --noEmit`, esbuild bundle exit 0. **Not run:** installed Workbench + a real Trivy binary (Trivy is not installed on this PC, so the scan currently no-ops quietly). Optional next: a `cloudforge.templates.trivy` on/off setting and an "Install Trivy" hint (trivy.dev). DONE (same branch): setting `cloudforge.templates.trivy` (boolean, default true) added to `package.json`/`package.nls.json` and honored in `scanAfterAdd`; when Trivy is `unavailable` a one-time-per-session hint offers **Install Trivy** (opens https://trivy.dev). Verified: JSON parse, extension 231/231, `tsc --noEmit`, esbuild bundle exit 0.

## Templates: Open templates folder (slice 2) — Claude, 1 December 2026

Second slice of the [remove/delete + package-folder handoff](docs/cloudforge/template-remove-and-downloads-handoff.md). Branch **claude/downloaded-remove**, based on `origin/main` at `e100b153b18`. Desktop only; no Rust change.

- **What:** the Template Library hero has an **Open templates folder** button. It posts a new (strict-parsed) `openFolder` webview message → `cloudforge.templates.openFolder` → `env.openExternal(context.globalStorageUri)`, opening the extension's data folder on the PC (easy to find, e.g. `%APPDATA%/…/User/globalStorage/cloudforge.cloudforge`).
- **Caveat / follow-up:** the canonical `.cftemplate.zip` store is service-owned (the broker passes no data dir), so this opens the extension folder, not necessarily the service store. To open the real package folder, add a small Rust method (e.g. `templateStorePath`) or have the service write packages under `globalStorageUri` (coordinate in `fXrazor/cloudforge-backend` + canonical protocol).
- **Files:** `src/templates/libraryProtocol.ts` (openFolder message), `src/templates/libraryPanel.ts` (case), `src/templates/index.ts` (command, +`env` import), `resources/templates/library.js` (button + handler), `test/templateLibraryUi.test.ts` (parse test), handoff doc.
- **Checks run here:** `node --check library.js`, extension `node --test test/*.test.ts` 221/221, `tsc --noEmit` clean.
- **Not run:** Chromium/installed-Workbench click-through (button opens the folder).
- **Next (slice 3):** "Download…" a single package to a chosen folder (reuse `exportTemplatePackage`).

## Downloaded templates: Remove from Downloaded (slice 1) — Claude, 1 December 2026

First slice of the [remove/delete + package-folder handoff](docs/cloudforge/template-remove-and-downloads-handoff.md). Branch **claude/downloaded-remove**, based on `origin/main` at `1064a6d4df0`. Desktop only; no Rust change (reuses `removeCachedTemplate`).

- **What:** Downloaded templates (`source: 'remote'`) can now be removed. The details **⋯** menu shows **Remove from Downloaded…** for remote templates (My Library keeps **Remove from My Library…**; built-ins still have none). `cloudforge.templates.remove` now only refuses `builtin`, uses Downloaded-specific confirm/success wording ("Only the downloaded copy on this PC is removed… You can download it again"), calls `removeCachedTemplate`, and reloads the list. The `data-remove` webview handler was already generic (`{type:'remove', templateId, version}`).
- **Files:** `resources/templates/library.js` (menu item), `src/templates/index.ts` (command), `docs/cloudforge/template-remove-and-downloads-handoff.md` (slice marked done).
- **Checks run here:** `node --check library.js`, extension `node --test test/*.test.ts` 221/221, `tsc -p extensions/cloudforge/tsconfig.json --noEmit` clean.
- **Not run:** Chromium/installed-Workbench click-through (remove a downloaded template, confirm it disappears and can be re-downloaded).
- **Next (slices 2–3 in the doc):** "Open templates folder" (easy-to-find PC path) and "Download…" a single package.
## Template download/removal boundary — 2 December 2026

The current Code mainline has distinct **Export package…** and **Download…** actions. It also exposes **Remove from Downloaded…**, but the Backend operation it calls only removes imported/local packages; online packages live in a separate store and the official source reports `removable: false`. The remote removal action therefore has no matching Backend capability and cannot remove an online cached package. The [template handoff](docs/cloudforge/template-remove-and-downloads-handoff.md) records the current boundary and remaining decisions; no cross-repository change was made.

- **Rechecked revisions:** Code `origin/main` at `560ce80597ee5b865120d8dff3b790f85689d625`; Backend `origin/main` at `9bf399fca636034ac3c8f8a70bc1009ef6f538ed`.
- **Other limits:** The service exposes neither a user-facing canonical package-folder path nor an individual uncached-template fetch. Download exports a package already present in the service cache.
- **Historical checks:** The earlier extension test suite and webview syntax check passed for the prior working tree. This documentation refresh does not change template UI code; see the focused refresh test handoff below for its own validation.

## Terraform/OpenTofu workspace — current status

The research and proposed specifications are preserved under [docs/cloudforge/terraform-workspace](docs/cloudforge/terraform-workspace/README.md), with the latest decision matrix, plan, task breakdown, specifications, and supporting audits. The user approved Gate A product decisions and the Backend snapshot proposal at Gate B for incremental implementation. Code implementation evidence at `4b3e056cc82` includes desktop buffer capture and a dirty-buffer save guard, Studio same-field source conflict detection/resolution, structured expression editing, guided registry discovery, and Technical Graph provenance; subsequent Code mainline merges were documentation-only. Those bounded changes do not complete cross-repository live projection or the agent/learning slice.

Backend PR [#15](https://github.com/fXrazor/cloudforge-backend/pull/15) merged a private bounded snapshot/projection proof, and PR [#16](https://github.com/fXrazor/cloudforge-backend/pull/16) updated the Backend handoff. The proof is not wired into the public Stage 14 RPC, so it does not complete cross-repository live projection. The selected strict policy for a new snapshot containing unrepresentable constructs remains unimplemented in the public path: withhold the new graph, preserve raw text, and retain the last valid view clearly marked stale; distinguish `parser-unavailable` from invalid syntax and unsupported constructs. Exact supported constructs and detection coverage, numeric error-code allocation, capability-discovery placement, and retained-graph memory bound remain open. No broader scope or unselected design choice is approved.

The approved agent/learning requirements and their current status are preserved in [docs/cloudforge/agent-learning](docs/cloudforge/agent-learning/README.md). The capability map and integrated handoff are approved only within their stated boundaries; the five module specifications remain drafts for project-owner review. Their approval does not authorize implementation, content acquisition, or infrastructure operations.

### Gate B proposal approval and T03 start — 2 December 2026

At Gate B approval, the user approved the Backend editor-buffer snapshot proposal for incremental implementation: repository `fXrazor/cloudforge-backend`, branch `fxrazor-backend-synchronization-decisions` (then an unmerged review workspace), exact file `docs/superpowers/specs/2026-12-02-terraform-editor-snapshot-protocol-proposal.md`. At that time it was not on Backend main and had no committed revision or GitHub link. The CloudForge Project coordinator is the single cross-repository integration owner.

The approved bounds include saved-file disk authority; top-level project `.tf`/`.tf.json` only; raw editing for both, but no structured `.tf.json` edits until preservation is proven; complete buffer snapshots with per-file versions and rejection of incomplete/oversized snapshots without chunking; transient, unlogged buffers cleared on workspace close; and conflict detection that preserves both drafts and requires explicit resolution, with no automatic merge. If a new snapshot contains a construct the first projection cannot represent, withhold the new graph, preserve raw text, and retain the last valid view clearly marked stale. Distinguish `parser-unavailable` from invalid syntax and unsupported constructs. `.tofu`/`.tofu.json`, persistent profiles, state/runtime access, final performance targets, and unverified registry package-download claims remain outside the approved scope.

At that Gate B checkpoint, **T03 Backend snapshot validation/identity was beginning** against the approved proposal. Live snapshot synchronization was not implemented or tested in that Code session; no implementation PR for that feature was opened. The exact supported-construct set and detection coverage, numeric error-code allocation, capability-discovery placement, and retained-graph memory bound remain open. The strict unsupported-construct behavior was approved, but not a complete syntax subset or a claim that the behavior was implemented.

**Additional selected Studio visibility gate:** the user chose to add settings support before showing any live source updates in Studio; topology-only updates must remain private. Current Code evidence shows why: the graph DTO contains topology and identity, not resource settings (`extensions/cloudforge/studio/src/webviewBridge.ts:18-49`); `extensions/cloudforge/src/canvas/canvasPanel.ts:1057-1066` posts the graph and then asynchronously posts `readResourceValues` for the same graph revision; Studio currently dispatches the graph in `extensions/cloudforge/studio/src/App.tsx:286-354`, then separately hydrates matching-revision values in `App.tsx:433-448`. The settings path is already present in `resourceValues.ts:27-29,330-397,469-494`, but covers the current model/schema rather than arbitrary HCL. `serviceAdapter.ts:186-207` gives new graph resources illustrative defaults before overlays; `fixture.ts:18-25` includes example network, capacity, and VM settings. Publishing graph-only updates can therefore briefly present defaults as if they were source values. `parseResourceValues` marks truncated input, but the current event handler still hydrates it (`resourceValues.ts:92-120`; `App.tsx:443-448`).

**Backend/UI integration proposal (not an API decision):** stage each live graph and its resource-value projection privately under one snapshot identity/revision. Release one Studio refresh only after the settings projection is available, complete, non-truncated, parseable, and within the approved representable subset; hydrate the existing `Architecture` using the existing adapter and preserve raw source. If that readiness check fails, keep the last valid Studio view, mark it stale, and do not expose the new topology. Minimum candidate coverage is the existing editable form/block model, not arbitrary settings round-trip: current literal values and already-supported direct variable bindings can populate fields; redacted values stay hidden, and unsupported expressions remain preserved as raw source rather than fabricated/defaulted form values. New-resource defaults must never count as source data. Before applying, detect overlapping raw-buffer and Studio edits: `historyRebase.ts:81-110,237-250` preserves non-overlapping edits but incoming file values win on the same field, so the existing rebase cannot silently stand in for the approved explicit conflict resolution/no-auto-merge policy.

**Open Backend/Code boundaries:** define what proves settings coverage complete (including missing attributes versus source-absent/defaulted values), how expression/unsupported constructs and parser-unavailable are signaled, how redaction and truncation affect the readiness barrier, and whether graph plus settings arrive atomically or as paired revision-bound results. Also specify the conflict-preflight boundary and retain the existing one-`Architecture`/one-history model. These are recommendations/questions for the Backend session, not approval of a full syntax subset, protocol shape, or implementation. This Code update changes only the decision matrix and handoff; `git diff --check` is the applicable validation, with no build, test, Terraform/OpenTofu command, or infrastructure operation run.

**Cross-repository documentation mismatch observed at Gate B recording:** the proposal's status then said “Proposed for Gate A/T02 review only. Not approved, implemented, or part of the canonical protocol contract.” The Backend `HANDOFF.md` also said T02 drafting only and that the proposal was not approved or implemented. Both were in the unmerged Backend review workspace, not Backend main. The earlier Code update recorded the user's subsequent Gate B approval and asked the Backend owner to update its proposal and handoff status there. No GitHub link or committed revision is claimed for that proposal.

### Studio source conflict foundation — mainline

The narrow, settings-only preflight prototyped in the earlier `fxrazor-terraform-workspace-gate-a` worktree is superseded and is not carried as a separate helper. Code mainline already contains the broader `extensions/cloudforge/studio/src/sourceConflicts.ts` implementation and `SourceConflictDialog.tsx` integration from commit `ac338155f76`, including same-field property, setting, and binding conflict detection, preservation, review, and explicit resolution. Its focused and full Studio validation is recorded in the associated mainline decision/specification handoffs; this session will rerun the focused checks after integrating current `origin/main`.

The mainline conflict foundation does not complete snapshot transport, settings-first staging/publication, unsupported-source gating, or Backend validation. A detected field conflict is not permission to publish other unvalidated source; the approved snapshot and strict unsupported-input boundaries continue to apply. No Terraform/OpenTofu command, state access, protocol change, or infrastructure operation was performed.

### Documentation integration record — 2 December 2026

**Code workspace:** isolated worktree on branch `fxrazor-terraform-workspace-gate-a`, based on Code `origin/main` revision `4b3e056cc821081143097286dbb0ee78fa1cbaaa`. Documentation integration commits `fa1e28c2337` and `f9c4334247c` were merged into `main` by PR #28 at merge commit `b1402f0a0b7c1e3ce4aaa26e4457e0e0b18de81c`. No Backend files were changed. The integration updates this handoff, the Terraform workspace README, plan, task list, Gate A decision record and detailed decision matrix; it also adds `docs/cloudforge/agent-learning/` with an index and the preserved capability map, integrated and Code/product handoffs, discovery report, cross-cutting review, and five module drafts. The narrower settings-only conflict helper was not retained because the broader `sourceConflicts.ts` implementation is already in mainline.

**Checks:** `corepack pnpm --dir extensions\cloudforge\studio exec node --test src\sourceConflicts.test.ts` passed (6 tests); `corepack pnpm --dir extensions\cloudforge\studio check` passed; local Markdown targets in the 16 Terraform/agent-learning documents and `git diff --check` passed. No Terraform/OpenTofu execution, infrastructure operation, or Backend validation was performed.

**Remaining and next action:** Code mainline still lacks the public Stage 14 RPC integration, settings-first live Studio publication, and strict unsupported-source stale-view behavior. The private Backend proof in PR #15 does not close these gates or establish a complete supported syntax subset. GitHub Issues are disabled, so the PR template's issue-association request could not be followed; it is a template recommendation, not an enforced rule. GitHub reported no `main` branch protection and no applicable repository/inherited rulesets, and the documentation PR was clean with no required checks; it was merged through the normal PR route without an issue link. No unrelated issue was invented and no protection was bypassed.

## Explicit catalogue refresh retries an unavailable status read — 1 December 2026

Branch `fxrazor-small-incremental-improvement`, based on `1064a6d4df0` in `fXrazor/cloudforge-code` (desktop only; no Rust or protocol changes).

- **Fix:** when the initial `listTemplateSources` status read fails, an explicit Refresh now still attempts `refreshTemplateCatalogue`. Automatic refresh still waits for a known status, and `off` or `notConfigured` still prevents refresh.
- **Files:** `extensions/cloudforge/src/templates/model.ts` and `extensions/cloudforge/test/templateOnlineCatalogue.test.ts`.
- **Checks:** `node --test extensions\cloudforge\test\templateOnlineCatalogue.test.ts` passed (4 tests); `Set-Location extensions\cloudforge; node --test test/*.test.ts` passed; `git diff --check` passed. The extension TypeScript check was unavailable because this worktree has no installed dependencies or `tsc`.
- **Next:** no backend work is required; run the extension typecheck when dependencies are available.

## My Library Versions tab: already present; "What changed" fallback + Studio deps — Claude, 1 December 2026

Dale asked to write the `library.js` Versions UI and install the Studio deps. Finding: the **Versions tab already exists and is fully wired** in `resources/templates/library.js` — `tabsFor` adds it for local templates, `detailPanel` (`case 'versions`) renders `versionsPanel`, `localVersions` lists every stored version newest-first, and `data-openversion` opens a version. The earlier "Open next: a Versions tab" note was stale. Branch **claude/template-versions-ui** in fXrazor/cloudforge-code (desktop only; no Rust change), based on `origin/main` at `c42ec4593d0`.

- **Change (`resources/templates/library.js`):** the Versions table's "What changed" column now falls back to the version's summary when it has no CHANGELOG entry, instead of always "No changelog entry." (small UX improvement to the existing tab).
- **Studio deps:** ran `corepack pnpm install --frozen-lockfile` in `extensions/cloudforge/studio` (101 packages, lockfile unchanged). Studio is now verifiable in this checkout.
- **Checks run here:** `node --check library.js` clean; extension `node --test test/*.test.ts` 221/221; Studio `tsc --noEmit` clean; Studio `node --test src/*.test.ts` 319/319.
- **Not run:** the webview itself in the installed Workbench (Dale's Windows build) — the one-line fallback is the only visual change to confirm there.
- **Next:** the data-layer `templateVersionHistory` helper (previous slice) is available to the extension side; `library.js` keeps its own JS copy by design (standalone webview). No further Versions work open.

## My Library Versions: pure version-history helpers (data layer) — Claude, 1 December 2026

Dale asked to continue with the next stage. The user-visible **Versions tab** on the Template Library details page is a browser-webview change (`resources/templates/library.js`), which is only verifiable in Chromium (not runnable in this session) and the Studio deps are not installed here. So this slice lands the verifiable data layer that tab needs, with tests. Branch **claude/template-version-history** in fXrazor/cloudforge-code (desktop only; no Rust change), based on `origin/main` at `9dc6396f5f2`.

- **Added (`src/templates/authoring.ts`):** `sortVersionsDesc` (newest-first by SemVer core), `templateVersionHistory(templates)` (groups every version per template id, newest first, ids in first-appearance order — the My Library versions stored side by side), and a shared `versionKey`/`compareVersionsDesc`; `highestVersion` now reuses `sortVersionsDesc` (behaviour unchanged).
- **Tests (`test/templateAuthoring.test.ts`):** sort order incl. a pre-release, empty list, and grouping/multiple versions per id.
- **Checks run here:** extension `node --test test/*.test.ts` 221/221 pass; `tsc -p extensions/cloudforge/tsconfig.json --noEmit` clean.
- **Remaining (next):** wire `templateVersionHistory` into the details page in `resources/templates/library.js` (a "Versions" list: version, "latest" tag, changelog line) and render-check in Chromium; the data is already in the page's template list.
- **Note:** Studio (`extensions/cloudforge/studio`) `node_modules` is not installed in this checkout, so Studio `tsc`/full Studio tests were not run; the pure `templateLayout` test still passes.

## Template preview: recognise azuread_* as Azure — Claude, 1 December 2026

Dale asked about the other cloud providers and the next stage. AWS and Google each use a single resource prefix (`aws_`, `google_`) and are consistent everywhere; the remaining gap was another Azure `azuread_` omission, this time in the template preview. Branch **claude/azuread-preview-providers** in fXrazor/cloudforge-code (desktop only; no Rust change), based on `origin/main` at `33e9ee4c1a4`.

- **Bug:** `providerOfType` in `src/templates/preview.ts` classified only `azurerm_`/`azapi_` as Azure, so a template using only Entra ID resources (`azuread_user`, `azuread_group`, …) was drawn as "other" in the template diagram; `bareType` also left `azuread_` on the short label. `canvas/layout.ts` and `sidePanel/model.ts` already counted `azuread_` as Azure.
- **Fix:** `providerOfType` now counts `azuread_` as Azure and `bareType` strips the `azuread_` prefix (short label "User"). `test/templateLibraryUi.test.ts` adds `providerOfType`/`shortLabel` azuread_ cases (suite 18→19 there).
- **Checks run here:** extension `node --test test/*.test.ts` 220/220 pass; `tsc -p extensions/cloudforge/tsconfig.json --noEmit` clean.
- **Not run:** installed Workbench; no Rust change.
- **Next:** with all three providers consistent across status, plan sign-in, canvas layout and template preview, the next candidate stages are the My Library "Versions" tab and saving canvas layout with a template (both need Studio work).

## Plan sign-in: count azuread_* as Azure (consistency fix) — Claude, 1 December 2026

Dale asked to continue with the next small step. Branch **claude/azuread-plan-providers** in fXrazor/cloudforge-code (desktop only; no Rust change), based on `origin/main` at `b973e8b4656`.

- **Bug:** `providersInUse` (the status view) counted `azurerm_`, `azapi_` **and** `azuread_` resource types as Azure, but `planCloudProviders` (which decides which providers a plan runs signed in for) only counted `azurerm_`/`azapi_`. An architecture using only Entra ID resources (for example `azuread_user`, `azuread_group`) was therefore shown as using Azure, yet a plan would not sign in for Azure.
- **Fix:** `planCloudProviders` now derives its used-provider set from `providersInUse`, so the two can never drift again. `src/sidePanel/model.ts` (one function); `test/sidePanel.test.ts` extended with azuread_-only cases for both `planCloudProviders` and `providersInUse`.
- **Checks run here:** extension `node --test test/*.test.ts` 219/219 pass; `tsc -p extensions/cloudforge/tsconfig.json --noEmit` clean.
- **Not run:** installed Workbench; no Rust change.
- **Next:** Dale's Windows checklist; nothing else open in this slice.

## Project Status: install-CLI link when a cloud CLI is missing — Claude, 1 December 2026

Dale asked for a small product-stage slice. Branch **claude/handoff-small-part** in fXrazor/cloudforge-code (desktop only; no Rust change), based on `origin/main` at `8cc075e26a4`.

- **What:** the Project Status tab already showed "Not linked · <CLI> not found" for a provider whose CLI is absent, but gave no way to get the CLI. It now shows an **Install <Provider> CLI** button on that provider's connection row, only when `cliFound` is false. The button opens the official install guide (`CLI_INSTALL_URLS`, already in `sidePanel/model.ts`) via `env.openExternal`.
- **Files:** `src/sidePanel/model.ts` — new `installCli` variant on `StatusPageMessage` + `parseStatusPageMessage` (provider-scoped, strict like the other messages), and the install button in `buildStatusHtml`'s connection row. `src/sidePanel/sidePanel.ts` — handles `case 'installCli'` on the status webview by opening the URL. `test/sidePanel.test.ts` — new test asserts only the missing-CLI provider gets the button and that the message parses strictly.
- **Checks run here:** extension `node --test test/*.test.ts` all pass (incl. the new install-CLI test); `tsc -p extensions/cloudforge/tsconfig.json --noEmit` clean; esbuild bundle exit 0.
- **Not run:** installed Workbench click-through (the button uses the same `env.openExternal` path the Cloud Accounts page's Install CLI button already uses).
- **Next:** Dale's Windows checklist; nothing else open in this slice.

## App-scoped deployment runs — documentation review, 1 December 2026

The Stage 13 protocol and fixtures are reviewed and locked. The read-only Code path review is complete. **Today's scope was review and documentation only; no Code implementation, build, or test was run during this review.** `git diff --check` passed in this worktree; the Backend Stage 13 fixture checker passed. Code worktree: `Z:\CloudForge-Code.worktrees\app-scoped-deployment`, branch `agents/app-scoped-deployment-code`, reviewed base revision `57c4dd66367a5dcef8b7636215491e3a118ca264`. Backend implementation worktree: `Z:\CloudForge-Backend.worktrees\app-scoped-deployment-service`, branch `agents/app-scoped-deployment-service`, base `22925ec57e2e7aa970408b6894c26e3a35de312d`; the integration-owner worktree is `Z:\CloudForge-Backend.worktrees\they-ar-ein-z-cloudforge-code-and-z`.

Documentation integration commits: Code `36ead06d59104a744ae0e745d34499904f72ffeb` and Backend `b66b8fc0d78c8219660c37146e4c67b57982bf89`; each was fast-forwarded to its repository's `main`.

### Reviewed Code findings

- `CloudForgeServiceBroker` starts one Rust sidecar per window and stops it when that window closes. Its channel resolves scope from the calling window's native workspace. Keep this existing behavior for workspace operations; add a separate app-lifetime coordinator route with broker-owned scope registration and window-to-scope authorization.
- `CloudForgeServiceProcess.call` serializes calls. Coordinator RPC handlers must return promptly while supervised deployment workers run asynchronously, so another window can poll, approve, or cancel without waiting behind a long engine call.
- The extension's `activeValidation` and polling loop represent one window-scoped validation run. Deployment state must use a separate shared run client/model rather than extending validation state.
- `runEnginePlan` is the current sanitized read-only preview. It is not the retained, normally locked deployment plan and must not be used as an apply path.
- The approved Stage 13 contract lets Electron main combine registered scopes from different windows for batches. Closing a window revokes its scope for future requests but must not cancel an already accepted run.

- Electron main owns one app-scoped Rust coordinator; existing workspace sidecars remain per-window. Supervised Terraform/OpenTofu workers exist only while work is active.
- Before capture, prompt to save relevant dirty Terraform editor buffers under the architecture and identified local modules. Cancel or save failure starts no run; unsaved buffer contents are never deployed.
- Keep Plan review and Deployment as separate views. Plan review uses a compact action summary, complete paginated operation list, and safe details; do not render a second resource topology. Deployment uses stage status, resource operations, and activity; do not invent progress/ETA.
- Batch children wait for their dependencies and each child requires separate approval of its exact plan. Cancellation is not rollback; interrupted outcomes must remain explicit.

Latest packaged integration baseline (not rebuilt for this documentation review): `Z:\CFStage\yellowtail-integration-2026-11-30`. Its manifest records desktop `9ac69a5bfe55f6b129aaced4ac0f8dfe7bcde104`, service `a20f777462e50d1cef119cff91d48a93e285c09b`, protocol 1, 219 extension tests, 318 Studio tests, and an offline service smoke (24 Azure regions, clean exit). The installer is unsigned. The desktop build commit is not an ancestor of the Code main branch (the review branch was based at `57c4dd66367a5dcef8b7636215491e3a118ca264`); inspect its branch-specific delta before treating it as the source baseline. This build predates Stage 13 deployment implementation and is not deployment verification.

### Runtime verification on main — 1 December 2026

These baseline checks followed the documentation review and do not verify Stage 13 deployment behavior. Tested Code revision `5a9bcb37354348282778d693ede028d6acfb19c6`; Backend revision `6e27fb7b50ec99f8139f151124739c7a0059ec39`.

- Extension tests passed 218/218 and the extension TypeScript check passed. Studio tests passed 319/319 and its TypeScript check passed from a temporary `C:` copy containing the Studio package, sibling extension sources, and required fixtures.
- The focused Electron-main broker test could not run because Mocha was absent from the Code checkout's `node_modules`. No desktop package build or installed-app smoke was run; no Terraform apply or live cloud operation was run. Stage 13 deployment runtime remains unimplemented.
- Installing Studio dependencies on `Z:` failed with Windows OS error 433. Retrying with a `C:` pnpm store and `--package-import-method=copy` also failed while writing package files into `Z:\CloudForge-Code\extensions\cloudforge\studio\node_modules\.pnpm`; the failure was not limited to cross-volume hardlinks. Do not add a machine-specific `C:` path to repository configuration. Repair the host's `Z:` drive or use a local `C:` checkout/copy for installs and tests.

**Next action:** no implementation today. When the user resumes implementation, begin the Code integration tasks in `Z:\CloudForge-Backend.worktrees\app-scoped-deployment-service\tasks\plan.md`; the protocol gate is already passed. Keep the scope split across the existing isolated worktrees and report tested revisions and checks in both handoffs.

## Template Library: official online catalogue in the desktop — Claude, 1 December 2026

Merged 1 Dec (cloudforge-code #23 with cloudforge-backend #11). The desktop now:
- Reads the online catalogue's status from `listTemplateSources` and calls `refreshTemplateCatalogue` (`model.ts` `onlineStatus`, `refreshCatalogue`, strict parsers).
- New setting `cloudforge.templates.autoRefresh`: `daily` (default: when the Template Library or Templates view opens and the copy is a day old, waiting an hour after a failure), `manual` (Refresh only) or `off` (never). `shouldRefreshCatalogue` in `model.ts` decides; `TemplateStore.refreshOnline` runs it once at a time and reloads the list when something new arrived.
- Refresh (page button and `cloudforge.templates.refresh`) downloads now and says what failed. The page's status line and the Templates view's Sources show "not set up", "not downloaded yet", "Checking the online catalogue…" or "Last online check failed; using the saved copy (catalogue of …)". Downloaded templates fill the existing Downloaded shelf and section (`source: "remote"`).
- Until the official public key is compiled into the service, everything reports "not set up" and nothing touches the network.
- **Live since 1 Dec 10:25 UTC (merged as #23).** The service has the official key (id `49FACDBBB0546EAC`) and the first signed catalogue is published: fXrazor/cloudforge-templates release `catalogue-v0.1.0` (30 templates, `generatedAt` 2026-12-01T10:17:56Z, index.json SHA-256 `71febea2…7321`). The service's refresh code accepted it end to end in a Linux run (30 downloaded, second refresh unchanged). GitHub Actions is off on Dale's account, so releases are built, signed and uploaded from Dale's PC (see cloudforge-templates CONTRIBUTING.md, "Publishing from your PC"). Not yet checked in the Windows app.

Tests: extension `tsc` clean, `node --test test/*.test.ts` 217 pass (new `test/templateOnlineCatalogue.test.ts`); page status line render-checked in headless Chromium. Windows checks: `/mnt/project-files/template-library/online-catalogue/TEST-CHECKLIST.md`.

## Template Library: canvas layout, save a selection, Versions tab — Claude, 1 December 2026

Branch **claude/project-thread-2dm0k0** (pairs with the same branch in fXrazor/cloudforge-backend, which returns `changelog` from `getTemplateDetails`; merge both). What it adds:
- **Layout saved with a template.** Studio's `src/templateLayout.ts` builds `layout.json` (schema 1.0.0, keyed by Terraform address: positions moved to the origin, container sizes, nesting, labels, icon overrides, frames and notes, design connectors, groups). The host asks for it with `requestTemplateLayout` (`canvasPanel.requestTemplateLayout`, 4 s timeout) when saving to My Library, and `authoring.filterTemplateLayout` keeps it to the addresses the saved Terraform declares so the service's `LAYOUT_UNKNOWN_ADDRESS` check passes.
- **Save selection as template.** New item in the canvas selection menu (hosted canvas only). Studio sends the selected resources plus the contents of selected containers; `authoring.sliceTerraform` keeps them, everything they reference (followed through locals), the variables and locals used, `terraform` blocks, the providers of the clouds kept, and outputs whose references are all kept. `moved`/`import`/`check`/`removed` blocks stay behind. The review lists what came along because the selection uses it and anything not in the Terraform yet. Command `cloudforge.templates.saveSelection` (not in the palette).
- **Layout used when adding or creating.** After Add to current architecture succeeds, the template's layout is queued with `placement: 'beside'` and the plan's address renames; Studio places it to the right of what is already on the canvas once the added resources arrive (waits up to 30 s). Create architecture from a template seeds it with `placement: 'asIs'` before the canvas opens. Templates without a layout behave as before.
- **Versions tab** on a My Library template's details: every stored version, newest first, with its changelog lines and Open, Create from, Export and Remove. It reads the newest version's CHANGELOG.md, which holds the whole history.

Tests: extension `tsc` clean, `node --test test/*.test.ts` 213 pass (new `test/templateCanvasLayout.test.ts`); Studio `tsc` clean, 317/317 pass (new `src/templateLayout.test.ts`). Versions tab render-checked in headless Chromium. Windows checks: `/mnt/project-files/template-library/canvas-versions/TEST-CHECKLIST.md` in the project files (items also listed in the PR).

## Windows x64 main build — 30 November 2026

Codex built the published desktop main at 1cac2f622c26ce0ec3a1a8a6f20762991f8e276a and backend main at 460456e02f196e70cb41821a27c1c60c4d3386ed. The active source checkouts are Z:\CloudForge-Code and Z:\CloudForge-Backend. The installer and portable app are in Z:\CFStage\main-1cac2f622c2-460456e. The installer SHA-256 is bedd6c8168d9a6b2b961ebd29644664390c6eb4dec9f9ea77b21057f98767806. The x64 Rust sidecar uses protocol 1 and SHA-256 9498e9bb4f2bd80347896a921145ff2d77d1cccdccf2a4b5f2f205456f17392c. The extension inventory and build verification records are beside the installer.

The packaged CLI reported the pinned desktop revision, and the packaged extension references the updated Azure A marks for both themes. The sidecar completed an offline lookup of 24 Azure regions and exited after the launcher closed its connection. All 96 targeted desktop checks passed. The build produced a local unsigned installer. The next release or installed-product check can use the installer and exact manifest from this build directory.

## Repository cutover — 30 November 2026

Current checkouts are Z:\CloudForge-Code ([desktop](https://github.com/fXrazor/cloudforge-code)) and Z:\CloudForge-Backend ([Rust service](https://github.com/fXrazor/cloudforge-backend)). The Tauri application was retired to a separate local archive. CloudForge continues to package the commit-pinned service under the packaged app root. Tests locate the canonical fixtures in the adjacent CloudForge-Backend checkout. Set CLOUDFORGE_REPO when building or testing from worktrees in separate locations.

Integration owner: Codex. Desktop branch codex/backend-repository-routing, managed worktree desktop-backend-cutover, based on 907c8ac1376. This change updates contributor routing, product/support links, and the project-model fixture lookup. The project-model and service-artifact suites passed 83 tests with the isolated backend. The service launcher had already completed protocol 1 and an offline region lookup against an isolated Tauri-free build. After the cutover the same 83 tests passed using default sibling discovery, and both renamed remotes were verified. The desktop launcher staged and verified the x64 release sidecar from Rust d9a6594 with desktop 96eaabe32ed in the staging manifest, completed protocol 1, returned 24 Azure regions offline, and confirmed shutdown. The next installer build uses the normal commit-pinned staging process in the service artifact guide.

## Code audit (ponytail-audit) — 30 November 2026

One-shot read-only audit of the fork's own code (not all of VS Code): the Rust-service host in `src/vs/code/electron-main`, the extension in `extensions/cloudforge/src`, the Studio webview in `extensions/cloudforge/studio/src`, and the build tools in `build/cloudforge`. Load assumed: one person at a desk, a handful of editor windows, architectures up to the 2,000-resource cap. Findings are ordered must → should → nice, each with file:line and the smallest fix. Nothing here was changed; this is a queue for the owning agent of each area. The three `terraformIdentifier` copies and the duplicate service-host lifecycle items are also lean (delete-the-duplicate) wins.

**Must fix**

1. **Service is never restarted after a crash** — `src/vs/code/electron-main/cloudForgeService.ts:413-417`. On `SERVICE_EXITED` it only logs; `stop()` already ran and the broker keeps the dead service, so every later `_cloudforge.*` call returns `SERVICE_UNAVAILABLE` until the window is reopened. Fix: on a non-`stopping` exit, evict the service from the broker map and let `start()` run again (reset `ready`/`child`/`startPromise`). Owner: desktop host.
2. **`rekeyArchitecture` drops `meta.dependsOn` remap** — `extensions/cloudforge/studio/src/resourceIdentity.ts:86-97`. The live-refresh rekeyer copies `meta` through `...resource` unchanged, so after an id-shifting refresh `dependsOn` still names pre-shift ids and `terraformProjection.ts:85` writes a wrong/missing `depends_on`. `historyRebase.ts:188` already does this correctly. Fix: add `...(resource.meta?.dependsOn ? { meta: { ...resource.meta, dependsOn: resource.meta.dependsOn.map(id) } } : {})` to the map, and add a `meta.dependsOn` term to `touches`. Owner: Studio.
3. **One malformed finding discards the whole credential check** — `extensions/cloudforge/src/sidePanel/model.ts:727-735`. `parseCredentialCheck` does `return undefined` on the first bad finding, so a single out-of-range `line` or unknown `code` turns 199 good findings into `'failed'` and clears Problems. Fix: `continue` past a bad finding; only fail on a bad envelope. Owner: extension credential path.
4. **Unhandled promise rejection when `stdin.write` throws** — `src/vs/code/electron-main/cloudForgeService.ts:449-455`. `responsePromise` is created, then a throwing `write` `await`s `stop()` (which rejects the pending read) and rethrows, but `responsePromise` is never awaited/caught. Fix: attach `.catch(() => {})` to `responsePromise` right after creating it. Owner: desktop host.
5. **Sidecar orphaned if the main process is hard-killed** — `src/vs/code/electron-main/cloudForgeService.ts:362`. The child is spawned with no Windows Job Object; `stop()` only runs on graceful shutdown. Fix: spawn into a job with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Owner: desktop host.

**Should fix**

6. **Three `terraformIdentifier` copies disagree** — `resourceHierarchy.ts:19` vs `terraformProjection.ts:42` vs `serviceAdapter.ts:880`. For a name like `" x"` the first yields `_x`, the others `__x`, so the saved viewState address and the written file diverge. Fix: export one `terraformIdentifier` from `resourceHierarchy.ts` and delete the other two. Owner: Studio (also lean).
7. **Stale secret diagnostics are never cleared** — `extensions/cloudforge/src/project/secretFindings.ts:22-45`. `show()` only adds; importing a clean folder after a flagged one leaves the old Problems entries. Fix: `this.diagnostics.clear()` at the top of `show()`. Owner: extension project.
8. **Unguarded `JSON.parse` when opening a JSON graph** — `extensions/cloudforge/src/canvas/canvasPanel.ts:1023`. The save path guards (1048-1053) but open does not, so a non-JSON attribute value throws and the viewer never opens. Fix: wrap in try/catch and `showErrorMessage`. Owner: extension canvas.
9. **`validateParameter` skips format checks for `list` fields** — `extensions/cloudforge/src/templates/parameters.ts:240-241`. A `list` with `format: region`/`naming-prefix` returns undefined without checking items. Fix: fall through to the format checks for non-empty lists. Owner: extension templates.
10. **`containedDescendants` is O(n²) on a deep nest** — `extensions/cloudforge/studio/src/resourceHierarchy.ts:116-120`. Fix: build a `parentId→children` map once and walk it, or memoise per array. Owner: Studio.
11. **`outputFindings` rebuilds `exportedAttributes` per output×resource** — `extensions/cloudforge/studio/src/outputs.ts:276-287`. Hoist a `Map(resourceId → exportedAttributes)` above the loops. Owner: Studio.
12. **Plan review matches nodes by label, not address** — `extensions/cloudforge/src/canvas/planReview.ts:261,307`. Duplicate labels attach a change to the wrong node. Fix: key by address when labels collide, else skip. Owner: extension canvas.
13. **Sanitiser removal line uses `text.indexOf(name)`** — `extensions/cloudforge/src/templates/authoring.ts:144,156`. The reported "removed" line can point at a comment/string earlier in the block. Fix: use the attribute span's start offset. Owner: extension templates.
14. **One sidecar per window, each re-hashing the whole exe at open** — `cloudForgeServiceChannel.ts:1767` + `cloudForgeService.ts:128`. N windows = N processes and N full-file hashes before each window is usable. Fix: share one broker-owned service, or start lazily on first use. Owner: desktop host.

**Nice to have**

15. **`nextVersion` collapses 4-part/non-numeric versions** — `authoring.ts:292`. `1.2.3.4` → `1.2.4`, can collide. Fix: strict 3-part parse, reject otherwise. Owner: extension templates.
16. **`relativeTime` rounding boundary** — `project/gallery.ts:113-125`. 59.6 s rounds to "1 min ago". Fix: compare unrounded `Math.floor` seconds. Owner: extension project.

**Already tracked, not re-reported:** the service manifest is unauthenticated and the exe is hashed by path then spawned (TOCTOU) — `cloudForgeService.ts:99-140`. This is the known "not Authenticode signed / signing key open" gap already in the handoff; closing it needs the signing work, not a code patch.

**Lean:** ~-10 lines, 0 dependencies (delete the two duplicate `terraformIdentifier` copies; the rest are in-place fixes).

## Additional findings from direct investigation — 2 December 2026

**Must fix**

17. **AI provider: `resolvedTargets` map cleared at wrong scope** — `extensions/cloudforge/src/ai/providerRuntime.ts:434`. `provideLanguageModelChatInformation` clears `this.resolvedTargets` at the *start*, but `provideLanguageModelChatResponse` (line 538) reads it. If VS Code calls `provideLanguageModelChatResponse` for a model that wasn't in the last `provideLanguageModelChatInformation` call (e.g., after a config change without a full reload), it throws "model is no longer configured" even though the model exists. Fix: don't clear on each info call; instead, clear only in `notifyChanged` (config change) or use a generation counter.

18. **Learning panel: `store.refresh()` can race with pending service calls** — `extensions/cloudforge/src/learning/learningPanel.ts:105-118`. The `loading`/`pendingReload` pattern drops a pending `load()` if a second `refresh()` arrives, but the dropped `load()`'s `Promise.all` still resolves and writes stale data (skills/blueprints/grants) *after* the newer load started, because it doesn't check `pendingReload` between the service calls and the field writes. Fix: add `if (this.pendingReload) return;` after each `await` in `load()`, or use a request-id token that each write checks before assigning.

19. **MCP provider: auto-grant issuance not idempotent on rapid reconnect** — `extensions/cloudforge/src/learning/mcpProvider.ts:85-118`. `resolveMcpServerDefinition` revokes any previous auto-grant (line 91-92) *before* issuing a new one, but if VS Code Agent View reconnects twice rapidly (e.g., network blip), the second call revokes the first grant and issues a second, then the first call's `revokeActiveAutoGrant` (line 92 in its own execution) revokes the *second* grant. Result: the connected agent loses its grant. Fix: store the grant ID being issued and skip revoke if it matches the current one, or only revoke on scope change, not on every resolve.

20. **Template library: `reviewedAdd` stamp compares file order, not content** — `extensions/cloudforge/src/templates/libraryPanel.ts:66-68`, `:287`, `:313-314`. `addPlanStamp` joins `fileName + '\0' + contents`; if the plan returns files in a different order (valid for a focused save), the stamp changes and the user is forced to "Review the plan again" even though the diff is identical. Fix: sort by `fileName` before stamping, or hash the plan's file contents as a set.

21. **Project controller: `cloneRepository` adds folder to workspace without validating the path** — `extensions/cloudforge/src/project/controller.ts:608-632`. `git.clone` returns a `clonedPath` that is directly used in `Uri.file(clonedPath)` and added to the workspace via `workspace.updateWorkspaceFolders`. A malicious `git` output (or a symlink in the parent) could point outside the project root. Fix: verify `clonedPath` is inside the project's `repos` folder (or the workspace root) before adding.

22. **Secret findings: `show()` never clears old diagnostics** — `extensions/cloudforge/src/project/secretFindings.ts:22-45`. Already in the audit as finding #7. (Confirmed: `show()` only adds, never clears.)

**Should fix**

23. **AI provider: `fetchJsonWithTimeout` ignores non-OK responses silently** — `extensions/cloudforge/src/ai/providerRuntime.ts:79-93`. Returns `undefined` on any non-2xx or network error, losing the status code. `scanLocalRuntimes` (line 282-285) treats `undefined` as "no models" instead of surfacing the error. Fix: return the status code or throw a typed error so the UI can show "Ollama returned 500" vs "Ollama not running".

24. **Learning panel: `copyExternalMcpConfig` hardcodes 60 min TTL** — `extensions/cloudforge/src/learning/learningPanel.ts:425`. The TTL is baked into the call; if the service default changes, the clipboard snippet is wrong. Fix: read the service's actual `ttlMinutes` from the grant response, or pass `ttlMinutes` as a parameter.

25. **Template library: `validate` message handler trusts client-provided `values` without re-reading the architecture** — `extensions/cloudforge/src/templates/libraryPanel.ts:215-219`. It calls `validateParameters(view.value.fields, message.values)` directly from the webview. A malicious or buggy webview could send crafted values that bypass the parameter schema. Fix: validation is stateless and called again in `buildAddPlan`/`createDraft` before any write, so this is defense-in-depth — but re-validate on the host path as well.

26. **AI provider: `resolvedTargets` is a `Map` with no size bound** — `extensions/cloudforge/src/ai/providerRuntime.ts:146`. In theory a malicious or buggy configuration could add unlimited entries across reloads. Fix: cap at a reasonable number (e.g., 500) and evict LRU.

27. **Learning panel: `issuedGrantsByPreview` map never evicts** — `extensions/cloudforge/src/learning/learningPanel.ts:87,93-103`. `rememberIssuedGrant` adds on every grant issuance; `forgetGrant` only called on revoke. Long-running window with many grant cycles (e.g., MCP reconnects) leaks memory. Fix: cap the map and evict LRU, or clear on scope change.

28. **Editor notes: `parseCache` uses document version but not content hash** — `extensions/cloudforge/src/learning/editorNotes.ts:81-98`. If a document is edited then reverted to the same version number (possible via undo), the cache returns stale blocks. Fix: include a content hash or just accept the edge case (low impact).

**Nice to have**

29. **AI provider: `provideTokenCount` is a rough `chars/4` heuristic** — `extensions/cloudforge/src/ai/providerRuntime.ts:710-721`. For non-OpenAI formats (Anthropic) this is inaccurate. Fix: use tiktoken or the provider's tokenizer when available.

30. **Learning panel: `buildLearningStudioHtml` passes the full `record`/`skills`/`grants` objects through nonce'd webview** — `extensions/cloudforge/src/learning/learningPanel.ts:383-398`. The webview receives the entire learning state. Not a leak (same extension), but increases message size. Fix: pass only the fields the HTML needs (already mostly the case via `buildLearningStudioHtml` picking).

31. **Template library: `MAX_PREVIEWS = 120` hard cap** — `extensions/cloudforge/src/templates/libraryPanel.ts:63`. Templates beyond 120 never get their diagram preview loaded. Fix: make it configurable or load on demand when scrolled into view.

## Resource code bugs — 2 December 2026

Thorough audit of resource-related code in Studio (`studio/src/`, `canvas/`). 20 real bugs found with file:line, concrete trigger, and smallest fix.

### Catalog & Definitions
1. **Missing `nic`/`network_interface` resource type** — `studio/src/fixture.ts:17`. `sampleArchitecture()` uses a `nic` resource as `generic` kind with catalogue entry for `azurerm_network_interface`. Palette additions fall back to generic with no icon/label/defaults. Fix: add `nic: { label: 'Network interface', type: 'azurerm_network_interface', icon: 'azure-network-interfaces.svg', description: 'Attach a network interface to a virtual machine.', defaults: {} }` to `resourceTypes`.

2. **`additionalBlocks` filters `default_node_pool` using wrong settings key** — `studio/src/formDefinition.ts:106,110`. Checks `Object.hasOwn(resource.settings, 'Node count')` but `fieldAliases` maps `'Node count' → 'default_node_pool.node_count'`; the setting key is the aliased path, not the display label. Cluster with Node count configured hides the block incorrectly. Fix: check `Object.hasOwn(resource.settings, 'default_node_pool.node_count')` or use `fieldPath('Node count').join('.')`.

3. **`resourcePlacement` falls back to `azurerm_resource_group` only for Azure** — `studio/src/resourceHierarchy.ts:140`. Non-Azure catalogue resources with no definition cannot nest. AWS `aws_vpc` tries to nest in `aws_resourcegroups_group` → placement rejected. Fix: check `getDef(resourceDefinition(candidate).type)?.container` instead of hardcoded type.

### Form Handling
4. **`editableFields` drops catalogue fields when live schema present** — `studio/src/formDefinition.ts:43-46`. `for (const field of live || getDef(...)?.schemaVersion ? [] : resource.catalogue?.fields ?? [])` — if `liveSchemas` exists, catalogue fields are ignored. Live schema imported for a type that also has curated catalogue fields → those fields disappear. Fix: always iterate `resource.catalogue?.fields ?? []` regardless of live schema; merge by name.

5. **`editableFields` doesn't merge live schema defaults into curated fields** — `studio/src/formDefinition.ts:37-47`. Curated `AttrDef` from `getDef` may have `default` but live schema overrides; merge only adds missing fields, doesn't update defaults from live schema. Provider changes default → form shows stale curated default. Fix: when `live` exists, update `curated` field defaults from live schema attributes before merging.

6. **`additionalTerraform.ts:189` throws on unknown fields for catalogue resources** — `studio/src/additionalTerraform.ts:189`. `if (!definition && !['count','for_each','depends_on'].includes(name)) throw Error(...)` — but catalogue resources have fields not in bundled schema. Apply draft for catalogue resource with extra arguments crashes. Fix: allow unknown fields for catalogue resources: `if (!definition && !resource.catalogue && !['count',...]) throw...`

7. **`withAttributeBlocks` promotes attributes to blocks based on HCL source, not form state** — `studio/src/liveSchema.ts:156`. `!source.blocks.some(child => child.type === name)` checks parsed HCL block, but form may already have block instances from previous edits. User adds `security_rule` block in form → next call re-promotes the attribute to blocks, duplicating. Fix: also check `definitions` for existing block children or track promotion state in `terraformExtras`.

8. **`resourceFromTerraform` throws on form field deletion via code** — `studio/src/additionalTerraform.ts:229-231`. `for (const name of Object.keys(old?.attrs ?? {})) { if (!Object.hasOwn(source.attrs, name) && definitions.some(...) && !extraFieldValue(...)) throw Error('Remove existing form fields in Form before applying')` — blocks applying a file that removed a form-managed field. User deletes field in VS Code editor → Apply from canvas fails. Fix: allow deletion via code; only block if field has uncommitted form changes (compare `source` vs `resource.settings`).

### Field Bindings & References
9. **`parseMixedListHclValue` drops empty list expressions** — `studio/src/fieldBindings.ts:286-288`. Returns `undefined` for `value.length === 0` or no expressions → empty list `[]` in HCL becomes "no binding" instead of "empty list binding". User writes `subnet_ids = []` in Terraform → binding lost. Fix: remove `|| value.length === 0` check; handle empty list as valid zero-item binding.

10. **`bindVariable` in `hydrateResourceValues` doesn't handle path for block fields** — `studio/src/resourceValues.ts:380-389`. `bindVariable(binding.path, target)` called for all bindings, but `binding.path` for block fields includes block type/index (e.g., `['ip_configuration', '0', 'subnet_id']`), while `target` for block is `{kind:'block', blockId, name}`. The `variableReference` regex only matches `var.NAME` at root. File has `subnet_id = var.myvar` inside nested block → variable binding not restored. Fix: in `projectTerraform` bindings, include block path in `binding.path`; in `bindVariable`, parse full path for block targets.

11. **`pruneBlockBindings` / `pruneBlockResourceRefs` don't prune nested block bindings** — `studio/src/fieldBindings.ts:56-57,60-61`. Only checks `findResourceBlock(blocks, target.blockId)` at top level; bindings for blocks inside deleted nested blocks are orphaned. Delete a parent block containing child blocks → child block bindings remain. Fix: recursively collect all block IDs in `blocks` tree before filtering.

### Hierarchy & Nesting
12. **`visualParentId` returns `parentId` when explicitly set to `null`** — `studio/src/resourceHierarchy.ts:91`. `visualParentId === undefined ? resource.parentId : resource.visualParentId ?? undefined` treats `null` as "fall back to parentId", but comment says "null explicitly means canvas". User sets visual parent to canvas (null) → resource incorrectly inherits `parentId` for visual containment. Fix: change to `resource.visualParentId === undefined ? resource.parentId : resource.visualParentId`.

13. **`visualAncestors` breaks chain on non-container or cross-provider** — `studio/src/resourceHierarchy.ts:99`. `if (!item || !isResourceContainer(item) || item.provider !== resource.provider) { break; }` — stops at first non-container or different provider, but visual ancestry should skip non-containers. Resource in frame (non-container) inside a VNet → visual ancestors stops at frame, loses VNet inheritance. Fix: continue loop (`parent = visualParentId(item)`) instead of `break` for non-containers; only break on provider mismatch.

### State & Sync
14. **`hydrateResourceValues` skips reconciliation when schema missing** — `studio/src/resourceValues.ts:460`. `if (definitions) { ... }` block only runs when `getDef(typeName)?.attributes` exists; catalogue-only resources skip literal field sync entirely. Catalogue resource (e.g., imported AWS type) has file values → canvas never updates from disk. Fix: move catalogue field loop (lines 446-455) outside the `if (definitions)` block so it always runs.

15. **`withAttributeBlocks` promotes based on HCL source, not form state** — `studio/src/liveSchema.ts:156` (duplicate of #7, listed here for category completeness). `!source.blocks.some(child => child.type === name)` checks parsed HCL, not form blocks. Form blocks duplicated on refresh.

16. **`uniqueResourceName` case-insensitive check but stores original case** — `studio/src/draftDocument.ts:102`. `existing.has(candidate.toLowerCase())` prevents `MyRes` and `myres` collision, but Terraform identifiers are case-sensitive. User creates `MyResource` then `myresource` → allowed by check but Terraform treats as distinct; later HCL generation may collide. Fix: use case-sensitive `existing.has(candidate)` for the Set; keep `toLowerCase()` only for display deduplication if needed.

### Validation & Blocks
17. **Validation doesn't check resource reference validity** — `studio/src/canvas/validationRunner.ts:306-389`. Runs identifier, duplicate, cycle, and schema checks but never validates `resourceRefs` point to existing compatible resources. User deletes referenced resource → validation passes but HCL generation produces broken references. Fix: in checks stage, for each node's `resourceRefs`, verify target exists and `refTypes` match (mirror `resourceRefBindingIssue` logic).

18. **`pasteClipboardEdit` doesn't remap `resourceRefs`/`fieldBindings` in copied drafts** — `studio/src/draftDocument.ts:419-432`. Copies draft attributes/blocks but leaves `resourceRefs` pointing to original resource IDs. Copy VM+NIC with NIC reference → pasted VM still references original NIC ID (now missing). Fix: after `idMap` built, walk `pastedDrafts` and rewrite `resourceRefs[*].refs[*].resourceId` and `fieldBindings[*].variableId` via `idMap`.

### Unsupported Constructs
19. **`formatHclValue` for `mapString` returns `{}` for empty map** — `studio/src/schemaForm.ts:660-664`. `if (entries.length === 0) return '{}';` — HCL requires at least one key or explicit empty map syntax. User clears all tags map → preview shows `tags = {}` which is valid HCL but may not match provider expectations. (Low severity — HCL `{}` is technically valid; may be acceptable.)

20. **`withAttributeBlocks` `promotable` check uses `schemaPath(attribute.path || attribute.name)` but `attribute.path` may be unset** — `studio/src/liveSchema.ts:141`. For nested block attributes `path` is `block.attr`. If `path` missing, uses `name` which loses nesting context. Live schema attribute without `path` inside a block → `writesAsBlocks` gets wrong path, fails to promote. Fix: require `path` in `HostFormAttribute` or compute from block context during conversion.

---

### Summary by Category

| Category | Bugs |
|----------|------|
| Catalog & Definitions | 1, 2, 3 |
| Form Handling | 4, 5, 6, 7, 8 |
| Field Bindings & References | 9, 10, 11 |
| Hierarchy & Nesting | 12, 13 |
| State & Sync | 14, 15, 16 |
| Validation & Blocks | 17, 18 |
| Unsupported Constructs | 19, 20 |

## Studio deep audit findings — 2 December 2026

**Must fix**

32. **Canvas panel: `schemaRequests` / `draftRequests` maps never delete entries** — `extensions/cloudforge/src/canvas/canvasPanel.ts:175-176`, `:734-743`, `:892-898`. Request deduplication maps use incrementing counters but never clean up; grow unbounded over a session. Fix: `this.schemaRequests.delete(key);` after posting response (line 743); same for `draftRequests` at line 898.

33. **Canvas panel: `jsonDocuments` map never cleared on dispose** — `extensions/cloudforge/src/canvas/canvasPanel.ts:184`, `:1025`, `:1097-1105`. Map tracking opened JSON graph files retains entries after panel disposal; stale URIs accumulate. Fix: `this.jsonDocuments.clear();` in `dispose()` at line 1102.

34. **Canvas panel: `randomBytes(3)` collision risk for JSON graph filenames** — `extensions/cloudforge/src/canvas/canvasPanel.ts:1020`. Only 3 bytes (6 hex chars) for uniqueness tag; >100 graphs in a session risks collision. Fix: `randomBytes(8).toString('hex')` or `crypto.randomUUID()`.

35. **Template preview: `referencedAddresses` matches inside strings/comments** — `extensions/cloudforge/src/templates/preview.ts:153-166`. Regex scans raw HCL without parsing string/comment boundaries; false positive edges in diagram. Fix: skip string/comment regions — reuse parser's mode tracking from `parseTerraformDocumentBlocks` or pre-strip.

36. **Authoring sanitiser: `UUID` regex replaces ALL UUIDs on id-named argument lines** — `extensions/cloudforge/src/templates/authoring.ts:168`. `line.replace(UUID, ZERO_UUID)` on whole line matching `ID_ARGUMENT`; multiple UUIDs on same line all zeroed, breaking built-in role GUID refs. Fix: replace only value after `=` via regex `/([A-Za-z0-9_]*_ids?\s*=\s*)([^\s]+)/` targeting capture group 2.

37. **Project controller: `offerImport` marks folder offered before verifying Terraform** — `extensions/cloudforge/src/project/controller.ts:1038-1041`. `this.offered.add()` runs before `findTerraformImportCandidates`; if check fails, folder permanently silenced. Fix: move `offered.add` after successful candidate check at line 1041.

38. **Project controller: `addFolderToWorkspace` resolves on ANY workspace change** — `extensions/cloudforge/src/project/controller.ts:636-659`. `onDidChangeWorkspaceFolders` fires for any add/remove; promise resolves immediately without verifying the specific folder was added. Fix: after `waitForChange`, verify `workspace.workspaceFolders?.some(f => f.uri.toString() === uri.toString())`.

39. **Learning store: `refresh()` infinite recursion on load failure** — `extensions/cloudforge/src/learning/learningPanel.ts:105-118`. `pendingReload` triggers `refresh()` in `finally` even when `load()` throws; service down → stack overflow. Fix: wrap `load()` in try/catch; set `pendingReload=false` on error; only re-trigger on success.

40. **MCP provider: grant leak if revocation fails during reconnect** — `extensions/cloudforge/src/learning/mcpProvider.ts:91-93`, `:127-132`. `revokeActiveAutoGrant()` swallows errors; new grant issued anyway. Service down → previous grant not revoked, new grant issued → two valid grants for same scope. Fix: only issue new grant if revocation succeeded; on failure return `undefined` to force retry.

41. **Proposal diff: `findExistingFileUri` only searches first workspace folder** — `extensions/cloudforge/src/learning/proposalDiff.ts:84-98`. Multi-root workspaces ignored; file in second folder shows as "New File". Fix: iterate all `workspace.workspaceFolders` for direct check; use unbiased `findFiles`.

42. **AI provider: `resolvedTargets` cleared between model list and model response** — `extensions/cloudforge/src/ai/providerRuntime.ts:434`, `:538-541`. `provideLanguageModelChatInformation` clears map; `provideLanguageModelChatResponse` needs it. Config change during model selection → "model no longer configured" error. Fix: don't clear map; use generation counter or `WeakMap`; or clear only stale entries.

43. **AI provider: `fetch` in stream methods has no timeout** — `extensions/cloudforge/src/ai/providerRuntime.ts:576-581`. Only cancellation token; hung connection freezes VS Code Chat indefinitely. Fix: wrap `fetch` with `AbortController` + `setTimeout(30000)`.

**Should fix**

44. **Terraform completions: misses single-quoted Terraform strings** — `extensions/cloudforge/src/editor/terraformCompletions.ts:151,159,167,172`. Regexes only match double-quoted blocks; single quotes valid in HCL. Fix: change regex to `/["']([^"']+)["']/` for all block types.

45. **Heredoc parser: doesn't support quoted delimiters** — `extensions/cloudforge/src/editor/terraformLanguage.ts:443`. Regex misses `<<'EOF'` / `<<"EOF"`; heredoc not recognized, parser breaks. Fix: extend regex to `/^<<(-?)(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_-]*))\s*$/`.

**Nice to have**

46. **Template library: CSP allows `data:` for images** — `extensions/cloudforge/src/templates/libraryHtml.ts:32`. `img-src ${params.cspSource} data:` permits data URIs; defense-in-depth violation. Fix: remove `data:` from CSP; use `https:` only (or `blob:` with allowlist).

## Template Library leftovers: My Library, add-to values, CIDR moves, Problems panel — Claude, 30 November 2026

Dale asked for open work nobody else had. Branch **claude/project-thread-7ls60b** in fXrazor/cloudforge-code and fXrazor/cloudforge-backend (merge the two PRs together: the desktop calls two new service methods).

**Add to an open architecture** (`src/templates/importPlan.ts`, `resources/templates/library.js`). The Add flow now asks for the template's values first. A value becomes the `default` of the variable the template adds (`setVariableDefault`); a variable the architecture already declares keeps its own value and the review says so. CIDR planning (`planCidrMoves`) works widest first: a template network that moves takes its subnets along by the same offset; a subnet template may sit inside an existing *network* but not on an existing subnet; a template network may not land inside any existing range. Ranges are rewritten whole only (no `10.0.1.0/24` inside `110.0.1.0/24`). Field errors come back to the values step.

**My Library** (`src/templates/authoring.ts`, `src/templates/myLibrary.ts`; Rust `service/src/templates/author.rs`). Save Architecture as Template (Templates view title, Template Library page's My Library shelf, Studio Export menu, Command Palette): name, summary, categories, tags, level, then a modal review of what is left out. The sanitiser removes state backends and `cloud` blocks, literal credentials/ids/profiles in provider blocks, defaults of sensitive and account-id variables, `/subscriptions/<guid>` paths, GUIDs in `*_id` arguments (built-in role ids stay), AWS account numbers in ARNs, and `.tfvars`/`.tf.json` files. Rust `saveLocalTemplate` builds the manifest from the HCL (providers, constraints, counts), writes CHANGELOG.md (a new version prepends to the previous version's), opens the package with every check and refuses one with a literal secret or high-risk content. Versions are stored side by side; the page shows one card per id (highest version). Item actions: Save Open Architecture as New Version (minor/patch/major + changelog line), Edit Template Details (same Terraform, new patch version), Export Template Package (Rust `exportTemplatePackage` returns the stored bytes, so the SHA-256 matches). Ids are `mine.<slug>`. Layout is not saved yet (Studio arranges on open).

**Removed:** the canvas's retired `src/canvas/templateLibrary.ts` (`TEMPLATE_LIBRARY`) and the `useTemplateAsArchitecture` message; nothing sent it.

**Credential check in the Problems panel.** New core command `_cloudforge.sourceFileUris` (workbench contribution) maps finding file names to the active architecture's verified folder for the current revision. `sidePanel.ts` publishes findings (high/warning as warnings, notices as information; title + advice, never a value) and clears them on architecture change or failure. Setting `cloudforge.credentialCheck.problems` (default on). Needs a core rebuild.

**Studio:** an Insert template button (opens the Template Library) and Export › Save as template….

**Checks run here:** extension 210/210 and `tsc` clean; Studio `tsc --noEmit` clean and 306/306; Rust template module 53/53 in a standalone harness on Linux (author tests included), `cargo clippy --target x86_64-pc-windows-gnu --all-targets` clean for the changed files, `cargo fmt`. Core files type-check apart from modules missing in this container (electron). **Not run:** full Rust suite on Windows, core broker test, installed Workbench click-through. Checklist: project files `template-library/my-library/TEST-CHECKLIST.md`.

**Shipped since (all on `main`; verified 1 Dec 2026 by the green desktop suites — extension `node --test` 221/221, Studio `node --test src/*.test.ts` 319/319, Studio `tsc --noEmit` clean; only the installed-Workbench click-through remains):**
- **Save canvas layout with a template** — `src/templates/myLibrary.ts` reads the canvas viewState (`host.readCanvasLayout`), filters it to the packaged addresses (`filterTemplateLayout`) and writes `layout.json`; the review says the layout is saved with it.
- **Save selection as template** — Studio `SelectionControls.tsx` ("Save selection as template…") → `App.tsx` (selection → Terraform addresses, incl. container descendants, empty-guard, 2000 cap) → `webviewBridge.ts`/`canvas/protocol.ts` → `canvas/canvasPanel.ts` → command `cloudforge.templates.saveSelection` (`templates/index.ts`) → `myLibrary.saveSelectionAsTemplate` (`sliceTerraform` + a review of what came along and what was left out).
- **Versions tab on the details page** — `resources/templates/library.js` `versionsPanel`/`localVersions` (every stored version newest-first, with changelog and Open / Create from / Export / Remove), plus the `templateVersionHistory` data helper in `authoring.ts`.
- **Placement of added templates on the canvas** — `applyTemplateLayout` with `placement: 'beside' | 'asIs'` (`studio/src/App.tsx`).
- **Signing key and online fetch** — the official key is compiled into the service and the first signed catalogue is published (see the 1 Dec online-catalogue entry above); the refresh path accepted it end to end.

## Icons & Logos library (theSVG) and official Kubernetes icons — Claude, 30 November 2026

Dale asked for the [theSVG](https://github.com/GLINCKER/thesvg) library as a new section next to Shapes, in the canvas Replace icon picker (categorised and searchable), available to agents across the project, and for official Kubernetes icons. Branch `claude/project-thread-uzadxs` (vscode only; no Rust change).

- **Vendored:** `extensions/cloudforge/studio/assets/icon-library/` from theSVG `fb8fecae6cc0` (28 Nov 2026) by `studio/scripts/vendor-thesvg.mjs`: 6,307 icons, 14.5 MB, default variant only, files unmodified (`.gitattributes` marks them `-text`). Collections: Brands 4,374, AWS 739, Azure 626, Google Cloud 214, Kubernetes 38, Community 53, Flags 263. Every icon keeps its declared licence in `index.json`; only redistributable licences were copied. Left out: 859 sign-in badges, ~800 icons marked trademark-only/fair use/proprietary/GPL/non-commercial (the script prints the list). `ATTRIBUTION.md` credits CC-BY/Apache/MPL icons.
- **Kubernetes:** the 38 official Kubernetes community resource icons (Apache-2.0: pod, deployment, service, ingress, namespace, configmap, secret, PV/PVC, RBAC, nodes, control plane) plus the Kubernetes, Helm and k3s logos and AKS/EKS/GKE, all under the Kubernetes chip/category. CNCF project logos marked "trademark, fair use" (KEDA, cert-manager, CoreDNS…) were not vendored.
- **Studio:** Design section has an **Icons & logos** tile next to Shapes (`IconLibrary.tsx`): search, collection chips, category menu, click or drag to place. Placed icons are a new drawing kind `icon` (`BoardItem.icon` path, caption in `text`), resizable from 24 px, rotatable, connectable, with caption size/colour/bold/italic, opacity and a Replace icon popover in Appearance, and included in SVG/PNG/PDF export. The resource **Replace icon** picker has a new source "Icons & logos" with the same browser; the choice saves as `iconOverride` (`resourceGraphic.ts` accepts only `icon-library/thesvg/<slug>.svg`).
- **Agents:** `.agents/skills/cloudforge-icons/SKILL.md` and an AGENTS.md section explain paths, search one-liners, licence rules and updating. `NOTICES.md` updated.
- **Checks:** Studio `tsc` clean, 312/312 tests (6 new in `iconLibrary.test.ts`). Chromium screenshots of the section, Kubernetes chip, placed icon and resource picker checked in the browser preview. Not run: Windows installer, hosted webview in Code OSS.
- **Note:** board drawings (shapes, notes and now icons) are still not persisted across a hosted refresh; that is existing behaviour, not new.
- **Next:** Dale's Windows test (checklist in project files `icon-library/TEST-CHECKLIST.md`); possibly an icon search inside the main resource search box, and per-icon variants (mono/dark) if wanted.

## Diagram limit raised to 2,000 resources — Claude, 30 November 2026

Dale approved raising the limit after the large-diagram work. The service now returns up to 2,000 declarations and 10,000 links (CloudForge PR). Desktop caps that would still have cut a large diagram short were raised to 2,048:
- `src/canvas/protocol.ts`: `MAX_NODE_POSITIONS` (also used for graph pins, expanded/collapsed and saved addresses) and `MAX_APPEARANCE_ENTRIES`. **Bug fixed:** at 512, positions and icon appearance past the 512th resource were dropped on save.
- Studio `resourceIdentity.resourceAddresses`, `graphPresentation` pins/expanded/collapsed, and `resourceValues` `MAX_RESOURCES` (1,024 → 2,048, matching the service's `readResourceValues`).

Opening and refreshing a large project in the Studio was still quadratic. A 2,000-node snapshot took 1,051 ms to open and 334 ms to refresh; it now takes 170 ms and 60 ms:
- `forgetResourceIndex` keeps the id map and only re-derives links.
- `visualChildren` is stored as ids.
- `fitResourceContainers` updates one working copy in place.
- `autoLayout` groups pair links by their lowest common container once, instead of scanning every pair per container.

Studio 306/306 tests and extension 200/200 tests pass, and `tsc` is clean.

## Large-diagram performance — Claude, 30 November 2026

Dale asked for better CPU and memory use on large diagrams. Branch `claude/project-thread-cqq4xd` in both repos (vscode #16, CloudForge #5), up to date with main after #15 and #4 merged.

**Studio (desktop repo, `extensions/cloudforge/studio`).** Hierarchy lookups rebuilt an id map per call, and the Design canvas node projection scanned the model per node, so large diagrams went cubic.
- `src/resourceHierarchy.ts` caches an index per `resources` array (by id, visual children, ancestor chains, inverted descendants). Every edit makes a new array, so the cache never goes stale. Builders that mutate a fresh array in place must call `forgetResourceIndex(resources)` afterwards, as `serviceAdapter.projectGraphSnapshotToArchitecture` now does.
- `src/canvasProjection.ts` (`designCanvasNodes`, `CanvasNodeCache`) is the node projection as a pure function. Unchanged nodes keep their object, and `DesignCanvas` keeps React Flow's measured node for them, so edits no longer re-measure every node. Resource node data no longer carries `architecture` or `relationships`: counts, bound name/region and technical setting text are precomputed. `src/canvasProjection.test.ts` checks the result against the old projection (`canvasProjectionLegacy.test-support.ts`).
- `technicalGraph.ts` and `exclusiveReferences.ts` group edges and references once.
- Level of detail: below 60% zoom handles and connector labels stop painting, and below 35% node text, captions, shadows and the flowing animation stop too (`canvasDetail`, `[data-detail]` in `styles.css`). Selected elements keep their handles.
- `build.ts` defines `NODE_ENV` explicitly (production for `--stage-media`) and takes `--production` for preview checks. Preview a scaled estate with `?sample=estate-large&copies=8` (1,008 resources). `node scripts/bench-large-diagrams.ts 1 4 8 16` times the per-edit work without a browser.

Measured in headless Chromium with a production build, before → after:

| 1,008 resources | Before | After |
| --- | --- | --- |
| Open | 18.1 s | 3.8 s |
| Select a resource | 12.4 s | 0.45 s |
| 20-step drag | 44.1 s | 3.6 s |
| Drag at 10% zoom | 18.9 s | 2.8 s |
| Script time during interaction | 53.5 s | 1.6 s |
| JS heap | 323 MB | 247 MB |

At 504 resources, a 20-step drag went from 8.1 s to 2.0 s and select from 1.9 s to 0.24 s. Small diagrams are unchanged. Studio tests passed 306/306 (new: `canvasProjection.test.ts`), and `tsc --noEmit` is clean.

**Engine (service repo).** `src-tauri/src/terraform_graph.rs` parses files on all cores for roots over 256 KB and replays per-file steps in file order, so the output is identical. It's about 2.2× faster on 4 cores. `readResourceValues` parsed every file twice; it now parses once, in parallel (`service/src/parallel.rs`). The graph tests passed (8/8, including a new file-order test), as did the resource value and parallel tests, run standalone on Linux. `cargo check --target x86_64-pc-windows-gnu --all-targets` and clippy are clean. **Not yet run:** the full service suite on Windows, and the installed Workbench.

**Open / next:** the service caps a preview at 1,200 declarations and 6,000 edges (`MAX_NODES`, `MAX_EDGES`, from the 17 Nov spike). Raising them is now affordable but is Dale's call. A Web Worker for webview diagnostics was considered and left out: after these fixes they take ~40 ms at 1,000 resources, and a worker would duplicate the catalogue in memory. The test checklist is in the project files at `large-diagrams/TEST-CHECKLIST.md`.

## Studio icons and Cloud Accounts are on the live stage — Grok, 30 November 2026

Dale asked to build the unmerged Studio work and replace the live app. The packaged desktop commit is **c0410c48f1a15fecb468f57596cca97470782bec** on **fXrazor/yellowtail**. That commit merges vscode#15 (`origin/claude/project-thread-7z870h` at **64fa10cce80**) onto the splash removal **0542d4d688e**. This handoff note is a later commit and is not inside the executable. Nothing was pushed. vscode#16 and CloudForge#5 were not included.

The paired service is local **main** **c28c479c0f35585b20d9436882e0584b2c397185** (CloudForge#4 at **ee6e624**, plus a catalogue list test that asks for the official source on one page). Protocol stays 1. The release executable is 9,278,464 bytes, SHA-256 **22931c9537c789825e6711ddc09bfa44365b78028cf1a626eb38391f30a3caf3**. It is not Authenticode signed.

Run **Z:/CFStage/VSCode-win32-x64/CloudForge.exe**. The installer is **Z:/CFStage/CloudForgeSetup-x64.exe**, 332,565,631 bytes, SHA-256 **ef9ed333a60a595ab0da6fca0456e9fbc9a24b5d3a2f16ba2c60e4604b4b7bd4**. The same payload is in **Z:/CFStage/stage-c0410c48-c28c479** (3,423 files). **Z:/CFStage/stage-7ce5d9c-f23581f** is still there. Startup keeps the plain background and the lower-left loading dialog. The packaged `workbench.js` does not mention `cloudforge-splash-light`.

Checks on this merge: `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0. `node --check extensions/cloudforge/resources/templates/library.js` exited 0. `node --test extensions/cloudforge/test/*.test.ts` was 199 pass, 0 fail. Studio `node --test` was 298 pass, 0 fail. Service `cargo test --locked --offline` exited 0: 147 library tests and the integration suites, 0 fail. One library test had failed first because the default page is 50 and imported packages share that list. It now requests the official source with limit 200. Trivy was not run. No Workbench click-through. No template has been applied to a real cloud account.

The template wizard and add-to-current behaviour from main stayed in `library.js`. The 30 imported packages remain in this PC's local library. They are not inside the service executable.

## Stage folder restored, splash artwork removed — Grok, 30 November 2026

The cleanup had moved the build onto **Z:/CFStage/VSCode-win32-x64** and deleted **Z:/CFStage/stage-7ce5d9c-f23581f** and **Z:/CFStage/templates-2d668e6**. Those two paths are restored. The stage app is a copy of the live payload, 3,416 files. The installer beside it is the same **CloudForgeSetup-x64.exe**, 332,456,355 bytes. `python tools/cftemplate.py build` wrote 30 packages and `index.json` back into **Z:/CFStage/templates-2d668e6**.

The startup artwork is removed in source (`cloudForgeStartupScreen.ts`, `cloudforge-splash-light.webp` deleted) and in the on-disk workbench bundles at the live path, the restored stage path, and **E:/Orca/CloudForge-Code/VSCode-win32-x64**. Startup keeps the plain background and the lower-left loading dialog. `node --check` passed on the patched `workbench.js`. Its product checksum is **YaD+EiZzuefnQYgO7lh93umFswgCPBR15uV4zBNei30**. The recorded product commit is still **7ce5d9c432918983692c9427aa8fe01eb7781a02**. This splash edit is not committed.

## Wizard guidance, online templates, and add to current — Grok, 30 November 2026

`fXrazor/yellowtail` add-to-current is **e88100d2d50f6c762c80052f61a342edb95f2e0f**, on the wizard merge **6816e21751d** and desktop **032ea46f042**. The three pull requests stayed open on GitHub (vscode#17, CloudForge#6, cloudforge-templates#1). Nothing was pushed. Both template checkouts are **2d668e6** (cloudforge-templates#1). Protocol stays 1.

Service local main is **f23581f069cc930fe1e44c2ed79f1f948677fc47**, one commit past CloudForge#6 **6d810f62610a9f6fdff2767132af172ccc9835e3**. That commit only updates the catalogue test to the patch bumps already in the built-ins. The release executable is **Z:/CFStage/service-f23581f/cloudforge-service.exe**, 9,132,032 bytes, SHA-256 **199a4f26ebcb45dbfc06e06b35e69a4251c73be1a45c4408c3c0c05b467741a2**. `cargo test --locked --manifest-path service/Cargo.toml templates --lib` is 49 pass, 0 fail.

The 30 new packages are unpacked sources at **2d668e6** and packed for Import file at **Z:/CFStage/templates-2d668e6** (30 uncompressed `.cftemplate.zip` files and `index.json`). `python tools/cftemplate.py check` passed, including the JSON Schema check. They are not signed.

Desktop checks on **e88100d2d50**: `tsc -p extensions/cloudforge/tsconfig.json --noEmit` exited 0. `node --check extensions/cloudforge/resources/templates/library.js` exited 0. `node --test extensions/cloudforge/test/*.test.ts` reported 184 tests, 183 pass, 1 skipped, 0 fail. Trivy was not run. No template has been applied to a real cloud account.

The packaged desktop is **7ce5d9c432918983692c9427aa8fe01eb7781a02**. It is now the live payload at **Z:/CFStage/VSCode-win32-x64**. The installer is **Z:/CFStage/CloudForgeSetup-x64.exe**, 332,456,355 bytes, SHA-256 **84d678396196cce1230aa9d9c2f2363c87adf4a72e4848a1d8c28eb628a9df94**. The service inside the payload matches **199a4f26ebcb45dbfc06e06b35e69a4251c73be1a45c4408c3c0c05b467741a2**. The installer is not Authenticode signed. The 30 new packages were imported into the local template store. `listTemplates` returned 60 templates: 30 built-in and 30 local. Old stage copies, service archives, installers, smoke logs and cargo target caches were removed. Git worktrees under **Z:/CFStage** were left in place.

Template details still creates a blank-capable draft, and now also has **Add to &lt;open architecture&gt;**. Each wizard field shows Required or Optional, why a required field is required, and "Where do I find this?". A blank field keeps the template default, or waits until planning when the template has none. Adding a template reads the open local architecture and writes one new `template-&lt;slug&gt;.tf` through `previewFocusedSaveBatch` / `applyFocusedSaveBatch`. Repository architectures stay read-only. File bodies stay on the host. Confirm plans again and refuses a changed architecture. CloudForge does not run Terraform.

The 30 new templates live in **Z:/cloudforge-templates** and **Z:/CloudForge-Templates**, ready to pack and import. They are not built into the service. The 30 built-ins in the service now carry field guidance. Entered parameter values are still not written by add-to-current. A suggested address range can sit inside a wider existing network. There is no canvas placement step. The signing key and Trivy run are still open. No template has been applied to a real cloud account.

## Template wizard field guidance and 30 online templates — Claude, 30 November 2026

Dale asked for 30 more templates, better versions of the 30 built-ins, and a wizard that says what every field is for, how to find the value, and, next to "Required", why it is required. Work is on branch **claude/project-thread-8bnjr9** in three repos: fXrazor/cloudforge-code (this file), fXrazor/cloudforge-backend and fXrazor/cloudforge-templates.

**Wizard (this repo).** **extensions/cloudforge/src/templates/parameterGuide.ts** adds built-in guidance for common variable names (subscription, tenant, project and organisation IDs, AWS account ID, region, CIDR, SSH key, kubeconfig, namespace, ARNs, Entra object IDs, certificates, bucket and globally unique names, host names, enable_ and create_ switches, retention and tags). **parameters.ts** reads the schema's **description**, **x-cloudforge-help**, **examples** and **x-cloudforge-why-required** first and falls back to that guide. **resources/templates/library.js** and **library.css** show a Required, Optional, Set before plan, Set in terminal or Set after creating badge, the reason a field is required, what happens if an optional one is left as it is, a "Where do I find this?" disclosure with an example, and a count banner. Fields use aria-describedby and aria-required. The details Parameters tab has the same columns. A new test in **test/templateLibraryUi.test.ts** covers it. All 177 extension tests pass and a strict type check of the two TypeScript files is clean.

**Built-ins (CloudForge repo).** Every property in the 30 built-in parameter schemas now has a description, help, an example, a format where it fits, and a why-required for fields with no default. Variable descriptions and READMEs ("Values you need") match, and every version took a patch bump. The schema doc in **docs/protocol/schemas/templates/template-parameters.schema.json** documents the three new keys. **LevelMetrics** now counts VPC Lattice and NCC spokes as links and recognises more firewall, policy and logging types.

**Online catalogue (cloudforge-templates repo).** The scaffold from project files is merged onto Dale's first commit, and **tools/cftemplate.py check** now fails on a level mismatch with the same rules as the service. There are 30 new templates, all distinct from the built-ins: 10 Basic, 10 Intermediate and 10 Advanced across Azure (10), AWS (10), Google Cloud (7) and Kubernetes (3). They are listed in section 8 of [Template levels and catalogue](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md). Each passes **terraform fmt** and **validate** offline with Terraform 1.17.2 (AzureRM 5.15.0, AWS 6.74.0, Google 6.50.0, Kubernetes 2.38.0, Archive 2.8.1), the level check, the package and schema checks, and the wizard field check (251 fields, no gaps). CI now pins Terraform 1.17.2, because the templates require 1.10 or later. Trivy could not be downloaded here, so its first run is in CI.

**Not done here.** The minisign key must be generated on Dale's PC (CONTRIBUTING.md, Signing key) and **keys/official.pub** committed before the first signed release. Cargo tests need Windows. No template has been applied to a real cloud.

**Next.** Run the Windows checklist in project files **template-library/wizard-and-online-templates/TEST-CHECKLIST.md**, then merge the three PRs together. After the signing key exists, tag a release in cloudforge-templates and point the desktop catalogue source at it.

## Template drafts and Provider Library — Codex, 29 November 2026

Desktop **main** at **Z:/CloudForge-Code** started from **2cc2a6c1dc9** and pairs with Rust **44fa9bc02848d7e0056254391adfce949475a9e1**, protocol 1. The desktop owns template creation, both library webviews, project-tree drag and drop, and the sidebar artwork. The existing Name, Providers, Parameters and Review steps accept blanks. Template creation assigns a unique folder name when left blank. Terraform defaults stay in source. Input labels and help explain what Terraform needs before planning. The wizard checks values the user enters. Drops create a new project architecture. The desktop broker accepts the exact `terraform.tfvars` starter file when creating a draft.

The Provider Library shows local package and schema status for each version, the active architecture’s locked versions, and registry releases. Its downloads, schema extraction, and imports reuse the existing service-backed provider commands. The activity bar uses the supplied Lightning T and Terraform artwork.

The 178 extension tests and native type check passed. Chromium exercised blank draft creation, drag and drop, exact-version actions, cached registry status, and the narrow layout. The portable build verification opens both libraries in a disposable Workbench profile before the shared stage is replaced.

## Portable catalogue build fix — Codex, 29 November 2026

The desktop **main** at **Z:/CloudForge-Code** started from **36df1313624**. `extensions/cloudforge/tsconfig.json` enables TypeScript's relative import extension rewriting so the packaging type check accepts the template modules and CommonJS output resolves their emitted JavaScript. The native type check, CommonJS emit and all 176 extension tests passed.

The paired Windows x64 Rust release executable at **Z:/CloudForge** is **44fa9bc02848d7e0056254391adfce949475a9e1**, protocol 1, SHA-256 **8dec6194f491810b2499cf373b73136573cb9b46ffd99e4a2cfc09fc007181ef**. Its protocol smoke returned all 30 templates and rejected a duplicate scratch import without changing files. Build the portable desktop with `corepack pnpm run gulp vscode-win32-x64-min`, stage and verify the release sidecar with `serviceArtifact.ts`, and check Template Library from a disposable Workbench profile before replacing **Z:/CFStage/VSCode-win32-x64**.

## Advanced Template Library completion — Codex, 29 November 2026

Codex is the integration owner. Work was done in the desktop **main** at **Z:/CloudForge-Code**, starting from **17b139d787d**, and service **main** at **Z:/CloudForge**, starting from **e93888c**. The paired service revision is **44fa9bc02848d7e0056254391adfce949475a9e1**, protocol 1. The service owns the A2–A10 packages and exact 30-entry registry. The desktop owns the governance and transit preview containers, their regression test, the [catalogue research and verification](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md), and the TerraVision A6 reference.

All 30 Terraform roots passed format and disposable filesystem-mirror validation. The service package tests checked the three ten-entry shelves, layout coverage, safety findings and the 2 MiB archive budget. The 130 Rust library tests, MCP integration, 176 extension tests and extension type check passed. Graphify indexed the committed service source. Chromium rendered all ten Advanced cards and full details from package sources using a mock Workbench host.

A framed protocol-1 smoke against the new service binary verified the 30-entry inventory, all Advanced detail payloads, topology API continuity, and A5’s hidden subscription inputs. Copying A8 into two scratch architectures succeeded. Reusing the first name returned **ALREADY_EXISTS** with matching file hashes and no Terraform initialization artifacts.

For release verification, package this desktop revision with the pinned service revision, then open Template Library in the installed Workbench and repeat keyboard, filter, details and scratch import checks. The available staged desktop payloads predate the library. Deployed platform checks and recovery drills require separately approved cloud scopes.

## Intermediate Template Library completion — Codex, 29 November 2026

The desktop **main** in **Z:/CloudForge-Code** started at **b69ab91494e**. The paired service **main** in **Z:/CloudForge** started at **8b27824**. Codex is the integration owner. This desktop slice owns [the research and checklist](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md) and the AWS TerraVision diagram under **docs/cloudforge/diagrams**.

The service now embeds all ten Basic and all ten Intermediate templates and A1. I1, I4, I7 and I9 passed mirror-only Terraform validation alongside the existing packages. I4 and I7 replace the corresponding experimental catalogue entries. The topology API still serves those scaffolds. Chromium using the checked-in HCL and layout with a mock Workbench host confirmed all ten graded Intermediate cards, provider filters and the full diagrams and prerequisites for each new package. Desktop implementation files did not change.

Next build A2–A10 on **main**, revisit the four experimental catalogue entries as their replacements become available, and run the full Advanced and installed Workbench checklist.

## Graded Template Library checkpoint — Codex, 29 November 2026

Codex integration owner. Worked directly in the desktop and service main checkouts at Dale's request. Desktop start was **6eb0c23b132**, service start **3449687**. The desktop owns the existing gallery, webview details and preview. The paired Rust revision owns catalogue packages, levels, static checking and provider metadata.

- Added Basic / Intermediate / Advanced labels, a keyboard-operable level filter, learning shelves, two featured entries per available level, detail evidence and authored cost notes. Card diagrams stack and cap leaves per container for large sources. Details retain the full diagram.
- Authored the ten Basic templates, I2, I3, I5, I6, I8, I10 and A1 in the service repo. A1 was brought forward to verify the Advanced preview against a real package. The research, checklist, scope tradeoffs, declared resource counts and TerraVision example are in [Template levels and catalogue](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md).
- Verified the extension Node suite (175 tests), extension type checking with **allowImportingTsExtensions**, and a short Chromium smoke using the real authored HCL and a mock Workbench host. The smoke checked the level and provider filters, keyboard focus, details, full A1 diagram and 420 px layout. Full installed Workbench verification and the A2–A10 preview sweep remain open.

Next build I1, I2, I4, I5 and I7–I9, then A2–A10 against the approved catalogue. Recheck authoring, package scanning and mirror validation after each package. Keep the paired revisions together for packaging.

## NEXT AGENT: Codex — Template levels and graded built-ins — handed off by Claude, 29 November 2026

Dale (29 Nov): continue, but first research reference architectures (Brainboard, Microsoft Learn, the three clouds' Well-Architected frameworks and solution architects). Basic, Intermediate and Advanced must be **significantly** different in design complexity, usage and level. Dale wants **Codex** to take over from here and to **use skills** while doing it.

**Your brief:** [docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md](docs/cloudforge/TEMPLATE-LEVELS-AND-CATALOGUE.md). It contains the research, the level rubric, a soft check, 12 proposed graded built-ins, the files each template must ship, the UI changes and the order of work.

**Where things are:** start from branch `claude/project-thread-2dm0k0` in both fXrazor/cloudforge-code (Phase 3 UI at `b06a6ea0`; this handoff follows) and fXrazor/cloudforge-backend (built-ins in `service/templates/builtin/*` and `service/src/templates/builtin.rs`; the blueprints in `service/src/topologies.rs`).

**Skills to use:**
- **Impeccable** (`C:/Users/dalep/.agents/skills/impeccable`) for the level meter, level chips and shelves, "Why this level", and the collapsing of large previews in `extensions/cloudforge/resources/templates/library.{js,css}`;
- any installed Terraform, Azure, AWS or Google Cloud skills for the template content, for example Google's `google-cloud-waf-*` Well-Architected skills if present;
- check every template against the cloud's own reference architecture linked in the brief.

**Checks you can run that Claude could not:**
- `terraform fmt -check` and `terraform validate` offline through the CloudForge mirror;
- `cargo test -p cloudforge-service templates` on Windows;
- the extension in the real Workbench (Phase 3 checklist: project files `template-library/PHASE3-TEST-CHECKLIST.md`).

**Decided by Dale on 29 Nov:**
- At 09:08: replace the thin built-ins.
- At 09:08: "build 30 built in". Ship **30 graded built-ins, 10 per level**, listed as B1–B10, I1–I10 and A1–A10 in section 3 of the brief. This replaces the 8–12 limit from Checkpoint 1. Keep the total under 2 MiB.

**Rules:**
- commit trailers name the agent;
- keep this file and the CloudForge `HANDOFF.md` updated in this same place;
- ask Dale before merges;
- skip long Playwright and Windows runs unless Dale asks;
- end with a test checklist.

## Studio fixes from Dale's testing: rename, App Service icon, design connections, classification — Claude — 29 November 2026

Branch `claude/project-thread-7z870h` in fXrazor/cloudforge-code and fXrazor/cloudforge-backend (both from main after vscode#13 / CloudForge#3). Not merged; Dale reviews.

- **Rename (vscode + Rust).** Top-bar name is now a draft with a tick (Enter) and a cross (Esc), with inline Windows-name errors (`studio/src/ArchitectureNameField.tsx`, `architectureName.ts`). Confirm posts `renameArchitecture` to the host; `canvasPanel.ts` → `extension.ts onRenameArchitecture` → `ProjectController.renameArchitecture` → new Rust RPC `renameArchitecture { workspaceId, architectureId, name }` (`service/src/workspace/project.rs`, protocol doc row added). It only changes the display name: the local `cloudforge.architecture.json` `name` (guarded replace) or a linked architecture's `linkedArchitectures[].name`; folder, files and architecture ID stay. Projects view: **Rename Architecture** in the context menu and F2. After success `GraphHost.architectureRenamed` updates the canvas tab title, status bar, side panel and Studio (Studio takes the new service name via `preferSnapshotName` without losing unsaved edits). Allowlisted and validated in `cloudForgeServiceChannel.ts` (+ test), workbench bridge applies the project result.
- **App Service icon.** Official Azure **App Services** globe (V24) for the palette tile and web app types, **Static Apps** for static web apps (`assets/catalog-icons/azure/azure-app-services.svg`, `azure-static-apps.svg`, `catalogue/azure.json`, `catalogue.ts serviceIcons`). Resources saved earlier keep their stored icon until re-added. Provider-form payloads were left alone (digest test).
- **Design connections** (`designEdgePresentation.ts`, `DesignEdge.tsx`, `connectionGeometry.ts floatingAnchors`, `ConnectionOverlays.tsx`, `exportPresentation.ts`). Research: draw.io floating/perimeter connections and orthogonal routing, React Flow's floating-edge pattern, Brainboard's "show connectors on selection" options, and the old CloudLab board (labelled curves). Now: Terraform dependencies (service graph edges + inherited refs, de-duplicated by pair) are hidden until one of their resources is selected, then drawn as animated dotted curves labelled with the field (from refs, else the documented provider rule). A dependency between a container and something inside it is never drawn (the box shows it). Port-less lines float to the facing sides, so none start in a resource group / VNet title row. Drawn lines stay; they fade around a selection. View › **Always show Terraform dependencies** keeps all on, quietly. Export leaves the hidden dependencies out. Reduced motion stops the animation.
- **Classification.** `providerKnowledge.ts inferLayerFromType` + `classifyResourceType` (name phrases, then the palette category) feed `technicalGraph.graphLayer`, so `azurerm_virtual_machine`, managed disks, the Application Load Balancer etc. land in Compute / Data & storage / Networking. Test asserts every Azure, AWS and GCP catalogue type gets a layer. Labels: "Data & storage", "Application & services", fallback "Other".
- **Checks run here:** Studio `tsc` clean, 260/260 tests, build; Playwright (cloud Chromium) hosted-mode check of rename (draft, invalid, confirm → posted message, refreshed name, Esc cancel) and of the design canvas idle / VM selected / always-on states. Extension `tsc` clean apart from the existing TS5097 errors that vscode#14 fixes. Rust `cargo check --target x86_64-pc-windows-gnu` clean.
- **Not run:** Windows `cargo test -p cloudforge-service`, Electron-main suite, core compile, Studio in the real Workbench. Windows checklist: project files `studio-fixes-7z870h/TEST-CHECKLIST.md`.
- **Open / next:** (1) Project scope: done in the second pass below. (2) Optional: rename the architecture folder too (needs a Rust move + reopen), and orthogonal obstacle-avoiding routing for drawn lines.
- **Second pass (same branch, same day).** (a) Tick/cross spaced from the name field. (b) **Code edits reach the canvas:** `hydrateResourceValues` only ever added or changed values, so an attribute or variable deleted in a `.tf` editor stayed on the canvas, form and Code view. It now takes the previous read of the same architecture (`App.tsx lastFileValuesRef`, skipped when either read is truncated) and drops what the files no longer set; variables the files declare take the files' type, description, sensitivity and default (`reconcileFileVariables`). (c) **Project files on Save** (`studio/src/projectFiles.ts`, `SaveAllDialog.tsx`, Rust `resource_values::scaffold`): `readResourceValues` now returns `scaffold { files, blocks, requiredProviders, hasBackend, unparsed }`; Save All offers versions.tf (terraform block), providers.tf (default provider blocks), variables.tf (provider inputs plus canvas variables, which were never written before) and outputs.tf (only when no output exists), each only for block keys no file declares, nothing while any file fails to parse, nothing on an empty canvas. A checkbox leaves them out; Save shows in the top bar while files are missing. Blocks are appended when the file exists (focused merge keeps the rest). No backend.tf (state stays local). (d) **File layout** per HashiCorp/Google/AWS guides: `newResourceFile` puts a new canvas resource in the architecture's existing file for its purpose (network.tf, compute.tf, storage.tf, security.tf/iam.tf, monitoring.tf, app.tf and common aliases), else main.tf, else the single file everything is in. Nothing moves. Checks: Studio tsc, 266/266 tests, build, Playwright check of the Save All dialog; Rust `cargo check` (Windows target) and the scaffold test run in a standalone crate. Next idea: a "split main.tf by purpose" action.
- **Third pass: Organise files (split main.tf by purpose).** Rust `previewBlockMoves { moves: [{ address, toFile }] }` (`service/src/block_moves.rs`, `DraftSaveState::preview_block_moves`) moves `resource`/`data`/`module` blocks between files byte for byte, with the comment lines above them, keeping BOM and line endings; addresses do not change so no `moved` blocks or state changes. Its token is applied with `applyFocusedSaveBatch` (Studio posts `applySaveAll`; `movingRef` stops the canvas adopting files). Plumbed through `cloudForgeServiceChannel.ts` (+ test), the workbench bridge, `protocol.ts` (`requestBlockMovePreview` / `blockMovePreview`), `canvasPanel.ts`, `extension.ts onPreviewBlockMoves`. Studio: `projectFiles.ts organiseBlocks / proposeSplit / splitAdvice` (advice when a file has more than 15 blocks and a split moves at least 2; scope, modules, unknown and single-block purposes stay; an existing purpose file such as logging.tf is reused), `OrganiseFilesDialog.tsx` (pick the file per block, Suggest by purpose, Keep all, Preview, Move), a dismissible advisory card on the canvas (returns after 10 more blocks, per-viewer localStorage), and "Organise Terraform files…" in Export and the workspace menu. Requires no unsaved canvas edits. Checks: Studio 267/267 tests, tsc, build, Playwright run of advice → dialog → preview → apply; extension tsc clean (with @types/node); Rust `cargo check` and the 4 block_moves tests in a standalone crate.
- **Fourth pass: Brainboard-style blocks, NSG rules and meta-arguments.** `cloudlab-core/catalog/attributeBlocks.ts` turns SDKv2 list/set-of-object attributes (all azurerm, plus AWS SG ingress/egress, NACL, route table `route`) into repeatable form blocks written as `security_rule { ... }`; plugin-framework nested attributes (members carry access) are left alone. Applied in `ensureTypes` (bundled shards) and `liveSchema.ts withAttributeBlocks` (live schemas; curated required/options/defaults kept, block defaults now fall back to curated). Files written as `security_rule = [...]` hydrate into the same blocks (`resourceValues.ts`), the code editor applies them as blocks (`additionalTerraform.ts attributeSyntaxAsBlocks`), and Rust `focused_save.rs` removes the attribute when the canvas writes blocks of that name (test `attribute_written_as_blocks_replaces_the_attribute`). New `Resource.meta` (count, forEach, dependsOn ids, lifecycle preventDestroy/createBeforeDestroy/ignoreChanges): `MetaArguments.tsx` "Extra attributes" section in the form, `terraformProjection.ts metaExtra` → generator, `resourceValues.ts metaFromFile` (same delete-only-if-previous-read-had-it rule), code editor reads them into meta, id remap on rebase, pruned when a dependency is deleted. `diagnostics.ts securityRuleFindings`: duplicate NSG priority per direction, priority outside 100-4096, inline rules mixed with separate rule resources (NSG, AWS SG, route tables). Reference inference strips `source_`/`destination_` (ASG ids). Checks: Studio 272/272, tsc, build, Playwright of NSG rules + Extra attributes; Rust focused_save 15 tests in a standalone crate. Open idea: NSG quick actions to create subnet/NIC associations and separate rule resources.
- **Fifth pass: Links.** `studio/src/resourceLinks.ts` + `ResourceLinks.tsx` (a "Links" section in every resource form): `incomingLinks` (typed and inherited references pointing at the resource), `associationCandidates` (association-named types from the provider index whose name contains the type's stem, loaded on demand), `associationOptions` (from the schemas: a required reference to this type plus at most one other required reference; resource group/location/project/zone come from the container), `buildAssociation` (placed inside the end the provider lists as parent, e.g. a subnet, which then supplies that reference by inheritance; other ends bound as typed refs), wired through `App.tsx createAssociation`. 570 association-like types exist across azurerm/aws/google. Tests: `resourceLinks.test.ts`. Not done: Z:\ docs could not be read this pass (the PC was not reachable from the session).
- **Sixth pass: gold subscription key and policies.** Subscription frames (`BoardItem.scope = 'subscription'`, set by the Containers palette; frames still captioned "Subscription" count too) draw Azure's official gold key (`assets/catalog-icons/azure/azure-subscriptions.svg`) beside the caption with a gold edge, in the palette and in SVG/PNG export (`frameScope.ts`). Policies: `policyDocuments.ts` knows which arguments hold policy JSON (`policyKind`: AWS IAM identity/resource/trust policies across about 70 resource types, Azure Policy rule/parameters/metadata and assignment parameters, GCP `*_iam_policy.policy_data`, other AWS JSON such as redrive and ECR lifecycle). It reads `jsonencode(...)`, heredoc or quoted JSON and catalogue defaults written as an interpolation; Terraform references inside show as `${aws_s3_bucket.logs.arn}` and IAM variables (`$${aws:username}` in HCL) stay literal. Edits are written as `jsonencode(...)` laid out like terraform fmt into `terraformExtras` (the form value is cleared); an untouched policy keeps the file's own text. `PolicyDocumentField.tsx` replaces the plain input with a readable summary (Allow/Deny statements; an Azure rule as if/then), a check badge and actions. `PolicyEditor.tsx` is a dialog with a Builder (IAM statements: Sid, Effect, Principal, Action/NotAction, Resource with "Use a canvas resource" ARNs, Conditions; Azure if/then condition tree with allOf/anyOf/not, effect and details; parameter definitions; assignment values listing the assigned definition's parameters; GCP bindings), a JSON tab and a Library. `policyTemplates.ts`: 39 templates (17 Azure following built-ins such as Allowed locations and Require a tag, 20 AWS identity/trust/resource, 2 GCP), also in a "Policies" palette section and in library search; a library Azure rule brings its parameters, mode, category and display name. Checks (`policyFindings`, and `policyDiagnostics` in the Problems list): admin `*` on `*`, whole-service wildcards, Allow with NotAction, iam:PassRole on every role, public Principal without Condition, federated trust without Condition, wrong Version/Effect/elements, Azure effect/operator/details rules, rule parameters not declared, assignments missing required parameters or setting undeclared ones, GCP basic roles and allUsers. JSON Crack: the "JSON Crack" button opens the policy in an editor beside the canvas (a file in the extension's global storage) and runs `jsoncrack-vscode.start`; saving that file sends `jsonDocumentSaved` back and updates the argument (protocol `openJsonGraph`, `canvasPanel.ts openJsonGraph`). Links: Azure policy definitions offer resource group and management group policy assignments, IAM policies offer role/user/group attachments, VNets offer peering and private DNS links (`name` is filled by the resource name; `remote_` stripped in inference; curated references for IAM attachments and resource policies in `referenceInference.ts`). Tests: `policyDocuments.test.ts`, `resourceLinks.test.ts`, extension `test/canvasModel.test.ts` (openJsonGraph parsing). Studio 284/284, tsc, build, Playwright of the editor, library, JSON Crack message round trip and the subscription frame. Not run: the real JSON Crack extension inside the Workbench.
- **Seventh pass: outputs and provider aliases.** Rust `readResourceValues` now returns `outputs` (name, file, value as written, description, sensitive) and `scaffold.providerConfigs` (`azurerm`, `azurerm.west`; CloudForge branch of the same name). `Architecture.outputs` (`OutputDefinition { id, name, value, description?, sensitive?, file? }`, value is HCL text) is hydrated from the files (`outputs.ts reconcileFileOutputs`: files win, deleted-in-code outputs leave, canvas-only ones stay, a sensitive literal Rust leaves out is not managed), carried across refreshes (`serviceAdapter` base architecture, `historyRebase` merges by id and drops a canvas copy whose name just arrived from the files). Each resource form has an **Outputs** section (`ResourceOutputs.tsx`): the outputs that read the resource (name, value, description, sensitive, remove) and quick picks for its exported attributes, ranked id/arn/name, then endpoints/IPs/GUIDs, then computed, from the live schema, curated `exported` and arguments; modules offer the outputs Inspect module found; a resource with count/for_each gets `[*]` or a for expression. Outputs are written as `output` blocks into the file most outputs already live in, else outputs.tf (`terraformCode(..., fileName)` appends them, `projectSourceFiles` adds output files to Save, output renames go through focused save `renames`); Save no longer offers the generated outputs.tf when the canvas has outputs. Outputs follow a Terraform-name change and an output that only read a deleted resource goes with it (`followResourceChanges` in `historyReducer`). Checks (`outputFindings`, Problems): bad or duplicate names, unbalanced or dangling expressions, a sensitive attribute without `sensitive = true` (Terraform rejects it), a count/for_each resource referenced without an index, and an address not on the canvas. Provider aliases: `ResourceMeta.provider` (`azurerm.west`, `google-beta`) is read from the file's `provider` argument, written by the generator (`extra.provider` in cloudlab-core `metaLines`), taken from the code editor, and picked in Extra attributes › Provider configuration from the files' provider blocks or typed, with a warning when no provider block declares it. Tests: `outputs.test.ts` (6). Studio 290/290, tsc, build, Playwright of the Outputs section, provider picker, sensitive check and the Save payload.
- **Eighth pass: readable diagrams, light lines, Code tab spacing, Terraform-configured fields.** New `studio/src/autoLayout.ts` (`arrangeArchitecture`, `suggestVisualContainers`, `layoutPairs`, `LAYOUT`) lays out Design mode bottom-up through the nesting: in each container, items go in dependency-layered columns (what a resource uses sits to its left; DFS cycle breaking, longest-path ranks, sources pulled next to their users, barycentre sweeps), columns wrap to about a 1.5 aspect and fold when wider than max(1100, 2.2 × height), and isolated items go below or beside. Containers get an exact `containerSize`; locked roots (or roots holding a locked resource) stay put. Smart visual nesting (only `visualParentId`, inheritance `parentId` unchanged): a resource referencing one subnet goes in it, one attached through a NIC goes where the NIC is, a loose glue resource goes with its least-shared target, and a loose resource only refines into a subnet when all its references share that subnet's top-level container (a firewall rule mentioning a spoke range stays in the hub). `serviceAdapter.projectGraphSnapshotToArchitecture` arranges on a first open (no saved positions), so every template opens tidy; the 32 built-in templates' `layout.json` is only the Library preview. Toolbar **Arrange diagram** (`canvasOperations` command `layout`, one undo step) tidies an existing canvas. `fitResourceContainers` sizes containers from Design-mode dimensions. Lines: `designEdgePresentation` takes `isContainer`; lines to containers and lines into a shared service (≥ `SHARED_SERVICE_LINES` = 5) show only while an end is selected; other dependency lines are quiet (1px, `--dependency-quiet`, opacity 0.7) and on by default (View › Show Terraform dependencies); the selected resource's lines are dotted, animated and labelled. Code tab: caption and actions share one `resource-code-head` row, toolbar and editor follow the panel's 12px padding, Monaco sticky scroll is off. Configured in Terraform: `terraformExpression.ts` (`expressionParts`, `describeExpression`, `expressionPreview`, `replaceReference`, `sameTypeResources`) and `ConfiguredValue.tsx` explain an expression field in form terms: each referenced resource with **Open** (reveals it in the form) and **Use another…** (same-type resources; rewrites the `$expr` via `additionalTerraform.withExtraFieldValue`), each variable with an inline value editor (value if set, else default) and a **Variables** link, locals, and a resolved "Value:" preview; **Edit in Terraform** opens the Code tab at that attribute (`RevealCode`). The palette's Templates tab (two sample patterns) is gone; in the app a **Templates** link runs `cloudforge.openTemplateLibrary` (new host action `openTemplateLibrary` in `protocol.ts` allowlist and `extension.ts`). Tokyo Night Light secondary buttons are light with dark text and a border (the Provider Library page source isn't in any pushed branch, so the fix is in the theme). Tests: `autoLayout.test.ts` (3), `terraformExpression.test.ts`; Studio 295/295, tsc, build, extension `canvasEngine.test.ts` 4/4, Playwright of all 32 templates, Arrange, selection lines, Code tab and configured fields. No Rust changes.
- **Ninth pass: Cloud Accounts page, provider logos, provider aliases, lighter Library lines.** This branch now also contains `claude/project-thread-ksv8z9` (account picker `listCloudAccounts`, import copy/link, plan sign-in), so PRs vscode#15 and CloudForge#4 include #12 and #2. Template Library (`resources/templates/library.js`/`.css`): preview lines are quiet (`--edge-quiet`, 1.1px); lines to containers and into a shared service (fan-in ≥ `SHARED_LINES` = 5) are hidden in cards and the full view (`.edge.aside`); pointing at a resource lights its lines (`lightLines`, `.edge.hot` dashed and animated with its own marker, others dim). Side panel (`src/sidePanel/sidePanel.ts`): Cloud Connections and Project Status rows show the Azure, AWS (light/dark) and Google logos from `resources/cloud/` (Devicon marks, MIT, see `NOTICE.md`), a first row says what linking is for, linked aliases show as child rows, and every row opens the new **Cloud Accounts** editor (`cloudforge.openCloudAccounts`, view title button). The page (`buildCloudAccountsHtml` and helpers at the end of `src/sidePanel/model.ts`; message allowlist `parseCloudAccountsMessage`) has a provider rail, purpose text, a "This project" card (default plus declared, linked and pending aliases, each with Choose account, Check sign-in, Copy provider block, Unlink), "Accounts your sign-in can use" from `listCloudAccounts`, Sign in buttons that type a fixed CLI command into a "CloudForge sign-in" terminal without running it (`az login`, `aws configure sso`, `aws sso login`, `gcloud auth login`, `gcloud auth application-default login`), CLI install links, a "Not recommended" stored-key card (Azure/AWS only), and a credential safety explainer. Declared aliases come from `readResourceValues` `scaffold.providerConfigs`; `aliasProviderBlock` writes the alias block and variables matching the service's Stage 11F TF_VAR names (`aliasVariables`). Full IDs never reach the page. Broker (`cloudForgeServiceChannel.ts` `isProviderAlias`) allows `alias` on set/remove/checkCloudSignIn only. Plan targets print aliases ("Cloud: Azure (azurerm.west)"). Tests: `test/cloudAccounts.test.ts` (5), extension suite 191/191, broker assertions, Studio 298/298 + build + tsc. Playwright of the page (Azure light/dark, AWS, Google, 390px) and the Library hover. Rust: Stage 11F in CloudForge `HANDOFF.md`.
- **Tenth pass: credential safety check.** Rust Stage 11G `checkCredentialSafety` (see CloudForge `HANDOFF.md`) reports where credentials could leak in the open architecture (provider-block credentials, key files, secret literals and token shapes in `.tf`/`.tfvars`, secret variables not sensitive or with a default, `.env`, local state, files git would commit), by file, line and identifier, never a value. Broker and workbench allowlists add the method (same params as `summarizeState`); `_cloudforge.openSourceLocation` now also opens `.tfvars`/`.tfvars.json`. Extension (`src/sidePanel/model.ts`): `parseCredentialCheck` (strict: known codes and severities, single-segment file names, ≤ 200), `describeCredentialFinding` (plain title + what to do), `canOpenFinding`, `CREDENTIAL_IGNORE_RULES`, `describeCredentialCheck`; the Cloud Accounts page has a **Credential check** card (Fix/Review/Note chips, Open at the line, Copy .gitignore rules, Check again) and a rail link; Cloud Connections has a "Credential check" row. `sidePanel.ts` runs the check on graph changes, on saving `.tfvars`/`.gitignore`/`.env`, and when the page opens. Not done: Problems-panel diagnostics (the extension does not know the architecture folder URI; the core would need to publish them). Tests: `cloudAccounts.test.ts` (6), extension suite 192/192, broker check.

## Template Library Phase 3, first working build — Claude — 28 November 2026

Checkpoint 3 approved by Dale (28 Nov, "okay continue with next"): all six mock-up recommendations. Branch `claude/project-thread-2dm0k0`, extension only (no Rust or core changes). **What works:**
- **Template Library editor tab** (`cloudforge.openTemplateLibrary`, also reached from Add Architecture › From a template and from the canvas's Templates entry point via `GraphHost.openTemplates`). The webview script and CSS ship in `extensions/cloudforge/resources/templates/{library.js,library.css}`; nonce-only CSP built in `src/templates/libraryHtml.ts`; every webview message is validated in `src/templates/libraryProtocol.ts`. Library page: search (`/`), sort, grid/list, provider chips incl. Kubernetes, facets from the data, shelves Featured / My Library / Downloaded / All, and a "Fits <architecture>" status per card when an architecture is open.
- **Generated previews** from the template's Terraform (`src/templates/hclScan.ts` read-only scanner, `src/templates/preview.ts` containment + reference edges, `layout.json` `visualParent` overrides) drawn with the Studio canvas icons (`src/templates/iconCatalogue.ts`; its overrides fill the canvas catalogue gaps noted in round 3). Icons load from `media/studio/assets` in a build or `studio/assets` in a checkout.
- **Details page**: pan/zoom diagram; tabs Overview, Architecture, Resources, Parameters, Terraform (Open in editor = an untitled document, nothing written), Compatibility (against the active architecture), Safety check, Docs, Source & licence, Costs ("later").
- **Create wizard** (Name, Providers, Parameters, Review): fields come from `parameters.schema.json` ∩ variables (`src/templates/parameters.ts`); cloud account ids and sensitive variables are never asked for or written; values go to a `terraform.tfvars` (HCL-escaped, `${` → `$${`). Creates through Rust `createArchitecture` via `ProjectController.createArchitectureFromTemplateFiles`, which refuses an existing name. Nothing is initialised or planned automatically; the notification offers Get Ready / Check Providers.
- **Templates side bar view** (`cloudforge.templates`, its own activity bar icon, optional): Featured, My Library, Downloaded, Sources; context actions Create Architecture, Open, Remove (local only, with a confirmation modal).
- **Import file** (`cloudforge.templates.importFile`): replacing a package and accepting high-risk content each need an explicit second file choice in a modal.
- Shared cache `src/templates/store.ts`; wiring in `src/templates/index.ts` (`activateTemplates`), called from `src/extension.ts`.

**Verified here:** extension type check clean; 145/145 extension Node tests (14 new in `test/templateLibraryUi.test.ts`); a Chromium pass of the page against a mock host with the 12 real built-ins (no console errors, no horizontal overflow at 420/1100/1400/1700 px, no card overlaps; search, chips, the wizard's duplicate-name and CIDR errors, and the create message all behave). **Not run:** Windows/installed Workbench, the real Rust service (it does not build on Linux), Electron-main suite, core compile.

**Known gaps / next build:** "Add to current architecture" shows a "next build" message (needs the import planner + focused-save batch); My Library save-as-template; canvas Insert Template and the Studio Templates tab still use the old 2 fixtures; built-in hub-spoke/AKS are still `~> 4.0` (raise to `~> 5.14` as 1.1.0 in Rust); the one-card-per-id higher-version policy waits for the remote catalogue; the list is client-side, up to 200 templates; the 3-tier VPC preview has some edge crossings; remove the old TS `TEMPLATE_LIBRARY` copies; the templates repo, signing key and online fetch still wait for Dale. Windows test checklist: project files `template-library/PHASE3-TEST-CHECKLIST.md`.

## Template Library mock-up, round 3 — Claude — 28 November 2026

Dale asked for a design pass with better cards and titles, and for proper icons and layouts in the previews. The mock-up (same link) now uses the Studio canvas's own icons from `extensions/cloudforge/studio/assets`, mapped through `catalogue/*.json` plus `studio/src/coreIcons.ts`. Nodes are icon-first like canvas `ResourceNode` (112×92); containers have a heading row with the icon, the name, the CIDR and "N inside". Cards have a provider badge, Mona Sans titles, a difficulty indicator, a strip of service icons, a hover lift and Quick look; the page and shelf titles were reworked too. **Icon gaps found in the canvas catalogue (fix in Phase 3 so the canvas and previews match):**
- the GCP regional load balancer chain (`google_compute_forwarding_rule`, `_region_target_http_proxy`, `_region_url_map`, `_region_backend_service`, `_region_health_check`) all get `gcp-compute-engine.svg`; the mock-up uses `gcp-cloud-load-balancing.svg` and `gcp-cloud-monitoring.svg` instead;
- `azurerm_public_ip` and `azurerm_subnet_network_security_group_association` still hit the placeholder in the catalogue (`coreIcons` covers them);
- `kubernetes_*` has no icons at all; the mock-up falls back to a drawn glyph.

The Impeccable design skill was not available in this session.

## Template Library mock-up, round 2 (Dale's feedback) — Claude — 28 November 2026

Dale (28 Nov): keep this direction; make it fill large screens; make it look like Brainboard's template library so each architecture is visible in the preview. The mock-up (https://claude.ai/artifact/FfBc9j3xYDSaHtMJ1S3Usu, copy in project files `template-library/template-library-mockup.html`) now has a full-height window, wider grids at large widths, a sidebar hidden by clicking the Templates activity icon, card previews drawn from each template's layout (provider boundary, resource groups and networks as nested containers, resources as icon nodes, Terraform references as arrows), a large zoomable and draggable diagram on the details page, and Quick look on every card. **For the real build:** the preview must be drawn from `layout.json` plus the HCL references, with the same renderer the canvas uses. Today's built-in `layout.json` files hold positions only, so Phase 3 needs container nesting and sizes in the layout (or derives them from `resource_group_name`/`vnet` references). **Later, not v1:** (1) costs: an estimate on the template's details (a "Costs" tab), coming from the same cost engine as the builder, labelled with the region, the price date and its assumptions; the builder keeps the real per-project figure; (2) community templates: a contributor guide, submission checks and review, so others can publish templates.

## Branch `claude/project-thread-ksv8z9` merged with `origin/main` for review — Claude — 28 November 2026

- **Branch / owner:** `claude/project-thread-ksv8z9` (vscode) and the same branch in the Rust repo, owner Claude. Both now contain current `main`; PRs are open for Dale to merge. Nothing on `main` changed.
- **What this branch adds on top of main:** import as **Copy into project** (default) or **Link in place**, guarded saves to linked roots, SCOPE_DENIED recovery after a reconnect (`callWritable` / `recoverWritableTarget`), Stage 11E linked cloud sign-in for plans (`cloudProviders`, `cloudforge.plan.useLinkedCloudAccounts`), the Studio start screen, and palette-icon recording for projected nodes.
- **Conflict decisions:** Studio node-id matching after a save now uses **main's** two-pass identity matcher (`nodeIdentityKey`, `remapResourceRefs`, `remapDependencyStyles`); our `matchPreviousResources` was dropped and our three tests for it pass against main's matcher. Icons combine both systems: `coreIcon` replaces the placeholder, `catalogueIconFor` fills `iconMatch: 'fallback'` once a catalogue loads, and an icon set from the Library or Replace icon is kept. Save handlers return main's `refreshedGraph` + `notice` shape, with a linked-root wording. Broker keeps main's `runEngineInitOffline` (`createLockFile`) and `runEngineFmt` cases beside our `runEnginePlan` `cloudProviders` check.
- **Checks (Linux):** Studio `tsc` clean, `npm test` 258/258, `npm run build` ok. Extension `tsc` clean, tests 170/170 (after also merging main `83a94b8e`: start-screen and host-action messages kept side by side). Broker files syntax-check. Rust: clippy (Windows target) clean, fixtures consistent. Not run: Windows `cargo test`, Code OSS compile, installer.

## Staged & Verified CloudForge Windows x64 Installer (`2be6bbe194f` + Rust `d210d55`) — 27 November 2026

- **Staged installer:** `Z:/CFStage/CloudForgeSetup-x64-2be6bbe194f.exe` (`332,052,852` bytes, SHA-256 `94984d5e000d06a2e10a8faf6d892ba57207119c34eab108d9d91693e45fe61a`) built cleanly via `build/cloudforge/package-win32-x64.ps1` from `Z:/CFStage/Code` at desktop `origin/main` **`2be6bbe194f27a06242977423f58e0f72b44c20f`**.
- **Bundled Rust service:** commit **`d210d55e8300130cc0b47c72c0b882c1063c61c8`** (latest `fXrazor/cloudforge-backend` `origin/main`, including `aacef4f` disposable Windows home provider download fix and Stage 9C/10C/12G), protocol `1`, `x64`, `7,260,160` bytes, SHA-256 `c95e49d589f4a134af3537bbd556acfc4ee6e1387bdafa40771a36673c488816` (`ServiceSigned: false`).
- **Bundled built-in extensions:** `AykutSarac.jsoncrack-vscode@5.1.0` (SHA-256 `7c7bb618e8e7834b9674953206d1e44a1fcb94c10676e2c4ab97121342134753`), `ms-vscode.js-debug@1.140.1` (SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`), `cloudforge-welcome`, and `extensions/cloudforge` (`dist/extension.js` `492,981` bytes, `media/studio/studio.js` `1,315,063` bytes).
- **Verified packaged contents (`Z:/CFStage/VSCode-win32-x64/resources/app`):** passed `node build/cloudforge/serviceArtifact.ts --verify` with all flags pinned; confirmed `product.json` (`nameLong: "CloudForge"`, `commit: "2be6bbe194f27a06242977423f58e0f72b44c20f"`), transparent violet Forge F extension icons (`extensions/cloudforge/resources/cloudforge-icon.png` + `extensions/cloudforge-welcome/media/cloudforge-icon.png`), Forge F activity bar icon (`forge-mark`), white-on-violet Studio/Welcome/Startup marks (`cloudforge.png`, `cloudforge-mark.png`), Inno Setup banners (`inno-big-*.bmp`, `inno-small-*.bmp`), multi-res `code.ico`, and **5/5** new Studio feature markers in `media/studio/studio.js`. Left ready for user install after uninstalling previous CloudForge build.

## Forge F Full Product Rebrand & Claude Branch Merges (`2irlth` + `2dm0k0`) — 27 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, owner Antigravity.
- **Merged Claude branches:**
  - `origin/claude/project-thread-2irlth` (`76bf8fc9ad3`): startup screen auto-dismiss on workbench paint (`cloudForgeStartupScreen.ts`, `workbench.ts`).
  - `origin/claude/project-thread-2dm0k0` (`36068991338`): Template Library specification (`docs/cloudforge/CLOUD-FORGE-TEMPLATE-LIBRARY-SPECIFICATION.md`), Electron-main broker allowlist & native `.zip` template picker (`cloudForgeService.ts`, `cloudForgeServiceChannel.ts`, `cloudForgeServiceChannel.test.ts`, `cloudForgeService.contribution.ts`), and strict extension adapters + tests (`extensions/cloudforge/src/templates/model.ts`, `extensions/cloudforge/test/templateLibraryModel.test.ts`).
- **Complete Forge F Branding Overhaul** (from `Z:\cloudforge logo\forge-editable-svgs\forge-white-on-violet.svg` and `forge-violet-transparent.svg`):
  - **App icons, favicons & Windows/Linux/Server assets (white-on-violet):** regenerated multi-res `resources/win32/code.ico` (`16`–`256px`), `resources/server/favicon.ico` (`16`/`32`/`48px`), `resources/win32/code_70x70.png`, `resources/win32/code_150x150.png`, `resources/linux/code.png`, `resources/server/code-192.png`, `resources/server/code-512.png`, and all 14 Inno Setup wizard 24-bit bitmaps (`resources/win32/inno-big-*.bmp`, `resources/win32/inno-small-*.bmp`).
  - **Workbench titlebar, empty-editor watermarks & startup screen (replacing default VS Code logos):** replaced `src/vs/workbench/browser/media/code-icon.svg`, `src/vs/sessions/browser/media/vscode-icon.svg`, `src/vs/workbench/browser/parts/editor/media/letterpress-{dark,light,hcDark,hcLight}.svg`, and `src/vs/code/electron-browser/workbench/media/cloudforge-mark.png`.
  - **CloudForge Studio, Welcome, Extensions list & Activity Bar:** updated `extensions/cloudforge/studio/assets/cloudforge.png`, `extensions/cloudforge/media/studio/assets/cloudforge.png`, `extensions/cloudforge-welcome/media/cloudforge.png`, and `extensions/cloudforge/studio/index.html` favicon with white-on-violet Forge F; added transparent violet Forge F (`extensions/cloudforge/resources/cloudforge-icon.png` + `extensions/cloudforge-welcome/media/cloudforge-icon.png`) wired as `"icon"` in both extension `package.json` manifests; replaced the cloud Activity Bar icon (`extensions/cloudforge/resources/cloudforge-activity.svg`) with the Forge F mark (`fill="currentColor"`).

## Studio Rotate-Handle Deduplication, Source-Port Drop Preservation, Circular Connector Wheel & Sticky-Note Presets — 27 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `1b264e9658d`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust; no installer build touched.
- **Scope:**
  - **Single conflict-free rotate handle & `+` handle clearance** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [SelectionResizeHandle.tsx](extensions/cloudforge/studio/src/SelectionResizeHandle.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)): removed the duplicate `DrawingRotateHandle` so Claude's existing `.rotate-handle` in `ResourceNode.tsx` remains the sole drawing rotate control (canvas-first rule), and nudged the bottom `.connected-copy-handle` (`dy: 48`) so it clears `.rotate-handle` cleanly by `10px`.
  - **Dragged source-port preservation on loose drops & quick-create** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [model.ts](extensions/cloudforge/studio/src/model.ts), [model.test.ts](extensions/cloudforge/studio/src/model.test.ts)): `onConnectEnd` now captures `state.fromHandle?.id` (`top` / `bottom` / `input`) for `Ctrl+drag` free drops, `Keep loose end`, and `addConnectedItem` quick-create (connecting to the opposite port `bottom → top`, `input → output`, etc. in 1 atomic Undo step) instead of resetting back to `output`.
  - **Connector rainbow colour wheel circle fix** ([styles.css](extensions/cloudforge/studio/src/styles.css)): added `min-height: 24px; min-width: 24px; aspect-ratio: 1 / 1` on `.line-bar-custom input[type=color]` and `.line-bar-swatches button` so global `input { min-height: 34px }` no longer stretches the custom colour wheel into a `24×34` vertical oval.
  - **Appearance `No fill` & sticky-note size presets** ([ElementAppearance.tsx](extensions/cloudforge/studio/src/ElementAppearance.tsx)): fixed `No fill` leaving the Butter yellow swatch highlighted and restoring `#eef2ff` instead of `#fff0b5` on sticky notes, reflected contrast-aware default text colour, and added Miro `S` / `M` / `L` / `Square` sticky-note size presets (`160×110`, `220×140`, `300×190`, `200×200`, 1 atomic Undo step with live Auto text scaling).
- **Fresh verification (27 November 2026):** Studio `tsc --noEmit` **PASS**, **255/255** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS**, `loose-connectors-verify.mjs` **16/16 PASS**, plus live Edge verification (`rotBottom: 623`, `downPlusTop: 633`, `Large` `38px` vs `Small` `19px` Auto scaling, `No fill` Butter yellow clear/restore, `24×24` connector custom colour wheel, `preservedPort: "bottom"`, 0 browser errors).

## Non-Overlapping Appearance Popover, Aligned Controls & Shape-Aware Text Insets — 27 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `0448062741b`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust; no installer build touched.
- **Scope:**
  - **Non-overlapping `ContextPopover` placement** ([ContextPopover.tsx](extensions/cloudforge/studio/src/ContextPopover.tsx)): measures available space above vs below the trigger button, picks the larger side, clamps `maxHeight` to fit inside that side, and uses `top` (below) or `bottom` (above) anchoring so the Appearance popover never covers its parent floating selection toolbar (`Appearance` / `...` / `×`).
  - **Shape-aware inscribed text insets & pixel-exact inline editing** ([drawingTextFit.ts](extensions/cloudforge/studio/src/drawingTextFit.ts), [DrawingText.tsx](extensions/cloudforge/studio/src/DrawingText.tsx), [exportPresentation.ts](extensions/cloudforge/studio/src/exportPresentation.ts), [styles.css](extensions/cloudforge/studio/src/styles.css)): added `shapeTextInsets()` for diamonds (`25%`), triangles (`38% 24% 12% 24%`), pentagons, hexagons, cylinders, documents, and subprocess boxes shared across live canvas and SVG/PNG/PDF exports, plus matched `.drawing-text-measure.is-editing` padding/border to `<textarea>` so live typing scales accurately. Covered in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts).
  - **Aligned Appearance popover controls** ([styles.css](extensions/cloudforge/studio/src/styles.css)): unified `.element-appearance-grid` inputs, selects, `Fill` colour picker, `No fill` button, and `B`/`I`/`U` toggles to an exact `34px` baseline (`box-sizing: border-box; align-self: end`).
- **Fresh verification (27 November 2026):** Studio `tsc --noEmit` **PASS**, **254/254** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` + `oxlint` + `hygiene` (`drawingTextFit.ts`) **PASS**, and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS** + live dark-mode check confirming `clearOfBar: true` (`barY: 404`, `popTop: 444`), `fillH: 34 === noFillH: 34`, diamond inscribed `25%` inset (`insideContent: true`), and 0 browser errors.

## Miro Sticky-Note / Shape Text Auto-Scaling & Circular Swatch Picker Fix — 27 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `716a9dac689`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust; no installer build touched.
- **Scope:**
  - **Miro-style dynamic text scaling & containment for sticky notes and shapes** ([drawingTextFit.ts](extensions/cloudforge/studio/src/drawingTextFit.ts), [DrawingText.tsx](extensions/cloudforge/studio/src/DrawingText.tsx), [ElementAppearance.tsx](extensions/cloudforge/studio/src/ElementAppearance.tsx), [canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [exportPresentation.ts](extensions/cloudforge/studio/src/exportPresentation.ts), [styles.css](extensions/cloudforge/studio/src/styles.css)):
    - Added **Auto** font size as the default for sticky notes (selectable in `ElementAppearance` and restorable via `style({ fontSize: undefined })` in 1 atomic Undo/Redo step), matching Miro's dynamic scaling: short phrases render boldly up to a height-proportional cap, longer text scales down smoothly as you type, and resizing a sticky note or shape scales the fitted text live via `ResizeObserver` + real-font binary search in `DrawingText.tsx`.
    - Fixed large explicit font sizes (e.g., `Size: 64`) overflowing outside sticky notes/shapes or tearing words mid-letter (`overflow-wrap: break-word` + `overflow: hidden` + bounded fit down to `8px` capped at the chosen `fontSize`, while standalone `text` boxes keep their exact explicit size).
    - Shared `resolveDrawingTypography()` and SVG `<clipPath>` in `exportPresentation.ts` so SVG/PNG/PDF exports match live canvas scaling and never bleed past note/shape bounds.
    - Covered with unit tests in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts).
  - **Circular fill colour swatches & `+` handle breathing room** ([styles.css](extensions/cloudforge/studio/src/styles.css), [SelectionResizeHandle.tsx](extensions/cloudforge/studio/src/SelectionResizeHandle.tsx)):
    - Fixed `.appearance-swatch` oval distortion caused by `.context-popover button` specificity overriding `min-height: 30px; padding: 5px 8px` — swatches now render as exact `24×24` (`aspect-ratio: 1 / 1`) circles with crisp active ring.
    - Nudged floating `+` connected-copy dots (`22px → 26px`) for cleaner separation from resize handles.
- **Fresh verification (27 November 2026):** Studio `tsc --noEmit` **PASS**, **251/251** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` + `oxlint` + `hygiene` (`drawingTextFit.ts`) **PASS**, and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS** + live dark-mode check confirming all 8 swatches are `24×24` circles, `Size: 64` fits cleanly inside sticky note (`26px`, 0 overflow, 0 mid-word split), Auto scales short `"API"` (`45px`) > long paragraph (`15px`), resizing larger grows text (`15px → 33px`), and 0 browser errors.

## Consolidated desktop and service changes — 27 November 2026

The desktop main integration contains the verified **Get Ready** fixes, guided list and map variable inputs, and the shared provider ZIP import wizard with Back navigation. Desktop merges `23ec6f6d1d1` and `b4a32cfd034` retain both feature histories. The paired [Rust service fix](https://github.com/fXrazor/cloudforge-backend/commit/aacef4f99318567571f52cc5fe9e769040c635f6) fixes package authentication in the managed Windows download process.

Fresh checks on the consolidation passed **250 Studio tests**, **150 extension tests**, both TypeScript checks, the Studio build and the extension bundle. The paired service passed **131 Rust tests** and formatting. The earlier Windows UI checks apply to their recorded revisions. See the [variable editor evidence](extensions/cloudforge/studio/research/guided-variable-values.md), [provider import evidence](docs/cloudforge/provider-import-navigation.md), and the staged Get Ready proof below. Next release packaging should include both main revisions and repeat the cold-cache Get Ready and desktop UI checks.

## Get Ready from a fresh Windows project — 27 November 2026

Codex owns integration for this checkpoint. Desktop fix `b6ed1294c6fec5bcadb74d18679d3b4970547421` on `codex/native-mirror-roundtrip` in `C:/Users/dalep/.codex/worktrees/guided-variable-values/CloudForge-Code`, based on desktop main `026e827a90c`, accepts the Rust service's `openTofu` dependency report while preserving the Studio report format. The old reader dropped the whole report and the Providers view then treated an open architecture as absent. The regression failed before the fix and passed afterward. Rust fix `aacef4f99318567571f52cc5fe9e769040c635f6` on `codex/provider-download-diagnosis` in `C:/Users/dalep/.codex/worktrees/provider-download-diagnosis/CloudForge`, based on Rust main `39e14534741`, gives only the provider download process a disposable Windows home. Real engine stderr showed this was required for package authentication. The service still checks the provider through the engine and publishes through the verified mirror. Protocol 1 is unchanged.

Fresh Windows desktop QA used a private copy of the staged host `407089c3ffe`, the rebuilt extension at the revision above, and the newly built x64 Rust service. The staged manifest verified service SHA-256 `25cfbe9787441d44af9b72083a088a1bdcca3caa691597be65a760a846193369`. In a fresh profile with an unlocked local project and empty provider mirror, opening the project offered **Get Ready** automatically. The review showed Null **3.2.4**, offline initialization, lock creation, and the plan option. The flow downloaded the package, extracted its schema, initialized, created the lock, and showed a local plan with one proposed create. The Providers view showed **Schema ready**. **Without Plan** worked on rerun and preserved the lock. Cancellation in the preceding run left the source and mirror untouched. Direct downloads passed through both real engines after the Rust fix. The fixture source hash was unchanged and no state file was written. The older staged host needed its **Continue to the window** startup action before the test.

Fresh checks passed for **144 extension tests**, extension TypeScript and bundling, **131 Rust tests**, and a Rust release build with pinned service manifest validation. Evidence with checksums is at `C:/Users/dalep/.codex/visualizations/2026/11/26/01a216e1-525e-74f0-a26e-e7a5d5728866/get-ready-2026-11-27/`. The main integration above supersedes this staged checkpoint. Active-operation lease protection through the desktop and the separate **Package Details › Extract Provider Schema** entry still need their own UI proof.

## Native provider mirror roundtrip reviewed and tested — 27 November 2026

Codex tested desktop main baseline **`407089c3ffebedc129a3ea1e6aa1abfc448a77f2`** on branch `codex/native-mirror-roundtrip`, worktree `C:/Users/dalep/.codex/worktrees/guided-variable-values/CloudForge-Code`. No product source, Studio renderer, Rust source, shared stage or installed application was changed. A private copy of the staged desktop used the matching recorded service **`68cbe03e5425fa0d55db9cd7144a1178ef38fe77`**, protocol `1`, SHA-256 `20ffe53c7c30f140a1016c6f04aa485055d461584a6e35f0e4ef1b4db50dae87`; artifact staging and pinned verification passed. This is an **owned staged application** proof, not an installed-product proof. Additional main changes landed during testing; the checks here are pinned to `407089c3ffe` and do not certify those later integrations.

Fresh verification: **242/242 Studio tests**, **125/125 extension tests**, Studio and extension TypeScript checks, and Studio build passed. Native Windows UI testing now proves empty inventory, archive-picker cancellation, authentic AzureRM `5.14.0` import, exact inventory/digest/bytes, removal cancellation, one intact package through Verify Mirror Integrity, explicit final removal reporting **84,176,060 bytes reclaimed**, and empty inventory afterward. Independent filesystem checks confirmed stored SHA-256, archive/manifest paths of **263/264 characters**, then zero mirror archives/entry manifests after removal; the original downloaded ZIP remains intact. The owned QA window was closed. See [exact evidence and remaining work](extensions/cloudforge/studio/research/populated-mirror-verification.md#native-staged-application-roundtrip--27-november-2026).

Next: prove active-operation lease protection and selected-package schema extraction through the guarded desktop engine flow, then repeat relevant checks in the installed product when that exact build is available. These remain unverified; no provider or Terraform engine operation ran in this roundtrip. Other feature checkpoints and Claude/Antigravity worktrees remain preserved.

## Miro Arbitrary Perimeter Connector Attachment & Interactive Bottom-Left Rotate Handle — 27 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `98e80f83d35` (preserving PR #7–#10 and Stage 8B/8C/9C/10C/12 broker/Learning/AI merges), owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`), local Claude worktrees, or Rust; no installer build touched.
- **Scope:**
  - **Arbitrary Perimeter Attachment Positions on Connectors** ([connectionEndpoints.ts](extensions/cloudforge/studio/src/connectionEndpoints.ts), [designConnections.ts](extensions/cloudforge/studio/src/designConnections.ts), [ConnectionOverlays.tsx](extensions/cloudforge/studio/src/ConnectionOverlays.tsx)):
    - Added optional normalised `anchor?: { x: number; y: number }` (`PerimeterAnchor`) on element endpoints plus `normaliseAnchor()` and `projectPerimeterAnchor()` (un-rotating rotated elements, projecting onto the nearest of 4 sides, snapping to cardinal centre ports within 10% of midpoint, and appending `@x,y` to `endpointKey()` so multiple links can attach along the same side of one element).
    - Updated `connectionAnchor()` and `ConnectionOverlays` so live dragging, rotated drawings, and SVG/PNG/PDF exports share identical perimeter coordinates, with `(perimeter)` drag feedback when dropping off-centre while keeping direct `.react-flow__handle` drops on classic 4-side ports.
    - Covered with unit tests in [connectionEndpoints.test.ts](extensions/cloudforge/studio/src/connectionEndpoints.test.ts).
  - **Miro Interactive Bottom-Left Rotation Handle** ([SelectionResizeHandle.tsx](extensions/cloudforge/studio/src/SelectionResizeHandle.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)):
    - Added `DrawingRotateHandle` (`.drawing-rotate-handle`) cleanly outside the bottom-left corner of any single selected unlocked non-frame drawing (works for both upright and already-rotated drawings without touching `.react-flow__resize-control` or `.connected-copy-handle`).
    - Dragging renders a live dashed rotating ghost (`.drawing-rotate-ghost`) and degree badge (`°`), `Shift` snaps to `15°` steps, `Escape` cancels, double-click or `0` resets to `0°`, and release commits **1 atomic `rotate` Undo/Redo step**.
- **Fresh verification (27 November 2026):** Studio `tsc --noEmit` **PASS**, **243/243** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS** (0 errors/warnings), and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS**, `loose-connectors-verify.mjs` **16/16 PASS**, plus live Edge verification of bottom-left rotate handle (`0° → 26° → double-click 0° → 1-step Undo 26°`) and off-centre perimeter attachment (`Attach to Untitled note (perimeter)`, persisted `anchor: { x: 0, y: 0.2 }`, 0 browser errors).

## Stage 8B/8C/9C/10C Broker Parity, Stage 12 Learning/MCP/Chat & AI Models Provider — merged with `origin/main` (`407089c3ffe`) — 27 November 2026

Merged `origin/main` (`407089c3ffe`, PRs #2–#10 including Studio Technical Graph, Miro canvas, JSON Crack, Providers view, Get Ready, Startup screen) cleanly with `fxrazor/auto-open-and-stage3-4` (keeping `origin/main`'s `extensions/cloudforge/studio/**` untouched) and paired with Rust service `origin/main` `39e1453`:
- **Electron-main broker parity:** wired `exportPortableBundle` (native folder picker), `runEngineFmt`, `previewProviderUpgrade`, `applyProviderUpgrade`, `recoverUpgradeJournal`, `listProviderVersions`, `downloadProviderPackage`, `REGISTRY_UNAVAILABLE`, `runEngineInitOffline.createLockFile`, and all 10 Stage 12A RPCs + broker `mcpCommand` decoration.
- **Learning Studio, `@cloudforge` Chat Participant, In-Editor Notes, Study Guide Export, & AI Models / Simple Auth:** `vscode.lm.registerMcpServerDefinitionProvider('cloudforge.mcp')`, `vscode.lm.registerLanguageModelChatProvider('cloudforge', ...)` (local Ollama/LM Studio auto-discovery, 1-click GitHub Models OAuth, encrypted OS `SecretStorage` keys, custom local/remote models).

## Installed & verified CloudForge Windows upgrade (`d2349209f76`) — 26 November 2026

- **Staged installer:** `Z:/CFStage/CloudForgeSetup-x64-d2349209f76.exe` (`331,861,009` bytes, SHA-256 `961f10bdca45cd31559f52c4df9089be1ecebea21c446f7fca8d7118eec65754`) built cleanly from `Z:/CFStage/Code` at desktop `origin/main` **`d2349209f76f6b123cc245bf9f964a8e20e5548b`**.
- **Bundled Rust service:** commit **`68cbe03e5425fa0d55db9cd7144a1178ef38fe77`** (matches `fXrazor/cloudforge-backend` `origin/main`), protocol `1`, `x64`, `6,622,208` bytes, SHA-256 `20ffe53c7c30f140a1016c6f04aa485055d461584a6e35f0e4ef1b4db50dae87` (`ServiceSigned: false`).
- **Bundled built-in extensions:** `AykutSarac.jsoncrack-vscode@5.1.0` (SHA-256 `7c7bb618e8e7834b9674953206d1e44a1fcb94c10676e2c4ab97121342134753`), `ms-vscode.js-debug@1.140.1` (SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`), and `extensions/cloudforge` (containing Codex `8f9deda8e4b` mixed-list variable protection, Claude PR #6 `df2168b7270`, Technical Graph `WhyPanel` dependency path tracer + spotlight-aware Layers/Network/Bundled SVG/PNG export + `Alt+←/→` traversal & cycle jump, and the full Miro canvas suite: draggable bend waypoints + Reset Bend, Alt+Drag clone, Tidy Up + pink spacing handles, Flip H/V, Copy/Paste Style, Smart Duplicate, Select Similar & Select Connected, Wrap/Fit Frame, `Tab`/`Shift+Tab` sticky-note clustering, Paste lines → sticky-note grid, Quick-Jump Frames Navigator, Quick Fill Swatches, Switch Type, `Ctrl+F` board find, `Ctrl+Arrow` & floating `+` connected-copy dots, `R`/`O`/`D`/`L` insert keys, and `Shift+1/2/0` zoom shortcuts).
- **Installed verification:** closed running CloudForge processes, ran silent upgrade (`/VERYSILENT /NORESTART`, exit `0`) into `%LOCALAPPDATA%\Programs\CloudForge`, verified `product.json` (`nameLong: "CloudForge"`, `commit: "d2349209f76f6b123cc245bf9f964a8e20e5548b"`), passed `node build/cloudforge/serviceArtifact.ts --verify` with all flags pinned, verified `AykutSarac.jsoncrack-vscode@5.1.0`, `extensions/cloudforge/dist/extension.js` (`374,244` bytes), `media/studio/studio.js` (`1,285,317` bytes), `media/studio/studio.css` (`194,725` bytes), and confirmed **8/8** new Miro/Technical Graph feature markers present in the installed Studio bundle.

## Miro Floating `+` Connected-Copy Dots & Compact Narrow-Viewport Floating Bar — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `addaee8aaee`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - Added `ConnectedCopyHandles` ([SelectionResizeHandle.tsx](extensions/cloudforge/studio/src/SelectionResizeHandle.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)): floating Miro-style **`+`** quick-add connected-copy dots (`.connected-copy-handle`) on the right, bottom, and left of any single selected upright unlocked sticky note, shape, or text box; clicking spawns a matching drawing connected with directional ports in **1 atomic Undo/Redo step**.
  - Added `@media (max-width: 1120px)` caption hiding on floating `.selection-controls` in [styles.css](extensions/cloudforge/studio/src/styles.css) so single-element bars stay compact (~242px) and always clear nearby elements even at `1024×768` and `50%` zoom.
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, Studio `build` + `esbuild.webview.mts` **PASS**, and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS** (`1360×860` & `1024×768`, light & dark) + live click test of `.connected-copy-handle` right/down dots → `Select connected` (3 shapes) → 1-step Undo **PASS** (0 browser errors).

## Miro Paste Lines → Sticky-Note Grid, Select Connected, Quick-Insert Keys (`R`/`O`/`D`/`L`) & Zoom Shortcuts — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `aaa47c3b948`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - **Miro Paste Text Lines → Sticky-Note Cluster** ([canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)): added `stickyClusterFromText()` and `addItems` command so pasting plain multi-line or bulleted text on the visual canvas creates a tidy pastel sticky-note grid (stripping `- `, `* `, `• `, `1. ` prefixes, up to 24 notes) in **1 atomic Undo/Redo step** and selects the cluster (while preserving internal `Ctrl+C/V` canvas fragment paste).
  - **Miro Select Connected (`selectConnected`)** ([canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [SelectionControls.tsx](extensions/cloudforge/studio/src/SelectionControls.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)): BFS traversal across `architecture.connections` (`connectedElementIds()`) exposed in right-click & More menus to select an entire connected flowchart/subgraph in one click.
  - **Miro Quick-Insert & Zoom Shortcuts** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)): `R` (Rectangle), `O` (Ellipse), `D` (Diamond), `L` (Connect), `Shift+1` (Fit all), `Shift+2` (Zoom to selection), `Shift+0` / `Ctrl+0` (100% zoom), `+`/`=` (Zoom in), `-` (Zoom out).
  - **Tests:** added unit coverage in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **240/240** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` + `oxlint` **PASS**, and real Windows Edge (`--channel=msedge`): live paste 4-line bulleted list → 2×2 sticky cluster + 1-step Undo, `R` → `Ctrl+ArrowRight` → `Ctrl+ArrowDown` → `Select connected` (3 shapes), and `Shift+0` (100% zoom) **PASS** (0 browser errors).

## Miro Quick Colour Swatches, Switch Element Type, Board Quick Find (`Ctrl+F`) & Flowchart `Ctrl+Arrow` Connected-Copy — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `124d787df57`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - **Miro Switch Type (`convertItem`) & Quick Fill Colour Swatches** ([canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [ElementAppearance.tsx](extensions/cloudforge/studio/src/ElementAppearance.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)):
    - Added an 8-colour curated pastel swatch strip (`Butter yellow`, `Mint green`, `Sky blue`, `Lavender`, `Peach`, `Coral pink`, `Warm sand`, `White`) inside `ElementAppearance` for one-click sticky note / shape styling (**1 atomic Undo step**).
    - Added `convertItem` (**Switch type** dropdown: `Sticky note`, `Text box`, and all flowchart shapes) preserving text, geometry, colours, and connected edges in **1 atomic Undo step**.
  - **Miro Flowchart Speed Shortcut (`Ctrl+Arrow` / `spawnConnected`)** ([canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)):
    - Pressing `Ctrl+ArrowRight/Left/Up/Down` on any selected unlocked sticky note, shape, or text box spawns a matching element `72px` in that direction connected with directional ports (`output→input`, `bottom→top`, etc.) in **1 atomic Undo/Redo step**.
  - **Miro Board-Wide Quick Find (`Ctrl+F`)** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)):
    - Dismissible floating search pill (`Ctrl+F`, `Escape` restores canvas focus) searching across all cloud resources, sticky notes, shapes, text, frames, and connection labels with live match counter (`1/N`), `Enter`/`Shift+Enter` or `↑`/`↓` stepping, and smooth `fitView` jump (**0 Undo steps**).
  - **Tests:** added unit coverage in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **239/239** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` + `oxlint` **PASS**, and real Windows Edge (`--channel=msedge`): live `Mint green` swatch + `Switch type` (`Sticky note → Diamond`) + `Ctrl+ArrowRight` connected-copy + 1-step Undo + `Ctrl+F` board quick find **PASS** (0 browser errors).

## Miro Quick-Jump Frames Navigator, One-Click Bend Reset & Technical Graph Keyboard Traversal / Cycle Jump — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `8f9deda8e4b`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - **Miro Quick-Jump Frames Navigator** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)): added a contextual `.canvas-frames-nav` popover beside the bottom-right zoom bar (only rendered when frames exist) listing every frame with member count and lock badge, smooth `fitBounds` jump on click, **`◀` / `▶`** (`PageUp` / `PageDown`) slide stepping (**0 Undo steps**), and a `+ New frame` shortcut.
  - **One-Click Connector Bend Reset** ([ConnectionTools.tsx](extensions/cloudforge/studio/src/ConnectionTools.tsx)): added a contextual **Reset bend** (`RotateCcw`) button in the Miro line edit bar whenever `connection.waypoint` is set.
  - **Technical Graph Keyboard Focus Traversal & Interactive Cycle Jump** ([TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx)): added `Alt+ArrowLeft` / `Alt+ArrowRight` to step upstream/downstream across visible dependency edges, `F` to fit the selected node or full graph, and an interactive **Inspect cycle** button in the reference-cycle warning banner (**0 Undo steps**).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **238/238** Studio unit tests PASS (0 skipped, rebased onto `8f9deda8e4b`), Studio `build` + `esbuild.webview.mts` **PASS**, and real Windows Edge (`--channel=msedge`): live Frames navigator jump (2 frames, 0 Undo steps), `Tab` sticky-note cluster + pink spacing handles + Tidy Up screenshot capture, and Technical Graph `Alt+ArrowRight` / `Alt+ArrowLeft` traversal (`vnet-spoke-aks` → `hub-to-aks` → `vnet-hub`, 0 Undo steps) **PASS** (0 browser errors).

## Studio variable protection merged closeout — 26 November 2026

Dale requested merge, update and close. The Studio checkpoint `1a3a54740e6` / `5a8b5215899` is integrated with main `d2f5e7e06dd`, preserving all intervening canvas/Technical Graph work and both handoff histories. Tested merge **`fa5a778e82de44e42eb9f3a0c87995883930be40`** passed **238/238 Studio tests**, TypeScript and preview build. The **22 installed editor checks** remain evidence from the earlier recorded source; they were not rerun after this merge. The local/unmerged notes below are superseded for this Studio checkpoint. Resume from latest `origin/main` in a fresh owned worktree and follow the canonical Studio continuation. Other local feature checkpoints (`codex/guided-variable-values`, `codex/provider-import-navigation`) remain separate and preserved; this closeout does not merge them. Evidence is retained outside the closing worktree under `C:/Users/dalep/.codex/visualizations/2026/11/26/01a216e1-525e-74f0-a26e-e7a5d5728866/studio-editor-continuation/`.

## Studio handoff reconciliation and mixed-list variable protection — Codex local checkpoint — 26 November 2026

Source **`1a3a54740e68fdc5f1602deb52550e0d53d7ad88`**, branch `codex/studio-handoff-verification`, worktree `C:/Users/dalep/.codex/worktrees/guided-variable-values/CloudForge-Code`, from merged main `df2168b7270`. Inspected Claude's current Studio and reconciled the canonical continuation so implemented mixed lists/object paths/Miro controls/PR #6 are not recreated. Installed testing found list-only variable usage missing from rename/delete protection; `variableUses()` now includes mixed-list variable entries. Regression failed before/passed after; **233/233 Studio tests**, TypeScript, staged media build, strict targeted lint and **22/22 installed editor checks** passed. Checks cover list/variable Undo, additional Terraform review/preservation, guarded fixture-only save and refresh. Claude's layout/rendering remains unchanged. [Exact evidence and remaining work](extensions/cloudforge/studio/research/installed-provider-verification.md#studio-editor-continuation-after-claudes-merged-passes--26-november-2026); continue from the [single canonical Studio handoff](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md). Local/unmerged; no installer or cloud operation. Other local feature branches remain separate.

## Miro Wrap in Frame, Fit Frame to Contents, Sticky-Note Tab Clustering, Frame Toolbar Z-Index Fix & Bundled View SVG Export — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `4ad76453b2b`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - **Miro Wrap in Frame & Fit Frame to Contents** ([canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [SelectionControls.tsx](extensions/cloudforge/studio/src/SelectionControls.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)):
    - Added `frameSelection` (`Ctrl+Alt+F` / **Wrap in frame**) wrapping any selected unlocked elements in a padded frame behind them with `members` bound in **1 atomic Undo/Redo step**.
    - Added `fitFrame` (**Fit frame to contents** on selected unlocked frames) tightening a frame around its members (or visually enclosed elements if empty) in **1 atomic Undo/Redo step** (0 history steps if already fitted).
    - Fixed a React Flow `<NodeToolbar>` z-index bug in [SelectionAnchor.tsx](extensions/cloudforge/studio/src/SelectionAnchor.tsx) (`style={{ zIndex: 30 }}`) where selecting a frame (`zIndex = -100`) pushed its floating toolbar behind `.react-flow__pane` so buttons could not be clicked.
  - **Miro Rapid Sticky-Note Cluster Authoring (`Tab` / `Shift+Tab`)** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)):
    - Pressing `Tab` on a selected sticky note spawns a matching sticky note `+24px` to the right; `Shift+Tab` spawns one `+24px` below (**1 atomic Undo step**).
  - **Bundled View Portable SVG/PNG Export** ([technicalGraphExport.ts](extensions/cloudforge/studio/src/technicalGraphExport.ts), [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx)):
    - Added `bundledGraphSvg()` so **Save image → SVG / PNG** in **Bundled** view exports the actual radial hierarchical edge-bundling diagram with colour-preserving Scope Spotlight dimming (`opacity="0.22"` on outside leaves, `opacity="0.08"` on outside curves; zero grayscale). All five Technical Graph layouts now export their true view.
  - **Tests:** added unit coverage in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts) and [technicalGraph.test.ts](extensions/cloudforge/studio/src/technicalGraph.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **237/237** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS** (0 errors/warnings), and real Windows Edge (`--channel=msedge`): live `Tab` / `Shift+Tab` sticky-note clustering, `Select similar` → `Ctrl+Alt+F` Wrap in frame, clicking `More` on the selected frame (`Fit frame to contents` visible, proving toolbar z-index fix), 1-step Undo, and Bundled View Spotlight SVG export (`18.2 KB`) **PASS** (0 browser errors).

## Miro smart spacing handles, Tidy Up, Copy/Paste Style, Smart Duplicate, Select Similar & Network View SVG Export — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `0973f8940d3`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - **Miro-style equalize spacing, Tidy Up & Flip** ([selectionGeometry.ts](extensions/cloudforge/studio/src/selectionGeometry.ts), [SelectionResizeHandle.tsx](extensions/cloudforge/studio/src/SelectionResizeHandle.tsx), [SelectionControls.tsx](extensions/cloudforge/studio/src/SelectionControls.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)):
    - Added `'tidy'`, `'flip-h'`, and `'flip-v'` layouts in `layoutSelection()` (auto-detecting 1D rows, 1D columns, or 2D multi-row grids with uniform `24px` gaps) plus a floating Miro **Tidy up** button (`.selection-tidy-button`) on multi-selections and `Align` menu options.
    - Added `detectSpacingLayout()` and `applyUniformSpacing()` powering live draggable pink **gap handles** (`.selection-spacing-handle`) between adjacent columns/rows of any multi-selection, with ghost preview outlines, a live `px` badge (`.selection-spacing-badge`), arrow-key adjustment, `Escape` cancel, and **1 atomic Undo/Redo step**.
  - **Additional Miro canvas workflow features** ([DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [SelectionControls.tsx](extensions/cloudforge/studio/src/SelectionControls.tsx)):
    - **Copy style / Paste style (`Ctrl+Alt+C` / `Ctrl+Alt+V`)** across drawings/notes/shapes/text (1 atomic Undo step).
    - **Smart Duplicate step-and-repeat (`Ctrl+D`):** remembers the move delta after `Ctrl+D` or `Alt+Drag` so subsequent `Ctrl+D` presses stamp elements evenly along the same vector.
    - **Select similar** in the context & More menus (selects all elements of matching board kind or cloud resource type).
    - Fixed an `autoFit` `requestAnimationFrame` race condition in [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx) where a queued fit could override a user's zoom change right after closing a side panel.
  - **True Network View SVG/PNG Export** ([technicalGraphExport.ts](extensions/cloudforge/studio/src/technicalGraphExport.ts), [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx)):
    - Added `networkGraphSvg()` exporting the live force-directed Network graph (preserving user-dragged positions, gradual node sizing, sleek `1.6px`–`2.6px` rings, cluster hulls, membership links, issue badges, and colour-preserving Scope Spotlight opacity dimming — zero grayscale).
  - **Tests:** added unit coverage in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts) and [technicalGraph.test.ts](extensions/cloudforge/studio/src/technicalGraph.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **235/235** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS** (0 errors/warnings), and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS** (`1360×860` & `1024×768`, light & dark) + live Miro Smart Duplicate / Copy-Paste Style / Select Similar / Tidy Up / draggable spacing handles (`24px → 89px → Undo 24px`) & Network View Spotlight SVG export **PASS** (0 browser errors).

## Technical Graph `WhyPanel` shortest dependency path tracer & spotlight-aware SVG/PNG export — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `df2168b7270`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - Added an interactive, collapsible **Trace path to…** dependency path tracer inside Technical Graph `WhyPanel` ([TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx), [technical-graph.css](extensions/cloudforge/studio/src/technical-graph.css)), backed by `shortestSnapshotPath()` in `technicalGraphPatterns.ts`:
    - Collapsed by default inside `<details className="tg-why-pathfind">` (canvas-first: zero persistent chrome).
    - Checks both directions (`selected → target` and `target → selected`), displays the hop-by-hop chain with clickable resource links, relationship category, and Terraform field/expression provenance (or reports honestly when no directed dependency path exists).
    - Highlights traced path nodes and edges live across **Layers / Scopes / Tree** (React Flow), **Network** (`ForceGraph`), and **Bundled** (`BundledGraph`) using pure view-local state (zero architecture mutations, zero Undo steps).
  - Wired optional `spotlight?: ReadonlySet<string>` into `technicalGraphSvg()` ([technicalGraphExport.ts](extensions/cloudforge/studio/src/technicalGraphExport.ts), [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx)) so SVG/PNG exports taken with an active Scope Spotlight preserve icon/ring colour with soft opacity dimming (`opacity="0.22"` on outside cards, `opacity="0.12"` on outside edges; zero `grayscale` filters), matching the live canvas.
  - Added unit coverage in [technicalGraph.test.ts](extensions/cloudforge/studio/src/technicalGraph.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **233/233** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS** (0 errors/warnings), and real Windows Edge (`--channel=msedge`): `technical-view-verify.mjs` **64/64 PASS** + live `WhyPanel` bidirectional path tracer (Layers + Network highlights, clickable hop navigation, clear, 0 Undo steps) and spotlight SVG export check **PASS** (0 browser errors).

## Miro-style Alt+Drag clone & compact 1024px selection toolbar fix — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `e58ba69c4dd`, owner Antigravity. Zero overlap with unmerged Claude branches (`2dm0k0`, `ksv8z9`) or Rust.
- **Scope:**
  - Extended `duplicate` in [canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts) and `remapEndpoint()` in [connectionEndpoints.ts](extensions/cloudforge/studio/src/connectionEndpoints.ts) with independent `(offset, offsetY)` deltas so cloned elements, loose endpoints, and bent waypoints land at the exact drag drop point.
  - Added **Alt+Drag clone** in [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx): holding `Alt` while dragging any unlocked element or multi-selection clones it cleanly at the drop location while keeping originals untouched in place, generating unique Terraform identifiers and recording 1 atomic Undo/Redo step.
  - Fixed a `1024×768` floating selection-toolbar overlap regression in [styles.css](extensions/cloudforge/studio/src/styles.css) by tightening `.selection-anchor .selection-controls` button/caption padding so the toolbar stays compact without obscuring nearby elements.
  - Added unit coverage in [model.test.ts](extensions/cloudforge/studio/src/model.test.ts).
- **Fresh verification (26 November 2026):** Studio `tsc --noEmit` **PASS**, **232/232** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS**, and real Windows Edge (`--channel=msedge`): `whiteboard-controls-verify.mjs` **20/20 PASS** + `Alt+Drag` clone & 1-step Undo **PASS** (0 browser errors).

## Draggable connector bend waypoints & packaged CloudForge upgrade (`48d529c9557`) — 26 November 2026

- **Packaged & installed Windows upgrade (`48d529c9557`):**
  - **Staged installer:** `Z:/CFStage/CloudForgeSetup-x64-48d529c9557.exe` (`331,848,512` bytes, SHA-256 `918235a17de6c8de90ccc23a68f3ee2d79105af775648e041888c0d919c89416`) built from clean detached checkout `Z:/CFStage/Code` at desktop commit `48d529c95579b144a1c5fc6836982967a5830772`.
  - **Bundled Rust service:** commit `68cbe03e5425fa0d55db9cd7144a1178ef38fe77` (includes Windows MAX_PATH mirror fix, Stage 12 hardening, and PR #1 Get Ready / registry / bundle support), protocol `1`, `x64`, `6,622,208` bytes, SHA-256 `20ffe53c7c30f140a1016c6f04aa485055d461584a6e35f0e4ef1b4db50dae87` (`ServiceSigned: false`).
  - **Bundled built-in extensions:** `AykutSarac.jsoncrack-vscode@5.1.0` (SHA-256 `7c7bb618e8e7834b9674953206d1e44a1fcb94c10676e2c4ab97121342134753`), `ms-vscode.js-debug@1.140.1` (SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`), and `extensions/cloudforge` (including PR #4 4-port connectors & Scope Spotlight, PR #5 startup screen / Providers view / Get Ready / `.cloudforge.zip` bundles, colour-preserving Scope Spotlight, mixed-list HCL hydration, Technical Graph provenance + module drill-down, mirror extraction prefill, and gradual Network node sizing).
  - **Installed verification:** silently upgraded `%LOCALAPPDATA%\Programs\CloudForge\CloudForge.exe`; verified `product.json` (`nameLong: "CloudForge"`, `commit: "48d529c95579b144a1c5fc6836982967a5830772"`), passed `node build/cloudforge/serviceArtifact.ts --verify` with all flags pinned, verified `AykutSarac.jsoncrack-vscode@5.1.0` and all CloudForge extension / Studio / provider-form bundles.
- **Next feature implemented & pushed atop `48d529c9557` (Miro designer backlog — Draggable connector bend / waypoint midpoint handles):**
  - Added optional `waypoint?: Position` on `DesignConnection` with strict finite validation, rounding, and clean reset in [model.ts](extensions/cloudforge/studio/src/model.ts) and duplicate offset preservation in [canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts).
  - Updated shared `connectionPath()` in [connectionGeometry.ts](extensions/cloudforge/studio/src/connectionGeometry.ts) so elbow (rounded 90° Z/U detours), curve (quadratic Bezier passing through `waypoint` at `t=0.5`), and straight connectors share one geometry across live canvas (`DesignEdge` & `ConnectionOverlays`) and SVG/PNG/PDF export.
  - Added the diamond midpoint drag handle (`Drag to bend connection route`) in [ConnectionOverlays.tsx](extensions/cloudforge/studio/src/ConnectionOverlays.tsx) + [styles.css](extensions/cloudforge/studio/src/styles.css) with live drag preview, 1-step Undo/Redo on release, `Escape` cancel, arrow-key nudging, and double-click / `Backspace` / `Delete` / `0` reset to auto-route.
  - Added unit tests in [connectionEndpoints.test.ts](extensions/cloudforge/studio/src/connectionEndpoints.test.ts).
- **Fresh verification (26 November 2026):**
  - Studio `tsc --noEmit`: **PASS**; Studio unit tests: **231/231 PASS** (0 skipped); Studio `build` + `esbuild.webview.mts`: **PASS**
  - Extension unit tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **125/125 PASS**; OpenVSX pin tests: **4/4 PASS**
  - `build/oxlint.ts` + `build/hygiene.ts` on `connectionGeometry.ts` & `connectionEndpoints.test.ts`: **PASS** (0 errors/warnings)
  - Real Windows Edge (`--channel=msedge`): `loose-connectors-verify.mjs` **16/16 PASS** + midpoint bend drag / double-click reset / 1-step Undo check **PASS** (0 browser errors).

## Network view gradual node sizing & sleek border polish — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `e14d0b22b1a`, owner Antigravity.
- **Scope:**
  - Replaced the front-loaded `Math.log1p(d) / Math.log1p(max)` radius curve in [technicalGraphForce.ts](extensions/cloudforge/studio/src/technicalGraphForce.ts) with a gradual convex degree ramp `(d / max(maxDegree, 6))^1.35` so 0- and 1-connection leaves stay compact, each extra connection steps up smoothly, small graphs don't balloon 1-link nodes into hubs, and major hubs (e.g. Resource Groups) stand out clearly.
  - Added subtle proportional ring stroke (`1.6px` → `2.6px` max), gradual label sizing (`10.5px` → `15px`), a 3-dot gradual legend key, and a `WhyPanel` header wrap fix for long Terraform addresses in [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx) and [technical-graph.css](extensions/cloudforge/studio/src/technical-graph.css).
  - Added unit coverage in [technicalGraph.test.ts](extensions/cloudforge/studio/src/technicalGraph.test.ts).
- **Fresh verification:** Studio `tsc --noEmit` **PASS**, **230/230** Studio unit tests PASS (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, `oxlint` & `hygiene` **PASS** (0 errors/warnings), Windows Edge `technical-view-verify.mjs` **64/64 PASS** (0 browser errors), and visual screenshot review across 9-resource cluster and 27-resource hub-spoke (light & dark).

## JSON Crack graph viewer — merged to main via fXrazor/cloudforge-code#2 — 25 November 2026

Dale asked to bundle [JSON Crack](https://github.com/AykutSarac/jsoncrack.com/tree/main/apps/vscode) (`AykutSarac.jsoncrack-vscode`, MIT, fully offline; adds a graph button to the editor title on `.json` files and "Open with JSON Crack" on a selection). It ships as a built-in VSIX the same way as the JavaScript Debugger. The cloud container cannot reach Open VSX, so the hash is **not pinned yet**: run `node build/cloudforge/pinOpenVsx.ts` once on Windows (it picks the newest Open VSX version, checks engine `<=` this build, manifest id/version, MIT licence and licence file, saves `.build/cloudforge/AykutSarac.jsoncrack-vscode.<v>.vsix` and writes the `product.json` entry), then commit `product.json`. `package-win32-x64.ps1` re-downloads the pinned archive when missing, checks the SHA-256, checks the packaged extension's MIT licence, prints `JsonCrackSha256`, and only warns if the entry is absent. Tests: `cd build && node --test lib/test/cloudforgePinOpenVsx.test.ts` 4/4. Not run: the script against Open VSX, PowerShell changes, packaging.

## Template Library: extension adapters, Checkpoint 2, Phase 3 mock-up — Claude — 26 November 2026

Branch `claude/project-thread-2dm0k0`. `184b2a6b`: `extensions/cloudforge/src/templates/model.ts` strict parsers and `createTemplateClient` (list, details, compatibility, sources, importFile, remove) over `_cloudforge.callService`; invalid ids never reach the service and a reply that breaks the contract becomes SERVICE_ERROR; `test/templateLibraryModel.test.ts` 6/6 (`node --experimental-strip-types --no-warnings --test`). Checkpoint 2 approved by Dale (formats and methods locked; Dale creates `fXrazor/cloudforge-templates`). CloudForge `0d8a24d`, `cc7536e` add an interop fixture; the templates repo scaffold is in project files `template-library/cloudforge-templates-repo/` waiting for the repo to exist. **Phase 3 (UI) has not started:** per the spec it waits for Checkpoint 3, Dale's review of the clickable mock-up https://claude.ai/artifact/FfBc9j3xYDSaHtMJ1S3Usu (copy in project files `template-library/template-library-mockup.html`). The mock-up uses the 12 real built-ins and a project locked to AzureRM 5.14.0, and lists six questions with recommendations (library as editor tab with optional sidebar, generated previews, raise hub-spoke/AKS to `~> 5.14` as 1.1.0, one card per id with the higher version winning, new `<name>.tf` file on clashes, Kubernetes chip). **Not run:** Electron-main suite, core compile. **Next:** after Checkpoint 3, build the Templates view and Library editor in `extensions/cloudforge` on top of `createTemplateClient`.

## Template Library Phase 2, slice 3 + AI agent awareness — Claude — 26 November 2026

Branch `claude/project-thread-2dm0k0`. **AI agent:** the CloudForge MCP server (used by VS Code Agent View, Codex CLI, Claude Code) now knows about templates: tools `cloudforge_list_templates`, `cloudforge_get_template` (provider compatibility against the granted architecture's constraints and lock file, plus file/address/variable/output clashes) and `cloudforge_scaffold_from_template` (pending proposal only; refuses unsafe templates and clashes), resource `cloudforge://docs/templates`, guide topic `templates`, prompt `build-from-cloudforge-template`, and the server instructions + workflow skill tell agents to look in the Template Library before writing HCL from scratch (CloudForge `ad6cb4b`). **Rust:** Ed25519/minisign `index.json.sig` verification (`templates/index.rs`, `ed25519-dalek` added, official key list empty until Checkpoint 2, `5883f7e`); local store + `importTemplatePackageFile`, `removeCachedTemplate`, `listTemplateSources` (`b64b58c`). **Code OSS (this commit):** the 3 new methods allowlisted and validated; `importTemplatePackageFile` takes its path only from a new Electron-main picker (`pickTemplatePackage`), UNC refused; tests added. Still no UI. Verified: Rust 47/47 scratch tests, windows-gnu clippy clean, channel harness. **Not run:** Windows `cargo test -p cloudforge-service` (incl. `stage12_learning_mcp`, which now expects 11 tools / 4 resources / 3 prompts), Electron-main suite. **Next:** extension adapters + Template Library UI, then Checkpoint 2 (create `cloudforge-templates`, signing key, online catalogue fetch).

## Template Library Phase 2, slices 1–2 — Claude — 26 November 2026

Checkpoint 1 approved by Dale with every Appendix B recommendation (decisions table in the spec). Branch `claude/project-thread-2dm0k0` (merged with main). **Rust (CloudForge `a589f6f`, `add6a40`):** new `service/src/templates/` (stored-only ZIP reader, manifest validation, HCL safety scan, provider compatibility, package opener, 12 built-in templates incl. the 6 `topologies.rs` blueprints, RPCs `listTemplates`, `getTemplateDetails`, `checkTemplateCompatibility`), JSON Schemas + example package in `docs/protocol/schemas/templates/`. **Code OSS (this commit):** the 3 methods (plus missing `downloadProviderPackage`/`listProviderVersions` in the type union) are allowlisted and validated in `cloudForgeServiceChannel.ts` (test "validates Template Library params"), and forwarded by the workbench bridge (`listTemplates`/`getTemplateDetails` as catalogue methods, `checkTemplateCompatibility` architecture-scoped). No UI yet. Verified: Rust 38/38 pure tests in a scratch crate, windows-gnu clippy `-D warnings` clean, schema examples valid, channel validation via an esbuild harness. **Not run:** `cargo test -p cloudforge-service templates` on Windows, Electron-main test suite, core compile. **Next:** remote catalogue fetch/cache + Ed25519 index signing, `downloadTemplatePackage`/`importTemplatePackageFile`/`removeCachedTemplate`/`listTemplateSources`, extension adapters, then Checkpoint 2 (schemas, contracts, create `cloudforge-templates` repo).

## Template & Architecture Library specification — Claude — 26 November 2026

Branch `claude/project-thread-2dm0k0` (from `claude/project-thread-8qd376` `83d07623`), **spec only, no application code**, awaiting Dale's approval at Checkpoint 1. Spec: [docs/cloudforge/CLOUD-FORGE-TEMPLATE-LIBRARY-SPECIFICATION.md](docs/cloudforge/CLOUD-FORGE-TEMPLATE-LIBRARY-SPECIFICATION.md). Key findings: five unconnected template sources exist (`src/canvas/templateLibrary.ts` 6 templates, unreachable from UI; `src/canvas/patterns.ts` dead code; Rust `service/src/topologies.rs` 5 blueprints on AzureRM `~> 4.0`; Studio Templates tab with 2 fixture samples, which is what Add Architecture › From a template opens today; `workflowTemplate.ts`). Recommendation: hybrid built-in + separate `cloudforge-templates` repo (not created), package format extends `.cloudforge.zip`, HCL authoritative with layout keyed by Terraform address, Rust owns fetch/extract/validate/write, import via planner + existing focused-save batch. Graphify 0.9.111 run on both repos (reports in project files `template-library/graphify/`). **Next action:** Dale answers Appendix B questions and approves Checkpoint 1; then Phase 2 starts after `claude/project-thread-8qd376` is merged.

## Startup screen and CloudForge startup sequence — Claude — 26 November 2026

Branch `claude/project-thread-8qd376`, merged to main via fXrazor/cloudforge-code#5. Follows CloudForge `branding-assets.md`. **Window startup screen:** `src/vs/code/electron-browser/workbench/cloudForgeStartupScreen.ts`, called from `workbench.ts` right after the parts splash. It is added invisible and fades in only if the workbench is still loading after 400 ms; the parts splash contribution (`workbench/contrib/splash/browser/partsSplash.ts`) dispatches `cloudforge-dismiss` on it when the main container lays out, so it never waits for extensions. Light theme uses Dale's artwork (`media/cloudforge-splash-light.webp`, 1152×648, 39 KB from `assets/branding/splash-light.png`); dark uses the built-in dark surface; high contrast uses system colours. Lower-left matte panel: mark, name, live status ("Loading the workbench…", "Restoring your layout…"), indeterminate bar (static with reduced motion). After 20 s it says "This is taking longer than usual" with **Continue to the window**. Skipped for extension tests and the smoke-test driver. Images ship via `build/next/resources.ts` (`media/cloudforge-*.{png,webp}`). Strings are not localized yet (bootstrap has no nls). **In-app sequence:** `extensions/cloudforge/src/startup/{startupSequence,startupStatus}.ts`, run at the end of `activate`: (1) start the service and open the project (done as soon as the last architecture is on screen), (2) load provider schemas and resource-library types into the existing caches, (3) check this architecture's providers (raises the Get Ready prompt). Status bar shows `CloudForge: <step> (n/3)` with a spinner, a tooltip of every step with timings, then "CloudForge ready" for 5 s, or a warning that stays until clicked. **CloudForge: Show Startup Log** opens the `CloudForge Startup` output with per-step timings. Setting `cloudforge.startup.preload` (default on) turns steps 2–3 off. Nothing downloads or reaches the network. Verified: standalone tsc of the screen module, Playwright screenshots (light/dark/HC/narrow/slow), extension tsc clean, 125/125 extension tests. Not run: core `gulp compile`/eslint (no root node_modules here), real Windows cold/warm launch timing. Dale accepted this design for now and may redesign the screen and the startup log later.

## Get Ready: providers, offline init and plan in one step — Claude — 26 November 2026

Branch `claude/project-thread-8qd376`, merged to main via fXrazor/cloudforge-code#5. New command **Get Ready** (`cloudforge.getReady`, rocket icon on the Providers view title and the In This Project header). It reads the provider report, stops on a version conflict, then builds one plan shown in a modal: download locked-but-missing versions; for providers with no lock entry (older projects) pick the newest registry release that fits the `required_providers` constraint (`newestMatchingVersion` / `versionMatchesConstraint` in `src/providers/model.ts`, same rules as the Rust `Constraint::matches`; falls back to downloaded versions when offline); extract schemas; run offline init, asking the service to create `.terraform.lock.hcl` only when none exists (new `createLockFile` param); reload the graph; run the credential-free plan (or **Without Plan**). The auto-detect prompt now covers unlocked providers and its main button is Get Ready; Add Architecture › From bundle offers Get Ready too. Dependency adapter now carries the combined constraint (`CanvasProviderDependency.constraint`), shown on unlocked rows. Broker: `runEngineInitOffline` validator accepts boolean `createLockFile` (test added, not run here). Rust: CloudForge repo, same branch. Verified: extension tsc clean, 122/122 extension tests, Rust cross-target clippy clean. Not run: Windows/installed Workbench, a real init.

## Add Architecture flow and new architecture from a bundle — Claude — 26 November 2026

Branch `claude/project-thread-8qd376`, merged to main via fXrazor/cloudforge-code#5. One **Add Architecture…** command (`cloudforge.addArchitecture`) replaces the separate create/import entry points: a single quick pick with **Start** (blank, from template), **Bring in existing Terraform** (folder in this project, clone a Git repository) and **Portable** (from a `.cloudforge.zip` bundle). Projects view title button, gallery button/empty state and the empty-project welcome all point at it. **From bundle** (`cloudforge.addArchitectureFromBundle`, also takes a Uri) reads the zip in the extension (`src/project/projectBundle.ts`, Node zlib/crypto, size/entry/path limits, SHA-256 manifest check; a changed `architecture.json` or `terraform/*` is refused), asks for a name, and creates the architecture through Rust `createArchitecture` with the bundle's top-level `.tf`/`.tf.json`/`.tfvars` as starter files (max 16; nested files are reported as skipped). No extension-side file writes. The canvas then receives the bundled model via the new `applyBundleLayout` webview message (`canvasPanel.seedBundleLayout`, flushed after the first `graph`), and Studio `applyBundleLayout` (studio `projectBundle.ts`) lands positions, sizes, labels, nesting, drawings, groups and design connectors on the graph resources by id, then Terraform address, then unique identifier, as one `applyContent` edit. After creation a message offers **Check Providers**. Rust side: `valid_starter_name` accepts `.tfvars` (CloudForge repo, same branch). Tests: `test/projectBundleImport.test.ts` (3), Studio layout test. Verified: extension tsc clean, 119/119 extension tests, Studio check + 228/228 tests + build, Rust cross-target clippy clean. Not run: Windows/installed Workbench.

## Providers view (side bar) — Claude — 26 November 2026

Branch `claude/project-thread-8qd376`, merged to main via fXrazor/cloudforge-code#5. New activity-bar container **Providers** (`cloudforge.providers`, icon `resources/providers-activity.svg`), modelled on the Extensions view. **In This Project** joins the Rust dependency report, the offline mirror inventory and catalogue snapshots into one row per provider with a status (Schema ready, Downloaded · schema not extracted, Not downloaded, Version not locked, Version conflict) and one inline next step; the view badge counts rows needing attention. **Downloaded** groups mirror packages and imported schemas by provider and version (platforms, size, schema ready, used by this project) with Extract Schema, Remove and Show in Registry. Title actions: Download Provider Version, Refresh, Verify, Import Schema Snapshot File, Initialize Offline. Every action reuses the existing service-backed commands (`importMirrorPackage`, `extractMirrorSchema` now accept a preset key, eviction via `confirmAndEvictMirrorPackage`). Files: `extensions/cloudforge/src/providers/{model,providersView}.ts`, `test/providersView.test.ts`, wiring in `src/extension.ts`, `package.json`/`package.nls.json`. Verified: extension tsc clean, 113/113 extension Node tests. Not run: Windows/installed Workbench. Second pass: **Download** now calls the new Rust `downloadProviderPackage` (CloudForge repo, same branch name; engine `providers mirror` into the verified store) and extracts the windows_amd64 schema straight after; **Download Missing Providers** on the In This Project header fetches every locked-but-missing version; an **auto-detect** prompt offers the same once per architecture/revision. The manual `.zip` import stays as **Import Downloaded Provider .zip…**. Broker: `downloadProviderPackage` allowlisted in `cloudForgeServiceChannel.ts` (param validator, 610 s timeout) and `cloudForgeService.contribution.ts`; `-32012 REGISTRY_UNAVAILABLE` mapped in `cloudForgeService.ts`; validator test added to `cloudForgeServiceChannel.test.ts` (not run here). Third pass: **Browse Registry** section (curated groups: cloud platforms, containers, utility, services, plus Browse Another Provider… for any address) expands each provider into its registry versions from the new Rust `listProviderVersions` (cached 24 h, stale fallback offline). Download, Download Another Version… and the title-bar Download all use a version quick pick (latest, used by this project, downloaded) with a typed fallback offline. Broker allowlist/validator/test updated. The Add architecture flow followed (entry above). Design: project file `project-bundle/PROVIDERS-AND-ADD-FLOW-DESIGN.md`.

## Portable project bundle export/import — Claude — 26 November 2026

Branch `claude/project-thread-8qd376`, merged to main via fXrazor/cloudforge-code#5. Studio Export menu now has **Project bundle (.zip)** and **Import project bundle…**: one `.cloudforge.zip` with manifest + SHA-256 digests, the canvas model (`architecture.json`), the projected Terraform folder, variables and the SVG diagram. Hosted export uses the existing user Save dialog path (`exportArtifact` format `bundle`); hosted import only loads the model into the canvas, and `.tf` writes still go through Rust Save. Details, files and verification: [Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md#portable-project-bundle-cloudforgezip--claude-26-november-2026). Technical Graph work on `claude/project-thread-2irlth` is separate; this branch touches `App.tsx` only in two small blocks.

## Technical Graph service-edge field provenance & module drill-down (`requestModule`) — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, atop `origin/main` `a10ed3fb214`, owner Antigravity. Zero changes to Rust, protocol, `product.json`, or installed files.
- **Completed Technical Graph backlog items:**
  1. **Service-edge field provenance from `readResourceValues`:** added `extractSourceEdgeEvidence()` in [technicalGraph.ts](extensions/cloudforge/studio/src/technicalGraph.ts) and wired optional `fileValues` from [App.tsx](extensions/cloudforge/studio/src/App.tsx) into [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx) so `source-graph` edges promote generic no-expression service evidence to exact Terraform attribute paths and HCL expressions (including nested/repeated blocks), updating both `WhyPanel` evidence and card input port rows without false prefix matches or architecture mutations. Also fixed module cards to read both capitalised `Source` and lowercase `source` settings.
  2. **Technical Graph module drill-down (`requestModule`):** generalised `inspectModulePath(modulePath)` in [App.tsx](extensions/cloudforge/studio/src/App.tsx) (resetting inspections on new `graph` snapshots) and wired read-only `Module drill-down` inside `WhyPanel` in [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx) + [technical-graph.css](extensions/cloudforge/studio/src/technical-graph.css), displaying `status`, `sourceKind`, `source`, internal resource/link counts & addresses (`inspection.graph`), declared inputs (with `passed`/`required`/`sensitive` indicators), outputs, and clickable nested child module drill-down with breadcrumb navigation (zero Undo steps).
  3. **Tests:** added unit coverage in [technicalGraph.test.ts](extensions/cloudforge/studio/src/technicalGraph.test.ts) and ran hosted Windows Edge verification.
- **Fresh verification (26 November 2026):**
  - Studio `tsc --noEmit`: **PASS**; Studio unit tests: **219/219 PASS** (0 skipped); Studio `build` + `esbuild.webview.mts`: **PASS**
  - `build/oxlint.ts` (`technicalGraph.ts`, `technicalGraph.test.ts`): **0 errors / 0 warnings**; `build/hygiene.ts`: **PASS**
  - Real Windows Edge (`--channel=msedge`): `technical-view-verify.mjs` **64/64 PASS**, `hosted-refresh-verify.mjs` **20/20 PASS**, hosted provenance + module drill-down (`requestModule` + nested `module.subnets`) **PASS** — all with **0 browser errors** and **0 Undo steps**.
- **Remaining next actions:** stage a fresh desktop + Rust (`53539fd9d13e`) release build/manifest to verify native first import into an empty mirror, final removal/reclaimed bytes, active leases, and selected-package extraction end-to-end; continue installed variable/additional-Terraform/AWS/Google verification.

## Package-details schema prefill, colour-preserving Scope Spotlight & mixed-list HCL hydration — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review`, based on `origin/main` `532f839a3de` (includes Claude PR #4 4-port connectors, Miro edit bar, mixed list entries, and Scope Spotlight), owner Antigravity. Zero changes to Rust, protocol, `product.json`, or installed files.
- **Completed conflict-free handoff slices:**
  1. **Package-details extraction prefill fix** (closing the `HANDOFF.md` review item): added `resolveMirrorExtractTarget` in [providerMirror/model.ts](extensions/cloudforge/src/providerMirror/model.ts), updated `cloudforge.extractMirrorSchema(rawKey?)` and `offlineMirrorHost.runExtractSchema` in [extension.ts](extensions/cloudforge/src/extension.ts) so clicking **Extract Provider Schema…** inside Package Details extracts the exact selected `windows_amd64` package directly (rejecting non-Windows or missing targets cleanly instead of re-prompting with a second picker), and added unit coverage in [providerMirror.test.ts](extensions/cloudforge/test/providerMirror.test.ts).
  2. **Scope Spotlight colour-preserving dimming** (per Dale's explicit request): removed `filter: grayscale(1)` from `.tg-card.is-outside`, `.tg-bundle-leaf.is-outside`, `.tg-force-node.is-outside`, and `.tg-force-hull.is-outside` in [technical-graph.css](extensions/cloudforge/studio/src/technical-graph.css) so spotlighting a scope keeps full icon/ring colour with soft opacity dimming matching selected-resource highlighting; added a `getComputedStyle(el).filter === 'none'` regression assertion to [technical-view-verify.mjs](extensions/cloudforge/studio/scripts/technical-view-verify.mjs).
  3. **Mixed-list HCL code-apply & source hydration** (closing Claude PR #4's mixed-list code-editor gap and reducing opaque-source extras): added `parseMixedListHclValue` in [fieldBindings.ts](extensions/cloudforge/studio/src/fieldBindings.ts) and wired it into [additionalTerraform.ts](extensions/cloudforge/studio/src/additionalTerraform.ts), [terraformProjection.ts](extensions/cloudforge/studio/src/terraformProjection.ts), and [resourceValues.ts](extensions/cloudforge/studio/src/resourceValues.ts) so lists mixing resource references, variables (including object variable leaves), and string literals parse cleanly back into editable `resourceRefs[key] = { refs, items }` in both the resource Terraform editor and `readResourceValues` hydration while keeping complex expressions (e.g. `coalesce(...)`) safely in `terraformExtras`; added tests in [providerForms.test.ts](extensions/cloudforge/studio/src/providerForms.test.ts).
- **Fresh verification (26 November 2026):**
  - Studio `tsc --noEmit`: **PASS**; Studio unit tests: **218/218 PASS** (0 skipped); Studio `build` + `esbuild.webview.mts`: **PASS**
  - Extension `tsc --noEmit` + `esbuild.mts`: **PASS**; Extension Node tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **110/110 PASS** (0 skipped)
  - `build/oxlint.ts` on all 8 modified `.ts` files: **PASS** (0 errors, 0 warnings); `build/hygiene.ts`: **PASS**
  - Real Windows Edge verification (`--channel=msedge`): `technical-view-verify.mjs` **64/64 PASS** (with colour-preservation guard), `hosted-refresh-verify.mjs` **20/20 PASS**, `loose-connectors-verify.mjs` **16/16 PASS** — all with **0 browser errors**.
- **Remaining next actions:** stage a fresh desktop + Rust (`53539fd9d13e`) release build/manifest to verify native first import into an empty mirror, final removal/reclaimed bytes, active leases, and selected-package extraction end-to-end; continue installed variable/additional-Terraform/AWS/Google verification and Technical Graph module drill-down (`requestModule`) + service-edge field provenance.

## Studio pass 10 (Claude) — 26 November 2026

Miro-style connectors: Ctrl/Cmd free drop, Shift 45° steps, editable dependency lines (curve/straight/elbow, style, weight, colour, per line or all) and redesigned canvas menus, on `claude/project-thread-2irlth` (merged to main 26 November 2026). See "Studio pass 10" in the [Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).

## Studio pass 9 (Claude) — 26 November 2026

Object (nested) variables bound as `var.NAME.a.b`, readable field labels, On/Off toggles and a larger resource workspace, on `claude/project-thread-2irlth` (merged to main 26 November 2026). See "Studio pass 9" in the [Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).

## Technical Graph pass 8 (Claude) — 26 November 2026

Branch `claude/project-thread-2irlth`, merged to main 26 November 2026: scope spotlight, multi-cloud estate sample (126 resources), separated scope clusters, AWS/GCP core icons and a browser test view (`extensions/cloudforge/studio/scripts/build-test-view.mjs`). Details, checks and a test checklist are under "Technical Graph pass 8" in the [Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).

## Approved main merge and complete continuation handoff — 26 November 2026

Dale explicitly requested **push, merge and complete the handoff**, superseding the historical local-only/no-merge notes below for these checkpoints. Integration owner: Codex. Desktop main `4bb840d2718` is merged with installed verification `8b3d5dee698` and readiness repair `cb1c18465b7` in the owned `codex/provider-installed-verification` worktree. The installer upgrade record and all Technical Graph/design work are preserved. Resolve the final desktop integration SHA with `git log -1 --grep="Merge provider mirror workflow fixes"`; the push destination is `fXrazor/cloudforge-code` main and the retained feature branch.

**Rust is merged and pushed:** `fXrazor/cloudforge-backend` main and `codex/provider-mirror-long-paths` both resolve to **`53539fd9d13ec5177b7a3f4ef0aa15fae0b10f32`**, including repair `fb68db9…` and current main's engine-plan, variable-secret and state-summary hardening. The service worktree is `C:/Users/dalep/.codex/worktrees/provider-mirror-long-paths/CloudForge`; desktop worktree is `C:/Users/dalep/.codex/worktrees/release-readiness/CloudForge-Code`. Both repository boundaries remain separate; protocol is still 1.

**Fresh merged verification:** 52/52 Rust unit tests, 5/5 Stage 10 mirror integration tests, Clippy/formatting; 109/109 extension tests, extension and both runner TypeScript checks, extension bundle, targeted oxlint with warnings denied and whitespace checks. The authentic AzureRM ZIP passed 10/10 service checks against the exact merged Rust build. That debug verification executable has SHA-256 **`313d6be092318674d171a710e90146bb9909ddedc36dfe704b86c9818862c270`**; it is not a packaged release artifact. Evidence: ignored `studio/output/desktop-mirror-merged-53539fd/mirror-service-results.json` under the desktop extension. The earlier 12 UI assertions and 13 empty-mirror/editor assertions are inherited installed observations, not rerun by this merge.

**Continue here:** read the [canonical Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md) and [populated-mirror evidence](extensions/cloudforge/studio/research/populated-mirror-verification.md), then use fresh owned worktrees from both remote main branches. Build/stage a matching service release and exact manifest without replacing the user's installed files ad hoc. Verify native first import into an empty mirror, final removal/reclaimed bytes, active leases and selected-package schema extraction in a controlled staged desktop. Then finish installed variables/additional Terraform, live schema-import/render states, and AWS/Google samples. The generic publish-error wording and lost package-details extraction prefill remain review items. No installer upgrade, provider execution or cloud plan/apply was performed during this merge/handoff. Preserve the current installed `930b9d7af51` / service `f6ccff1…` upgrade record below as its own historical proof.

## Populated mirror repairs and real-archive proof — 26 November 2026

Codex continued the next phase in the existing isolated `codex/provider-installed-verification` worktree (base `8b3d5dee698`) and a separate Rust `codex/provider-mirror-long-paths` worktree. Two actual defects were found: Windows publication failed beyond MAX_PATH, fixed in Rust **`fb68db9fd4fb4fa07c32a81fade842343f24728a`**; and missing Linux packages hid otherwise-ready Windows initialization, fixed in this extension with separately validated platform readiness. Integration owner: Codex. [Exact sources, provenance, checks, limitations and next action](extensions/cloudforge/studio/research/populated-mirror-verification.md).

Fresh: **49/49 Rust unit**, **5/5 mirror integration**, **109/109 extension** tests, TypeScript/build, Clippy/oxlint, and **10/10 authentic-archive service checks** against the exact committed Rust build. **12 installed-manager UI assertions**, including the readiness regression and its corrected state, cover populated inventory/integrity, native removal review/cancel and pinned cleanup. Native first import after packaging the Rust fix, final removal, leases and extraction remain integration work; no installed app files or installer were changed. Engine discovery used version probes; no provider execution, initialization, plan/apply or cloud operation ran. Preserve all Technical Graph/design worktrees. Changes are local checkpoints; no new main merge/push is implied.

## Installed provider workflow proof — 26 November 2026

Dale explicitly resumed development after Antigravity's merge. Codex reused the isolated `C:/Users/dalep/.codex/worktrees/release-readiness/CloudForge-Code` worktree on `codex/provider-installed-verification`, from merged `930b9d7af51`. The new [installed verification runner and evidence](extensions/cloudforge/studio/research/installed-provider-verification.md) passed **13/13 real Workbench + packaged Rust checks**: locked VMSS source/nested forms, semantic Undo, no-write preview, guarded one-field save and refresh; native mirror empty inventory/integrity, zero quota, and missing-package readiness. Installed desktop `d8c253fd95b686bfd258b04429cdef70d2c59e4c` / service `f6ccff1af12a8c60911b8e9977f7127700d2df5c` protocol 1 were tested with this worktree's freshly bundled development extension/media. Packaged service SHA-256 matched its manifest. This is an installed **development-extension** integration proof, not a new product installer build.

Only the runner and documentation change. Production UI, Technical Graph worktrees, Rust/protocol and installed files remain untouched. Terraform writes targeted the disposable fixture. Initial startup used the default shared app storage despite a separate profile; the final run also isolates `--shared-data-dir`, confirmed in its startup log. Populated mirror import/removal/protection, live snapshot import/render checks, installed variables/additional Terraform, AWS/Google samples and remaining opaque-source hydration are explicit next actions in the linked evidence. The earlier stop/merge-only instruction below is historical; the latest continuation request authorizes this phase. No new main merge/push is inferred.
## Packaged CloudForge Installer Upgrade (`930b9d7af51`) — 26 November 2026

- **Staged installer:** `Z:/CFStage/CloudForgeSetup-x64-930b9d7af51.exe` (`329,087,007` bytes, SHA-256 `259ea68dae705aa127cd127a5794667b065cf039d661f9f27d8ddb68d27a1c83`) built from clean detached checkout `Z:/CFStage/Code` at desktop commit `930b9d7af51e2a4fdf814d9679e5fb74485b8e05`.
- **Bundled Rust service:** commit `f6ccff1af12a8c60911b8e9977f7127700d2df5c`, protocol `1`, `x64`, `4,847,104` bytes, SHA-256 `ee20be59e58febef29b01877ae117914605284ae94d69871ed89fdfa31ba35ba` (unsigned dev binary, `ServiceSigned: false`); bundled `ms-vscode.js-debug@1.140.1` VSIX SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`.
- **Included features since `d8c253fd95b`:** Claude PR #3 dedicated `TechnicalGraph.tsx` (Layers, Scopes, Tidy Tree, Bundled radial, Barnes-Hut Network force graph, Spread dial, cluster hulls, ghost inputs, Exposure lens, SVG/PNG export), Technical Graph Phases 1/2/4/5 (immutable contract, lenses, tracing, 5 cloud topology patterns, boundaries, `WhyPanel` evidence), Codex's 4,271 signed executable provider schemas (AzureRM 5.14.0, AWS 6.73.0, Google 8.10.0) with lock-aware selection & nested literal editor, Native Offline Provider-Package Manager (`CloudForge: Manage Offline Provider Packages…`) + truthful-state fixes, and hosted icon double-prefix 404 fix.
- **Installed upgrade verification:** silently upgraded `%LOCALAPPDATA%\Programs\CloudForge\CloudForge.exe`; verified `product.json` (`nameLong: "CloudForge"`, `commit: "930b9d7af51e2a4fdf814d9679e5fb74485b8e05"`), passed `node build/cloudforge/serviceArtifact.ts --verify` on the installed app directory, and verified installed `extension.js`, `studio.js`, `studio.css`, and all three signed provider-form JSON bundles (`azurerm`, `aws`, `google`).

## Offline Provider-Package Native Manager, Hosted Icon Bugfix & Windows Edge Verification — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review` (pushed to `origin/main` atop `fc7a6e675aa`, zero edits to `TechnicalGraph.tsx` / `technicalGraphForce.ts` / `technical-graph.css` so Claude's auto-resuming `claude/project-thread-2irlth` thread has zero overlap), owner Antigravity.
- **Offline Provider-Package Management Native QuickPick Manager (from [offline-provider-management-spec.md](docs/cloudforge/offline-provider-management-spec.md)):**
  - Added pure validated model & strict bounded response adapters in [providerMirror/model.ts](extensions/cloudforge/src/providerMirror/model.ts) + [providerMirror.test.ts](extensions/cloudforge/test/providerMirror.test.ts) (5 suites) and native Workbench QuickPick manager in [providerMirror/manager.ts](extensions/cloudforge/src/providerMirror/manager.ts), registered as **`CloudForge: Manage Offline Provider Packages…`** (`cloudforge.manageOfflineMirror`) in [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), and [package.nls.json](extensions/cloudforge/package.nls.json).
  - Fixed all 4 Stage 10B/10C truthful-state & eviction bugs across both the new hub and existing `evictMirrorPackage`, `verifyMirrorIntegrity`, and `planMirrorCleanup` commands:
    1. Rejects missing/malformed/inconsistent integrity counters (`{}` never reports 0 intact packages) and opens searchable issue rows.
    2. Never evicts on cleanup QuickPick row selection — enforces unified explicit modal `Remove Package` confirmation and validates `bytesReclaimed` without falling back to old inventory size.
    3. Preserves and separates **Eligible for Review**, **In Use (Active Lease)** (`protectedActive`), and **Pinned by Active Architecture** (`pinnedRequiringReview`) rows, rejects unsafe/overflowing MiB quotas while accepting `0`, and explicitly reports *"Quota cannot be reached with the current protections"* with exact shortfall when over quota.
    4. Distinguishes validated empty mirror vs invalid inventory and tracks session integrity staleness (`Not checked since change`) + scope/sourceRevision drift.
- **Hosted Icon Double-Prefix Fix & Real Windows Edge Proof:**
  - Running real Windows Edge browser verification caught a 404 on `assets/catalog-icons/catalog-icons/azure/azure-key-vaults.svg` in [serviceAdapter.ts](extensions/cloudforge/studio/src/serviceAdapter.ts) (`defaultIconFor()` prepended `catalog-icons/` a second time on already-prefixed signed-catalogue icon paths). Fixed in `serviceAdapter.ts`, added regression test in [serviceAdapter.test.ts](extensions/cloudforge/studio/src/serviceAdapter.test.ts), and added `<link rel="icon" href="data:,">` to [index.html](extensions/cloudforge/studio/index.html).
- **Fresh verification (26 November 2026):**
  - Studio `check` (`tsc --noEmit`): **PASS**; Studio `test`: **211/211 PASS** (0 skipped); Studio `build` + `esbuild.webview.mts`: **PASS**
  - Extension `tsc --noEmit` + `esbuild.mts`: **PASS**; Extension Node tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **108/108 PASS** (0 skipped)
  - `build/hygiene.ts` + `build/oxlint.ts` on all touched files: **PASS** (0 errors/warnings)
  - Real Windows Edge browser suites against merged `fc7a6e675aa` + icon fix: `technical-view-verify.mjs` **60/60 PASS** (zero browser errors), `hosted-refresh-verify.mjs` **20/20 PASS** (zero browser errors)

## Merged main checkpoint: Provider schemas (4,271) + Technical Graph Phases 1-5 — 26 November 2026

Completed Codex's requested merge of `codex/provider-editor-coverage` (`9cbd4e5902a`, signed executable AzureRM 5.14.0 / AWS 6.73.0 / Google 8.10.0 schemas, lock-aware selection, recursive nested literal editor, source hydration) into `origin/main` atop `04f0c8354af` (Claude PR #3 dedicated `TechnicalGraph.tsx` + Antigravity Phases 1-5), then fast-forwarded `codex/provider-editor-coverage` so Codex's worktree resumes clean with zero conflicts. Fresh merged verification: Studio `tsc --noEmit` **PASS**, **210/210** Studio Node tests (0 skipped), Studio `build` + `esbuild.webview.mts` **PASS**, extension `tsc --noEmit` **PASS**, **103/103** extension Node tests (0 skipped). Both handoff histories below are preserved in full.

## Provider editor merge checkpoint — 26 November 2026

Dale requested **merge, hand off and continue later** after the provider-schema continuation. This explicitly supersedes the earlier no-merge checkpoint note for this work. Integration owner Codex; implementation remains isolated on `codex/provider-editor-coverage` in `C:/Users/dalep/.codex/worktrees/release-readiness/CloudForge-Code`. Preserve the concurrent Technical Graph work on main and all other worktrees. Resolve the final merged checkpoint with `git log -1 -- extensions/cloudforge/studio/research/provider-form-coverage.md` and start successors from current `origin/main`.

The catalogue now uses **4,271 real resource types** from signed executable schemas: AzureRM 5.14.0 (1,109), AWS 6.73.0 (1,766), Google 8.10.0 (1,396). The old AWS 6.73.1 registry endpoint returned 404; no project lock was changed. Synthetic Google IAM documentation names are replaced in discovery by real policy/binding/member types. Exact lock-aware schema selection, typed nested member controls/read-only access, source block/expression hydration, shared Undo/review and spacing refinements supplement the earlier editor changes. [Current evidence and remaining gaps](extensions/cloudforge/studio/research/provider-form-coverage.md) replaces the original prose-only coverage assessment.

Use the copyable provider continuation at the top of the [single canonical Studio handoff](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md). Installed Workbench/service interaction and full extra-configuration/example validation remain unfinished. The isolated installed app was launched and stopped before those interactions were verified. No installer or installed files were changed. No cloud plan/apply ran. Finish only the merge/checkpoint in this chat; resume implementation later.

## Provider forms and detailed editor — 26 November 2026

Dale's missing-VMSS/spacing report and approved coordinated addition are implemented on `codex/provider-editor-coverage`, in the isolated `C:/Users/dalep/.codex/worktrees/release-readiness/CloudForge-Code` worktree from `1e0f8b87be3c95c21470b23bc5e31c0baf706d0a`; integration owner Codex. Resolve the checkpoint with `git log -1 -- extensions/cloudforge/studio/research/provider-form-coverage.md`. Current scope includes Studio forms/editor, recursive provider assets/importer, two extension schema adapters/tests and handoff/provenance. Other desktop/design-board/Rust worktrees, dependencies, service protocol and installers are untouched. This branch has not been merged or pushed; Dale cancelled the intervening merge/handoff request and asked to continue.

The editor loads recursive definitions for all **4,078** current palette resources, including VMSS required/NIC/IP/disk fields, timeouts, lists/maps and imported tuple/dynamic literals. Recursive service blocks, authoritative schema/HCL field types, computed-only output handling, label-adjacent accessible help and responsive spacing are corrected. Additional expressions/dynamic code reveal the existing resource code pane, preserve applied sparse configuration and share semantic Undo; explicit review and existing guarded save remain. No new persistent panel or second architecture exists.

Read the [canonical Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md) and [supporting research/implementation evidence](extensions/cloudforge/studio/research/provider-form-coverage.md) for verification, file ownership and exact next actions. The documentation capture is thorough but not complete provider semantic verification: **45 pages** have ambiguous/unmapped names; version applicability, lock-aware snapshot choice, nested JSON member metadata, existing opaque source hydration and installed integration remain explicit gaps. Latest source checks: **169/169 Studio**, **97/97 extension** tests and both TypeScript checks; preview/minified builds passed. Browser evidence is recorded in the canonical continuation. No engine/cloud operation or installed desktop/installer proof is claimed.

Final staged-build browser verification for the provider editor: **125/125 Edge checks** (85 editor, 20 technical graph isolation, 20 hosted refresh), zero console/page errors. Provenance digests, new documentation links/fences and whitespace passed. Installed desktop/service checks remain outstanding.

## Offline provider-package management spec — 26 November 2026

Dale selected **Offline provider-package management workflow**, then **Native QuickPick manager with guided steps**, as a separate handoff from design-board work. Integration owner Codex; branch `codex/offline-provider-management-spec`, isolated worktree `C:/Users/dalep/.codex/worktrees/release-readiness/CloudForge-Code`, source base `5b66f85cdba4564d2c4f8cf076714edcd0306785`. [Reviewable spec](docs/cloudforge/offline-provider-management-spec.md) and [evidence/ownership/continuation](docs/cloudforge/offline-provider-management-handoff.md) cover inventory, trusted-digest import, integrity results, cleanup protections and explicit removal review, readiness, schema extraction and offline init using the existing Stage 10B/10C service. Source review found unvalidated integrity-counter fallbacks, immediate cleanup eviction and omitted active-lease rows; these are documented findings, not fixed product code.

This pass changes only the two linked docs and this entry. `extensions/cloudforge/studio/**`, the Studio continuation, existing main/Claude worktrees, Rust/protocol, dependencies and installer outputs remain outside its ownership. Fresh Node 24.22.1 Stage 10 adapter selector: **1 passed, zero failed/skipped**; **13 relative links**, documentation whitespace/fences and three-file diff scope verified. The Studio, original desktop and Rust checkouts remained clean. No desktop/service build or installed smoke is claimed. Tempo issue/Docs/canvas/link tools were unavailable and plugin discovery found no Tempo connection; the requested clickable canvas and issue↔doc/canvas links remain outstanding, so this is not a completed spec-design-feature run. Exact next action: review the detailed native journeys, then create/link and visually review the native-component design artifacts in a capable session before implementation. Resolve this local documentation checkpoint with `git log -1 -- docs/cloudforge/offline-provider-management-spec.md`; no remote branch was pushed.

## Studio Technical Graph Rebuild — Phase 4 Topology Patterns & Phase 5 WhyPanel Evidence — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review` (integrated atop `origin/main` `c39a66477bc` including Claude's PR #3 dedicated `TechnicalGraph.tsx`), owner Antigravity.
- **Scope (conflict-free with Codex's active `codex/provider-editor-coverage` worktree — zero edits to `App.tsx`, `protocol.ts`, `liveSchema.ts`, `resourceValues.ts`, `CodePanel.tsx`, `ResourceFields.tsx`, `SchemaField.tsx`, `assets/*`, Rust, or installer scripts):**
  - Added [technicalGraphPatterns.ts](extensions/cloudforge/studio/src/technicalGraphPatterns.ts) + [technicalGraphPatterns.test.ts](extensions/cloudforge/studio/src/technicalGraphPatterns.test.ts): evidence-backed Phase 4 topology pattern detection (**Azure Hub-Spoke**, **AWS VPC Network**, **AWS Organizations Landing Zone**, **Managed Kubernetes AKS/EKS/GKE**, **GCP Regional vs Global HTTP LB Chains**) with positive & negative fixtures, honest multi-region/mixed-provider/module/Kubernetes-adapter boundary summaries (`summarizeGraphBoundaries`), and Phase 5 deterministic troubleshooting findings & bounded shortest-path provenance (`snapshotTroubleshootingFindings`, `shortestSnapshotPath`).
  - Integrated `patterns` and `boundaries` additively into [technicalGraph.ts](extensions/cloudforge/studio/src/technicalGraph.ts), and rendered detected topology patterns, clickable direct `Uses`/`Used by`/cycle peer links, deterministic evidence checks, and boundary chips cleanly inside `WhyPanel` in [TechnicalGraph.tsx](extensions/cloudforge/studio/src/TechnicalGraph.tsx) + [technical-graph.css](extensions/cloudforge/studio/src/technical-graph.css).
  - Updated `extensions/cloudforge/studio/package.json` `"test"` and [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).
- **Fresh verification (26 November 2026):**
  - Studio `check` (`tsc --noEmit`): **PASS**
  - Studio `test`: **198/198 PASS** (0 skipped; +4 Phase 4/5 suites atop Claude's merged 194/194)
  - Studio `build` + `node extensions/cloudforge/esbuild.webview.mts`: **PASS**
  - `node build/oxlint.ts` + `node --experimental-strip-types build/hygiene.ts` on all pure TS/CSS/JSON targets: **PASS** (0 warnings/errors)
  - Extension Node tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **97/97 PASS** (0 skipped)
- **Next action:** once Codex's `codex/provider-editor-coverage` lands on `main`, wire `readResourceValues` field-level provenance into `technicalGraph.ts` (promoting `source-graph` edges via `App.tsx`) and run Phase 6 Windows Edge + installed Code OSS save/refresh/Undo proof.

## Technical Graph UI passes 2–7 (Claude) — merged to main 26 November 2026 — read first

Branch `claude/project-thread-2irlth` merged to `main`. The Configuration view is now a dedicated `TechnicalGraph` with Layers, Scopes, Tree (horizontal tidy tree with folds), Bundled (radial edge bundling) and Network (force graph, icons, size by connections, Spread dial, cluster hulls, Barnes–Hut above 400 nodes) layouts; lenses incl. Exposure; plan/order/impact overlays; ghost inputs; SVG/PNG export; presentation persisted in `viewState.graph` (never `nodePositions`). Cards are editable (rename, form) but never movable. Studio 194/194 tests, technical-view verify 60/60. Detail and the next steps (wire Antigravity's Phase 1–2 contract/workflow/routing modules into the UI and drop the duplicates) are in `extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md`, "Technical Graph pass 7". Run `build/oxlint.ts`, `build/hygiene.ts` and the extension Node tests on Windows before the next installer build; they could not run in the cloud container.

## Technical Graph pass 2 (Claude) — 26 November 2026

Branch `claude/project-thread-2irlth`, pushed, not merged. Pass 2 finished the pass-1 queue:
- Rewrote the browser verify script (44/44 in Chromium).
- Removed the dead DesignCanvas technical mode and `technicalLayout.ts`.
- Graph presentation and pins now persist under `viewState.graph`, never `nodePositions`.
- Plan overlay flags dependents of a planned replace or destroy.
- Ghost cards for `var.`/`local.`/`data.` inputs.
- Exposure lens.
- SVG/PNG export of the graph.
- Module-call chips with planned changes folded in.
- Radial **Bundled** (edge-bundling) view, with no new dependency.

Studio has 175/175 tests passing. Details, files and the remaining queue (drift is blocked on Rust; cost chips; module drill-down) are in `extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md` under "Technical Graph pass 2".

## Technical Graph rebuild pass 1 (Claude) — 26 November 2026

Branch `claude/project-thread-2irlth` (from main `5b66f85c`). Studio now mounts a dedicated `TechnicalGraph` (separate React Flow instance, no project dispatch) in Configuration view. It has a frozen evidence-backed graph snapshot (`technicalGraph.ts`); Layers, Scopes and Ownership-tree layouts; schema-style field rows with stable ports; curved, orthogonal and straight routes; an animated selected trace; a Why panel; graph-only pins; and a narrow edit gate so cards can be renamed and opened for editing but never moved or reparented. 169/169 Studio tests pass. Full detail, gaps and the ordered next actions for Codex are in `extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md` under “Technical Graph rebuild, pass 1”. First next action: update `scripts/technical-view-verify.mjs` for the new DOM.
## Studio Technical Graph Rebuild — Phase 2 Background Logic & Routing — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review` (pushed to `origin/main` atop Phase 1 `e5fc572a702`), owner Antigravity.
- **Scope (conflict-free pure background logic — zero edits to `App.tsx`, `DesignCanvas.tsx`, `ResourceNode.tsx`, `RelationshipContext.tsx`, `model.ts`, `serviceAdapter.ts`, `liveSchema.ts`, `CodePanel.tsx`, CSS, Rust, or installer scripts):**
  - Extended [technicalGraphContract.ts](extensions/cloudforge/studio/src/technicalGraphContract.ts) with `TechnicalGraphLens`, `lens`, and `expandedNodeIds` in `TechnicalGraphPresentationState`.
  - Added [technicalGraphWorkflows.ts](extensions/cloudforge/studio/src/technicalGraphWorkflows.ts) + [technicalGraphWorkflows.test.ts](extensions/cloudforge/studio/src/technicalGraphWorkflows.test.ts): focused lenses (`all`, `dependencies`, `topology`, `runtime`, `observability`) with explicit arrow semantics, upstream/downstream neighborhood & multi-hop shortest-path tracing with per-hop provenance, contextual node inspection & deterministic troubleshooting findings (cycles, CLI errors, stale overlays, missing expected parents/attachments, unverified unknowns), and category-preserving high-degree edge aggregation.
  - Added [technicalGraphRouting.ts](extensions/cloudforge/studio/src/technicalGraphRouting.ts) + [technicalGraphRouting.test.ts](extensions/cloudforge/studio/src/technicalGraphRouting.test.ts): semantic zoom bands (`overview | standard | detailed`), bounded attachment-row & pill geometry tested across 1/2/6/50/200 attachments, world-space port anchors with overflow fallbacks, deterministic `curved` / `orthogonal` / `straight` SVG route computation, pairwise crossing counter, and route-style comparison benchmark helper.
  - Updated `extensions/cloudforge/studio/package.json` `"test"` and [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).
- **Fresh verification (26 November 2026):**
  - Studio `check` (`tsc --noEmit`): **PASS**
  - Studio `test`: **173/173 PASS** (0 skipped; +7 Phase 2 tests)
  - Studio `build` + `node extensions/cloudforge/esbuild.webview.mts`: **PASS**
  - `node build/oxlint.ts` + `node --experimental-strip-types build/hygiene.ts`: **PASS** (0 warnings/errors)
  - Extension Node tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **97/97 PASS** (0 skipped)
- **Next action:** once Claude's Graph View UI improvements merge to `main`, wire the Phase 1–2 contract, lens/trace/inspector, and port-routing modules into the UI and proceed to **Phase 3** (dedicated `TechnicalGraph` extraction & renderer benchmark).

## Studio Technical Graph Rebuild — Phase 1 — 26 November 2026

- **Worktree / branch / owner:** `E:/Orca/CloudForge-Code/dace`, branch `fxrazor/continue-project-handoff-review` (pushed to `origin/main` from base `cf455878505`), owner Antigravity.
- **Scope (purely additive — zero edits to `App.tsx`, `DesignCanvas.tsx`, `model.ts`, `serviceAdapter.ts`, `product.json`, Rust, or installer scripts):**
  - Added [technicalGraphContract.ts](extensions/cloudforge/studio/src/technicalGraphContract.ts) and [technicalGraphContract.test.ts](extensions/cloudforge/studio/src/technicalGraphContract.test.ts), wired into `extensions/cloudforge/studio/package.json` `"test"`, and updated [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).
  - Delivers the deeply immutable (`deepFreeze`) `TechnicalGraphProjection` contract (`projectionVersion: 1`), explicit HCL reference extraction over existing `FileResourceValues` payloads, structural ownership vs visual grouping separation, bounded peer-keyed `attachmentPorts` (`${nodeId}:${direction}:${field}:${peerNodeId}`) with overflow counts, `sourceRevision`-checked schema/lock/plan/validate overlays (flagging stale revisions and opaque/redacted/unreviewed/Kubernetes-manifest unknowns honestly), Tarjan SCC cycle detection, evidence-backed hub-spoke pattern projection, capability audit, and completely isolated `TechnicalGraphPresentationState` reducers that never mutate `Architecture`, `Resource.positions`, Terraform, Modified state, or project Undo.
- **Fresh verification (26 November 2026):**
  - Studio `check` (`tsc --noEmit`): **PASS**
  - Studio `test`: **166/166 PASS** (0 skipped; +6 Phase 1 tests)
  - Studio `build` + `node extensions/cloudforge/esbuild.webview.mts`: **PASS**
  - `node build/oxlint.ts` + `node --experimental-strip-types build/hygiene.ts`: **PASS**
  - Extension Node tests (`CLOUDFORGE_REPO=Z:/CloudForge-Backend`): **97/97 PASS** (0 skipped)
- **Next action:** **Phase 2 of the Technical Graph rebuild** — engineering inspection workflows (upstream/downstream path tracing, evidence & unknown disclosure, bounded attachment rows, route-style comparison) consuming `projectTechnicalGraph` without mutating the canonical model, before extracting the dedicated `TechnicalGraph` renderer in Phase 3.

## Current main integration and agent handoff — 25 November 2026

Dale explicitly authorized finishing this checkpoint and pushing the completed work to **main**. This integration combines main `e9a36e0e73fdf429a0ac1a0cc11474e32ac81e68` with the four Studio commits through `64c01b2b4c31e1f85f459577c0258273f97ca308`. Integration owner: Codex, branch `codex/studio-whiteboard-2`, existing isolated worktree `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`. Identify the final integration commit with `git log -1 -- extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md`; successors should start from the latest `origin/main` in their own worktrees.

**Pass this to another agent:** [the single canonical Studio continuation](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md#copy-this-prompt-to-a-successor-agent) contains a self-contained copyable prompt, current capability inventory, phased Technical Graph rebuild, file ownership, verification commands, open annotations and exact next action. Begin Phase 1 with the current source/schema/plan capability audit and an immutable graph projection contract. Preserve graph isolation: graph gestures/layout/pins must never change Architecture Design positions, parentage, Terraform or project history. The guarded cards/packing remain a prototype; the final graph renderer, D3 evaluation, curved routes, bounded attachment rows/ports and Miro handle follow-ups remain queued.

Main already contains source-value hydration, imported schemas, focused/three-way saves, Save All, source diagnostics/navigation, gallery/side-panel and plan-report support. Reuse them. The two merge conflicts preserve both handoff histories and combine provider identity/schema disclosure with imported-schema palette registration. Relative to main this checkpoint changes Studio, its research/tests and handoff documentation; it introduces no Rust source, service protocol, desktop/installer or dependency-version changes. Installed Workbench/service and installer proof are not claimed.

Fresh merged verification: Studio check/build and extension TypeScript passed; **160/160 Studio + 96/96 extension Node tests**, no skips; **92/92 Edge browser checks** (graph 20, annotations 16, hosted refresh 20, whiteboard 20, endpoints 16), zero console/page errors; **88/88** pinned research capture hashes matched. The canonical handoff records reproducible commands, scope and limits. Hosted refresh now correctly asserts that an external refresh preserves unsaved edits and the Modified badge.

All entries below are historical snapshots. In particular, older no-main-push instructions and claims that Claude's work is unmerged do not describe this integration. The user's latest main authorization applies to this checkpoint; do not force-push or merge unrelated open work.

## Technical Graph correction and master plan — read first

Dale clarified that Technical/Graph View is a derived, interactive representation of the project. Graph dragging, spacing or simulation must never write Architecture Design positions, parentage, configuration or project history. The earlier shared-delta prototype was wrong and has been removed. Graph authoring is now blocked at the canvas dispatch and UI boundaries; explicit shared project editors remain available. Existing design coordinates have not been reset or guessed back to a previous state.

The [canonical Studio master handoff](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md#master-handoff-technical-graph-rebuild--latest-user-correction-takes-precedence) defines six bounded rebuild phases, preliminary provider coverage, engineer workflows, D3/React Flow/compound-layout evaluation, graph-local pins, tasteful curved routing and exact acceptance criteria. Keep this one continuation file and preserve its wider backlog. D3 is a candidate, not an installed dependency. The latest React Flow annotation adds attachment-specific rows/ports, bounded expansion and density controls to Phases 2–3. Current cards/packing are a guarded experiment, not the approved final graph design.

Branch `codex/studio-whiteboard-2`, isolated worktree `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`, integration owner Codex. Fresh Phase 0 verification: Studio TypeScript/build, 149/149 Node tests and corrected Edge graph matrix 20/20 across both themes and two screen sizes, zero browser errors. The graph test attempts a large AKS drag and mutation shortcuts and verifies the entire project export is unchanged. Fresh whiteboard 20/20 and hosted refresh 20/20 also passed: 60 current browser checks in total. The canonical handoff records the exact next action and queues the new Miro copy-handle/perimeter-attachment annotations without replacing earlier backlog. No Rust/protocol, dependency or installed-product packaging changes; no main/Claude-branch push or PR merge.

## JSON Crack graph viewer — branch `claude/project-thread-jvga4j` — 25 November 2026

Dale asked to bundle [JSON Crack](https://github.com/AykutSarac/jsoncrack.com/tree/main/apps/vscode) (`AykutSarac.jsoncrack-vscode`, MIT, fully offline; adds a graph button to the editor title on `.json` files and "Open with JSON Crack" on a selection). It ships as a built-in VSIX the same way as the JavaScript Debugger. The cloud container cannot reach Open VSX, so the hash is **not pinned yet**: run `node build/cloudforge/pinOpenVsx.ts` once on Windows (it picks the newest Open VSX version, checks engine `<=` this build, manifest id/version, MIT licence and licence file, saves `.build/cloudforge/AykutSarac.jsoncrack-vscode.<v>.vsix` and writes the `product.json` entry), then commit `product.json`. `package-win32-x64.ps1` re-downloads the pinned archive when missing, checks the SHA-256, checks the packaged extension's MIT licence, prints `JsonCrackSha256`, and only warns if the entry is absent. Tests: `cd build && node --test lib/test/cloudforgePinOpenVsx.test.ts` 4/4. Not run: the script against Open VSX, PowerShell changes, packaging.

## Rust spec gap work — branch `claude/project-thread-ksv8z9` — 25 November 2026

Claude is working through the gaps between the Rust repo's `design.md` and what is built, in both repos on branch `claude/project-thread-ksv8z9` (not merged). The gap list, recommended order and verification table are in the Rust repo's [HANDOFF.md, "Spec gap review and Stage 10A"](https://github.com/fXrazor/cloudforge-backend/blob/claude/project-thread-ksv8z9/HANDOFF.md).

First slice here: **New Architecture** and **Use Template** now ask the Rust service (`createArchitecture`) to write `architectures/<name>/`, instead of the extension writing it with `workspace.fs`. Touched: `src/vs/code/electron-main/cloudForgeService{,Channel}.ts` (+ test), `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts`, `extensions/cloudforge/src/project/{controller,service}.ts`. Moving project-root `.tf` files into a new architecture is still extension-side. Not yet run: `cloudForgeServiceChannel.test.ts`, extension `tsc`/tests (run in `Z:\CloudForge-Code`). This branch avoids `studio/src` whiteboard files that Codex is changing on `codex/studio-whiteboard-2`.

Second slice: **Projects gallery** (`CloudForge: Browse Project Architectures`, also a button in the Projects view title). `extensions/cloudforge/src/project/{gallery,galleryHtml,galleryPanel}.ts` show one card per architecture with search, sort (name, last edited, most resources), New Architecture, Templates and Refresh. Card counts, providers and last-edited come from the Rust `summarizeArchitectures` method (broker-allowlisted, `workspaceId` only); the extension reads no files. Previews are a block sketch drawn from counts until saved canvas thumbnails exist. Tests: `node --experimental-strip-types --test test/projectGallery.test.ts` 4/4 pass in the container; a headless Chromium render of the Webview document confirmed search, open and text-only names. Still needs a Windows run with the rest of the branch.

Third slice: **clickable diagnostics** (Rust design.md "Clickable warnings and errors"). `studio/src/diagnostics.ts` adds `targets`, `sourceRevision` and `location` to `Diagnostic` plus `isStaleDiagnostic`; overlapping networks now point at both networks and their address-range fields. `projectHostDiagnostics` stamps each host finding with the revision it ran against and gives CLI findings their `filename`/`line`. `IssuesPanel` renders each finding as an `IssueEntry`: the card fits all targets on the canvas and opens the first field (`App.tsx` `revealIssue`), with extra buttons to jump to each target, **Open main.tf:12** for CLI findings, and a **Stale** tag with **Run checks again** when the source revision moved on or the target was deleted. Source lines open through a new webview message `openSourceLocation` → `canvasPanel` → `_cloudforge.openSourceLocation` (workbench), which re-reads the architecture at the finding's revision (so stale findings get `STALE_SOURCE`, shown as a notice) and only accepts a single `.tf`/`.tf.json` name inside the verified root; `_cloudforge.openSource` now shares `resolveArchitectureSource`. Studio `pnpm check` + 99/99 tests, extension `tsc -p` + 67/67 tests pass in the container. Not run: the workbench contribution (needs the full Code OSS build) and a live click-through.

Fourth slice: **imported-schema palette and form coverage**. On canvas ready (and after **Import Provider Schema**) the extension lists the newest imported snapshot per provider with `listCatalogueTypes` and posts `catalogueTypes`; Studio `catalogue.ts` (`registerServiceTypes`, `serviceOnlyEntries`) adds types the bundled catalogue lacks to the palette with a generic icon, labelled "Imported schema <version>" (`ResourceCatalogue.tsx` via `useSyncExternalStore`). `loadResourceSchema` also calls the Rust `getCatalogueCoverage` (Stage 10C, broker-allowlisted) and attaches `coverage` to the live form; `ResourceFields.tsx` shows "Full visual coverage · N schema paths" or a disclosure listing the paths that need HCL. Studio check + 100/100, extension tsc + 68/68 pass in the container.

Fifth slice: **focused, source-preserving canvas saves** (Dale chose "Focused patches in Rust"). The Studio save dialog still sends the canvas-generated file, but `extension.ts` `onPreviewDraftSave` now calls the Rust `previewFocusedSave` first. The service folds the draft into the file on disk (only changed values and blocks are rewritten; comments, fields the canvas does not show, `dynamic`/`lifecycle` blocks, BOM and CRLF are kept) and returns a `merge` summary; apply sends only the token (`applyFocusedSave`), so the merged text never crosses the bridge. If the file on disk does not parse (or an older broker/service rejects the method) it falls back to `previewDraftSave`. `DraftSaveDialog.tsx` shows the summary via `studio/src/draftSaveMerge.ts` (`describeMerge`). Broker allowlist + test, workbench scoping, `serviceAdapters.ts` `parseDraftSavePreview` (`merge`) updated. Studio tsc + 101/101, extension tsc + 68/68 pass in the container. Design: Rust `docs/superpowers/specs/2026-11-25-service-focused-save-design.md`.

Sixth slice: **canvas deletions and the Rust provider-schema check**. Saves now send `removeAddresses` (`serviceAdapter.ts` `removedSourceAddresses`): blocks in the target file that the host graph has but the canvas deleted, plus the old address of resources renamed on the canvas (superseded the same day: renames are now sent as `renames: [{ from, to }]` from `sourceChanges`, and the Rust service renames the block in place and appends a `moved` block). The Code tab (`CodePanel.tsx`, not the focused workspace copy) now builds a Rust `ResourceDraft` (`studio/src/resourceDraft.ts` `buildResourceDraft`: literals stay literals, references and `var.` bindings become expressions) once the live schema is loaded, posts `renderResourceDraft` (debounced 400 ms) → `canvasPanel` → `extension.ts` `onRenderResourceDraft` (newest matching snapshot) → Rust `renderResourceDraft`, and shows "N schema errors · checked against provider X" with the paths, plus the Rust-rendered HCL in a disclosure. Studio tsc + 103/103, extension tsc + 70/70 pass in the container. Not run: broker tests, live click-through.

Seventh slice: **saves write only what you edited, and the canvas shows the file's values**. Imported resources used to start from catalogue defaults (region, settings), so a save could overwrite file values with defaults. Now (a) saves send `baseContents`, which is the canvas text generated from `hostBaseline` at load (`serviceAdapter.ts` `buildDraftSavePayload`), and the Rust merge applies only base→current differences, including deleted fields, nested blocks and blocks; (b) after each graph the host calls Rust `readResourceValues` and posts `resourceValues`; Studio `resourceValues.ts` `hydrateResourceValues` copies literal names, regions, settings and block values into the canvas (only while the canvas is still at its baseline) and resets the baseline. Expressions and redacted secrets keep the canvas value. Studio tsc + 105/105, extension tsc + 70/70.

Eighth slice: **save every changed file in one step**. The topbar Save now calls `openSave` (`App.tsx`): `serviceAdapter.ts` `changedFilePayloads` lists each project file whose generated text differs from the load-time text, or that has deleted or renamed blocks (a file emptied by a move is sent with empty contents). One file opens the usual single-file dialog; several open `SaveAllDialog.tsx`, which posts `requestSaveAllPreview` → `canvasPanel` `onPreviewSaveAll` → Rust `previewFocusedSaveBatch` (up to 16 files, one token) and `applySaveAll` → `applyFocusedSaveBatch`, then refreshes like a single save. Moving a resource between files works this way (removed from the old file by the three-way merge, added to the new one). Broker allowlist and validation (`cloudForgeServiceChannel.ts`, each file checked like `previewFocusedSave`, no duplicate names, ≤ 1.9 MB total) + test; broker and service request limit raised to 2 MiB. Studio tsc + 107/107, extension tsc + 71/71. Not run: broker test, full Code OSS compile, live click-through.

Ninth slice: **canvas and files stay in step across refreshes**. A refresh used to project from the canvas (with unsaved edits), so those edits became part of the new baseline and the next three-way save skipped them, and file values only reached the canvas before the first edit. Now the graph is projected from the previous file baseline (`serviceAdapter.ts` `refreshPrevious`, plus canvas-only resources), the `rebase` action takes an explicit `base` and rebases the present too (`historyRebase.ts`, field-level merge for resource `settings`/`fieldBindings`, file wins on the same field), and `resourceValues` hydrates the baseline and rebases the canvas onto it at any time. After a save, `adoptSavedFiles` puts the saved canvas version of the saved files into the next baseline so the canvas reads clean. Studio tsc + 110/110.

Tenth slice: **project-root files move in through Rust, and outside file changes refresh the canvas**. `createArchitecture` takes `adoptRootFiles` (Rust a5a7be8): the service reads the named root `.tf` files, publishes them with the new folder and removes the originals only while unchanged (`Directory::remove_file_if_unchanged`), reporting any left in `notRemoved`. `project/controller.ts` now calls it instead of `workspace.fs` renames, so the extension writes no architecture files at all; broker validation + test updated. `extension.ts` adds a `.tf` file-system watcher next to the save hook, so `git checkout` or another editor's change refreshes the canvas.

Eleventh slice: **CloudForge side panel** (Dale's request). New activity-bar container `cloudforge` (`resources/cloudforge-activity.svg`) with Project Status, Projects and CloudForge Graph (both moved from Explorer), Terraform State and Cloud Connections views, plus a Project Status webview tab (`src/sidePanel/sidePanel.ts`; pure view models and page HTML in `src/sidePanel/model.ts`, tested by `test/sidePanel.test.ts`). Data comes from the new Rust methods `summarizeState` and `listCloudConnections` / `setCloudConnection` / `storeCloudKey` / `removeCloudConnection` (Rust Stage 11): bindings are user-scoped and keyed by the project folder, keys go to Windows Credential Manager and never come back, and the cloud CLIs keep owning sign-in. Broker allowlist and validation + tests, bridge scoping. Extension tsc + 74/74. Design: Rust `docs/superpowers/specs/2026-11-25-side-panel-state-connections-design.md`. Dale asked to keep Projects and CloudForge Graph in Explorer as well, so `cloudforge.projects` / `cloudforge.resources` stay in Explorer and `cloudforge.panel.projects` / `cloudforge.panel.resources` show the same trees in the CloudForge container (menus match both with `view =~ /^cloudforge\.(panel\.)?…$/`).

Twelfth slice: **cloud sign-in check**. `cloudforge.checkCloudSignIn` (inline check icon on linked rows in Cloud Connections, a "Check sign-in" button in the Project Status tab, and an offer right after linking) calls Rust `checkCloudSignIn { workspaceId, provider }` (Rust Stage 11C), which runs the provider CLI's fixed read-only identity command under supervision and returns a status and masked account. `SidePanelData` keeps the last result per provider in memory, clears it when the link, key or project changes, and shows it in all three views; a failed check offers "Type Command in Terminal" (types `az login` / `aws sso login --profile <p>` / `aws configure --profile <p>` / `gcloud auth login` without running it, trusted workspaces only). Broker allowlist and `{workspaceId, provider}` validation + test, bridge workspace scoping. Extension tsc + 75/75.

Merged with `main` on 2026-11-25 (merge 4ffa253b, Dale asked to push to main): main's Stage 9B plan, Stage 10 mirror, Terraform language, branding and whiteboard work kept alongside slices 8-12. Extension tsc + 96/96, Studio tsc + 139/139 after the merge; the full Code OSS compile runs in the Windows build.

Thirteenth slice (after the merge; on the branch, not yet on main): **icons and places survive a save**. The service numbers graph nodes in file order (`node-1`, `node-2`, …) and palette resources carry canvas UUIDs, so the post-save refresh used to match by id only: palette resources lost their catalogue entry and fell back to the resource group icon, and a block added above others could swap positions. `matchPreviousResources` (Studio `serviceAdapter.ts`) now pairs nodes with canvas resources by id + Terraform address, then address, then id + type (rename in the file); `projectGraphSnapshotToArchitecture` remaps links, groups, layer order, parents, `resourceRefs` and board item members to the node id and returns `idRemap` (App remaps selection and the open resource pane). Unknown types get a neutral `FALLBACK_ICONS` icon with `iconMatch: 'fallback'`; `resourceDefinition` swaps in the palette icon once `loadCatalogue` records it (`recordCatalogueIcons` / `catalogueIconFor`), and `ResourceNode` subscribes and triggers the load. `iconKind` is preserved too.

Fourteenth slice: **easy start**. Inside CloudForge the Studio starts from `blankArchitecture()` instead of the "Production network" sample (the browser preview keeps the sample). The host's `empty` message carries `start: CanvasStartContext` (`buildStartScreenContext` in `project/model.ts`), and Studio shows `StartScreen.tsx` over the canvas: New project / Open project folder with no project; New blank architecture, up to eight openable architectures (last used first) and All architectures (N) with one. Buttons post `startAction` (`createProject | openProject | createArchitecture | switchArchitecture | openArchitecture` + opaque `architectureId`, parsed in `protocol.ts`), and `extension.ts` maps each to one fixed command; `openArchitecture` only opens ids in the current project. `canvas.refreshStartScreen()` re-posts on project change. `ProjectController.createProject` leaves `cloudforge.pendingNewProject` in globalState before reopening; `startNewProject` in the reopened window (same workspace file, under 15 minutes, no architectures) creates the first architecture named after the project via Rust `createArchitecture` and opens it, with no prompts. `defaultTargetTfFile` now falls back to `main.tf` (every architecture starts with one) instead of `<architecture-name>.tf`, so the first palette resources no longer create a second file beside the empty starter.

Fifteenth slice: **service icons in the side panel**. `ResourceIconIndex` (`src/resourceIcons.ts`, pure parsing in `src/resourceIconModel.ts`) reads the Studio catalogue shipped at `media/studio/assets/catalogue/<provider>.json` (or `studio/assets` in a dev checkout) one provider at a time and returns `Uri`s to the same `catalog-icons/...svg` files the canvas uses. The graph tree (Explorer and side panel Graph) and Terraform State "Resources in state" rows use them, with ThemeIcon fallbacks; connections and diagnostics got arrows and severity icons. `CloudForgeGraphProvider.onDidChangeGraph` now fires only on graph changes, so an icon redraw does not reload the side panel's state.

Sixteenth slice: **link picker** (Rust Stage 11D `listCloudAccounts`). "Link Cloud Account" first asks the service for what the signed-in CLI can use and shows a QuickPick (`cloudAccountPickItems`: Azure subscriptions by name with `…last4` subscription and tenant, the current link then the CLI default first; AWS profiles; Google projects) plus "Enter details manually…"; an empty or failed list explains why and falls back to the old prompts. `parseCloudAccountList` re-validates every entry. Broker allowlist + `{workspaceId, provider}` validation + test, bridge workspace scoping.

Seventeenth slice: **plan with linked cloud accounts** (Rust Stage 11E). `runArchitectureEnginePlan` in `extension.ts` passes `cloudProviders` to `runEnginePlan`: providers the open graph uses (`planCloudProviders` in `sidePanel/model.ts`: `azurerm_`/`azapi_` → azure, `aws_`, `google_`) that are linked in `listCloudConnections`, unless the setting `cloudforge.plan.useLinkedCloudAccounts` is off. The broker allows `cloudProviders` only on `runEnginePlan` (array, ≤3 unique known providers) and raises the plan timeout to 3 minutes. Rust checks each sign-in against its link first; a mismatch is `INVALID_STATE`, which the extension shows with **Check Sign-In** and **Plan Without Cloud**. `parseEnginePlanReport` keeps up to 3 `cloudTargets`, and the Plan output names them. Tests: `serviceAdapters.test.ts` (Stage 11E), `sidePanel.test.ts` (`planCloudProviders`).

Eighteenth slice: **saves recover from a reconnect**. Dale hit "Imported repositories are read-only" on a local architecture. The service mints new workspace and architecture ids on every connection (`workspace.rs` grant), so a canvas opened before a reconnect holds ids it no longer grants, and every `SCOPE_DENIED` was reported as the imported-repository message. Now `callWritable`/`recoverWritableTarget` in `extension.ts` map the canvas to the same architecture in the open project (same id, or same name after a reconnect), `selectArchitecture` it, and retry the four save calls once; the refresh after a save uses the recovered ids. `draftSaveErrorMessage(code, { linkedRepository })` only mentions imported repositories when the project lists the architecture with `source: 'repository'`. Validate, plan and other canvas calls don't recover yet. The Rust `design.md` gained "Importing existing Terraform" (Brainboard-style import from files, Git and cloud; strict import rules; a proposed guarded save into linked repositories, pending Dale's decision).

Nineteenth slice: **import as a copy or a link** (Dale chose "offer both, copy by default"; Rust `importRepository` `mode`/`includeTfvars`). `importFolder` in `project/controller.ts` asks **Copy into project** (default) or **Link in place**; copy offers every root (linked ones too) and, when the inspection found `.tfvars`, asks whether to copy them (default no). After a copy, `parseImportCopies`/`describeImportCopies` (`project/model.ts`) say how many files came across, that state stayed behind, and warn about module sources outside the copy. Linked architectures are now saved like local ones: the save recovery treats both the same, and the save notice says the change is in the linked repository and should be committed. The broker allows `mode` (`copy`/`link`) and `includeTfvars` (copy only). Not done: the Studio save dialog doesn't show the repository path yet (Studio, coordinate with Codex), and there's no per-link read-only switch yet.

Merged `main` (Codex's Studio design push, 5b66f85c) and JSON Crack (PR #2, 16962455) into the branch on 2026-11-26 for the next installer: conflicts in Studio `catalogue.ts` (kept provider version on entries and recorded icons) and `serviceAdapter.ts` (kept `iconOverride` and `visualParentId`; `visualParentId` is now remapped with the other ids). Studio tsc + 163/163 + build, extension tsc + 105/105.

Manual and Windows test list for all slices: [extensions/cloudforge/TEST-CHECKLIST-ksv8z9.md](extensions/cloudforge/TEST-CHECKLIST-ksv8z9.md).

## Studio continuation — read first — 25 November 2026

**Current continuation:** One canonical [Studio handoff](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md) merges the earlier continuations and preserves their backlog. Branch `codex/studio-whiteboard-2`, same isolated worktree; integration owner Codex. Completed exact resize previews, edge layering, loose/reconnectable endpoints (`9bdf2d3c157`) and the ten-annotation follow-up: variable search/delete, provider/version/icon controls, evidence-scoped impact notices and independent visual/provider containment. Fresh check/build, **135/135** Node tests, Edge annotation **16/16** plus final focused **4/4**, whiteboard **20/20**, endpoint **16/16**, hosted **20/20**, zero browser errors. New active request: comprehensive provider intelligence/dependency research **before** Technical View spacing/redesign; see the canonical checkpoint's active mission. One architecture/history remains binding. Installed Workbench/service, authoritative plan capture and wider backlog remain open. No Rust/protocol, dependency-version or main/Claude-branch changes.

Latest continuation: `codex/studio-whiteboard-2`, in `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`, based on Claude's PR #1 head `3875328c5ce4bc2d9528069a15404f671db204ad`. Integration owner: Codex. Completed five bounded passes: safe Appearance-based sizing for rotated drawings, contextual pen colour/weight presets, all four anchored selection resize corners, shared resize eligibility/bounds, and preservation of local architecture names through refresh/Undo/Redo. One architecture/history and Rust authorization boundaries remain intact. Scope: Studio plus this handoff; no main/Claude-branch push, PR merge, Rust/protocol or dependency-version changes.

Start with [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md). It records the five commits, source ownership, fresh checks, screenshots, limitations and exact next actions. Fresh final verification: Studio TypeScript/build, **111/111** Node tests, **20/20** browser scenarios at 1360×860 and 1024×768 in both themes, and hosted refresh **20/20** on Windows Edge; zero console/page errors. This does not claim an installed Workbench/service or installer smoke. The earlier continuation/backlog is preserved unchanged. The point-endpoint plan in the canonical handoff is now approved by Dale's follow-up request to continue.

## Claude continuation — historical — 25 November 2026

**15:00 update:** branch `claude/project-thread-dnlp5o` (PR #1) now also has equal-spacing guides, a drag handle to resize a multi-selection, and a freehand pen (`ink` drawings). **15:40:** rotation for drawings and a quick-create menu when a connector is dropped on empty canvas (99/99 tests). Details and file list: "Whiteboard pass" and "Rotation and connector-drop pass" in [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md). 91/91 tests.

Resuming Codex: **do not continue on `codex/infrastructure-studio-preview`**. Its last commit, `f82e0c12`, is merged into `main`, and `main` has 52 later Studio/desktop commits. On 25 November the Codex worktree `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code` had no unpushed Studio changes. Every step in the "Exact resume action" list of [CONFIGURATOR-REFINEMENT-2026-11-25.md](extensions/cloudforge/studio/CONFIGURATOR-REFINEMENT-2026-11-25.md) was completed on `main`.

Latest work is on branch `claude/project-thread-dnlp5o` ([PR #1](https://github.com/fXrazor/cloudforge-code/pull/1)), based on `main` `156a0fdc`. It adds undo/redo that survives live refreshes, keeps drawing links, groups and layer order through a refresh, and adds menu-driven multi-object resize (scale/match sizes). It also includes two Impeccable (Operate/polish) batches. The first fixed the toolbar/View overlap, the toast covering zoom, the phone-width library covering the canvas, the fit landing under the chrome, and the inspector inset. The second added a refit when panels settle, tooltips on library labels, and Alt+F10/Escape between the canvas and the selection toolbar. A keyboard follow-up made Alt+F10 visible in help, explained Ctrl+M for leaving the code editor, moved focus into the connection tools when they're opened by keyboard, and stopped a Monaco console error on close. Studio check/build passed and 81/81 tests passed. The hosted Code OSS refresh path is not yet verified on Windows. Scope: `extensions/cloudforge/studio` and this file only.

Since then, `main` moved to `d7c58cc2`: the classic canvas was removed, Studio is now the only Architecture Canvas, and Canvas Focus Mode plus multi-file `.tf` linking were added (Antigravity; installer `CloudForgeProofSetup-x64-d7c58cc29fe.exe`). That installer does **not** include PR #1. PR #1 has `main` merged in (one CodePanel/App conflict resolved, keeping both sides), and Studio check/build passed with 82/82 tests. Next: after Antigravity's packaged smoke finishes, test PR #1 on Windows (hosted refresh → undo, Modified badge, drawing links/groups through refresh).

Full status, branch commands, verification, known issues and the exact ordered next actions: [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md).

## Configurator refinement — paused for handoff 25 November 2026

User requested an immediate checkpoint and push. Same worktree and branch `codex/infrastructure-studio-preview`, starting at `e90aec47a5f50ca7dbca01799979012cfbf4068c`; integration owner Codex. Refined the variable configurator's spacing, typed controls, examples, default/override explanation, sensitivity and effective-value preview; improved resource workspace hierarchy and context; added the requested top-right X and guarded backdrop dismissal while retaining Back/Escape and mounted drafts. Scope stays within `extensions/cloudforge/studio` plus this handoff.

Fresh TypeScript, 60/60 tests and preview production build passed. An isolated REA Chrome scenario exercised the first variable-form version, captured zero console errors and confirmed owned-process cleanup. Final footer/scroll corrections and the resource-workspace close/draft-retention paths still require browser verification. The user's embedded browser connection remained closed; their open draft/reference pages were not reset. No service, protocol, dependencies, main merge or product packaging changes.

Resume from [CONFIGURATOR-REFINEMENT-2026-11-25.md](extensions/cloudforge/studio/CONFIGURATOR-REFINEMENT-2026-11-25.md), beginning with the explicitly listed final UI/close-path checks. A dated addendum is appended to [the existing checkpoint](extensions/cloudforge/studio/NESTING-AND-FEEDBACK-PASS.md); its original content and remaining-work list are preserved in full. All prior open items remain open.

## Canvas nesting and shared rendering — 25 November 2026

Resumed the saved controls/node-details batch and implemented the user's new annotations in the existing isolated worktree `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`, branch `codex/infrastructure-studio-preview`, starting revision `ccf110495e1209a3a3715a7ed038f5534507d887`. Integration owner: Codex. The checkpoint commit containing this entry is identified by `git log -1 -- HANDOFF.md`. Implementation ownership is `extensions/cloudforge/studio/src`, its README/checkpoints and artifact ignore rule; the remaining root change is this handoff.

Added schema-backed resource containment with inherited typed Terraform references, valid/invalid placement feedback, native container handles and subtree operations; synchronized positions between renderers; separated dotted inherited dependencies from design links; active panel indicators; actionable local findings/help; and editable flowchart stencils/starters. Completed the earlier object-anchored controls, native icon resize, shared variable binding, focused HCL/parameters/context workspace and alignment guide batch. Forms stay right; code is contextual with no bottom dock. Details, evidence classifications, feature/file map, verification and limitations: [NESTING-AND-FEEDBACK-PASS.md](extensions/cloudforge/studio/NESTING-AND-FEEDBACK-PASS.md).

Fresh verification: TypeScript, 58/58 tests, preview production build and eight unchanged copied-core SHA-256 hashes passed. Browser verified shared movement/Undo, green/red placement/rejection without history, 48→96px icon resize/Undo, right-inspector single scrolling area, scoped Monaco Apply/Undo with inheritance, theme preservation, atomic flowchart insertion/Undo, responsive canvas at actual CSS 320/390/768/1025px with panels collapsed, and SVG/PNG export (PNG visually inspected). Console check captured zero page errors. Root lint remains unavailable due its previously missing `minimatch`; no root lint/desktop build success is claimed. No Rust, protocol, installer, reference-checkout or dependency changes; no main merge. The preview server is `http://127.0.0.1:58307/` while its process remains running. Reload resets the in-memory sample.

Exact next action: the browser connection closed after the recorded checks. Recheck the last inline-container/help styling changes and explicit per-renderer zoom restoration when control returns; the final TypeScript/tests/build passed. Then implement typed sibling resource-attribute pickers in the shared field component, beginning with VM→NIC IDs, followed by complete version-matched schemas through the approved service boundary. These and persistence, authoritative validation/pricing, arbitrary HCL round-trip, collaboration and packaged Workbench integration remain open. The paused entries below are historical; their pending verification/commit instructions are superseded by this checkpoint.

## Node details and canvas controls — paused again 24 November 2026

User explicitly requested another pause. All changes are saved locally and remain **uncommitted/unpushed** on `codex/infrastructure-studio-preview`, starting at `ccf110495e1`, in `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`. Current checkpoint: [NODE-DETAILS-CHECKPOINT.md](extensions/cloudforge/studio/NODE-DETAILS-CHECKPOINT.md). This includes the earlier element-controls batch plus native icon resize, object-anchored controls, scoped Terraform/shared form/context composition, typed variable bindings, fixed inspector chrome with one scrolling content area, alignment guides and independent renderer viewport stores. Fresh TypeScript passed after the final viewport fix; 48 tests passed before the final presentation-only changes. Final build, final browser sweep, whitespace review and commit/push remain pending. Root lint cannot start without its missing dependency; the copied generator also has a pre-existing strict unused-parameter finding. The preview server remains at `http://127.0.0.1:52646/`; the user's preview tab was preserved and the disposable QA tab closed. No main merge, Rust/protocol change or installed-product packaging occurred. Resume from the new checkpoint; do not restart the research or discard the saved diff.

## Element controls — paused 24 November 2026

User requested a pause until usage returns. Uncommitted work is saved in the existing `codex/infrastructure-studio-preview` worktree, starting at `ccf110495e1`. The broad controls pass adds common contextual actions, multi-selection, visual groups, alignment/distribution, layers, locks, drawing typography/direct editing, internal copy/paste, export parity and connector label/direction controls. Fresh preview TypeScript, 39 tests and build passed; root lint could not start because `minimatch` is absent. Browser coverage, source correlations, saved screenshots, known limitations and exact resume actions are recorded in [ELEMENT-CONTROLS-CHECKPOINT.md](extensions/cloudforge/studio/ELEMENT-CONTROLS-CHECKPOINT.md). No commit/push/main merge, Rust/protocol change or desktop packaging occurred during this pass. Resume with diff review and remaining verification, then commit/push the feature branch.

## Connected drawing and design review — 24 November 2026

Continued in the same worktree/branch `codex/infrastructure-studio-preview`, base `2c1f658f0b0`. Added shape/note/text connections, stable-ID bounds-based export, atomic attached-link deletion/Undo, keyboard connection creation and compact phone-width workspace actions. Reference UI and AFFiNE source findings, design direction, resolved review issues and limitations are in [CANVAS-DESIGN-REFINEMENT.md](extensions/cloudforge/studio/CANVAS-DESIGN-REFINEMENT.md). One canonical graph/history; source checkouts, Rust, protocol and installed desktop are unchanged. Fresh verification: TypeScript, 31 tests, preview build, browser drawing links/movement/deletion/Undo/focus, both themes, no page overflow at 320/390/768/1024px with panels collapsed. Full provider constraints, typed inheritance/references and grouped manipulation remain open. Next: selection/group manipulation and precision attachment geometry without conflating visual frames with provider containment.

## Canvas connector follow-up — 24 November 2026

Codex continued in the same isolated worktree/branch `codex/infrastructure-studio-preview`, base `b84a8191783`. Inspected live Brainboard node/grid view menus and AFFiNE connector model/toolbar source; adapted selection-only connection tools, shared geometry/export, labels, stroke, arrowheads and local visibility controls. Same Architecture/history across renderers. No Rust, protocol, source-checkout or installed Workbench changes. Fresh preview TypeScript, 29 tests, production build, browser editing/Undo/mode/visibility checks and SVG download inspection passed. See [CANVAS-CONNECTIONS-PASS.md](extensions/cloudforge/studio/CANVAS-CONNECTIONS-PASS.md) for the evidence ledger, paths, screenshots and remaining gaps. Exact next action: stable-ID shape connections and grouped manipulation; provider constraint/reference work remains open.

## Resource form follow-up — 23 November 2026

On `codex/infrastructure-studio-preview`, starting at `4c813511c4f`, extended the shared right-hand form with schema-derived nested blocks, required prompts, typed fields, optional advanced properties and canvas warnings derived from the same resource. All 4,078 bundled resource entries pass descriptor coverage. This implements catalogue-backed constraints, not complete version-matched provider validation. See [RESOURCE-CONSTRAINTS-PASS.md](extensions/cloudforge/studio/RESOURCE-CONSTRAINTS-PASS.md) for source correlations, runtime limitations, checks, screenshots and exact remaining work. Source/Rust/protocol files remain unchanged. Next work is full schema coverage plus typed inheritance/reference semantics; nested block UI is no longer merely sample-only.

## Studio refinement checkpoint — 23 November 2026

Integration owner: Codex in `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`, branch `codex/infrastructure-studio-preview`, starting revision `1767da9b53485aea155b60add064d1591569055b`. This entry accompanies the checkpoint commit; resolve its exact revision with `git log -1 -- HANDOFF.md`. All implementation remains under `extensions/cloudforge/studio`; no Rust, canonical protocol, installer or installed Workbench changes were made.

Restored the user's latest layout: resource library left, canvas centre, forms/code/variables right. Removed the global bottom code dock. Added scoped main.tf/resource Terraform projection and bounded atomic Apply; reviewed .tf/.tfvars variable import, forms, sorting, filters and reference copy; six editable vector shapes with border controls, atomic top-left resize, shared export geometry and canvas-contained contextual tools. Light/dark remains independent of renderer. The source generator receives a computed adapter, never a second editable architecture.

Source evidence and ownership are in [AFFINE-ADAPTATION.md](extensions/cloudforge/studio/AFFINE-ADAPTATION.md), [SOURCE-PROVENANCE.md](extensions/cloudforge/studio/SOURCE-PROVENANCE.md) and the eight-file [core hash manifest](extensions/cloudforge/studio/CLOUDLAB-CORE-PROVENANCE.json). The supplied AFFiNE checkout was read only; the supplied CloudLab generator/parser/catalogue files were copied unchanged. Desktop and Rust toolchains remain independent.

Fresh verification: preview TypeScript, 22 tests and production build passed. Browser checks confirmed selected-resource HCL edit/apply/Undo, whole-architecture scope, restoration of overview on Block view, literal variable import preserving false, descending sort, copy-reference feedback, right inspector placement, removal of bottom dock and shape toolbar containment. Final verification used isolated Playwright after the embedded browser transport disconnected. [Verification record](extensions/cloudforge/studio/VERIFICATION-2026-11-23.json). Local screenshots: `output/playwright/terraform-main-right-final.png`, `output/playwright/resource-form-dark-final.png`, `output/playwright/variables-right-light.png` (ignored local artifacts, not repository assets).

Exact next action: follow the user's newest VM-form annotations by inspecting CloudLab's Fields/model/reference resolution, then adapt typed inherited resource group/location values with provenance, schema-constrained reference pickers, required/nested block editing and semantic dependency updates on the canvas. Reuse one form in both renderers and the focused resource workspace, on the right. The current string settings and design links do not implement those semantics. Preserve existing backend investments; do not invent service protocol writes. Broader annotation/collaboration, advanced shape connectors, full source round-trip, environment/project variable scopes and installed desktop integration remain open. The earlier bottom-docking instructions are superseded.

The Windows x64 Code OSS baseline passed dependency installation, packaging, a fresh-profile launch, and local open, edit, and save. The cold launch and file save also passed with inbound and outbound firewall rules for all nine packaged executables. The saved file was verified on disk, the process exited with code 0, and all 18 temporary rules were removed. [Baseline evidence](Z:/CloudForge-Backend/HANDOFF.md#code-oss-foundation-setup)

| Item | Verified value |
| --- | --- |
| Product repository | [fXrazor/cloudforge-code](https://github.com/fXrazor/cloudforge-code), checked out at `Z:\CloudForge-Code` |
| Clean source revision tested | `a3cabfed1ada486415b1d3b4fff66bb2d47771ac`, also the merge base with Microsoft `main` |
| Upstream reference at baseline | `62c6591a3a5c5cf409cb9cac554f1f1e4879af15`, 16 commits ahead |
| Rust repository | [fXrazor/cloudforge-backend](https://github.com/fXrazor/cloudforge-backend), adjacent at `Z:\CloudForge-Backend`. Inventory at `2a0959410ba5b5eaf73ef53e8cecaab689029693`; preserve the existing uncommitted work |
| Windows toolchain | Node `24.22.1`, pnpm `12.16.0`, Python `3.15.2`, VS 2026 C++ Build Tools with x64 Spectre libraries, Windows SDK `10.0.26100.0`, and Inno Setup `6.4.1` |
| Build command | `corepack pnpm run gulp vscode-win32-x64-min` with the Windows SDK x64 tools on `PATH`. Exit code 0 in 8m 52.3s |
| Portable payload | `Z:\VSCode-win32-x64`, 2,707 files totaling 1,440,484,904 bytes |
| Baseline executable | `Code - OSS.exe`, SHA-256 `c70cb8ccd1876809841c4d136f01910a67e232b89b556ad9d2fd8b8fe835662b` |

The upstream baseline executable is the portable Code OSS build. The [foundation plan](https://github.com/fXrazor/cloudforge-backend/blob/8e8dcc38f40f7fb288963008977b3ead9080ceeb/docs/superpowers/plans/2026-11-16-code-oss-desktop.md) describes the branded desktop, Rust service, and one Windows installer. The [approved design](https://github.com/fXrazor/cloudforge-backend/blob/8e8dcc38f40f7fb288963008977b3ead9080ceeb/docs/superpowers/specs/2026-11-16-code-oss-cloudforge-ide-design.md) defines the product scope.

## Repository routing

CloudForge ships one installable Code OSS desktop with a bundled standalone Rust service. Put desktop UI, extension, product configuration, and installer work in this repository. Put Rust service and core work in Z:\CloudForge-Backend. The dated proof records below describe the historical approval scope.

## Approved handshake-only proof

The user approved a proof limited to a built-in command, service handshake, package provenance, and process lifecycle. Keep the implementation in separate worktrees and stay within that boundary:

1. Build a Tauri-independent `cloudforge-service.exe` from a recorded clean Rust revision. Implement only bounded framing and `initialize` for protocol/service identity from the [draft protocol](Z:/CloudForge-Backend/docs/protocol/cloudforge-service-v1.md).
2. Add the minimum product identity and built-in command needed to demonstrate activation and sidecar handshake/lifecycle in Code OSS. The broker choice, executable path, and manifest/signing order must follow the resolved decisions in the [readiness review](Z:/CloudForge-Backend/HANDOFF.md#protocol-and-proof-readiness-review-2026-11-17), not assumptions in this outline.
3. Package and verify service provenance, manifest/hash, notices, startup/handshake, mismatch handling, and cleanup on normal quit and forced desktop termination. Do not add `openWorkspace`, `readArchitecture`, Terraform parsing, graph UI, or other workspace behavior in this proof.

The full product identity, selected broker, and packaging approach are not blanket-approved by this proof; apply only decisions recorded for this bounded scope. The first proof and protocol remain proposals for approval where they extend beyond the handshake-only scope.

### Readiness review (2026-11-17)

A read-only review checked this proof against the fork at `a3cabfed1ada486415b1d3b4fff66bb2d47771ac` and CloudForge `2a0959410ba5b5eaf73ef53e8cecaab689029693`. The full findings, owner decisions, and acceptance checklist are in the [Rust handoff](Z:/CloudForge-Backend/HANDOFF.md#protocol-and-proof-readiness-review-2026-11-17). Points specific to this repository:

- Step 2 names Electron main as the supervisor but adds a built-in extension, which runs in the extension host. Supervision from Electron main needs a core patch: a main-process service and an IPC channel. The owner chooses the broker.
- Code OSS has no Job Object, and its `taskkill` tree kill (`src/vs/base/node/processes.ts`) needs a living parent. During shutdown, `extensionHostStarter.ts` gives the extension host up to 6 s and deliberately does not kill it. Prove cleanup after a forced exit through stdin EOF and a service-side parent watchdog. Spawn the service with a scrubbed environment and drain stderr continuously.
- Step 3 stages the manifest before signing. Authenticode signing changes the executable bytes, so compute the manifest SHA-256 after signing.
- `resources/app/cloudforge-service/` is outside the `InstallDelete` entries in `build/win32/code.iss`, so stale files can survive updates. A folder inside the built-in extension is cleaned on full updates.
- `product.json` still uses Code OSS AppIds, mutex, data folders, built-in Copilot with auto-updates, `voiceWsUrl`, and the `vscode-cdn.net` Webview template. At minimum, give the proof distinct AppIds, mutex, and data folders.
- `builtInExtensions` accepts a local `vsix` with `sha256` (`build/lib/builtInExtensions.ts`), which suits the one-VSIX bundling check.

The user approved the bounded installer proof and later approved the separate workspace/graph slice. The integration owner owns the shared protocol, packaged service pin, licensing and provenance checks for bundled artifacts, and installed-product smoke. See the [Rust handoff](Z:/CloudForge-Backend/HANDOFF.md#read-only-inventories-completed-2026-11-17) and [approved slice design](Z:/CloudForge-Backend/docs/superpowers/specs/2026-11-17-workspace-graph-slice-design.md) for scope and safeguards.

## Verified Windows installer proof

The [Windows x64 per-user installer](Z:/CFProof/Code/.build/win32-x64/user-setup/CloudForgeProofSetup-x64.exe) built and passed its installed smoke on 17 November 2026. This is an unsigned proof build.

| Artifact or source | Verified identity |
| --- | --- |
| Installer | 321,101,265 bytes, SHA-256 `f9c8ca71ec3c7e6f5edaa39ab38c10a84be3a1cf651b7161bbd7d3bf94fb7e35` |
| Desktop | `codex/cloudforge-desktop-proof` at `0e5307e3c63e384c139cfd9bd264de3b0da94e8a`, built from the clean linked checkout at `Z:\CFProof\Code` |
| Rust sidecar | `codex/cloudforge-sidecar-proof` at `9ff372edad50b636678ac90f3f8ea363c9c71d2a`, protocol 1, Windows x64, SHA-256 `086f96faaa9d39debb71137c0b6911ce46429aeda4721569e4fae7cd64f2f793` |
| VSIX sample | JavaScript Debugger `1.140.1`, SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`, extracted with MIT license and third-party notices |

The installed executable and service manifest matched the build. On a cold launch with 24 firewall rules covering the 12 installed executables, the desktop negotiated protocol 1, the built-in **CloudForge: Show Proof Status** command activated, and a local edit saved correctly. The main log reported both a rejected service commit and a rejected protocol version in separate runs. The sidecar exited after normal desktop quit and after forced desktop termination. The Rust process also exited when a separate test launcher was killed while writing a partial frame. The test installation and firewall rules were removed. [Installed workbench screenshot](Z:/CFProof/Code/.build/cloudforge/installed-workbench.png)

Electron main owns one sidecar per running proof app and verifies the service digest on every startup. The built-in command verifies extension activation independently. The proof has no workspace grant or graph calls. The [service draft](Z:/CloudForge-Backend/docs/protocol/cloudforge-service-v1.md) records the follow-on window and workspace boundary. The unchanged Tauri fallback passed its frontend build, 68 Rust tests, formatting, and Clippy.

## Service artifact staging slice

Worktree `E:\Orca\CloudForge-Code\dagon`, branch `fxrazor/chore-review-handoffs`, source base `a3cabfed1ada486415b1d3b4fff66bb2d47771ac`. See the [source map](docs/cloudforge/repository-map.md) and [staging guide](docs/cloudforge/service-artifact.md). The installer proof above is inherited verification from its separate branch; this merge does not bring that branch's implementation onto `main`.

Selected in response to the user's instruction to continue working from the handoff. No canonical runtime protocol or service revision was chosen.

- Added [build/cloudforge/serviceArtifact.ts](build/cloudforge/serviceArtifact.ts): a Node-only CLI/function that checks a trusted expected digest and packaged desktop commit, streams the supplied service into a fresh `cloudforge-service` directory, rechecks copied bytes, and writes build metadata last. It records supplied service/desktop revisions, opaque protocol identifier, declared Windows x64 target, hash, and size.
- Added [targeted tests](build/lib/test/cloudforgeServiceArtifact.test.ts) and [usage/integration guidance](docs/cloudforge/service-artifact.md). Review identified a cleanup ownership bug; a failing regression reproduced it before the fix. Exclusive file handles now track which outputs this run created, preserving a manifest claimed by another writer.
- The CLI does not execute/download the artifact, modify product metadata, or overwrite existing service output. It has no automatic Gulp/installer hook. Hash verification proves byte identity; provenance, PE architecture, signing, protocol compatibility, installed behavior, and lifecycle need their separate checks.
- The initial targeted lint attempt found missing tooling dependencies. `corepack pnpm install --frozen-lockfile --ignore-scripts` then installed this worktree's locked dependencies. Native/postinstall setup was deliberately not run for this build-tool task; this is not a prepared editor build. No package manifest or lockfile changed.
- Validation: 34 Node tests passed with no skips; targeted strict TypeScript checking and targeted oxlint passed. No new desktop build, real Rust service, installer, or runtime connection was tested.

## Proof and stager integration slice

Branch `fxrazor/service-staging-integration` in worktree `Z:\CloudForge-Code\.claude\worktrees\service-staging`. It merges `main` (`080f2b03bd8`, the stager) into `codex/cloudforge-desktop-proof` (`0e5307e3c63`, the verified proof) with no conflicts. The proof's runtime code is unchanged. No other active worktree touches `build/cloudforge/` or `build/win32/code.iss`. The `feature/workspace-graph-desktop` worktree reads the same `cloudforge-service/manifest.json` and does not change its schema.

- [serviceArtifact.ts](build/cloudforge/serviceArtifact.ts) now writes the runtime `manifest.json` that `cloudForgeService.ts` verifies: `serviceCommit`, integer `protocolVersion`, `architecture: "x64"`, and `sha256`, with no BOM and under the 4 KiB read limit. The old `service-manifest.json` build-metadata schema is gone. `--protocol` takes a positive decimal integer.
- [package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1) stages through the stager instead of an inline copy and manifest write. It replaces a reused payload's previous service only when that directory holds exactly the two staged files and neither is a link; otherwise it stops unchanged.
- [code.iss](build/win32/code.iss) deletes `resources/app/cloudforge-service` on normal install or upgrade for the `cloudforge-proof` product, so stale service files cannot survive an upgrade.
- The proof is unsigned, so staged bytes are final. A signed release must sign the service before staging, or restage after signing, as recorded in the [staging guide](docs/cloudforge/service-artifact.md#signing-and-integration).

| Check | Result |
| --- | --- |
| `node --test build/lib/test/cloudforgeServiceArtifact.test.ts` | 36 passed, 0 skipped. Covers the exact runtime manifest shape and size, and integer protocol validation for the API and CLI. |
| Strict `tsc` (TypeScript 6 from the main checkout) using `build/tsconfig.json` with Node types on the two build files | Passed. |
| `node build/oxlint.ts` on the two build files | Passed. Temporary junctions to the main checkout's `node_modules` were used because this worktree has no installed dependencies, and were removed afterwards. |
| PowerShell parse of `package-win32-x64.ps1`; scratch run of its staging block | No parse errors. A fresh payload and a reused payload produced the expected executable and manifest; unexpected content stopped staging with the directory untouched. |

### Installed package check (2026-11-17)

Built from the clean detached checkout `Z:\CFStage\Code` at `6f62ece11e4ca9623c4139b76b4a85fba4692086`. `corepack pnpm install --frozen-lockfile` passed in 3m 26s. `build/cloudforge/package-win32-x64.ps1` used the Rust service from `codex/cloudforge-sidecar-proof` at `9ff372edad50b636678ac90f3f8ea363c9c71d2a` (SHA-256 `086f96faaa9d39debb71137c0b6911ce46429aeda4721569e4fae7cd64f2f793`) and the pinned JavaScript Debugger VSIX (`7accf785…6abc1897`). The script passed in 12m 47s.

| Item | Result |
| --- | --- |
| Installer | `Z:\CFStage\Code\.build\win32-x64\user-setup\CloudForgeProofSetup-x64.exe`, unsigned, 321,074,228 bytes, SHA-256 `9a7c33a9cd0d0af097c3bf12275eff780106cc5325245d4253f4e01b5a3331e2` |
| Staged manifest | Written by the stager: service commit `9ff372e…`, protocol `1`, `x64`, and the service SHA-256 above |
| Install | The user installed it per-user at the default `%LOCALAPPDATA%\Programs\CloudForge Proof`. The installed product commit and service manifest matched the build. |
| Upgrade over install | A stale file was planted in `resources\app\cloudforge-service`, then the same installer was rerun silently (`/MERGETASKS=!runcode`, exit 0). Afterwards the folder held only `cloudforge-service.exe` and `manifest.json`, and both matched. |
| Launch and handshake | Launched with a fresh user-data folder and a local fixture folder. The main log recorded `Initialized protocol 1, service 9ff372edad50b636678ac90f3f8ea363c9c71d2a`, with one sidecar running. |
| Normal quit | After closing the main window, the desktop and the sidecar exited. |
| Forced termination | After the desktop main process was killed, the sidecar exited within 20 s. No installed processes remained. |

Not rerun in this check: the firewall-blocked offline launch, the commit and protocol mismatch cases, the partial-frame EOF test, and uninstall. The user's install was left in place, and the temporary user-data and fixture folders were removed. The original [installer proof](#verified-windows-installer-proof) covers those checks for the earlier packaging path.

## Sidecar handshake unit tests (2026-11-17)

Worktree `E:\Orca\CloudForge-Code\stingaree`, branch `fxrazor/chore-test-verify-handoff`, based on `main` at `6f389944d1a`. This change adds tests only and stays within the handshake-only proof scope. The runtime supervisor [cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts) had no unit tests and is unchanged.

- Added [cloudForgeService.test.ts](src/vs/code/test/electron-main/cloudForgeService.test.ts), with 23 cases in the Electron unit runner:
  - **Initialize reply parser:** replies delivered in one chunk, one byte at a time, and with the delimiter split across chunks. Error codes `-32001`, `-32002`, and other codes. Protocol or commit identity mismatches, including a string `"1"` and an uppercase commit. Malformed JSON-RPC envelopes, non-object and invalid UTF-8 bodies, invalid `Content-Length` values and extra headers, a 4 KiB header without a delimiter, trailing output, and early EOF.
  - **Package verification through `start()`:** a missing manifest, or a manifest path that is a directory. Manifests over 4 KiB, exactly 4 KiB, and not a JSON object. Invalid architecture, commit, and digest fields, and a different protocol. A missing executable and a digest mismatch. Stopping during verification, which must neither spawn nor log, and stopping before start.
  - The fixture executable holds inert text, and every case fails before spawning. The tests assert that no child process exists.
- Coordination: the `dab-ee` session (`fxrazor/collaborative-build-test-handoff`, `b2639f50659`) owns `build/cloudforge/**`, the stager test, and `docs/cloudforge/service-artifact.md`. This branch touched none of them.

| Check | Result |
| --- | --- |
| `node build/next/index.ts transpile`, then `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeService.test.ts`. Electron was downloaded into this worktree's `.build/electron` | 24 passing: 23 new cases and the runner's clean-state check. 0 failing |
| Mutants applied to the transpiled module, then the module was restored byte for byte: header-size bound off by one, trailing-output check removed, `-32002` mapping changed | Each mutant caused exactly 1 failing test |
| `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck` (worktree TypeScript `7.1.0-dev.20261105.1`) | Exit 0, with the new file included |
| `node --experimental-strip-types build/hygiene.ts <test file>` (oxlint and formatting) | Passed |

Observations:

- When the executable is not a valid PE image, Windows `spawn` throws synchronously. The supervisor therefore logs `SERVICE_START_FAILED`, not `SERVICE_SPAWN_FAILED`. A Node probe confirmed that start and stop return within about 180 ms, so shutdown does not hang. This is diagnostic wording only and was not changed.
- Two mutants were not completed: an inverted digest check, and ignoring a stop requested during verification. Both make the code reach `spawn` with the fixture. The first one hung the Electron runner for more than 10 minutes and was stopped. Afterwards no stray processes remained, and the module was restored.
- The Codex worktree `feature/workspace-graph-desktop` has uncommitted changes to `cloudForgeService.ts`. Rerun this test there after it rebases onto `main`.
- Not covered by these tests: a successful spawn and handshake against a real service, and lifecycle on quit or forced termination. The [installed package check](#installed-package-check-2026-11-17) covers those.

## Staged service verification gate (2026-11-17)

Worktree `E:\Orca\CloudForge-Code\dab`, branch `fxrazor/collaborative-build-test-handoff`, based on `main` at `6f389944d1a74eecd0d0298d4a87f2e1d232bbfc`. Integration owner for this slice: this session (`dab`). It addresses next action 2: a digest recorded before signing must not reach an installer. The service protocol, runtime code, and Rust repository are unchanged.

File ownership was agreed with the concurrent `stingaree` session (branch `fxrazor/chore-test-verify-handoff`). That session owns only the new `src/vs/code/test/electron-main/cloudForgeService.test.ts`, and this slice owns only the files below. Neither changes the other's files. The `feature/workspace-graph-desktop` Codex worktree still holds uncommitted changes to `src/vs/code/electron-main/cloudForgeService.ts`. These were not touched, but they may conflict with the stingaree test when it rebases.

- [serviceArtifact.ts](build/cloudforge/serviceArtifact.ts) adds `verifyStagedService` and a read-only `--verify` CLI mode. It rechecks an existing `cloudforge-service` folder. The folder must be a regular directory holding exactly the executable and `manifest.json`, with no links. The manifest must be BOM-free UTF-8 of at most 4 KiB with exactly the four runtime fields in lowercase canonical form. The executable must be nonempty and match the manifest digest. `--protocol` is required. `--sha256`, `--service-commit`, and `--desktop-commit` optionally pin the other build inputs. Stage mode, its flags, and its messages are unchanged.
- [package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1) runs `--verify` with every value pinned immediately before the Inno tasks. Any later signing pass must therefore run before this gate, or the build fails.
- The [staging guide](docs/cloudforge/service-artifact.md#verifying-a-staged-or-installed-service) and the [installer README](build/cloudforge/README.md) document the mode and the gate.

| Check (newly run in this worktree) | Result |
| --- | --- |
| `node --test build/lib/test/cloudforgeServiceArtifact.test.ts` | 64 passed, 0 skipped. This is the original 36 plus 28 verification tests. File symbolic links were permitted on this machine, so the linked-manifest and linked-executable cases ran. |
| Mutation check: remove the digest check, the required protocol comparison, the executable or manifest link check, or the manifest protocol range, drop the CLI `--sha256` or `--desktop-commit` wiring, or raise the size limit by 1 byte | Each mutation failed at least one test. The source was restored afterwards. |
| Independent review by a code-review subagent | One confirmed gap: bare `--verify` accepted any protocol while the desktop accepts only 1. It is fixed by requiring `--protocol`, with tests. The listed test gaps are also closed. |
| Strict `tsc6` (TypeScript 6.0.2 from this worktree) on the two TypeScript files; `node build/oxlint.ts` on the same files | Both passed. The full `build/tsconfig.json` check reports 19 errors, all in `build/lib/policies` files and their tests. None are in CloudForge files. |
| PowerShell parse of the packaging script; scratch run of its staging and gate commands on an inert fixture | No parse errors. The gate passed after a fresh stage and failed with exit code 1 after the staged executable was rewritten. |
| `--verify` on the real built payloads `Z:\CFStage\VSCode-win32-x64` (product `696a213e335…`) and `Z:\CFProof\VSCode-win32-x64` (product `0e5307e3c63…`), pinned to service `9ff372e…`, SHA-256 `086f96fa…`, and protocol 1 | Both passed. The run was read-only. `--protocol 2` on CFStage failed as expected. |

Not run: a full desktop build, the installer, or installed smoke. The earlier per-user install at `%LOCALAPPDATA%\Programs\CloudForge Proof` is no longer present, so the installed-folder check used the built payloads instead. The gate proves byte identity only. It does not authenticate the manifest, inspect PE architecture, or check Authenticode signatures.

Next action: when a signing step is added, run it before the pre-Inno gate, and restage after signing as the staging guide describes. On the next installed smoke, also run `--verify` against the installed `resources\app` folder.

## Windows x64 service executable validation (2026-11-17)

- Branch `codex/verify-sidecar-architecture` in `Z:\CFArch`, based on desktop `main` at `f1a8b400e6a`.
- [serviceArtifact.ts](build/cloudforge/serviceArtifact.ts) checks the AMD64 PE32+ executable headers on the supplied binary and staged copy. The pre-Inno and installed `--verify` command applies the same check. A matching SHA-256 alone can no longer admit an x86, ARM64, DLL, or malformed PE artifact.
- [cloudforgeServiceArtifact.test.ts](build/lib/test/cloudforgeServiceArtifact.test.ts) passed 73 tests. The nine new cases failed against the baseline because staging accepted their matching digests. Targeted strict TypeScript checking passed. The read-only CLI accepted the binaries in `Z:\CFProof` and `Z:\CFStage` with all expected inputs pinned. A scratch staging run with the `CFProof` binary also passed the gate. A fresh installer and installed smoke remain pending.
- The [staging guide](docs/cloudforge/service-artifact.md) describes the header checks. Before a signed release, stage the final signed bytes and run the pre-Inno verification gate on those bytes.

## Stage 2 D1: Electron-main broker (2026-11-17)

Worktree `E:\Orca\CloudForge-Code\stingaree`, branch `feature/project-repos-desktop`, based on `main` at `7d54bb08544`. This is task D1 of the [Stage 2 plan](Z:/CloudForge-Backend/docs/superpowers/plans/2026-11-17-project-repos-import.md#desktop-featureproject-repos-desktop). It is built against the Phase 0 contract on CloudForge `main` at `ae5785d`. No Rust code or protocol file changed.

- [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts) accepts the nine Stage 2 methods. `validateCloudForgeServiceParams` checks only the parameters the extension may send:
  - `createProject`: `{ name }`.
  - `openProject`, `grantProject`, `forgetProjectAccess`, `installGit`: `{}`.
  - `inspectRepository`: `{ workspaceId, workspaceFolderIndex }`.
  - `createWorkspaceFile`, `importRepository`, `removeRepository`: ID-only parameters.

  Any `parentPath`, `projectPath`, `workspaceFolders`, or `folderPath` from the extension is rejected.
- `resolveCloudForgeRequest` adds the parameters the broker owns. It uses the calling window only:
  - `projectPath` is the folder containing the window's saved `.code-workspace`, or its single opened folder.
  - `workspaceFolders` comes from `resolveLocalWorkspace`, in window order.
  - `folderPath` is chosen by index into that list.
  - `parentPath` comes from a native single-folder picker that Electron main opens.

  The broker sends nothing to the service when:
  - the workspace is untitled, remote, or contains a non-local or UNC folder;
  - the window is empty;
  - the index is out of range;
  - the picker is cancelled.
- Contract choices for D2 to use:
  - A cancelled picker returns `CANCELLED`.
  - A window without a usable project scope returns `INVALID_STATE`.
  - A successful `createProject` result gains `workspaceFile`, a `file:` URI for the extension to open. The broker joins it only from validated single-component names, and the extension never receives the parent path any other way.
- [cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts):
  - The new errors map to fixed codes: `-32009` to `CONSENT_REQUIRED`, `-32010` to `ALREADY_EXISTS`, and `-32602` with kind `INVALID_PARAMS` to `INVALID_PARAMS`.
  - `call` takes a per-request timeout. `installGit` waits 11 minutes, against the service's 10-minute limit; other requests keep 30 s.
- [app.ts](src/vs/code/electron-main/app.ts) passes the workspaces and dialog main services to the broker. Its window, workspace, dialog, and service dependencies are narrow interfaces, so the tests use typed fakes and nothing is spawned.

| Check | Result |
| --- | --- |
| `pnpm run build-fast --client-only`, then `scripts\test.bat --run …/cloudForgeServiceChannel.test.ts --run …/cloudForgeService.test.ts` | 39 passing, 0 failing. Broker tests: <ul><li>a folder outside the window's list is refused;</li><li>each of two windows gets only its own paths and service;</li><li>a cancelled picker sends nothing;</li><li>unknown windows, empty, untitled, and remote workspaces are refused;</li><li>UNC and multiple picks are refused;</li><li>unsafe names in the service's reply are refused;</li><li>`installGit` gets its longer timeout;</li><li>error messages are fixed.</li></ul> |
| Five mutants on the compiled broker: extra keys accepted, remote check removed, cancel ignored, index ignored, folder-name check removed | Each mutant caused 1 or 2 failing tests. The module was restored. |
| Every Stage 2 fixture request, with broker-owned keys removed, run through `validateCloudForgeServiceParams` | 49 of 50 accepted. The rejected one, `importRepository` with empty `selections`, gets the `INVALID_PARAMS` the fixture expects from the service. The broker supplies the same parameter names as the fixtures. |
| `tsc --project ./src/tsconfig.json --noEmit --skipLibCheck` | Exit 0. |
| `build/hygiene.ts` and `pnpm run oxlint` on the 5 changed files | Passed. |

Not done in D1:
- The renderer command `_cloudforge.callService` forwards the Stage 2 methods since the [extension slice](#stage-2-extension-slice-2026-11-17) merged. The broker's `createProject` result, `CANCELLED`, and `workspaceFolderIndex` match what that slice sends and parses (`parseCreatedProject` requires the `file:///` URI the broker returns).
- Not run in D1: the Rust service, a debug build, and the installed product.

## Stage 2 extension slice (2026-11-17)

Branch `fxrazor/project-repos-extension` in worktree `Z:\CloudForge-Code\.claude\worktrees\project-repos-extension`, based on `main` at `7d54bb08544`. It implements desktop tasks D2, D4, D5, D6, D7, and D9 from the [Stage 2 plan](Z:/CloudForge-Backend/docs/superpowers/plans/2026-11-17-project-repos-import.md#desktop-featureproject-repos-desktop) against the [protocol](Z:/CloudForge-Backend/docs/protocol/cloudforge-service-v1.md#stage-2-projects-with-repositories) on CloudForge `main` at `ca09ef6` (Rust R1–R10 merged).

**Ownership split (assigned by the user):**

| Owner | Tasks | Files |
| --- | --- | --- |
| This branch | D2, D4, D5, D6, D7, D9 | `extensions/cloudforge/src/project/*`, `extensions/cloudforge/test/projectModel.test.ts`, the extension's manifest, strings, and `tsconfig.json`, wiring in `extension.ts`, and `src/vs/workbench/electron-browser/cloudForgeService.contribution.ts` |
| `stingaree` session, branch `feature/project-repos-desktop` | D1 (broker) | `src/vs/code/electron-main/cloudForgeService*.ts`, `app.ts`, and their tests |
| Codex, branch `codex/stage2-terraform-detection` in `Z:\CFWelcome` | D3, D8 | `extensions/cloudforge/src/terraformDetection.ts`, its test, `.vscodeignore`, `gettingStartedContent.ts` |

A cross-session message about the split was held by the `stingaree` session and expired undelivered, so this table is the record.

**What it does:**

- **Project lifecycle (D2):**
  - In a window whose workspace file, or single folder, holds `cloudforge.project.json`, the extension calls `openProject`. On `CONSENT_REQUIRED` it asks once, "Allow CloudForge to read this project and its imported repos?", then calls `grantProject`. A decline is remembered until **CloudForge: Refresh Project**.
  - **Forget Project Access**, **Open as CloudForge Project** (a project folder opened plainly), and **Set Up for Repos** (`createWorkspaceFile`, then open the workspace) are included.
  - Folder changes reconnect after a 0.5-second debounce.
- **Import (D4):**
  1. `inspectRepository` runs with a workspace folder index only.
  2. Secret findings are listed, with a warning that other agents can still read the files.
  3. You choose roots in a multi-select and name each architecture (unique, valid Windows name).
  4. `importRepository` runs with the folder's Git remote, and the first imported graph opens.
  - A stale project reloads the project.
- **Clone (D5):**
  - `cloudforge.cloneRepository` is the same command Codex's Welcome entry calls. It takes a provider argument (`github`, `gitlab`, `bitbucket`, `url`).
  - Repositories clone into `<project>\repos` with `git.clone(url, parent, { postCloneAction: 'none', returnRepositoryPath: true })`. GitHub uses the Git extension's own picker. The new folder is added to the window, and then the import offer appears.
  - Without a project, it offers **Create Project…** or **Open Project…** and continues the clone in the new window within 15 minutes. **Clone Again** re-clones a missing repository from its recorded remote.
- **Projects view (D6):** `cloudforge.projects` in Explorer shows:
  - repositories with their status and a remove action;
  - linked and local architectures, which open in the Stage 1 graph view;
  - window folders not yet imported, with an import action.

  Its empty state has GitHub, GitLab, Bitbucket, Any Git URL, and Create Project links.
- **Git (D7):** a missing Git is detected when the Git extension is enabled in settings but has no model. A modal states that installing accepts the Git for Windows license and the winget source agreement, then calls `installGit`. It reports installed (with a reload), cancelled, or falls back to the official download page.
- **Secrets (D9):** findings go to Problems under the source `CloudForge`, as warnings with the finding code, the file and line, and no values. Flagged files are kept in workspace state for CloudForge's own future AI features.
- **Bridge:** `_cloudforge.callService` forwards the nine Stage 2 methods without adding any path, and tracks the project grant: workspace ID, all architecture IDs, and each repository's folder index. `_cloudforge.openSource` resolves a linked architecture's source from its repository's workspace folder using `sourceBase`.

| Check | Result |
| --- | --- |
| `node --test extensions/cloudforge/test/projectModel.test.ts` | 8 passed. Every project, inspection, and Git result in the 18 CloudForge fixtures parses. Unsafe data is refused: credential remotes, finding values, foreign links, and bad indexes. |
| Extension type check (`tsc6 -p extensions/cloudforge`) and core type check (TypeScript 7 `tsc --project src/tsconfig.json --noEmit --skipLibCheck`) | Both passed. The TypeScript 6 core check ran out of memory at 8 GB, so TypeScript 7 was used, as in the Stage 1 tests. |
| `build/oxlint.ts` and `build/hygiene.ts` on all changed files | Passed. `code-no-accessor-after-await` caught services taken after an `await` in the bridge; this was fixed before commit. Hygiene refuses new `.mjs` files, so the test is TypeScript. Codex's tests were renamed to `.ts` on integration. |
| esbuild bundle of the extension | 58 KB, including all seven project modules. |

**Not done or not verified:**

- No desktop build or interactive run. The [Stage 2 desktop integration](#stage-2-desktop-integration-2026-11-17) replaced `hasTerraform` with Codex's detection and added the `test/` exclusion to `.vscodeignore`.

## Next actions

The user clarified that infrastructure design has two modes, **Visual Design** with the original Brainboard-style diagram and Miro-inspired features, and **Technical Design** with n8n/Blender-inspired engineering nodes. The Infrastructure Studio plan now records both presentations over shared resources, with validation, execution and deployment as associated workflows.

The [Infrastructure Studio implementation plan](docs/cloudforge/infrastructure-studio-implementation-plan.md) assesses the supplied master specification and screenshots with n8n as the primary interaction reference. Documentation work used desktop `main` at `70c72e1b523c3948e3f092ec174e09ab4cda2432` in `Z:/CloudForge-Code` and read Rust source at `ca09ef6a1a3e76f96230b69da929ebdc503fbdc6`. This work owns only the new plan and this handoff entry. Research covers official application documentation, current library guidance through Context7, current source boundaries and the frontend design review. Local source links and documentation whitespace were checked. Feasibility, ordering and initial Azure authoring scope remain proposals. The next assignment is Phase 0 integration and contract decisions, followed by Phase 1 read-only canvas and focused resource inspection. Runtime and installed-product evidence remains as recorded for the existing slices.

The [Runner View design](docs/cloudforge/runner-view-design.md) is a documentation proposal based on desktop `main` at `c9f463818ef` in `Z:\CloudForge-Code`. This work adds the design and this handoff entry. The first slice would validate a saved Terraform revision offline and present the execution in the Workbench. The local links resolved and the documentation whitespace checks passed. Review the scope and name an integration owner before defining the service capability or starting implementation.

1. **Stage 2 desktop.** D1–D9 and the empty-project fix (`10d5bb7a547`) are on `main` (`507c1e8eec3`). Rebuilt as [CloudForgeProofSetup-x64-507c1e8eec3.exe](Z:/CFStage/CloudForgeProofSetup-x64-507c1e8eec3.exe), installed, verified with `serviceArtifact.ts --verify`, and passed 26/26 checks in `stage2-smoke.mjs` plus 18/18 checks in `stage2-extra-smoke.mjs` (Welcome clone entry, all four provider entries, real local HTTP clone into `repos\`, `notInWorkspace`/`changed`/`missing` reconciliation, `Clone Again`, `Remove from Project`, and no orphan sidecar). See [Stage 2 rebuilt installer and studio merge (2026-11-21)](#stage-2-rebuilt-installer-installed-verification-and-studio-preview-merge-2026-11-21).
   - **Remaining:**
     - Check live remote clones against public GitHub/GitLab/Bitbucket hosts and the `installGit` winget offer on a machine without Git (this workstation has Git installed).
     - Merge `fxrazor/continue-project-handoff-review` (`e89b441716b` plus this handoff commit) into `main` once ready (the main checkout `Z:\CloudForge-Code` currently has uncommitted `HANDOFF.md` and `docs/cloudforge/infrastructure-studio-implementation-plan.md`).
   - **Contract:** the [protocol's Stage 2 section](Z:/CloudForge-Backend/docs/protocol/cloudforge-service-v1.md#stage-2-projects-with-repositories) and [fixtures](Z:/CloudForge-Backend/docs/protocol/fixtures/stage2/README.md). Broker-supplied paths (`projectPath`, `workspaceFolders`, `folderPath`, `parentPath`) come from Electron main, never from the extension.
   - **Already done on CloudForge `main`:** Phase 0 and the Rust tasks (`ae5785d`, `ca09ef6`).
2. **Infrastructure Studio preview.** `codex/infrastructure-studio-preview` (`1767da9b534`) is merged into `fxrazor/continue-project-handoff-review` with standalone `check`, 10/10 tests, and `build` passing, excluded from extension packaging via `.vscodeignore`. Next: review the R1 domain/schema/source contract and approve Phase 1/webview integration before mounting in Code OSS.
3. Before a signed release, sign the service before staging. The pre-Inno `--verify` gate checks the final signed executable against the manifest digest. See the [staging guide](docs/cloudforge/service-artifact.md#signing-and-integration).

## Stage 1 merged revisions (2026-11-17)

- Desktop `main` at `b36a727d3c6529283ac82116f45d32659088b2c6` includes the Stage 1 workspace command and resource tree (`b9c551d7411`), the x64 executable validation (`60f9d09293b`), and the Tokyo Night themes and walkthrough (`696a213e335`). The theme assets retain the upstream Enkia MIT notices. The walkthrough's **Open Workspace** action uses the merged command.
- Rust `main` at `898b067fe7f4de56dcbb9bf26c905ce29a2d5b41` includes the guarded read-only service and [protocol](Z:/CloudForge-Backend/docs/protocol/cloudforge-service-v1.md). The service stages as protocol 1 with SHA-256 `6155b5c08e5d1526f2df35701b4224af585598c95f934881aaf27e2ee0619a08`.
- Validation passed in `Z:\CFArch` and the `workspace-graph-service` worktree. Desktop client build and typecheck, extension typecheck, targeted oxlint, 26 desktop tests, 73 stager tests, 14 locked offline Rust tests, Rust formatting, and Clippy with warnings denied all passed. An RPC smoke test staged the release executable and passed the desktop handshake, graph read, cross-process grant refusal, and stale revision checks against it.
- The [Windows x64 installer](Z:/CFMerge/CloudForgeProofSetup-x64.exe) is 321,395,983 bytes with SHA-256 `b107bf51b0bddaff9b978ceabdd89b1bd571cb0d06731f2f2e93c037fe43e6ff`. The upstream native dependency metadata step stalled after the desktop payload was assembled. The supported `-UseBuiltDesktop` mode packaged that payload and verified the pinned Rust service before Inno compilation.
- Packaged-desktop smoke with a fresh profile passed for a direct Terraform root, picker cancellation, explicit nested root choice, project architecture isolation, navigation to source, byte preservation, stale source rejection, handshake, and normal sidecar exit. The user reported an earlier installation and removal, and accepted the installed smoke gate on that basis. The latest installer was verified at build time and the workbench checks ran against its packaged payload.

### Tokyo Night preview evidence

The preview installer from `Z:\CFStage\Code` at `696a213e335` was 321,099,975 bytes with SHA-256 `c89a5b30ee02acbb32b96f9ed2803b3d68a8c8ef988bce255d86db0dcb601b34`. Its portable payload in `Z:\CFStage\VSCode-win32-x64` showed the following with a fresh profile on 17 November 2026.

- Startup used Tokyo Night (editor background `#1a1b26`), and Tokyo Night Light applied `#e6e7ed`.
- The theme picker labels them Default Dark and Default Light.
- The Welcome page is otherwise unchanged and lists “Get started with CloudForge” under Walkthroughs with its four steps.
- The chat and agent panel are unchanged.

Screenshots are in the preview session scratchpad (`look-welcome.png`, `look-walkthrough.png`, `look-light.png`). The user's own installed profile had already selected Tokyo Night Light.

## Stage 2 desktop integration (2026-11-17)

Branch `fxrazor/stage2-integration` in `Z:\CloudForge-Code\.claude\worktrees\stage2-integration`, based on `main` at `70c72e1b523`, which has the D1 broker and the extension slice. It merges Codex's `codex/stage2-desktop-integration` at `faa65e8f83f` without conflicts. Codex's branch was built in `Z:\CFWelcome` and adds:

- the Welcome entry **Clone into a CloudForge project…**, which calls `cloudforge.cloneRepository`;
- `findTerraformImportCandidates`, which detects Terraform by file name;
- `validateImportSelections`;
- the `test/**` exclusion in `.vscodeignore`.

Codex reported its Welcome syntax check, five logic tests, and strict TypeScript check as passing. The branch uses the Stage 2 contract from CloudForge `ae5785d`.

Integration changes:

- **Import offer:** uses `findTerraformImportCandidates` and excludes ignored folders, the project folder, and registered repos. `hasTerraform` is removed.
- **Architecture names:** the name prompt and a final check before `importRepository` use `validateImportSelections`. It applies the service's Windows naming rules, including reserved device names, and refuses case-insensitive name collisions.
- **Tests:** Codex's two tests are now `.test.ts`, because hygiene refuses new `.mjs` files.
- **Reserved-name pattern:** uses `\u00B9\u00B2\u00B3` escapes instead of literal superscript digits, which hygiene also refuses.

| Check | Result |
| --- | --- |
| `node --test extensions/cloudforge/test/*.test.ts` | 13 passed: 8 project model, 3 import selection, 2 Terraform detection. |
| Extension type check (`tsc6`) and core type check (TypeScript 7) | Both passed. The two new tests also type-check against the extension sources. |
| `build/oxlint.ts` and `build/hygiene.ts` on all 8 changed files | Passed after the escape fix. |
| esbuild bundle of the extension | 61,759 bytes, including the detection and selection modules. |

This branch was merged into `main` as `1e7eb4b9355`. The [Stage 2 packaged smoke](#stage-2-packaged-smoke-2026-11-17) covers the desktop run.

## Stage 2 packaged smoke (2026-11-17)

### Build

| Item | Value |
| --- | --- |
| Desktop | `main` at `c543c788eb3`, built in the clean detached checkout `Z:\CFStage\Code`. `corepack pnpm install --frozen-lockfile`, then `build/cloudforge/package-win32-x64.ps1`, which passed in 28 minutes. |
| Rust service | CloudForge `main` at `ca09ef6a1a3e76f96230b69da929ebdc503fbdc6`. Built with `cargo build --release --locked --target x86_64-pc-windows-msvc`, `+crt-static`, and `CLOUDFORGE_SERVICE_COMMIT` set. Protocol 1, 1,869,824 bytes, SHA-256 `efbe7287ae244bfabb60e27bb2e2009ed963b0e4a5112e1bc89d3c3e780a36e6`. The `service/` sources were clean; that checkout's other uncommitted files are legacy frontend and docs. |
| Installer | [CloudForgeProofSetup-x64-c543c788eb3.exe](Z:/CFStage/CloudForgeProofSetup-x64-c543c788eb3.exe), 321,543,315 bytes, SHA-256 `1f8713a4e52558cb20348d986e4864e82cfede27c2a051e0dca816718106c8ea`. JavaScript Debugger VSIX `7accf785…6abc1897`. |

### Broker fix found while preparing the smoke (`c543c788eb3`)

The broker started the service with only `SystemRoot` and `WINDIR`. The Stage 2 service finds its consent store, winget, and Git through `LOCALAPPDATA` and `ProgramFiles`. Remembered consent and the Git install would therefore have failed in the packaged app.

The broker now passes `cloudForgeServiceEnvironment`: the same 22 non-secret Windows variables the service forwards to winget (`ENVIRONMENT` in the service's `git.rs`). `PATH`, tokens, and everything else stay out. A new main-process test pins this. `scripts\test.bat --run …/cloudForgeServiceChannel.test.ts --run …/cloudForgeService.test.ts` gave 40 passing, 0 failing. Lint, hygiene, and the TypeScript 7 core type check passed.

### Smoke results

The portable payload `Z:\CFStage\VSCode-win32-x64` ran with fresh `--user-data-dir`, `--extensions-dir`, and `--shared-data-dir` folders, driven over the Chrome DevTools Protocol.

- **Folder dialog:** the broker's native folder dialog was answered with window messages to its own controls.
- **Consent store:** the per-user consent store did not exist before the run. It was removed afterwards.
- **Fixtures:**
  - a Terraform repo with three roots, a `.tfvars` file, a state file, and a sentinel secret literal;
  - an `origin` with credentials in the URL;
  - a Python repo.

25 of 26 checks passed. Scripts, the JSON report, and screenshots are in `Z:\CFStage\smoke`.

| Area | Result |
| --- | --- |
| Welcome (D8) | **Clone into a CloudForge project…** is listed under Start after the stock entries. |
| Create project | **CloudForge: Create Project…** took a name and showed the native folder dialog. It wrote the marker, `repos\`, and `SmokeProject.code-workspace`, and the window reopened on the workspace. `createProject` records consent, so the window did not ask. |
| Remembered consent | Reopening asked nothing. **Forget Project Access** removed the record; the next open asked, and **Allow** recorded it again. |
| 1 and 5: offer only with Terraform | `infra` was offered for import. `pyapp` (Python) was not. |
| 4: two of three roots | Three roots were offered and two chosen. `COM1` and a name differing only in case were refused. Exactly two linked architectures were recorded, and each opened its own graph (two resources each). |
| 6: marker and repo files | An unknown marker field survived the import write. Every repo file outside `.git` hashed the same before and after. |
| 7: clean remote | `https://smoke-user:smoke-token-123@example.com/org/infra.git` was recorded as `https://example.com/org/infra.git`. |
| 9: secrets | The warning said "3 place(s)" with no values. Problems listed `TFVARS_FILE`, `STATE_FILE`, and `SENSITIVE_LITERAL` with file and line only. No sentinel value appeared in the window text or the app logs. |
| **Failed: empty project** | A new project with no repos showed an empty Project view. The clone links appeared only when no project was open. |

**Empty-project fix (`10d5bb7a547`):** the view now shows the provider links and a line about importing an existing repo while an empty project is open. To verify it, the payload's two extension manifest files were patched for one run and then restored byte for byte. The same commit stops shipping `tsconfig.typecheck.tsbuildinfo`, which was in the payload. **Neither change is in the installer above.**

**Not covered:**

- **Criteria 2 and 10:** a provider clone and the Git install need the network or a machine without Git. The Welcome entry was seen but not clicked.
- **Criterion 3:** no service request before **Import…** was not observable from the smoke. It rests on the D3 tests and code review.
- **Criteria 8 and 11:** reconciliation (a removed, deleted, or replaced repo) and the Tauri fallback were not run. The Rust tests cover them.
- **Installer:** not installed. The smoke ran against its payload, as for Stage 1.
- **Agent host notice:** "Channel name 'agentHostManagement' timed out after 1000ms" appeared on reopen. It comes from the agent host, not CloudForge.
- **Graph:** the Graph view is still Stage 1's resource tree. The diagram canvas is later work.

## Infrastructure Studio dual-renderer preview, 2026-11-17

- Repository owner: this Code OSS checkout; integration owner: current CloudForge desktop task. Rust checkout untouched.
- Branch `codex/infrastructure-studio-preview`, isolated worktree `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`, base revision `1e7eb4b935528bc1193a0da6738c21da5f3e085a`. Changes are uncommitted.
- Files owned: `extensions/cloudforge/studio/**`, preview exclusion in `extensions/cloudforge/.vscodeignore`, and the canvas-first UI rule in root `AGENTS.md`.
- Architecture Design and Infrastructure Configuration are projections of the same reducer model. Names, configuration, dependencies, blocks and undo remain shared. Layout/viewports remain per-mode presentation metadata. Configuration cards support inline name/settings editing, incoming dependency disclosures, local name checks and explicit unavailable cost.
- Workspace chrome reduced to contextual disclosures and opt-in resizable side panes/code dock. SVG/PNG presentation export implemented; PDF uses browser Print / Save PDF.
- Newly verified: standalone TypeScript check, seven model tests, standalone build; browser mode switch, inline rename and cross-view Undo; successful SVG/PNG downloads with PNG visual inspection; no captured browser console errors.
- Not verified or complete: browser PDF save, full keyboard/accessibility sweep, all docking/resize combinations, provider schema breadth, production shadcn/Radix migration, service integration, real validation/pricing or desktop packaging. This preview is excluded from shipped extension files. No production infrastructure actions exist here.
- Exact next integration action: mount the preview in a supported Code OSS webview, adapt its single model to the canonical sanitized graph protocol and reuse native editor tabs for real Terraform. Preserve Rust authorization and existing service changes. Preview UI review can continue independently before integration.
- See `extensions/cloudforge/studio/README.md` for run instructions and boundaries.

### Independent canvas themes and adaptive background, 2026-11-17

Continued on codex/infrastructure-studio-preview at base 1e7eb4b935528bc1193a0da6738c21da5f3e085a in the same isolated worktree. Changed preview App, DesignCanvas and CSS plus README and root design guidance. Light/dark theme is separate React presentation state; both renderers use the selected theme. View disclosure contains the theme selector. Palette overrides no longer derive from the technical renderer. Default grid is faint neutral lines with world-aligned power-of-two subdivision; the live zoom subscription is isolated in CanvasBackground rather than the graph/editor component.

Compared Miro's live grid at approximately 72%, 75% and 400%; observed subtle lines with subdivision at high zoom. This describes visible behaviour, not its internal implementation. Returned the reference to its 70% overview preset. In CloudForge, verified Configuration Light/Dark and Architecture Dark, renderer switching preserves theme, and graph Undo remains disabled after presentation-only changes. Measured background SVG cell widths of 64px at 10% and 100px at 2000%; no captured browser console errors. Standalone TypeScript check and build passed. Existing reducer tests were unchanged. Browser evidence saved under the current visualization directory as architecture-dark-grid.jpg and configuration-light-grid.jpg. Production desktop/service integration remains as previously documented. Next action is the existing webview integration or further visual review; no Rust files changed.

### CloudLab Forge 3.0 source layout port, 2026-11-17

Same isolated branch/worktree and base revision. Named UI integration owner remains this desktop task. Read-only source supplied by user: Z:/CloudLab Forge/CLOUDLAB FORGE 3.0. Adapted forge.css tokens/overview rules into preview cloudlab-layout.css; ArchitectureOverview.tsx adapts source overview markup to our existing Architecture. Header/catalogue/pane/code dock layout follows Designer.tsx/Catalog.tsx. Source provenance and CSS SHA-256 are in studio/SOURCE-PROVENANCE.md. Source checkout and Rust repository were not edited.

Other changed preview files: App, VisualTopbar, ResourceCatalogue, ResourceNode, DesignCanvas, PaneResizeHandle, model, exportPresentation, preview entry, styles and documentation. Added selection-only whiteboard editing toolbar (text, font size, bold, fill, duplicate, delete), preserving shared history. Fixed resize handle class collision with inspector panel styling. Inspector now opens schema form from overview. Code dock retains the last selected resource when selecting whiteboard items. Source-style palettes remain independent of renderer. Default graph viewport is 100%; Fit remains available.

Newly verified before browser disconnect: source-based shell screenshot, overview/card rendering, selection toolbar text/font/bold edits, duplicate count 1→2 and Undo 2→1. Earlier screenshot exposed summary-row markup mismatch; corrected by applying source summary-row class. TypeScript, reducer tests and build pass. Browser transport closed during the final pass, then also failed a read-only retry. Final form-click, pane resize, revised 100% initial viewport, cross-mode/theme check and stable code dock after whiteboard selection need rechecking after browser reconnect. No new final screenshots were saved. Code is uncommitted.

Exact next action: reconnect browser controls, reload localhost preview, verify overview→form, keyboard pane resize, note editing with code dock retained, then review CloudLab source proportions against live reference. Production service/native editor integration remains pending. This is a source-adapted UI preview, not full feature or pixel parity.

### Paused refinement checkpoint, 2026-11-17

User explicitly requested stopping implementation and saving/documenting progress. No further feature work after that request. Same branch/worktree and base revision. The standalone preview now imports the source catalogue (Azure 1,110 / AWS 1,763 / GCP 1,205), source Monaco 0.52.2 and appearance controls, provider primitive fields, source-style library/overview/editor layout, Radix tabs, template insertion, source-style code resizing, and retained drafts. Shared graph/renderers and independent canvas theme are preserved. Rust/reference repositories were not edited.

Resume from extensions/cloudforge/studio/REFINEMENT-CHECKPOINT.md. It lists exact files, decisions, verification coverage, browser fallback, remaining source-parity gaps and next actions. VERIFICATION-2026-11-17.json records controlled-replay step statuses. Final catalogue/editor scenarios completed without captured console errors. A provider flow ended at an ambiguous favourites locator, so its later template UI steps remain unverified. Latest source workspace screenshot is recorded in the checkpoint. Older dark capture needs retaking after recent fixes.

Save-time validation: standalone check, ten tests, build and git diff --check are run before the local checkpoint commit. No push, release, service operation or desktop rebuild is requested.

Checkpoint implementation saved locally as e780e4d3b7a; not pushed. Save-time TypeScript check, all ten tests and standalone build passed. The full staged whitespace check flags whitespace in preserved imported vendor distributions/assets; the scoped authored-source/docs/scripts/package check passed. Do not report the vendor-inclusive whitespace check as clean. node_modules and dist are ignored. See REFINEMENT-CHECKPOINT.md for continuation.

### Reference investigation and Impeccable board direction, 2026-11-18

Same isolated worktree/branch, source revision at start `b8c281808ac28f17942b498c7d513cd94df1ed49`. This continuation is investigation/documentation, not feature implementation. [Investigation index](extensions/cloudforge/studio/investigation-2026-11-18/README.md) links all ten requested reports, all 27 latest annotations, source ownership/hashes, browser evidence, proposed contracts and an acceptance-based roadmap. CloudLab reference source and Rust repository remain read only; no push or main merge was performed.

New browser observations: Brainboard SVG scene, selected subnet configuration and Shapes drawer; Miro canvas/DOM overlay layers, shape library/search/pack management, connector routing edit with Undo, unsent comment composer, nested diagram Edit context and resize. Miro socket frames were observed only as direction/length, not decoded protocol. Nested resize did not use the outer board Undo and was manually restored approximately; exact restoration is not claimed. No comment/message or infrastructure/settings operation was submitted. Browser transport later closed and two read-only reconnect attempts failed. Live settings/panel-resize/persistence/multiplayer coverage remains incomplete; preview server was unavailable.

Impeccable's Operate guidance is recorded in [board design direction](extensions/cloudforge/studio/investigation-2026-11-18/board-design-direction.md): preserve CloudLab-derived identity, contextual chrome, typed shared forms, clear hierarchy and independent canvas themes. No UI source changed. Existing builds/tests remain inherited checkpoint evidence. Current canonical protocol now includes Stage 1 graph and Stage 2 project work, while schema/config writes/plans remain excluded; proposals here do not expand that authority.

Next: reconnect existing tabs and finish bounded pane-resize/settings observations, then review the typed domain/selection/schema/source adapter contract before the next visual increment. Documentation verification is recorded in the investigation folder; no desktop rebuild is needed for these files.

### Publication and continuation handoff, 2026-11-21

Requested by the user: push the saved changes and hand off. Publish this branch to `origin/codex/infrastructure-studio-preview` in [fXrazor/cloudforge-code](https://github.com/fXrazor/cloudforge-code). Worktree: `C:/Users/dalep/.codex/worktrees/infrastructure-studio/CloudForge-Code`. The saved work comprises implementation `e780e4d3b7a`, checkpoint documentation `b8c281808ac`, investigation/design guidance `5de0d1dd606`, and this publication note. No new feature implementation was performed for publication.

At the pre-publication fetch, `origin/main` was `507c1e8eec3`; the preview branch was three commits ahead and three behind it. Publication targets the feature branch, not `main`. A later integration owner must reconcile current main before merging; no force push or alteration of another worktree is needed here. Desktop UI integration remains owned by the CloudForge desktop task; Rust and user-owned CloudLab reference source are unchanged by this task.

Fresh verification on 21 November, using pinned Node `24.22.1` and pnpm `12.16.0`: standalone `corepack pnpm check` passed; all ten tests passed with no skips; `corepack pnpm build` passed. These checks cover the standalone studio, not an installed Code OSS product or backend integration. Earlier browser evidence remains historical; no new visual, PDF, collaboration or service smoke was run for publication. Imported vendor whitespace findings remain documented in the checkpoint and are not being reformatted.

Start the next session with [REFINEMENT-CHECKPOINT.md](extensions/cloudforge/studio/REFINEMENT-CHECKPOINT.md), then the [investigation index](extensions/cloudforge/studio/investigation-2026-11-18/README.md), [roadmap](extensions/cloudforge/studio/investigation-2026-11-18/roadmap.md) and [Impeccable board direction](extensions/cloudforge/studio/investigation-2026-11-18/board-design-direction.md). Preview ownership is `extensions/cloudforge/studio/**`, its packaging exclusion and root design guidance. Do not replace Rust workspace/file/process authority or edit the legacy Tauri shell expecting it to appear in Code OSS.

Exact next action: reconnect reference browser controls and run the preview from its directory with `corepack pnpm dev`. Check current form navigation, panel resizing/docking, focused resource editing, template Undo and independent renderer/theme behavior. Finish the documented Brainboard settings/pane observations, then review the typed domain/schema/source adapter before richer configuration or production mounting. Preserve one architecture and one semantic history; the JSON dock, reference-only module import, primitive schema coverage and in-memory persistence are still preview limitations. Native Code OSS source editing and a supported Webview/service adapter remain integration work.

## Stage 2 rebuilt installer, installed verification, and studio preview merge (2026-11-21)

Worktree `E:\Orca\CloudForge-Code\dace`, branch `fxrazor/continue-project-handoff-review`, started at `main` (`507c1e8eec3`) and merged `codex/infrastructure-studio-preview` (`1767da9b534`) as `e89b441716b`. Rust repository `Z:\CloudForge-Backend` and the main checkout `Z:\CloudForge-Code` (which holds uncommitted `HANDOFF.md` and `docs/cloudforge/infrastructure-studio-implementation-plan.md`) were left untouched.

### Merged tree changes and checks

- Resolved merge conflicts in `extensions/cloudforge/.vscodeignore` (retaining both `*.tsbuildinfo` and `studio/**`) and `HANDOFF.md`. No Stage 2 runtime, broker, or extension source files changed.
- `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts`: 13 passed, 0 skipped.
- `node --test build/lib/test/cloudforgeServiceArtifact.test.ts`: 73 passed, 0 skipped.
- Standalone `extensions/cloudforge/studio`: `corepack pnpm install --frozen-lockfile`, `corepack pnpm check`, `corepack pnpm test` (10 passed, 0 skipped), and `corepack pnpm build` all passed.

### Rebuilt Stage 2 installer and installed smoke

Built from the clean detached checkout `Z:\CFStage\Code` at `507c1e8eec3b3280cc3eb74505111140af19ee9c` with `build/cloudforge/package-win32-x64.ps1`.

| Item | Verified value |
| --- | --- |
| Desktop revision | `507c1e8eec3b3280cc3eb74505111140af19ee9c` (includes empty-project view fix and `*.tsbuildinfo` exclusion from `10d5bb7a547`) |
| Rust service | `ca09ef6a1a3e76f96230b69da929ebdc503fbdc6`, protocol `1`, `x64`, 1,869,824 bytes, SHA-256 `efbe7287ae244bfabb60e27bb2e2009ed963b0e4a5112e1bc89d3c3e780a36e6` |
| Bundled VSIX sample | `ms-vscode.js-debug` `1.140.1`, SHA-256 `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897` |
| Installer | [CloudForgeProofSetup-x64-507c1e8eec3.exe](Z:/CFStage/CloudForgeProofSetup-x64-507c1e8eec3.exe), unsigned, 321,558,745 bytes, SHA-256 `50cd411c2904a106223a0796d53bbae0eafce665a49a9465db0911542bb7bea7` |

| Check | Result |
| --- | --- |
| Built payload `tsconfig.typecheck.tsbuildinfo` check | Absent (`False`). |
| `node build/cloudforge/serviceArtifact.ts --verify` on built payload `Z:\CFStage\VSCode-win32-x64\resources\app` (all flags pinned) | Passed. |
| `node Z:\CFStage\smoke\stage2-smoke.mjs` against rebuilt `507c1e8eec3` payload | **26/26 passed** (empty-project view now shows all four provider clone links and existing-repo hint; report saved at `Z:\CFStage\smoke\report-507c1e8eec3.json`). |
| Silent per-user upgrade install (`CloudForgeProofSetup-x64-507c1e8eec3.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MERGETASKS=!runcode`) | Exit code `0`; installed to `%LOCALAPPDATA%\Programs\CloudForge Proof`. |
| Installed `tsconfig.typecheck.tsbuildinfo` check and `serviceArtifact.ts --verify` on `%LOCALAPPDATA%\Programs\CloudForge Proof\resources\app` (all flags pinned) | Absent (`False`); `--verify` passed. |
| `node Z:\CFStage\smoke\stage2-extra-smoke.mjs` against installed `CloudForge Proof.exe` (isolated profile, real local HTTP Git server on `127.0.0.1`) | **18/18 passed** (report saved at `Z:\CFStage\smoke\report-extra-507c1e8eec3.json`): Welcome clone entry lists all 4 providers and prompts Create/Open Project without a project; empty project view shows all 4 provider links; GitLab (`https://gitlab.com/`), Bitbucket (`https://bitbucket.org/`), GitHub (built-in Git clone picker), and Any Git URL (`https://`) entries verified; real local HTTP clone into `<project>\repos\infra` imported with graph opened and repo files hashed unchanged; reconciliation states `notInWorkspace` ("not in this window"), `changed` ("folder replaced; import again"), and `missing` ("missing on disk") verified with architectures marked `unavailable`; inline `Clone Again` re-cloned from recorded remote; `Remove from Project` cleared marker while keeping files on disk; 0 `cloudforge-service.exe` processes remained after quit. Visual screenshots (`01-empty-project.png`, `04-changed.png`, `05-missing.png`) inspected. |

### Remaining gaps and next action

- Live clones against external GitHub/GitLab/Bitbucket hosts and the `installGit` winget offer on a machine without Git remain unverified on this host (Git is installed here).
- Authenticode signing before the pre-Inno `--verify` gate remains open for signed releases.

### Infrastructure Studio refinement continuation (2026-11-21)

Continued on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` after committing [infrastructure-studio-implementation-plan.md](docs/cloudforge/infrastructure-studio-implementation-plan.md) on `main` (`6e2f6e2dfd6`) and merging `fxrazor/continue-project-handoff-review` into `main` (`0d500f91a7e`). Changes are scoped strictly to `extensions/cloudforge/studio/**` and `HANDOFF.md`; no shipped Code OSS runtime, broker, or Rust files changed.

- **Pure panel/dock state machine ([panelLayout.ts](extensions/cloudforge/studio/src/panelLayout.ts)):** extracted `createPanelLayout`, `dockCodePanel`, `setSidePanelOpen`, and `toggleSidePanel` with 4 new unit tests ([panelLayout.test.ts](extensions/cloudforge/studio/src/panelLayout.test.ts)). Manually opening an auto-hidden side panel now clears stale auto-hide memory and moves a competing side-docked code panel to `bottom` instead of colliding or reverting later.
- **Template auto-fit timing ([App.tsx](extensions/cloudforge/studio/src/App.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx)):** replaced synchronous `flow.fitView()` after template dispatch with `pendingFitIds` fitting only after React Flow mounts and measures the newly inserted nodes.
- **Code panel retention on undo/delete ([App.tsx](extensions/cloudforge/studio/src/App.tsx)):** live verification caught that undoing a newly inserted template (or deleting the active resource) left `codeResource` undefined and unmounted `<CodePanel>`. Added fallback to `architecture.resources[0]`.
- **Keyboard, focus preservation, and section scoping ([ModuleImport.tsx](extensions/cloudforge/studio/src/ModuleImport.tsx), [ResourceWorkspace.tsx](extensions/cloudforge/studio/src/ResourceWorkspace.tsx), [VisualTopbar.tsx](extensions/cloudforge/studio/src/VisualTopbar.tsx), [DesignCanvas.tsx](extensions/cloudforge/studio/src/DesignCanvas.tsx), [ResourceCatalogue.tsx](extensions/cloudforge/studio/src/ResourceCatalogue.tsx), [styles.css](extensions/cloudforge/studio/src/styles.css)):** restored focus to triggering controls when `ResourceWorkspace` or `ModuleImport` closes; added Escape-to-close + focus-restore on Export and View `<details>` disclosures and `aria-pressed` on topbar panel toggles; added `data-section` scoping to catalogue sections (resolving the Favourites/Recent ambiguity); wrapped long Terraform type captions in Technical Design cards with `overflow-wrap: anywhere`.

| Check (newly run in `extensions/cloudforge/studio`) | Result |
| --- | --- |
| `corepack pnpm check` (`tsc --noEmit`) | Passed. |
| `corepack pnpm test` (`model.test.ts`, `catalogue.test.ts`, `panelLayout.test.ts`) | **14/14 passed**, 0 skipped. |
| `corepack pnpm build` | Passed. |
| Live Edge Playwright verification against `node build.ts --serve` | **14/14 passed** with **0 console errors** and **0 page errors**: fresh light Architecture and dark Configuration screenshots inspected visually; Overview→Form→ResourceWorkspace Escape focus restore; ModuleImport Escape focus restore; Export disclosure Escape focus restore; Favourites (`data-section="fav"`) + Application platform template insertion + post-measure `fitView` + single UI Undo; narrow `1024×720` keyboard library/inspector resize and side-dock right/left + manual toggle reconciliation; sticky note creation retaining last selected resource in code dock; independent dark theme across Configuration and Architecture renderers. |

**Next action:** review and approve the R1 domain/selection/schema/source contract (or Phase 1 Webview mount in `extensions/cloudforge`) before connecting the Studio preview to the canonical Rust graph service and native Code OSS Terraform editors.

### Phase 1: Read-only Architecture Canvas Webview (2026-11-21)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (branched from `82c3fffb4b6`) with zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`. Uses only supported Code OSS extension APIs (`window.createWebviewPanel`, restrictive CSP with per-panel nonce, `localResourceRoots` restricted to `media/`) and the existing canonical `_cloudforge.callService` (`readArchitecture`) and `_cloudforge.openSource` routes.

- **Sanitized Webview protocol ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts)):** defines `CanvasGraphSnapshot`, `CanvasViewState`, `ExtensionToWebviewMessage`, `WebviewToExtensionMessage`, strict `parseWebviewMessage` (accepts only `ready`, `selectNode`, `openSource`, `refresh`, `viewState` with opaque IDs; never accepts filesystem paths or commands), and `sanitizeViewState`.
- **Deterministic layered layout & grouping ([layout.ts](extensions/cloudforge/src/canvas/layout.ts)):** pure topological layering (cycle-safe), Visual Design and Technical Design card metrics, collapsible provider/layer groups with summary cross-group edges, scoped search with whole-graph vs visible counts, viewport fit math, and zoom-adaptive power-of-two grid spacing.
- **Webview host ([canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts)) & extension wiring ([extension.ts](extensions/cloudforge/src/extension.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):** adds **CloudForge: Open Architecture Canvas** (`cloudforge.openCanvas`) in the Command Palette and `CloudForge Graph` view title bar; automatically displays loaded architectures from both Stage 1 `Open Workspace` and Stage 2 `CloudForge Project`; persists per-architecture presentation state in `workspaceState`; surfaces `STALE_SOURCE` and `WORKSPACE_UNAVAILABLE`/`SCOPE_DENIED` notices with one-click Refresh; keeps the native `CloudForge Graph` tree synchronized.
- **Offline Webview UI ([canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css), [esbuild.webview.mts](extensions/cloudforge/esbuild.webview.mts), [build/lib/extensions.ts](build/lib/extensions.ts)):** built into `extensions/cloudforge/media/` via `esbuild-webview-common.mts` with zero new npm dependencies; provides Visual Design and Technical Design modes over one canonical graph, independent Workbench/Light/Dark canvas themes, adaptive grid (`lines`/`dots`/`none`), collapsible groups, single-click inspector, 3-pane n8n-style Focused Resource Workspace (`Inputs` | `Resource` | `Results & Impact`) with `← Back to Canvas` (`Escape`) focus restoration, keyboard-accessible synchronized resource list (`/` search, `ArrowUp`/`ArrowDown`, `Enter`, `O`, `F`), and stale/partial coverage banners.

| Check (newly run in `E:\Orca\CloudForge-Code\dace`) | Result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **21/21 passed**, 0 skipped (13 Stage 2 + 8 new `canvasModel.test.ts` cases). |
| `tsc --noEmit` (TypeScript 7) and `tsc6 --noEmit` (TypeScript 6) on `extensions/cloudforge/tsconfig.json` and `extensions/cloudforge/canvas-src/tsconfig.json` | Passed with 0 errors. |
| `node extensions/cloudforge/esbuild.mts` and `node extensions/cloudforge/esbuild.webview.mts` | Built `dist/extension.js` (42 KB), `media/canvas.js` (24.9 KB), and `media/canvas-style.css` (10.5 KB). |
| `node build/oxlint.ts` and `node --experimental-strip-types build/hygiene.ts` on all 10 changed/added files | Passed with 0 errors. |
| Live Edge Playwright verification of compiled `media/canvas.js` + `canvas-style.css` | **11/11 passed**, **0 console errors**, **0 page errors**; visual screenshots inspected for dark Visual Design, light Technical Design, and 3-pane Focused Resource Workspace. |

**Phase 1 packaged-desktop exit evidence (2026-11-22):** rebuilt from clean detached `Z:\CFStage\Code` at `eeeb5a1d2c56542076cdeba3886dc42a4bc97a12` (`CloudForgeProofSetup-x64-eeeb5a1d2c5.exe`, 321,576,739 bytes, SHA-256 `b77e923c5399aaa82c9ebc3d811692e3757bb9070a5426c93349a7ecb887a4ea`; Rust `ca09ef6`, protocol `1`, SHA-256 `efbe7287...`). Verified `media/canvas.js` + `media/canvas-style.css` packaged and `studio/`, `canvas-src/`, `*.tsbuildinfo` excluded. Live packaged-desktop smoke ([phase1-canvas-smoke.mjs](Z:/CFStage/smoke/phase1-canvas-smoke.mjs)) against `Z:\CFStage\VSCode-win32-x64\CloudForge Proof.exe` and the real Rust sidecar verified: Architecture Canvas Webview opening inside Code OSS with all 3 Terraform resources from a live project import, independent Light theme in Technical Design inside dark Tokyo Night Workbench, Focused Resource Workspace retained across tab switches, live `_cloudforge.openSource` opening native `main.tf` with source bytes unchanged, external edit triggering the `STALE_SOURCE` banner with `Open Source` disabled and `Refresh Graph` exposed, and `0` remaining `Z:\CFStage\VSCode-win32-x64` `cloudforge-service.exe` processes after quit (visual screenshots `01-canvas-visual.png` through `04-stale-banner.png` inspected). Note: the `eeeb5a1d2c5` installer predates Phase 2 (`1e1e8299ad6`); rebuild from `main` to include the Phase 2 schema-backed parameters form and HCL draft preview in the installer.

### Phase 2 (Desktop): Schema-backed configuration forms, typed reference picker & draft HCL preview (2026-11-21)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (on top of `eeeb5a1d2c5`) with zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`. Types mirror the canonical Rust catalogue modules (`Z:\CloudForge-Backend\src-tauri\src\catalogue\{form,draft,coverage}.rs`).

- **Schema & draft renderer ([schemaForm.ts](extensions/cloudforge/src/canvas/schemaForm.ts)):** bundles offline version-pinned (`hashicorp/azurerm 5.14.0`) schemas, field help, official Registry doc links, and HCL examples for the initial Azure networking set (`azurerm_resource_group`, `azurerm_virtual_network`, `azurerm_subnet`, `azurerm_network_security_group` with nested `security_rule` blocks, `azurerm_public_ip`, `azurerm_route_table` with nested `route` blocks); renders aligned, clearly labelled `# Unsaved draft preview` HCL with path-level diagnostics; rejects computed-only writes; preserves raw HCL expressions; builds typed reference candidates (`buildReferenceCandidates`) marking apply-time outputs honestly; falls back explicitly for unsupported/schema-absent resource types.
- **Focused Resource Workspace UI ([canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):** upgrades the 3-pane workspace with **Inputs** (upstream resources + clickable typed reference chips), **Parameters (Unsaved Draft Preview)** (Required/Optional/Nested Blocks, per-field Value|Expr toggle, inline validation, stale-revision draft banner with Reset Draft, and `Advanced (Open Source)` native HCL route), and **Results** (`HCL Preview | Findings | Outputs` tabs). Drafts stay strictly in memory and never touch Terraform files on disk.

| Check (newly run in `E:\Orca\CloudForge-Code\dace`) | Result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **25/25 passed**, 0 skipped (includes 4 new [schemaForm.test.ts](extensions/cloudforge/test/schemaForm.test.ts) suites). |
| `tsc --noEmit` (TS 7) & `tsc6 --noEmit` (TS 6) on `extensions/cloudforge/tsconfig.json` and `extensions/cloudforge/canvas-src/tsconfig.json` | Passed with 0 errors. |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Built cleanly (`media/canvas.js` + `media/canvas-style.css`). |
| `node build/oxlint.ts` & `node --experimental-strip-types build/hygiene.ts` on all Phase 2 files | Passed with 0 errors. |
| Live Edge Playwright verification of compiled Webview bundle | **13/13 passed**, **0 console errors**, **0 page errors**; visually inspected updated [canvas-focused-workspace.png](file:///C:/Users/dalep/.gemini/antigravity-cli/brain/b485a25a-5b7f-463d-a740-47981a091ce1/scratch/canvas-verify-out/canvas-focused-workspace.png). |

**Remaining for Phase 2 cross-repo completion:** Rust owner exposes the scoped `catalogue` schema lookup and `draft::render` service capabilities in `Z:\CloudForge-Backend` so live provider snapshots replace/augment the bundled offline Azure networking set.

### Phase 3 (Desktop): Resource & Architecture Validation Runner (2026-11-22)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (on top of `28fd23db9fd`, with `28fd23db9fd` pushed to `origin/main`) with zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`. Follows [runner-view-design.md](docs/cloudforge/runner-view-design.md).

- **Deterministic offline runner ([validationRunner.ts](extensions/cloudforge/src/canvas/validationRunner.ts)):** executes the three fixed stages (`Read Architecture`, `Map Dependencies`, `Static Checks`) over one immutable captured `sourceRevision`; detects dependency cycles via Tarjan SCC (`DEPENDENCY_CYCLE`); blocks only dependent downstream work (`skipped` with exact `blockedBy` causes) while independent branches continue executing; integrates Phase 2 schema draft checks and reports explicit `partial` coverage whenever the static graph is partial or a resource type lacks a bundled provider schema (`SCHEMA_UNAVAILABLE`); supports scoped `Validate Resource` (`computePrerequisiteScope`), linked rerun attempts (`attempt`, `previousRunId`), terminal `cancelValidationRun`, and `syncRunWithRevision` stale detection.
- **Workbench & Canvas Runner UI ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):** adds **CloudForge: Validate Architecture** (`cloudforge.validateArchitecture`) and **CloudForge: Cancel Validation Run** (`cloudforge.cancelValidation`) in Command Palette and `CloudForge Graph` title bar; displays accessible icon+text status pills on canvas nodes, blocked/passed edge highlighting, a dockable **Runner Timeline** (3 stage cards, coverage notes, Cancel/Rerun, and clickable chronological event rows), and scoped **Validate Resource** inside the Focused Resource Workspace and inspector.

| Check (newly run in `E:\Orca\CloudForge-Code\dace`) | Result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **29/29 passed**, 0 skipped (includes 4 new [validationRunner.test.ts](extensions/cloudforge/test/validationRunner.test.ts) suites). |
| `tsc --noEmit` (TS 7) & `tsc6 --noEmit` (TS 6) on `extensions/cloudforge/tsconfig.json` and `extensions/cloudforge/canvas-src/tsconfig.json` | Passed with 0 errors. |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Built cleanly (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css`). |
| `node build/oxlint.ts` & `node --experimental-strip-types build/hygiene.ts` on all Phase 3 files | Passed with 0 errors after formatting `validationRunner.ts`. |
| Live Edge Playwright verification of compiled Webview bundle | **14/14 passed**, **0 console errors**, **0 page errors**; visually inspected [canvas-runner-timeline.png](file:///C:/Users/dalep/.gemini/antigravity-cli/brain/b485a25a-5b7f-463d-a740-47981a091ce1/scratch/canvas-verify-out/canvas-runner-timeline.png). |

**Phases 1–3 packaged-desktop exit evidence (2026-11-22):** rebuilt from clean detached `Z:\CFStage\Code` at `ad83d0d6b58a9418f1b7e908f660118736d5c747` ([CloudForgeProofSetup-x64-ad83d0d6b58.exe](Z:/CFStage/CloudForgeProofSetup-x64-ad83d0d6b58.exe), unsigned, 321,575,746 bytes, SHA-256 `4b1797b831ae58f0c99de444600fc9801fbf4821a8f6943eb4dee77758ce6480`; Rust `ca09ef6`, protocol `1`, SHA-256 `efbe7287ae244bfabb60e27bb2e2009ed963b0e4a5112e1bc89d3c3e780a36e6`; VSIX `7accf785...`). Verified `media/canvas.js` + `media/canvas-style.css` present and `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed with all flags pinned. Live packaged-desktop smoke ([phases1-3-smoke.mjs](Z:/CFStage/smoke/phases1-3-smoke.mjs), report [report-phases1-3-ad83d0d6b58.json](Z:/CFStage/smoke/report-phases1-3-ad83d0d6b58.json)) against `Z:\CFStage\VSCode-win32-x64\CloudForge Proof.exe` + real Rust sidecar passed **6/6**: all 3 Rust-parsed resources rendered in Architecture Canvas; Phase 3 **Validate** executed all 3 stages (`Read Architecture`, `Map Dependencies`, `Static Checks`) with status badges and Runner Timeline (`01-phase3-runner.png` inspected); Phase 2 Focused Resource Workspace typed reference chip + schema inputs produced aligned `# Unsaved draft preview` HCL (`02-phase2-workspace.png` inspected); `Advanced (Open Source)` opened native `main.tf` with bytes preserved; external edit triggered `STALE_SOURCE` banner; `0` payload `cloudforge-service.exe` orphans remained after quit; `%LOCALAPPDATA%\CloudForge\service\consent.json` restored cleanly. Note: visual inspection of `01-phase3-runner.png` observed that Rust `readArchitecture` emits `reference` edges from dependent→dependency (`apps → vnet_hub → hub`), which reverses left-to-right flow relative to provision order; align edge orientation in layout/runner in a follow-up pass.

**Next actions:**
- Rebuild the Windows x64 installer from `main` (`86cd0782e31` or later) once ready to package Phase 4 (Desktop Foundation) together with Phases 1–3, and verify `readArchitecture` edge orientation (`fromId`/`toId`) for left-to-right dependency layout.
- Cross-repo (Rust `Z:\CloudForge-Backend`): expose scoped `catalogue` schema/draft rendering (Phase 2), background cursor-based validation runs (Phase 3), and revision-checked atomic guarded Terraform save (Phase 4) in the canonical service protocol.

### Phase 4 (Desktop Foundation): Shared Draft Document, Semantic Undo/Redo & Reviewable HCL Generation (2026-11-22)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (on top of `ad83d0d6b58`) with zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`. Keeps all edits strictly in memory bound to `baseSourceRevision` until Rust's guarded atomic save capability is approved and connected in `Z:\CloudForge-Backend`.

- **Shared semantic draft model ([draftDocument.ts](extensions/cloudforge/src/canvas/draftDocument.ts)):** introduces `DraftDocument` as the single architecture model shared across Visual Design, Technical Design, Focused Resource Workspace, and the Validation Runner (`projectDraftGraph`), with a single semantic undo/redo stack (`applyDraftEdit`, `undoDraftEdit`, `redoDraftEdit`, `revertDraftDocument`) covering `addResource`, `duplicateResource`, atomic `deleteResource` (removing and restoring connected edges together), cycle-safe `connectResources` (rejecting self-loops, duplicate edges, and cycles), and `updateDraft`. Presentation state (`theme`, `grid`, `mode`, `viewport`) stays completely outside undo history. `generateTerraformPreview` emits deterministic, read-only Terraform HCL for all added and modified schema-backed resources plus an explicit removal summary without mutating disk files.
- **Contextual authoring UI ([canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css), [canvas-src/tsconfig.json](extensions/cloudforge/canvas-src/tsconfig.json)):** adds a contextual `+ Add` disclosure for the 6 schema-backed Azure networking types, dashed `Draft` indicators on added nodes, inspector `Duplicate`, `Delete`, and cycle-safe `Connect dependency` controls, a contextual dirty-state header group (`Undo` / `Redo` / `Review HCL` / `Revert Draft`, shown only once draft edits exist, plus `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z` / `Ctrl+Y`), and an accessible **Review Generated Terraform HCL** modal (`Escape` focus restore). Also formatted [validationRunner.ts](extensions/cloudforge/src/canvas/validationRunner.ts) via `build/lib/formatter.ts --replace` so `build/hygiene.ts` passes with zero notices.

| Check (newly run in `E:\Orca\CloudForge-Code\dace`) | Result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **32/32 passed**, 0 skipped (includes 3 new [draftDocument.test.ts](extensions/cloudforge/test/draftDocument.test.ts) suites). |
| `tsc --noEmit` (TS 7) & `tsc6 --noEmit` (TS 6) on `extensions/cloudforge/tsconfig.json` and `extensions/cloudforge/canvas-src/tsconfig.json` | Passed with 0 errors. |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Built cleanly (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css`). |
| `node build/oxlint.ts` & `node --experimental-strip-types build/hygiene.ts` on all Phase 4 files + `validationRunner.ts` | Passed with 0 errors and 0 formatting notices. |
| Live Edge Playwright verification of compiled Webview bundle | **20/20 passed**, **0 console errors**, **0 page errors** (verifies `+ Add`, Visual↔Technical persistence, `Duplicate`, `Delete`, atomic `Undo`, **Review Generated Terraform HCL** modal, `Escape` close, and `Revert Draft`; visually inspected `canvas-phase4-hcl-review.png`). |

**Remaining for Phase 4 cross-repo completion:** Rust owner implements revision-checked, previewed, atomic guarded Terraform save (`saveDraft` / guarded patch) in `Z:\CloudForge-Backend` and exposes it through the canonical service protocol before the desktop enables writing drafts to disk.

### Auto-open project architecture & Stage 3/4 service broker wiring (2026-11-22)

Implemented on `fxrazor/auto-open-and-stage3-4` in isolated worktree `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (rebased onto `86cd0782e31` and fast-forward merged into local `main` at `92625488807`). Coordinates with Rust `Z:\CloudForge-Backend` `main` at `3e17be1` (Stage 3 catalogue/draft RPCs `3a9130c` and Stage 4 offline validation runner RPCs `e2332d0`).

- **Auto-open architecture on project load:**
  - Added pure `selectDefaultArchitecture(project, lastArchitectureName?)` in [model.ts](extensions/cloudforge/src/project/model.ts): skips architectures backed by `missing`/`changed`/`notInWorkspace` repos, prefers the last-opened architecture by display name (case-insensitive across per-grant opaque ID changes), and falls back to the first available architecture.
  - Updated [controller.ts](extensions/cloudforge/src/project/controller.ts) to persist `cloudforge.lastArchitectureName` in `context.workspaceState` whenever an architecture opens (click or post-import) and automatically call `openArchitecture(...)` on initial `doConnect()`, landing reopened CloudForge projects directly on the Architecture Canvas tab without re-yanking focus on subsequent folder refreshes.
  - Added `workspaceContains:*.tf` and `workspaceContains:*.tf.json` to `activationEvents` in [package.json](extensions/cloudforge/package.json).
- **Stage 3 & Stage 4 Electron-main broker + Workbench bridge wiring:**
  - Extended [cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts) with Stage 3 (`listCatalogueSnapshots`, `listCatalogueTypes`, `getResourceFormSchema`, `renderResourceDraft`) and Stage 4 (`startValidationRun`, `pollValidationRun`, `cancelValidationRun`) methods and `-32011` (`SCHEMA_UNAVAILABLE`) error mapping.
  - Added strict parameter validation (including `SnapshotKey`, `DraftBody`, `expectedSourceRevision`, and `maxEvents` 1..=512; rejecting unknown fields and path parameters) in [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts).
  - Forwarded Stage 3 read-only catalogue methods and active-scope-checked Stage 4 validation methods through `_cloudforge.callService` in [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts).
  - Added tests in [projectModel.test.ts](extensions/cloudforge/test/projectModel.test.ts) and [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts).

| Check (newly run on `92625488807` in `Z:\CloudForge-Code`) | Result |
| --- | --- |
| `node --experimental-strip-types build/hygiene.ts` & `node build/oxlint.ts` (all 8 changed files) | Passed (0 errors, 0 warnings). |
| `node extensions/cloudforge/esbuild.mts` | Passed. |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **33/33 passed**, 0 skipped. |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit` & `tsc -p src/tsconfig.json --noEmit --skipLibCheck` | Passed (0 errors). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **41/41 Electron-main tests passed**. |

**Remaining gaps & next actions:**
- Not run: full Windows x64 installer rebuild packaging the new Rust service (`e2332d0`) together with this desktop revision (`92625488807`) and live installed smoke verifying auto-open on project reopen.
- Connect the Architecture Canvas Webview (`canvasPanel.ts` / `canvas-src/index.ts`) to call the newly wired Stage 3 (`getResourceFormSchema` / `renderResourceDraft`) and Stage 4 (`startValidationRun` / `pollValidationRun` / `cancelValidationRun`) RPCs against the live Rust service.

### Stage 5 guarded draft save broker wiring (2026-11-22)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (rebased onto `3980ac11ea7`, fast-forward merged into `main` at `5b802643203`). Pairs with Rust `Z:\CloudForge-Backend` `main` at `9581a4d` (Stage 5 service revision `311ed186308236bd11ad86baf0d965699af34d19`, release `cloudforge-service.exe` 2,632,704 bytes, SHA-256 `1f69b077e1edb62bcde229b66d728c7ef7f0e4960faace1103dab963d7952f9f`).

- Extended [cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), and [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts) with `previewDraftSave` and `applyDraftSave` (enforcing single top-level `.tf` filename, `<= 512 KiB` UTF-8 payload, 64-hex `expectedSourceRevision`, opaque `previewToken` on apply, active workspace/architecture scope check, and unknown-field rejection).
- Extended [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts) with Stage 5 valid & invalid parameter tests.
- Fresh verification on `5b802643203`: `build/hygiene.ts` & `build/oxlint.ts` passed (0 errors/warnings); `tsc -p src/tsconfig.json --noEmit --skipLibCheck` passed; `node build/next/index.ts transpile` + `scripts\test.bat --run cloudForgeServiceChannel.test.ts --run cloudForgeService.test.ts` passed **41/41 tests**.

**Next actions:**
- Wire the Architecture Canvas Webview (`canvasPanel.ts` / `canvas-src/index.ts`) to invoke the live Stage 3 (`getResourceFormSchema` / `renderResourceDraft`), Stage 4 (`startValidationRun` / `pollValidationRun` / `cancelValidationRun`), and Stage 5 (`previewDraftSave` / `applyDraftSave`) RPCs.
- Rebuild the Windows x64 installer packaging Rust `311ed186308236bd11ad86baf0d965699af34d19` + desktop `main` and run installed smoke.

### Live Architecture Canvas wiring for Stage 3, Stage 4, and Stage 5 RPCs (2026-11-22)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` and fast-forward merged into local `main` at `8a6bc8d0037`. Pairs end-to-end with Rust `Z:\CloudForge-Backend` `main` at `9581a4d` (`311ed186308236bd11ad86baf0d965699af34d19`).

- **Pure-TS service adapters ([serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts)) & strict Webview protocol ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts)):**
  - Added validated narrow Webview intents (`requestValidation`, `cancelValidation`, `requestDraftSavePreview`, `applyDraftSave`, `requestSchema`) enforcing top-level `*.tf` filenames, `<= 512 KiB` UTF-8 content, opaque `previewToken`, and safe Terraform type names with zero path-taking parameters.
  - Added Stage 3 (`parseCatalogueSnapshots`, `selectBestSnapshotForType`, `mapRustFormSchemaToCanvasFormSchema`), Stage 4 (`parseValidationStart`, `parseValidationPoll`, `mapServiceValidationPollToRun`), and Stage 5 (`parseDraftSavePreview`, `parseDraftSaveApply`, `draftSaveErrorMessage`) adapters with unit coverage in [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts).
- **Extension host & Webview integration ([canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - **Stage 4 live Runner View:** clean architectures delegate **Validate** / **Validate Resource** to `startValidationRun` + cursor-batched `pollValidationRun` (streaming live status updates and supporting `cancelValidationRun`), falling back gracefully (`localOnly: true`) if an older service does not support Stage 4, while unsaved local drafts continue validating in memory.
  - **Stage 5 guarded Terraform draft save:** upgraded the **Review Generated Terraform HCL** modal with a two-step **Preview Save** (`previewDraftSave` showing create/replace target, `+added/-removed` line counts, SHA-256 digest, and any `SENSITIVE_LITERAL` warnings without values) -> **Apply Saved Changes** (`applyDraftSave` with one-shot `previewToken`), automatically refreshing both the `CloudForge Graph` tree and Architecture Canvas to `newSourceRevision` and clearing the dirty draft state on success.
  - **Stage 3 live provider catalogue hydration:** queries `listCatalogueSnapshots` on canvas load and fetches verified `getResourceFormSchema` snapshots on demand when opening the Focused Resource Workspace for resource types beyond the 6 bundled Azure networking schemas.

| Check (newly run on `8a6bc8d0037` in `Z:\CloudForge-Code`) | Result |
| --- | --- |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Passed (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css` rebuilt cleanly). |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit` & `tsc -p extensions/cloudforge/canvas-src/tsconfig.json --noEmit` | Passed (0 errors). |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **36/36 passed**, 0 skipped (includes 3 new [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts) suites). |
| `node --experimental-strip-types build/hygiene.ts` & `node build/oxlint.ts` (all 7 changed files) | Passed (0 errors, 0 warnings). |

**Remaining gaps & next actions:**
- Not run: full Windows x64 installer rebuild packaging Rust `cloudforge-service.exe` (`311ed186308236bd11ad86baf0d965699af34d19`, SHA-256 `1f69b077e1edb62bcde229b66d728c7ef7f0e4960faace1103dab963d7952f9f`) with desktop `main`, and live installed smoke verifying auto-open on project reopen, live Stage 4 validation, and Stage 5 guarded save end-to-end.
- Follow-up: align `readArchitecture` edge orientation (`fromId`/`toId`) for left-to-right dependency layout as noted in the Phases 1–3 smoke report.
- `main` remains local-only in both repositories (not pushed to `origin/main`).

### Stage 1–5 Edge Orientation Fix, Windows x64 Installer Rebuild & Live End-to-End Smoke (2026-11-22)

Completed on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (`401a948f404`, fast-forwarded to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Left-to-right edge orientation ([layout.ts](extensions/cloudforge/src/canvas/layout.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [canvasModel.test.ts](extensions/cloudforge/test/canvasModel.test.ts)):** added `orientServiceEdgesForCanvas` to normalize Rust `readArchitecture` `reference`/`explicit` edges (`dependent → prerequisite`) into provision-order dataflow edges (`prerequisite → dependent`) in `toCanvasSnapshot`, aligning canvas layout, inspector Upstream/Downstream lists, and scoped validation prerequisites. Verified with `37/37` extension tests, TS 6 & TS 7, `esbuild`, `oxlint`, and `build/hygiene.ts`.
- **Stage 1–5 Windows x64 installer rebuild (`401a948f404` + Rust `311ed18`):** built from clean detached `Z:\CFStage\Code` at `401a948f404d88c2a2e58a150e5c9c10bbdf3b25` with Stage 5 Rust `cloudforge-service.exe` (`311ed186308236bd11ad86baf0d965699af34d19`, 2,632,704 bytes, SHA-256 `1f69b077e1edb62bcde229b66d728c7ef7f0e4960faace1103dab963d7952f9f`) and pinned VSIX `ms-vscode.js-debug@1.140.1` (`7accf785...`).

| Artifact or check | Verified result |
| --- | --- |
| Installer | [CloudForgeProofSetup-x64-401a948f404.exe](Z:/CFStage/CloudForgeProofSetup-x64-401a948f404.exe), unsigned, `321,788,527` bytes, SHA-256 `4f21a826055af2786ff14032d73b3d85342896b070aeed001357e69c904f7066`. |
| Payload hygiene & manifest verify | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed with all flags pinned. |
| Live Stage 1–5 packaged-desktop smoke ([stages1-5-smoke.mjs](Z:/CFStage/smoke/stages1-5-smoke.mjs), [report-stages1-5-401a948f404.json](Z:/CFStage/smoke/report-stages1-5-401a948f404.json)) against `Z:\CFStage\VSCode-win32-x64\CloudForge Proof.exe` + real Stage 5 Rust sidecar | **8/8 passed** (screenshots `01-stage4-live-runner-oriented.png`, `02-stage5-readonly-refused.png`, `03-stage5-preview-save.png`, `04-stage5-applied-refreshed.png` inspected): (1) `vnet_hub` laid out left of `apps` with `hub` upstream and `apps` downstream; (2) Stage 4 live Rust validation ran `workspace-...-run-1` (`Read Architecture (Rust)`, `Map Dependencies (Rust)`, `Static Checks`) with `Passed` pills on all 3 nodes; (3) Stage 5 refused draft save on imported read-only repo with `SCOPE_DENIED`; (4) reopening `StagesProject` auto-opened remembered `Hub Studio` Architecture Canvas with zero clicks; (5) directly opened local Terraform root loaded 2 resources; (6) `+ Add` Public IP + typed reference chip + **Preview Save** validated HCL (`Create cloudforge_draft.tf`, `+11 / -0 lines`) without writing to disk; (7) **Apply Saved Changes** atomically wrote `cloudforge_draft.tf` (454 bytes) and refreshed canvas to `rev 69bae198` showing 3 clean resources with `hub → pip` arrow; (8) `0` payload `cloudforge-service.exe` orphans remained after quit and `%LOCALAPPDATA%\CloudForge\service\consent.json` was restored cleanly. |

**Real-world UX gap discovered on user install (`Z:\CloudLab Forge\project1`) & desktop fix (2026-11-22):**
1. **Project-root `.tf` discovery & local architecture creation ([terraformDetection.ts](extensions/cloudforge/src/terraformDetection.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [index.ts](extensions/cloudforge/src/project/index.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [terraformDetection.test.ts](extensions/cloudforge/test/terraformDetection.test.ts)):**
   - Added pure `findProjectRootTerraformFiles` (filename-only scan for top-level `.tf`/`.tf.json` plus companion `.tfvars`/`.tfvars.json`, ignoring markers, dotfiles, and folders).
   - Added **CloudForge: New Architecture…** (`cloudforge.createArchitecture`) in the Command Palette, `CloudForge Project` title bar (`+`), and empty-project welcome view (preserving all 4 Git provider clone links and existing-repo hint). Creates a writable `architectures/<name>/` folder with `cloudforge.architecture.json`, optionally moves root-level Terraform files into it (or creates a starter `main.tf`), refreshes the project, and opens the new architecture immediately in the Architecture Canvas.
   - Added automatic `offerAdoptRootTerraform` prompt on project connect when a project has `0` architectures and top-level `.tf` files sit in its root folder (such as `Z:\CloudLab Forge\project1`).
   - Verified in `E:\Orca\CloudForge-Code\dace`: `38/38` extension unit tests passed (`0` skipped), TS 6 & TS 7 clean, `node extensions/cloudforge/esbuild.mts` clean, `oxlint` & `build/hygiene.ts` clean (`0` errors/warnings).

**Remaining gaps & exact next actions:**
1. **Rebuild Windows x64 installer** from desktop `main` (including `cloudforge.createArchitecture` + root `.tf` adoption) with Rust `311ed18` (`1f69b077...`) and install/upgrade `%LOCALAPPDATA%\Programs\CloudForge Proof` so `Z:\CloudLab Forge\project1` prompts to adopt its root `.tf` files into a local architecture automatically.
2. **Startup window noise:** upstream Code OSS's Sessions window (`window1`, `sessions.desktop.main.js`) logs `TypeError: Cannot read properties of undefined (reading 'hasMaximizedView')` and does not activate `cloudforge.cloudforge` until a project/workspace is opened; review default window/onboarding startup in `product.json` / workbench config.
3. **Push Rust `Z:\CloudForge-Backend` `main` (`9581a4d`)** to `origin/main` when ready (this session did not modify `Z:\CloudForge-Backend`).

### Canvas-First Frontend Design Polish, Installer Rebuild & Installed Upgrade (2026-11-23)

Completed on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (`ff70423bf38`, rebased onto `d4d23652223` Sessions startup guard and `9a7bf1728de` New Architecture / root `.tf` adoption, fast-forwarded to `Z:\CloudForge-Code` `main`, and pushed to `origin/main`). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Canvas-first UI & layout polish ([layout.ts](extensions/cloudforge/src/canvas/layout.ts), [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [canvasModel.test.ts](extensions/cloudforge/test/canvasModel.test.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Compacted the header into a single 44px row (title + single scannable status chip + clickable validation pill, `Visual Design | Technical Design`, `+ Add`, contextual `Undo`/`Redo`/`Review HCL`/`Revert Draft`, `List`/`Inspector`, consolidated `View` popover, and `Validate`).
  - Defaulted `inspectorOpen: false` so initial/unselected canvas views open 100% full-bleed; Inspector opens contextually on resource selection, collapses on empty-canvas click, and provides a focus-restoring `×` close button.
  - Ordered provider groups by minimum topological layer (`Azure Resources → Azure Networking → Azure Storage → Azure Compute`) and added smart horizontal/vertical edge anchors (`orientation: 'horizontal' | 'vertical'`) so cross-group arrows flow cleanly top-to-bottom without U-turns.
  - Added CSP-safe offline SVG category glyphs (`network`, `security`, `compute`, `storage`, `module`, `resource`) inside provider-tinted card and `+ Add` menu badges, frosted group headers, glassmorphic floating zoom bar, floating `?` keyboard-shortcuts popover, and an empty starter architecture welcome card.

| Artifact or check | Verified result |
| --- | --- |
| Unit tests, TS 6 & TS 7, esbuild, oxlint, hygiene (`ff70423bf38`) | **38/38** extension tests passed (`0` skipped), TS 6 & TS 7 clean, `esbuild.mts` + `esbuild.webview.mts` clean, `oxlint` & `build/hygiene.ts` clean (`0` errors/warnings). |
| Live Edge Playwright polish check (`frontend-polish-verify.mjs`) | **6/6 passed**, 0 console/page errors (`headerHeight: 44`, `inspectorInitial: 0`, `glyphCount: 6`; `01-visual-dark-fullbleed.png` & `02-technical-light-validated.png` inspected). |
| Windows x64 installer (`ff70423bf38` + Rust `311ed18`) | [CloudForgeProofSetup-x64-ff70423bf38.exe](Z:/CFStage/CloudForgeProofSetup-x64-ff70423bf38.exe), unsigned, `321,748,485` bytes, SHA-256 `306c77327525e190b0bad36a8796c7f1fd95e8a07eba6908c1eec86f4f0b4721`; Rust `311ed186308236bd11ad86baf0d965699af34d19` (`1f69b077...`), VSIX `7accf785...`. |
| Payload hygiene & manifest verify | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on both built payload and installed app. |
| Live packaged-desktop smoke ([root-adopt-and-polish-smoke.mjs](Z:/CFStage/smoke/root-adopt-and-polish-smoke.mjs), [report-root-adopt-ff70423bf38.json](Z:/CFStage/smoke/report-root-adopt-ff70423bf38.json)) | **5/5 passed** (`01-adopted-fullbleed-canvas.png`, `02-adopted-validated.png`, `03-adopted-stage5-saved.png` inspected): automatic root `.tf`/`.tfvars` adoption prompt (`Create Architecture…`) moved files into `architectures/Hub` and opened full-bleed canvas (`headerHeight: 44`, `inspectorHidden: true`, top-to-bottom + left-to-right flow, 3 SVG glyphs); live Stage 4 Rust validation passed (3/3 `Passed` pills); live Stage 5 guarded save wrote `cloudforge_draft.tf` into `architectures/Hub` and refreshed to 4 clean resources; `0` payload sidecar orphans remained after quit. |
| Silent per-user upgrade install (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`ff70423bf38` + Rust `311ed18`), `tsconfig.typecheck.tsbuildinfo` absent, `consent.json` preserved. |

**Remaining next actions:**
1. Push local `Z:\CloudForge-Backend` `main` (`01e1b4b`) to `origin/main` when ready (this session did not modify `Z:\CloudForge-Backend`).
2. Add Authenticode signing prior to the pre-Inno `serviceArtifact.ts --verify` gate for signed releases, and consider adding a Stage 3 provider schema snapshot download/import workflow for providers beyond the 6 bundled offline Azure networking schemas.

### Stage 6: Offline Provider Dependencies & Scoped Cloud Region Metadata Integration (2026-11-23)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`4e7b58a64ea` + `2569bd924ad`, fast-forward merged into local `Z:\CloudForge-Code` `main`). Pairs end-to-end with Rust `Z:\CloudForge-Backend` `main` at `a3dd202` (Stage 6 service revision `c4ffa00981d3505e965faf9749bde5fded1fbdc4`, release `cloudforge-service.exe` 3,078,144 bytes, SHA-256 `7aa6005e7555b1dcc689fccf0d6907dae07eb874c88005412e22302adc811070`).

- **Electron-main broker & Workbench bridge (`4e7b58a64ea`):** extended [cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), and [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts) with `inspectDependencies` (active workspace/architecture scope check, optional `expectedSourceRevision` and `engine`) and `listCloudRegions` (strict `provider`/`scope`/`configuredRegions` validation, unknown-field rejection).
- **Architecture Canvas UI (`2569bd924ad`):** extended [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), and [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts):
  - Hydrates live Azure, AWS, and Google Cloud region lists from `listCloudRegions` on canvas ready to populate `location`/`region` dropdown pickers in the Focused Resource Workspace (preserving bundled defaults gracefully on older sidecars).
  - Queries `inspectDependencies` per architecture revision and displays a scannable **Providers & locks** section inside the contextual Inspector (`engine`, lock file state, per-provider `locked`/`unlocked`/`conflict`/`lockOutsideConstraints` status, requirement/conflict counts, and unused lock entries) without altering the 44px full-bleed header.

| Check (newly run on `4e7b58a64ea` / `2569bd924ad` in `Z:\CloudForge-Code`) | Result |
| --- | --- |
| `build/hygiene.ts` & `build/oxlint.ts` (all 10 changed files across broker + canvas) | Passed (0 errors, 0 warnings). |
| `tsc -p src/tsconfig.json --noEmit --skipLibCheck`, `tsc -p extensions/cloudforge/tsconfig.json --noEmit`, `tsc -p extensions/cloudforge/canvas-src/tsconfig.json --noEmit` | Passed (0 errors). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run cloudForgeServiceChannel.test.ts --run cloudForgeService.test.ts` | **41/41 Electron-main tests passed**. |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Passed (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css`). |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **39/39 extension tests passed**, 0 skipped. |
| Windows x64 installer (`5b02f7db16a` + Rust `c4ffa00`) | [CloudForgeProofSetup-x64-5b02f7db16a.exe](Z:/CFStage/CloudForgeProofSetup-x64-5b02f7db16a.exe), unsigned, `321,864,095` bytes, SHA-256 `3dbaade95bc9ab95e2a535fe543cc4c19e163414ee4c4aec96a9882c0b67d567`; Rust `c4ffa00981d3505e965faf9749bde5fded1fbdc4` (`7aa6005e...`), VSIX `7accf785...`. |
| Payload hygiene & manifest verify | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on both built payload and installed app. |
| Live Stage 6 packaged-desktop smoke ([stage6-smoke.mjs](Z:/CFStage/smoke/stage6-smoke.mjs), [report-stage6-5b02f7db16a.json](Z:/CFStage/smoke/report-stage6-5b02f7db16a.json)) | **5/5 passed** (`01-stage6-inspector-providers.png`, `02-stage6-live-regions-picker.png`, `03-stage6-saved-swedencentral.png` inspected): `inspectDependencies` rendered **Providers & locks (1)** (`terraform (inferred) · lock valid`, `hashicorp/azurerm`, `locked 5.14.0 · 2 requirements`, `1 unused lock entry.`); `listCloudRegions` hydrated all 24 Azure regions (`25` select options incl. `swedencentral` & `australiaeast`); Stage 4 live validation ran cleanly on the Stage 6 sidecar; Stage 5 guarded save wrote `swedencentral` to `cloudforge_draft.tf` (460 bytes) and refreshed to 4 resources; `0` payload sidecar orphans remained after quit. |
| Silent per-user upgrade install (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`5b02f7db16a` + Rust `c4ffa00`), `consent.json` SHA-256 preserved byte-for-byte (`ee409e0c...`). |

**Remaining next actions:**
1. Push local `main` branches (`Z:\CloudForge-Backend` and `Z:\CloudForge-Code`) to `origin/main` when ready. *(Desktop `main` pushed to `origin/main`; Rust `Z:\CloudForge-Backend` `main` remains local-only.)*
2. Authenticode signing hook and Stage 3 provider schema snapshot import landed in `70b0f940aad`; package and verify with the matching Rust service build when ready.

### Phase 5 (Desktop): Architecture Layers, Visual Frames, Annotations, Alignment & SVG/PNG/Markdown Export + Stage 6/Phase 5 Installer & Live Smoke (2026-11-23)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (`c05b027706f`, fast-forwarded to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Architecture layers & presentation-only organisation ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [layout.ts](extensions/cloudforge/src/canvas/layout.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Added 5-layer classification (`Infrastructure`, `Platforms`, `Applications`, `Security`, `Operations`) with persisted `hiddenLayers` toggles inside the `View` popover and a contextual header chip showing hidden layers or hidden validation findings (`Show all` restore).
  - Added persisted **Visual Frames** (`CanvasFrame`: create/wrap selection, rename, accent color cycle, drag with contained nodes, delete without touching Terraform semantics), **Sticky Annotations** (`CanvasAnnotation`: draggable, editable, color-coded notes), **drag-and-snap node positioning** (16px grid snap + live magnetic alignment guide lines, persisted per mode in `nodePositions` outside semantic undo history, with `Reset Auto-Layout`), and a contextual bottom-center **Multi-Selection Toolbar** (`Shift+Click`/`Ctrl+Click` -> `Align Left`, `Align Top`, `Center Y`, `Distribute`, `Wrap Frame`, `Clear`).
- **Offline Diagram & Architecture Report Export ([exportDiagram.ts](extensions/cloudforge/src/canvas/exportDiagram.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - Added pure offline `renderArchitectureSvg` and `renderArchitectureMarkdownReport` supporting `Full Architecture`, `Selection`, and named `Frame` scopes, `Light`/`Dark` themes, optional validation badges, annotations, Stage 6 provider dependency lock tables, and revision provenance footers.
  - Added offline 2× Retina PNG rasterization in the Webview and trusted `exportArtifact` save routing through `window.showSaveDialog` + `workspace.fs.writeFile` (plus `cloudforge.exportCanvas` / `Ctrl+Shift+E` and `View -> Export Diagram / Report…`).

| Artifact or check | Verified result |
| --- | --- |
| Unit tests, TS 6 & TS 7, esbuild, oxlint, hygiene (`c05b027706f`) | **43/43** extension tests passed (`0` skipped; includes 4 new [phase5Canvas.test.ts](extensions/cloudforge/test/phase5Canvas.test.ts) suites), TS 6 & TS 7 clean on extension & webview, `esbuild.mts` + `esbuild.webview.mts` clean, `oxlint` & `build/hygiene.ts` clean (`0` errors/warnings). |
| Live Edge Playwright Phase 5 check (`phase5-verify.mjs`) | **6/6 passed**, 0 console/page errors (`headerHeight: 44`, `svgChars: 7456`, `pngBase64Chars: 273088`; screenshots inspected). |
| Windows x64 installer (`c05b027706f` + Rust Stage 6 `c4ffa00`) | [CloudForgeProofSetup-x64-c05b027706f.exe](Z:/CFStage/CloudForgeProofSetup-x64-c05b027706f.exe), unsigned, `321,856,635` bytes, SHA-256 `5618829753d18e5aab4fcb26177eef9035fe13e9215931d2bd02eecaa29053d6`; Rust `c4ffa00981d3505e965faf9749bde5fded1fbdc4` (`3,078,144` bytes, SHA-256 `7aa6005e7555b1dcc689fccf0d6907dae07eb874c88005412e22302adc811070`), VSIX `7accf785...`. |
| Payload hygiene & manifest verify | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on built payload and installed app. |
| Live Stage 6 + Phase 5 packaged-desktop smoke ([stage6-phase5-smoke.mjs](Z:/CFStage/smoke/stage6-phase5-smoke.mjs), [report-stage6-phase5-c05b027706f.json](Z:/CFStage/smoke/report-stage6-phase5-c05b027706f.json)) | **6/6 passed** (`01-stage6-providers-locks.png`, `02-phase5-frames-notes-layers.png`, `03-phase5-export-modal.png` inspected): auto-opened `LandingZone` (4 resources); live Stage 6 `inspectDependencies` displayed `Providers & locks` (`terraform (inferred) · lock valid`, `hashicorp/azurerm`, `locked 5.14.0`); live Stage 6 `listCloudRegions` hydrated `25` Azure regions into the `location` picker; Phase 5 multi-select `Wrap Frame`, Sticky Note, and `Security` layer hide/restore verified; Phase 5 Export modal rendered live SVG preview + Markdown report containing `hashicorp/azurerm` `5.14.0`; `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Silent per-user upgrade install (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`c05b027706f` + Rust `c4ffa00`), `tsconfig.typecheck.tsbuildinfo` absent, `consent.json` preserved. |

**Remaining next actions:**
1. **Phase 6 (Modules, Reusable Patterns & Scale):** add Terraform module drill-down with breadcrumb navigation, typed module input/output inspection, reusable starter architecture templates (e.g., Azure Hub-Spoke Network), and bounded group pagination/level-of-detail for large graphs.
2. **Release & cross-repo backlog:** push local `Z:\CloudForge-Backend` `main` to `origin/main` when ready; package `70b0f940aad` (Authenticode signing hook + Stage 3 provider schema snapshot import) once paired with its matching Rust service revision.

### Authenticode Signing Hook, Stage 3 Provider Schema Snapshot Import & Combined Packaging (2026-11-23)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`70b0f940aad`, fast-forward merged into `Z:\CloudForge-Code` `main` and pushed to `origin/main`). Pairs end-to-end with Rust `Z:\CloudForge-Backend` `main` (`bf2978d`, service revision `18f6ce6410cf09e21c6952151eb09752fc4d7c28`, `3,198,976` bytes, SHA-256 `03ef9f7cff2c613556e3b4b5f92ead5b0ac787db7b81ddaf83e20f708b9205e4`, pushed to `origin/main`).

- **Optional Authenticode service signing ahead of `serviceArtifact.ts --verify` ([package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1), [service-artifact.md](docs/cloudforge/service-artifact.md)):**
  - Added optional `-SignCertificateThumbprint` (`40-hex SHA-1`), `-SignTimestampUrl` (default `https://timestamp.digicert.com`), and `-RequireSignedService`.
  - When `-SignCertificateThumbprint` is provided, verifies the input `-ServiceSha256`, copies `cloudforge-service.exe` to a temporary file, runs `signtool.exe sign /fd SHA256 /sha1 <thumbprint> /tr <timestampUrl> /td SHA256`, verifies `(Get-AuthenticodeSignature).Status -eq 'Valid'`, recomputes the post-sign SHA-256, and passes those final signed bytes and digest to both `serviceArtifact.ts` and the pre-Inno `serviceArtifact.ts --verify` gate (cleaning up the temp copy in `finally` and reporting `ServiceSigned` in output JSON). Unsigned proof builds remain unchanged when omitted; `-RequireSignedService` fails fast on unsigned binaries.
- **Stage 3 Provider Schema Snapshot Import broker & command ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [extension.ts](extensions/cloudforge/src/extension.ts)):**
  - Wired `inspectCatalogueSchemaFile` (extension sends `{}`; Electron main opens native `.json` picker, rejects UNC/non-local paths with `SCOPE_DENIED`, returns `CANCELLED` if dismissed, passes `{ schemaPath }` to Rust) and `importCatalogueSnapshot` (strict validation of `previewId`, 3-segment `address`, `version`, `engineName`, `engineVersion`).
  - Added **CloudForge: Import Provider Schema Snapshot…** (`cloudforge.importProviderSchema`) command that inspects a chosen `providers schema -json` file, pre-fills version from any adjacent `.terraform.lock.hcl`, publishes the verified snapshot into `<service_data_dir>/catalogue`, clears cached schemas, and refreshes the Architecture Canvas.

| Artifact or check (run on `70b0f940aad` + Rust `18f6ce6`) | Verified result |
| --- | --- |
| PowerShell AST parse & `-RequireSignedService` guardrail | AST OK (`1059` tokens); `-RequireSignedService` exited `1` with clear `NotSigned` error against unsigned `cloudforge-service.exe`. |
| `build/hygiene.ts` & `build/oxlint.ts` (all 9 changed files) | Passed (`0` errors, `0` warnings). |
| `node --test build/lib/test/cloudforgeServiceArtifact.test.ts` | **73/73 passed**. |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit`, `esbuild.mts`, `esbuild.webview.mts`, `node --test extensions/cloudforge/test/*.test.ts` | **43/43 extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **42/42 Electron-main tests passed**. |
| Windows x64 installer (`70b0f940aad` + Rust `18f6ce6`) | [CloudForgeProofSetup-x64-70b0f940aad.exe](Z:/CFStage/CloudForgeProofSetup-x64-70b0f940aad.exe), unsigned (`ServiceSigned: false`), `321,898,996` bytes, SHA-256 `8188a8b00a7cdc9df1c7db5208ed8f048ec1bfd4da47e077844cb8ee4e1fa8ce`; Rust `18f6ce6410cf09e21c6952151eb09752fc4d7c28` (`03ef9f7c...`), VSIX `7accf785...`. |
| Payload hygiene & `serviceArtifact.ts --verify` | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed. |
| Live packaged-desktop smoke ([stage6-smoke.mjs](Z:/CFStage/smoke/stage6-smoke.mjs), [report-stage6-70b0f940aad.json](Z:/CFStage/smoke/report-stage6-70b0f940aad.json)) | **5/5 passed** (`01-stage6-inspector-providers.png` inspected): Stage 6 `inspectDependencies` (`Providers & locks`, `terraform (inferred) · lock valid`, `locked 5.14.0 · 2 requirements`, `1 unused lock entry.`), Stage 6 `listCloudRegions` (24 Azure regions incl. `swedencentral` & `australiaeast`), Stage 4 live validation, Stage 5 guarded save with `swedencentral`, and `0` sidecar orphans after quit. |
| Per-user installed upgrade (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Deferred because an existing `CloudForge Proof.exe` desktop session was open during verification (Inno exited `1` safely without interrupting the open app; `consent.json` SHA-256 `ee409e0c...` untouched). Close `CloudForge Proof.exe` and run `CloudForgeProofSetup-x64-70b0f940aad.exe` to upgrade the installed app. |

**Next actions:**
1. Close any open `CloudForge Proof.exe` window and run `Z:\CFStage\CloudForgeProofSetup-x64-70b0f940aad.exe` to upgrade `%LOCALAPPDATA%\Programs\CloudForge Proof` to the combined Phase 5 + Stage 6 + Stage 3 schema import build.
2. When a Windows code-signing certificate is installed on the build host, pass `-SignCertificateThumbprint <40-hex>` (and optionally `-RequireSignedService`) to `build/cloudforge/package-win32-x64.ps1` for signed releases.
3. Proceed to **Phase 6 (Modules, Reusable Patterns & Scale)**: Terraform module drill-down with breadcrumb navigation, typed module input/output inspection, reusable starter architecture templates, and bounded group pagination/LOD for large graphs.

### Stage 7 Live Child Module Drill-Down & Typed I/O Integration (`readModule`, 2026-11-23)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`86478d200cb`, fast-forward merged into `Z:\CloudForge-Code` `main` cleanly on top of Phase 6/7 `65941d7d4ae`). Pairs end-to-end with Rust `Z:\CloudForge-Backend` Stage 7 service revision `ad360e3eca5b5c4209931baba21e3369587092ba` (`3,351,552` bytes, SHA-256 `7580b16aae7dfd89d72b5e0cc4bf037365607758683328593343c93533298ec2`, archived at `Z:\CFStage\service-ad360e3\cloudforge-service.exe`).

- **Electron-main broker & Workbench bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts)):**
  - Wired `readModule` (`{ workspaceId, architectureId, expectedSourceRevision?, modulePath: string[] }`) with active-window scope enforcement and strict `1..=8` safe identifier validation on `modulePath` (zero filesystem paths).
- **Live child module boundary & nested drill-down ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts)):**
  - Upgraded the Phase 6 `Module boundary view` overlay to request live Rust Stage 7 `readModule` data on open and nested drill-down, displaying clickable multi-level breadcrumbs (`architecture / module.net / module.sub`), declared `variable` blocks (`typeExpr`, `passed`/`required`/`optional`, `sensitive`), declared `output` blocks (`sensitive`, description), declared child module resources, clickable nested local child modules, and honest read-only summaries for external registry/git modules (with URL credentials stripped by Rust).

| Check (run on `86478d200cb`) | Verified result |
| --- | --- |
| `build/hygiene.ts` (11 files) & `build/oxlint.ts` (10 files) | Passed (`0` errors, `0` warnings). |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit` & `tsc -p extensions/cloudforge/canvas-src/tsconfig.json --noEmit` | Passed (`0` errors). |
| `node --test extensions/cloudforge/test/*.test.ts` | **48/48 extension tests passed** (`0` skipped; includes Phase 5, Phase 6/7, and Stage 3–7 adapter suites). |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Passed (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css`). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **42/42 Electron-main tests passed**. |

**Remaining next action:**
- Once the sibling session's packaging run in `Z:\CFStage` completes, package `86478d200cb` (Phase 6/7 + Stage 7 `readModule` UI) together with Rust Stage 7 `ad360e3` (`Z:\CFStage\service-ad360e3\cloudforge-service.exe`, SHA-256 `7580b16aae7dfd89d72b5e0cc4bf037365607758683328593343c93533298ec2`) and run a live packaged-desktop smoke verifying nested local module drill-down and typed I/O.

### Stage 8 Broker & Adapter Wiring: Schema Upgrade Impact Diff & Reproducible Export Audit (2026-11-23)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`6476cd0ecd3`, fast-forward merged into `Z:\CloudForge-Code` `main` cleanly on top of Phase 8/9 `bb85491fa81`). Pairs with Rust `Z:\CloudForge-Backend` Stage 8 service revision `a75edf0f42745c57afcaa0df0474b4d2d82f8bbf` (`3,527,680` bytes, SHA-256 `0e1e8d3fa4a472133d6465e6436c9848f756fc8893b74bf72defa1ed640f7767`, archived at `Z:\CFStage\service-a75edf0\cloudforge-service.exe`).

- **Electron-main broker & Workbench bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts)):**
  - Added strict parameter & active-window scope validation for `diffCatalogueSnapshots` (validated `fromKey`/`toKey`, optional paired `workspaceId`/`architectureId` + `expectedSourceRevision`) and `auditExportReadiness` (active scope, optional `expectedSourceRevision` and `engine: "openTofu" | "terraform"`). Zero filesystem paths.
- **Pure-TS adapters ([serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts)):**
  - Added `parseSchemaDiffReport` and `parseExportAuditReport` ready to bind directly into Phase 8 plan/policy/approval review UI.

| Check (run on `6476cd0ecd3`) | Verified result |
| --- | --- |
| `build/hygiene.ts` (6 files) & `build/oxlint.ts` (6 files) | Passed (`0` errors, `0` warnings). |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit` & `node --test extensions/cloudforge/test/*.test.ts` | **52/52 extension tests passed** (`0` skipped). |
| `node extensions/cloudforge/esbuild.mts`, `node build/next/index.ts transpile`, & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **42/42 Electron-main tests passed**. |

**Next actions:**
1. Once `Z:\CFStage` is idle, package desktop `main` (`6476cd0ecd3`+) with Rust Stage 8 `a75edf0` (`Z:\CFStage\service-a75edf0\cloudforge-service.exe`), run live Stage 8 smoke, and silently upgrade `%LOCALAPPDATA%\Programs\CloudForge Proof`.
2. Surface live `auditExportReadiness` and `diffCatalogueSnapshots` results inside the Phase 8 Plan & Policy Review modal.

### Phases 6–9 (Desktop): Patterns, Module Drill-Down/Extract, Checkpoints/Experiments, Plan/Policy/Cost/Approval & Explain/Recipes/Playback + Stage 7 Combined Installer & Live Smoke (2026-11-23)

Completed on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (`65941d7d4ae` for Phases 6–7 and `bb85491fa81` for Phases 8–9, fast-forwarded to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Phase 6 — Modules, Reusable Patterns & Scale ([patterns.ts](extensions/cloudforge/src/canvas/patterns.ts), [draftDocument.ts](extensions/cloudforge/src/canvas/draftDocument.ts), [layout.ts](extensions/cloudforge/src/canvas/layout.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Added versioned, schema-backed **Starter Architecture Patterns** (`Azure Hub Network`, `Azure Secure Spoke`, `Azure Edge Perimeter`) inserted as a single atomic undoable `insertPattern` edit (generating valid Terraform HCL ready for Stage 5 guarded save) via `+ Add` and the Empty Architecture welcome card.
  - Added **Module Boundary Drill-Down** with breadcrumb navigation and `← Back to Parent` focus/selection restoration (upgraded by Stage 7 `86478d200cb` with live Rust `readModule` nested child-module inspection and typed I/O), read-only **Extract-to-Module** refactoring preview (`module` call, `moved {}` state migration blocks, `variables.tf`, `outputs.tf`), **LOD (`full | compact | minimal`)**, and bounded **group pagination** pinning selected/finding nodes.
- **Phase 7 — Checkpoints, Semantic Compare, Experiments & Sample Context ([history.ts](extensions/cloudforge/src/canvas/history.ts), [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts)):**
  - Added bounded **Named Checkpoints** (`Ctrl+Shift+H` / `View -> History & Experiments…`), **Semantic Graph Diff**, one-click **Restore** (automatically saving an `"Auto-backup before restore"` checkpoint first), **Isolated Local Design Experiments** (compare, promote, or discard without touching disk/credentials), and **Pinned Sample Validation Contexts** with explicit freshness detection (`CURRENT` vs `STALE`) surfaced in the header and Runner Timeline.
- **Phase 8 — Full-Root Plan Review, Policies, Cost Estimates & Context-Bound Approval ([planReview.ts](extensions/cloudforge/src/canvas/planReview.ts)):**
  - Added **Plan, Policy, Cost & Recipes** modal (`Ctrl+Shift+R` / `View -> Plan, Policy & Recipes…`) with honest full-root **Offline Draft Preview** plus optional sanitized `terraform show -json` CLI plan import (never retaining sensitive literals), deterministic offline security/governance/provider-lock **Policies** (`CF-SEC-001`, `CF-SEC-002`, `CF-GOV-001`, `CF-DEP-001`), transparent **Estimated Monthly Cost & Delta** (explicitly marking uncatalogued types as `Unknown`), and **Context-Bound Approval** tied to `planFingerprint` + `baseSourceRevision` (requiring explicit acknowledgement for replacements/deletions and invalidating immediately on any edit).
- **Phase 9 — Explain Resource Advisor, Workflow Recipes & Simulated Run Playback ([advisorRecipes.ts](extensions/cloudforge/src/canvas/advisorRecipes.ts)):**
  - Added offline **Explain Resource** modal (from Inspector `Explain`) with explicit data-scope disclosure, schema provenance, transitive blast radius, cost estimate, and clickable **Apply to Draft** advisor proposals (`cloudforge-advisor`, entering normal undo/validation/guarded-save flow).
  - Added **Reusable Workflow Recipes** (`Standard Static Validation`, `Security & Cost Readiness`, `Full Deployment Review Pipeline`) with per-step status and `Select N resource(s)` canvas highlighting, plus **Simulated Run Playback** (`Prev / Play / Pause / Next`) in the Runner Timeline.

| Artifact or check | Verified result |
| --- | --- |
| Unit tests, TS 6 & TS 7, esbuild, oxlint, hygiene (`65941d7d4ae` & `bb85491fa81`) | **51/51** extension tests passed on `bb85491fa81` (`0` skipped; includes [phase67Canvas.test.ts](extensions/cloudforge/test/phase67Canvas.test.ts) and [phase89Canvas.test.ts](extensions/cloudforge/test/phase89Canvas.test.ts)); TS 6 & TS 7 clean on extension & webview; `esbuild.mts` + `esbuild.webview.mts` clean; `oxlint` & `build/hygiene.ts` clean (`0` errors/warnings). |
| Live Edge Playwright checks (`phase67-verify.mjs`, `phase89-verify.mjs`) | **6/6** (Phases 6–7) and **6/6** (Phases 8–9) passed with 0 console/page errors; all 6 visual screenshots inspected. |
| Phases 6–7 installer & live smoke (`65941d7d4ae` + Rust `18f6ce6`) | [CloudForgeProofSetup-x64-65941d7d4ae.exe](Z:/CFStage/CloudForgeProofSetup-x64-65941d7d4ae.exe) (`321,897,895` bytes, SHA-256 `0afb14aa84f88a1a39180cea9430e56ddee5cd802f71c0473e36eab03849658c`); [phase67-smoke.mjs](Z:/CFStage/smoke/phase67-smoke.mjs) ([report-phase67-65941d7d4ae.json](Z:/CFStage/smoke/report-phase67-65941d7d4ae.json)) **5/5 passed** (module drill-down, starter pattern -> live Stage 5 guarded save writing `cloudforge_draft.tf` 1,274 bytes & refreshing to 8 clean resources, checkpoints/experiment/sample context, 0 sidecar orphans). |
| Combined Stages 1–7 + Phases 1–9 installer (`bb85491fa81` + Rust Stage 7 `ad360e3`) | [CloudForgeProofSetup-x64-bb85491fa81.exe](Z:/CFStage/CloudForgeProofSetup-x64-bb85491fa81.exe), unsigned (`ServiceSigned: false`), `321,983,992` bytes, SHA-256 `4d4e25b5758eeeab2d46c69a8da1617f3eb7400e26727b6b9932746455ac7019`; Rust Stage 7 `ad360e3eca5b5c4209931baba21e3369587092ba` (`3,351,552` bytes, SHA-256 `7580b16aae7dfd89d72b5e0cc4bf037365607758683328593343c93533298ec2`), VSIX `7accf785...`. |
| Payload hygiene & manifest verify | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on built payload and installed app. |
| Live Stage 7 + Phases 8–9 packaged-desktop smoke ([stage7-phase89-smoke.mjs](Z:/CFStage/smoke/stage7-phase89-smoke.mjs), [report-stage7-phase89-bb85491fa81.json](Z:/CFStage/smoke/report-stage7-phase89-bb85491fa81.json)) | **7/7 passed** (`01-stage7-live-readmodule.png`, `02-stage7-nested-module.png`, `03-phase89-plan-recipes.png` inspected): auto-opened `ProdPlatform`; live Stage 7 `readModule` inspected `module.network` (`location`/`resource_group_name` vars `string \| passed`, `vnet_id` output, `core` & `subnets` child resources) and drilled into nested `ProdPlatform / module.network / module.subnets` (`workload_subnet_id`); Phase 9 Explain Resource displayed scope disclosure + `$3.65` estimate and applied advisor proposal; Phase 8/9 Plan Review approved exact plan fingerprint and reflected approval in Workflow Recipes & header; Phase 9 Simulated Run Playback scrubbed retained validation events; `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Silent per-user upgrade install (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`bb85491fa81` + Rust Stage 7 `ad360e3`), `tsconfig.typecheck.tsbuildinfo` absent, `consent.json` preserved. |

**Remaining next actions:**
1. Wire live Stage 8 `auditExportReadiness` and `diffCatalogueSnapshots` (broker + adapters landed in `6476cd0ecd3`) into the Phase 8 Plan & Policy Review modal and package with Rust Stage 8 `a75edf0`.
2. When ready for signed releases, pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.

### Stage 8 Live Plan & Policy Review UI + Combined Stages 1–8 / Phases 1–9 Installer, Live Smoke & Installed Upgrade (2026-11-23)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`00e91c5dbc51f51e26ad5c2029c0a5abc5e91bd5`, rebased and fast-forward merged cleanly into `Z:\CloudForge-Code` `main`). Packaged end-to-end with Rust `Z:\CloudForge-Backend` Stage 8 service revision `a75edf0f42745c57afcaa0df0474b4d2d82f8bbf` (`3,527,680` bytes, SHA-256 `0e1e8d3fa4a472133d6465e6436c9848f756fc8893b74bf72defa1ed640f7767`).

- **Live Stage 8 UI wiring ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts)):**
  - Auto-fetches `auditExportReadiness` alongside `inspectDependencies` on architecture load and renders **Reproducible Export & Lock Audit** (`Reproducible` vs `Unresolved (N)`, engine, lock file state/entry count, module count, and unresolved reason badges) inside `Plan Review, Policy, Cost & Recipes -> Policies`.
  - Adds **Provider Schema Upgrade Impact** inside `Policies`, automatically surfacing provider/version selectors and **Check Upgrade Impact** (`requestSchemaDiff` -> Rust `diffCatalogueSnapshots`, showing added/removed type counts, path changes, breaking impact badge, and impacted architecture items) whenever two or more versions of a provider schema are imported (or a quiet import hint otherwise).

| Artifact or check (run on `00e91c5dbc5` + Rust Stage 8 `a75edf0`) | Verified result |
| --- | --- |
| `build/hygiene.ts` & `build/oxlint.ts` (all 6 changed files) | Passed (`0` errors, `0` warnings). |
| `tsc -p extensions/cloudforge/tsconfig.json --noEmit`, `tsc -p extensions/cloudforge/canvas-src/tsconfig.json --noEmit`, `esbuild.mts`, `esbuild.webview.mts` | Passed (`0` errors). |
| `node --test extensions/cloudforge/test/*.test.ts` | **52/52 extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **42/42 Electron-main tests passed**. |
| Combined Stages 1–8 + Phases 1–9 Windows x64 installer | [CloudForgeProofSetup-x64-00e91c5dbc5.exe](Z:/CFStage/CloudForgeProofSetup-x64-00e91c5dbc5.exe), unsigned (`ServiceSigned: false`), `322,015,352` bytes, SHA-256 `2c6bf44b3d24b250b8e2bfc1287f2add51a42cf8399a45c5fe958e251e284982`; Rust Stage 8 `a75edf0f42745c57afcaa0df0474b4d2d82f8bbf` (`0e1e8d3f...`), VSIX `7accf785...`. |
| Payload hygiene & `serviceArtifact.ts --verify` | `media/canvas.js` & `media/canvas-style.css` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on built payload and installed app. |
| Live Stage 8 + Stage 7 packaged-desktop smoke ([stage8-smoke.mjs](Z:/CFStage/smoke/stage8-smoke.mjs), [report-stage8-00e91c5dbc5.json](Z:/CFStage/smoke/report-stage8-00e91c5dbc5.json)) | **6/6 passed** (`01-stage8-policy-audit.png` & `02-stage7-nested-module.png` inspected): live Stage 8 `auditExportReadiness` rendered `Reproducible Export & Lock Audit`, `Unresolved (2)`, `Engine: terraform (inferred) · Lock file: valid (1 entry) · Modules: 3`, `missingLockHashes` + `partialScan`, and `Provider Schema Upgrade Impact`; Stage 6 `inspectDependencies` rendered `Providers & locks`; Stage 7 `readModule` inspected `module.net` (zero secrets) and nested 2-level `stage8-tf / module.net / module.sub` (`azurerm_subnet`); Stage 4 live validation completed on the Stage 8 sidecar; `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Silent per-user upgrade (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`00e91c5dbc5` + Rust Stage 8 `a75edf0`), `tsconfig.typecheck.tsbuildinfo` absent, `consent.json` SHA-256 `ee409e0c...` preserved. |

**Next actions:**
1. When ready for signed releases, install a Windows Authenticode certificate on the build host and pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.
2. Proceed to the next approved roadmap milestone (e.g., Stage 9 managed Terraform/OpenTofu engine execution & live `terraform plan -json` capture, or AI Builder / Projects & Template Library from `Z:\CloudForge-Backend\design.md`).

### Offline Multi-Cloud Template Library, Multi-Target IaC Generators, Status Bar & Clickable Diagnostics + Combined Stage 9A Installer, Live Smoke & Installed Upgrade (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (`407d56014c1d964e2697a724d07a89f6c3e989dd`, rebased cleanly onto Stage 9A `0fb2a7fad750eece606a729af21213df02070ef5`, fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Offline Multi-Cloud Template Library ([templateLibrary.ts](extensions/cloudforge/src/canvas/templateLibrary.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Added 6 offline multi-cloud starter templates (`Azure Hub Network`, `Azure Secure Workload Spoke`, `Azure Edge Perimeter`, `AWS Two-Tier VPC Foundation`, `Google Cloud Custom VPC & Firewall`, `Kubernetes App Namespace & Policy`) with CSP-safe SVG mini-topology thumbnails, search, provider filter, sort, HCL preview, **Create New Architecture…** (`architectures/<name>/main.tf` + marker), and **Insert into Current Draft** (atomic undoable edit).
  - Accessible from Command Palette (`CloudForge: Browse Template Library…`), `CloudForge Project` view title (`$(library)`), Canvas `View -> Template Library…`, `Ctrl+Shift+T`, and the empty canvas welcome state.
- **Multi-Target IaC Generators ([generators.ts](extensions/cloudforge/src/canvas/generators.ts), [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts)):**
  - Upgraded the `Export Architecture` modal with a **Generate IaC** tab supporting **Azure Bicep (`.bicep`)**, **Azure ARM JSON (`.json`)**, **AWS CloudFormation YAML (`.yaml`)**, and **Kubernetes YAML (`.yaml`)** with deterministic draft attribute overrides, explicit mapped/unmapped counts, provenance, honest loss notes, and `Save Export…` file dialog filters. Fixed modal tab vertical collapse across all modals via `.cf-modal-body > * { flex-shrink: 0; }`.
- **Native Workbench Status Bar & Clickable Diagnostics ([extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts)):**
  - Added a native Workbench Status Bar item (`$(type-hierarchy) CloudForge: <name> · rev <8-hex>`) clicking through to `cloudforge.openCanvas` and kept in sync across open/refresh/save/clear.
  - Upgraded Inspector Diagnostics with clickable `Reveal <name> on Canvas` buttons that automatically unhide hidden layers, expand collapsed groups, clear filters if needed, and select + pan/zoom to the matching node.

| Artifact or check (run on `407d56014c1` + Rust Stage 9A `ef4be9d`) | Verified result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **57/57 extension tests passed** (`0` skipped; includes [templateAndGenerators.test.ts](extensions/cloudforge/test/templateAndGenerators.test.ts) and Stage 9A `serviceAdapters.test.ts`). |
| TS 6 (`tsc6.cmd`) & TS 7 (`tsc.cmd`) on `extensions/cloudforge/tsconfig.json` & `canvas-src/tsconfig.json` | Passed (`0` errors). |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Passed (`dist/extension.js`, `media/canvas.js`, `media/canvas-style.css`). |
| `node build/oxlint.ts` & `node --experimental-strip-types build/hygiene.ts` (all 9 changed/new files) | Passed (`0` errors, `0` warnings). |
| Live Edge Playwright UI check (`templates-generators-verify.mjs`) | Passed with `0` console/page errors; 3 screenshots visually inspected (caught and fixed `.cf-modal-body > .cf-segmented` vertical squish). |
| Combined Stage 9A + Templates/Generators Windows x64 installer | [CloudForgeProofSetup-x64-407d56014c1.exe](Z:/CFStage/CloudForgeProofSetup-x64-407d56014c1.exe), unsigned (`ServiceSigned: false`), `322,068,682` bytes, SHA-256 `871d6d38804ca40859c2d436857da8f4a7bbf965384752ec318737619e443c11`; Rust Stage 9A `ef4be9d09b0b2ddf504ea1bb31172c116c72da19` (`3,670,016` bytes, SHA-256 `2a9954d61776602d74471e1d638ed86c14b404c1ed5139b1424a4db22eef03db`), VSIX `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`. |
| Payload hygiene & `serviceArtifact.ts --verify` | 6/6 hygiene checks passed (`media/canvas.js`, `media/canvas-style.css`, `dist/extension.js` present; `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent); `serviceArtifact.ts --verify` passed on built payload and installed app. |
| Live packaged-desktop smoke ([stage9a-templates-smoke.mjs](Z:/CFStage/smoke/stage9a-templates-smoke.mjs), [report-stage9a-407d56014c1.json](Z:/CFStage/smoke/report-stage9a-407d56014c1.json)) | **5/5 passed** (`01-packaged-templates-gallery.png`, `02-packaged-export-iac-bicep.png` inspected): native Status Bar rendered `CloudForge: stage9a-tf · rev 39d3523f`; Stage 4 live validation + Stage 9A Runner Timeline surfaced `tofu 1.13.9` and `terraform 1.15.8` on `ef4be9d`; Command Palette opened the 6-template offline gallery and inserted `Azure Secure Workload Spoke` (`3 -> 8` nodes); Multi-Target IaC Generator rendered `Azure Bicep: 8 mapped, 0 unmapped` and valid ARM JSON; `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Live Stage 9A `CLI Validate` packaged-desktop smoke ([stage9a-smoke.mjs](Z:/CFStage/smoke/stage9a-smoke.mjs), [report-stage9a-cli-validate-407d56014c1.json](Z:/CFStage/smoke/report-stage9a-cli-validate-407d56014c1.json)) | **5/5 passed** (`01-stage9a-cli-validate.png` inspected): detected `tofu 1.13.9` & `terraform 1.15.8` under Electron-main's scrubbed no-`PATH` sidecar, executed live `OpenTofu 1.13.9 validate -json` (`Valid (126ms)`, zero OS paths), passed Stage 4 offline validation & Stage 8 `Reproducible Export & Lock Audit`, and left `0` payload `cloudforge-service.exe` orphans after quit. |
| Silent per-user upgrade (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`407d56014c1` + Rust Stage 9A `ef4be9d`), `tsconfig.typecheck.tsbuildinfo` absent. |

**Next actions:**
1. Wire live Stage 9B (`terraform plan -json` / `tofu plan -json` execution) into the Plan Review modal once the Rust sidecar adds guarded plan capture.
2. When ready for signed releases, pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.

### Multi-Cloud Schema Authoring, Canvas Copy/Paste & Batch Delete, Native Problems Integration & Accessibility Polish (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **No unnecessary Windows installer build was triggered** per user instruction; `%LOCALAPPDATA%\Programs\CloudForge Proof` remains verified at `407d56014c1` + Rust Stage 9A `ef4be9d`, and this slice will ship automatically in the next milestone build (e.g., alongside Rust Stage 9B). Zero edits to `extensions/cloudforge/studio/**` or `Z:\CloudForge-Backend`.

- **Multi-Cloud Bundled Schemas & `+ Add` Palette ([schemaForm.ts](extensions/cloudforge/src/canvas/schemaForm.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Added bundled offline form schemas, outputs, and HCL previews for **AWS** (`aws_vpc`, `aws_subnet`, `aws_internet_gateway`, `aws_security_group`), **Google Cloud** (`google_compute_network`, `google_compute_subnetwork`, `google_compute_firewall`), and **Kubernetes** (`kubernetes_namespace`, `kubernetes_config_map`, `kubernetes_network_policy`) alongside the 6 Azure schemas, grouped cleanly inside `+ Add` with left-aligned horizontal provider rows.
- **Atomic Copy/Paste & Batch Delete ([draftDocument.ts](extensions/cloudforge/src/canvas/draftDocument.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts)):**
  - Added `copySelectionToClipboard`, `pasteClipboardEdit`, and `deleteResources` in `draftDocument.ts` plus `Ctrl+C` / `Ctrl+V` (preserving drafts & internal edges, generating unique names, offsetting pasted positions by `(+36, +36)`), `Delete` / `Backspace`, multi-selection toolbar `Copy`/`Delete` buttons, and updated `?` keyboard shortcuts help.
- **Native VS Code Problems Panel & Clickable Stage 9A CLI Diagnostics ([extension.ts](extensions/cloudforge/src/extension.ts), [canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts)):**
  - Added `languages.createDiagnosticCollection('cloudforge')` synced on architecture open/refresh/save/clear and after live Stage 9A `runEngineValidate` runs (mapping severity, file URI, line number, and address code into native Problems).
  - Added clickable `Reveal <name> on Canvas` buttons on matched Stage 9A CLI Validate findings in the Runner Timeline.
- **Responsive Narrow Workspace & High-Contrast Accessibility ([canvas-src/index.ts](extensions/cloudforge/canvas-src/index.ts), [canvas-src/canvas.css](extensions/cloudforge/canvas-src/canvas.css)):**
  - Added narrow-width (`<= 960px`) `Inputs | Parameters | Results` tab switcher in Focused Resource Workspace and `@media (forced-colors: active)` Windows High Contrast styling.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **60/60 extension tests passed** (`0` skipped; includes [authoringPolish.test.ts](extensions/cloudforge/test/authoringPolish.test.ts)). |
| TS 6 (`tsc6.cmd`) & TS 7 (`tsc.cmd`) on `extensions/cloudforge/tsconfig.json` & `canvas-src/tsconfig.json` | Passed (`0` errors). |
| `node extensions/cloudforge/esbuild.mts` & `node extensions/cloudforge/esbuild.webview.mts` | Passed (`0` errors). |
| `node build/oxlint.ts` & `node --experimental-strip-types build/hygiene.ts` (all 6 changed/new files) | Passed (`0` errors, `0` warnings). |
| Live Edge Playwright UI check (`authoring-polish-verify.mjs`) | Passed (`0` console/page errors; multi-cloud `+ Add`, `Ctrl+C`/`Ctrl+V`/`Delete`/`Ctrl+Z`, Stage 9A CLI diagnostic reveal, and narrow 820px workspace tabs verified with 2 screenshots inspected). |

**Next actions:**
1. Wire live Stage 9B (`terraform plan -json` / `tofu plan -json`) once the Rust sidecar adds guarded plan capture, then package one combined installer covering Stage 9B + this authoring polish slice.
2. When ready for signed releases, pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.

### Infrastructure Studio Preview Merge, Configurator/Workspace Browser Verification & Typed Resource-Attribute Reference Selection (2026-11-25)

Merged `origin/codex/infrastructure-studio-preview` (`f82e0c1200f`) cleanly into `fxrazor/continue-project-handoff-review` (`f23a43d72db`), completed Codex's paused browser verification checklist from [CONFIGURATOR-REFINEMENT-2026-11-25.md](extensions/cloudforge/studio/CONFIGURATOR-REFINEMENT-2026-11-25.md), and delivered the next stage from [NESTING-AND-FEEDBACK-PASS.md](extensions/cloudforge/studio/NESTING-AND-FEEDBACK-PASS.md) (typed resource-attribute reference selection). **No unnecessary Windows installer build was triggered** (`%LOCALAPPDATA%\Programs\CloudForge Proof` remains verified at `407d56014c1` + Rust Stage 9A `ef4be9d`).

- **Completed paused Studio browser verification (`studio-configurator-verify.mjs`, 0 console/page errors, 5 screenshots inspected):**
  - Verified the final **Variable Configurator** at desktop (`1360×860`) and narrow (`760×820`) widths: pinned header & Save/Cancel footer above the fold, body-owned scrolling, effective-value precedence, `bool`/`number`/`list`/`string` + `null`/`0`/empty preservation, invalid Save error focus, sensitivity masking, and return focus on Save/Cancel.
  - Verified **VM (Dark)** and **Resource Group (Light)** focused workspaces, all 4 close paths (**top-right X**, **backdrop click**, **Back**, **Escape**) retaining unapplied variable drafts on reopen, **pointer-down inside -> pointer-up outside** non-dismissal, and independent per-renderer zoom restoration.
- **Typed Resource-Attribute Reference Selection ([ResourceReferencePicker.tsx](extensions/cloudforge/studio/src/ResourceReferencePicker.tsx), [SchemaField.tsx](extensions/cloudforge/studio/src/SchemaField.tsx), [fieldBindings.ts](extensions/cloudforge/studio/src/fieldBindings.ts), [model.ts](extensions/cloudforge/studio/src/model.ts), [resourceHierarchy.ts](extensions/cloudforge/studio/src/resourceHierarchy.ts), [terraformProjection.ts](extensions/cloudforge/studio/src/terraformProjection.ts), [ResourceFields.tsx](extensions/cloudforge/studio/src/ResourceFields.tsx), [ResourceWorkspace.tsx](extensions/cloudforge/studio/src/ResourceWorkspace.tsx), [formDefinition.ts](extensions/cloudforge/studio/src/formDefinition.ts), [diagnostics.ts](extensions/cloudforge/studio/src/diagnostics.ts), [canvasOperations.ts](extensions/cloudforge/studio/src/canvasOperations.ts), [editor-refinement.css](extensions/cloudforge/studio/src/editor-refinement.css)):**
  - Added a `Reference` mode right alongside `Value` and `Variable` (and `Inherited`) in `SchemaField` for any field declaring `refTypes`, constrained by `refTypes`, `refAttr` (default `id`), same-provider exported attributes, sensitivity rules, and cycle detection.
  - Supports both list references (`vm-application.network_interface_ids = [azurerm_network_interface.nic-application.id]`) and scalar/nested-block references (`ip_configuration.subnet_id`), projects derived Technical-view dependency edges distinctly from drawing links, surfaces a **Referenced resources** section in Resource Workspace `Connections`, remaps copied references in `duplicate`, preserves references across sibling HCL edits in `applyTerraformDraft`, and reports truthful missing-resource diagnostics if a target is deleted.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `corepack pnpm run check` & `corepack pnpm run build` (in `extensions/cloudforge/studio`) | Passed (`0` errors). |
| `corepack pnpm run test` (in `extensions/cloudforge/studio`) | **66/66 studio tests passed** (`0` skipped; includes [resourceRefs.test.ts](extensions/cloudforge/studio/src/resourceRefs.test.ts)). |
| Headless Edge Playwright verification (`studio-configurator-verify.mjs`) | Passed (`0` console/page errors; Variable Configurator desktop/narrow, VM Dark & RG Light workspaces, all 4 close paths + drag-out non-dismissal + draft retention, per-renderer zoom, and live VM -> NIC typed reference verified with 5 screenshots inspected). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **60/60 root extension tests passed** (`0` skipped). |

**Next actions:**
1. Wire live Stage 9B (`terraform plan -json` / `tofu plan -json`) once the Rust sidecar adds guarded plan capture, and bridge the verified Studio canvas components (`extensions/cloudforge/studio`) with the Rust service/extension-host Webview boundary (`extensions/cloudforge/src/canvas/protocol.ts`).
2. Package one combined Windows x64 installer once Stage 9B or the Studio Webview integration is ready (pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` for signed releases).

### Studio Extension-Host Webview Bridge, Live Rust `FormSchema` Adapter & Guarded Save Flow (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **No unnecessary Windows installer build was triggered** (`%LOCALAPPDATA%\Programs\CloudForge Proof` remains verified at `407d56014c1` + Rust Stage 9A `ef4be9d`; `extensions/cloudforge/studio/src/cloudlab-core/` provenance files and `Z:\CloudForge-Backend` remain untouched).

- **Live Version-Matched Rust `FormSchema` Adapter ([liveSchema.ts](extensions/cloudforge/studio/src/liveSchema.ts), [formDefinition.ts](extensions/cloudforge/studio/src/formDefinition.ts), [fieldBindings.ts](extensions/cloudforge/studio/src/fieldBindings.ts), [diagnostics.ts](extensions/cloudforge/studio/src/diagnostics.ts), [ResourceFields.tsx](extensions/cloudforge/studio/src/ResourceFields.tsx), [ResourceWorkspace.tsx](extensions/cloudforge/studio/src/ResourceWorkspace.tsx)):**
  - Converts live Rust `FormSchema` payloads (`getResourceFormSchema`) into Studio `AttrDef[]`, `BlockDefinition[]` (`minItems >= 1` -> required, `maxItems` -> cardinality), and exported outputs while preserving curated `cloudlab-core` `refTypes`/`refAttr`/`inherit` rules and clearing the primitive-only schema warning once a live Rust schema is active.
- **Bidirectional `CanvasGraphSnapshot` <-> Studio `Architecture` Adapter & Bottom-Up Container Auto-Layout ([serviceAdapter.ts](extensions/cloudforge/studio/src/serviceAdapter.ts), [serviceAdapter.test.ts](extensions/cloudforge/studio/src/serviceAdapter.test.ts), [model.ts](extensions/cloudforge/studio/src/model.ts)):**
  - Projects sanitized Rust `CanvasGraphSnapshot` nodes (`azurerm_*`, `aws_*`, `google_*`, `module`, generic resources) into Studio's single `Architecture` model while preserving exact opaque Rust node IDs 1:1.
  - Automatically infers most-specific valid infrastructure containment (`Resource Group -> VNet -> Subnet -> VM/NIC`) from graph edges + schema rules, derives explicit typed `resourceRefs` (e.g., `vm.network_interface_ids -> nic.id`) into HCL and Technical-view dependency edges, lays out nested containers bottom-up with zero sibling overlap, and preserves user-positioned coordinates across live `sourceRevision` refreshes.
  - Unifies Rust graph diagnostics, Stage 3/5 `ValidationRun` findings, and Stage 9A CLI `validate -json` findings with provenance badges (`CLI validate`, `Rust service`, `Graph`, `Local`) and Terraform address-to-nodeId resolution.
- **VS Code Webview Protocol Bridge & Two-Step Guarded Save Modal ([webviewBridge.ts](extensions/cloudforge/studio/src/webviewBridge.ts), [DraftSaveDialog.tsx](extensions/cloudforge/studio/src/DraftSaveDialog.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx), [VisualTopbar.tsx](extensions/cloudforge/studio/src/VisualTopbar.tsx), [IssuesPanel.tsx](extensions/cloudforge/studio/src/IssuesPanel.tsx), [editor-refinement.css](extensions/cloudforge/studio/src/editor-refinement.css)):**
  - Detects `acquireVsCodeApi` transparently: standalone preview (`pnpm dev`) remains unchanged in sample mode; hosted VS Code Webview mode speaks the canonical `ExtensionToWebviewMessage` / `WebviewToExtensionMessage` protocol (`ready`, `graph`, `selectNode`, `openSource`, `refresh`, `requestSchema`/`liveSchema`, `requestValidation`/`validationRunUpdate`, `detectedEngines`/`requestEngineValidate`/`engineValidateReport`, `requestDraftSavePreview`/`applyDraftSave`, and `exportArtifact`).
  - Adds compact hosted revision badge (`rev <8-hex>` / `Modified`), contextual `Save` button opening `DraftSaveDialog` (requiring an active Rust `previewToken` before `Apply Save`), `Open source` buttons in Inspector & Resource Workspace, and `Validate` / `OpenTofu|Terraform validate` actions in Checks & Validation.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `corepack pnpm run check` & `corepack pnpm run build` (in `extensions/cloudforge/studio`) | Passed (`0` errors). |
| `corepack pnpm run test` (in `extensions/cloudforge/studio`) | **70/70 studio tests passed** (`0` skipped; includes [serviceAdapter.test.ts](extensions/cloudforge/studio/src/serviceAdapter.test.ts) with non-overlap container layout, live `FormSchema`, containment/ref inference, CLI/Rust diagnostic unification, and `replace` history reset). |
| Headless Edge Playwright E2E (`studio-host-bridge-verify.mjs`) | **5/5 passed** (`0` console/page errors; standalone `Sample draft` regression, hosted `CanvasGraphSnapshot` load & zero-overlap bottom-up container layout, live `requestSchema` -> `liveSchema` hydration & `openSource`, Stage 9A `OpenTofu validate` finding reveal, and two-step guarded save `Preview -> Apply -> Refresh`; 4 screenshots visually inspected — caught and fixed topbar `.shell-preview.is-hosted` breakpoint & sibling-over-expanded-VNet overlap). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **60/60 root extension tests passed** (`0` skipped). |

**Next actions:**
1. Wire an opt-in desktop command/setting in `extensions/cloudforge` (e.g., `cloudforge.canvasEngine`: `'classic' | 'studio'` or `CloudForge: Open Studio Canvas (Preview)`) bundling `extensions/cloudforge/studio` into the extension Webview with CSP-safe nonce/asset URIs so users can switch to the live React Flow Studio canvas inside Code OSS without breaking existing packaged-desktop flows.
2. Wire live Stage 9B (`terraform plan -json` / `tofu plan -json`) once the Rust sidecar adds guarded plan capture, then package one combined Windows x64 installer (pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` for signed releases).

### Opt-In Desktop Studio Webview Host (`cloudforge.canvasEngine` & `cloudforge.openStudioCanvas`) + Live Code OSS Verification (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **No unnecessary Windows installer build was triggered** (`%LOCALAPPDATA%\Programs\CloudForge Proof` remains verified at `407d56014c1` + Rust Stage 9A `ef4be9d`; `Z:\CloudForge-Backend` untouched).

- **Opt-In Engine Setting, Command & Seamless Switching ([canvasEngine.ts](extensions/cloudforge/src/canvas/canvasEngine.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [canvasEngine.test.ts](extensions/cloudforge/test/canvasEngine.test.ts)):**
  - Added setting `cloudforge.canvasEngine` (`classic` default, `studio` opt-in) and Command Palette / Graph view overflow command `cloudforge.openStudioCanvas` (`CloudForge: Open Studio Canvas (Preview)`).
  - `CloudForgeCanvasPanel` probes `media/studio/studio.{js,css}` asynchronously (`workspace.fs.stat` — compliant with `local/code-no-sync-fs`), falls back gracefully to Classic Canvas with a warning if Studio assets are not staged, and switches cleanly between `classic` and `studio` in the same editor tab without losing the loaded `graph` or host callbacks.
  - Hardened Studio Webview HTML via `buildStudioWebviewHtml`: `<base href="${studioBaseUri}/">`, `<div id="root"></div>`, strict CSP (`default-src 'none'`, `base-uri`, `img-src ... data: blob:`, `font-src ... data:`, `style-src ... 'unsafe-inline'`, `script-src ... 'nonce-...'`, `connect-src ... data: blob:`, `worker-src ... blob:`, zero `'unsafe-eval'`, zero `'unsafe-inline'` scripts).
- **Slimmed Webview Media Staging & Code OSS Webview Polish ([build.ts](extensions/cloudforge/studio/build.ts), [package.json](extensions/cloudforge/studio/package.json), [.gitignore](extensions/cloudforge/.gitignore), [CodeEditor.tsx](extensions/cloudforge/studio/src/CodeEditor.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx), [VisualTopbar.tsx](extensions/cloudforge/studio/src/VisualTopbar.tsx), [editor-refinement.css](extensions/cloudforge/studio/src/editor-refinement.css)):**
  - Added `corepack pnpm run build:webview` (`node build.ts --stage-media`) outputting minified `studio.js`, `studio.css`, fonts, icons, catalogues, and slimmed HCL-only Monaco (`loader.js`, `base/`, `editor/`, `basic-languages/hcl/`) into ignored `extensions/cloudforge/media/studio/` (**653 files, 11.20 MB total** — cutting ~10 MB of unused Monaco languages/locales/sourcemaps).
  - Auto-detects Code OSS `vscode-dark` / `vscode-high-contrast` theme on launch & when `viewState.theme === 'workbench'`, resets VS Code Webview's default 20px body padding (`html, body, #root { margin: 0; padding: 0; }`), explicitly resolves `loader.js` via `document.baseURI`, wraps long status messages cleanly, and shows truthful `Sample preview` pill when no workspace architecture is loaded yet.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| Studio `check`, `test`, `build`, `build:webview` (`extensions/cloudforge/studio`) | Passed (**70/70 studio tests**, staged `media/studio/` = `11.20 MB`). |
| Extension `esbuild.mts`, `esbuild.webview.mts`, TS6 & TS7, `oxlint`, `hygiene` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **62/62 root extension tests passed** (`0` skipped; includes [canvasEngine.test.ts](extensions/cloudforge/test/canvasEngine.test.ts)). |
| Live isolated Code OSS desktop verification (via `.agents/skills/launch/scripts/launch.ps1` + `@playwright/cli` over CDP) | **Passed** (`0` CloudForge/Webview console or CSP errors; 4 live Code OSS screenshots inspected — confirmed `bodyPadding: 0px`, `vscode-dark` auto-theme, **147/147** provider icons loaded, `1,110 types` offline Azure 5.14.0 catalogue loaded, live **Monaco HCL editor** rendering 26 highlighted lines under strict CSP, and seamless tab switching back to Classic Canvas; cleaned up isolated profile via `cleanup.ps1`). |

**Next actions:**
1. Optionally wire `build/lib/extensions.ts` / `build/cloudforge/package-win32-x64.ps1` to run `studio` `build:webview` automatically before packaging when ready to ship Studio Preview in the Windows installer (keeping `cloudforge.canvasEngine` default `classic` until full parity is verified).
2. Wire live Stage 9B (`terraform plan -json` / `tofu plan -json`) once the Rust sidecar adds guarded plan capture, then package one combined Windows x64 installer covering Stage 9B + Studio Preview.

### Studio Automated Packaging Pipeline (`esbuild.webview.mts` & `package-win32-x64.ps1`) + Live Desktop Service Parity (`viewState`, Stages 6–8) (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **No unnecessary Windows installer build was triggered** (`%LOCALAPPDATA%\Programs\CloudForge Proof` remains verified at `407d56014c1` + Rust Stage 9A `ef4be9d`; `Z:\CloudForge-Backend` remains at Stage 9A `6814623` / `ef4be9d` and was not edited).

- **Turnkey Packaging Integration ([esbuild.webview.mts](extensions/cloudforge/esbuild.webview.mts), [studio/build.ts](extensions/cloudforge/studio/build.ts), [package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1)):**
  - Added `--outdir <path>` support to `extensions/cloudforge/studio/build.ts` and wired `didBuild(resolvedMediaOutDir)` in `extensions/cloudforge/esbuild.webview.mts` so every local build and every `gulp vscode-win32-x64-min` (`--outputRoot`) build automatically stages slimmed Studio Webview assets (`media/studio/studio.{js,css}`, icons, catalogues, HCL-only Monaco) alongside Classic `media/canvas.{js,css}` when `studio/node_modules` is present (skipping cleanly when absent).
  - Updated `build/cloudforge/package-win32-x64.ps1` to ensure `extensions/cloudforge/studio/node_modules` is installed via `corepack pnpm install --frozen-lockfile` when building fresh, and added payload hygiene gates verifying both Classic and Studio assets are present while excluding `studio/`, `canvas-src/`, `src/`, `test/`, and `*.tsbuildinfo`.
- **Full Live Rust Service Parity in Studio ([webviewBridge.ts](extensions/cloudforge/studio/src/webviewBridge.ts), [serviceAdapter.ts](extensions/cloudforge/studio/src/serviceAdapter.ts), [serviceAdapter.test.ts](extensions/cloudforge/studio/src/serviceAdapter.test.ts), [App.tsx](extensions/cloudforge/studio/src/App.tsx), [ResourceFields.tsx](extensions/cloudforge/studio/src/ResourceFields.tsx), [ResourceWorkspace.tsx](extensions/cloudforge/studio/src/ResourceWorkspace.tsx), [IssuesPanel.tsx](extensions/cloudforge/studio/src/IssuesPanel.tsx), [VisualTopbar.tsx](extensions/cloudforge/studio/src/VisualTopbar.tsx), [editor-refinement.css](extensions/cloudforge/studio/src/editor-refinement.css)):**
  - **Outbound `viewState` persistence (`buildHostViewState`):** Debounced sync of Studio's `mode`, `theme`, `selectedId`, `focusedWorkspaceOpen`, `inspectorOpen`, `libraryOpen`, `viewports`, and per-renderer `nodePositions` back to `CloudForgeCanvasPanel` `workspaceState` when connected to a real workspace architecture, restoring `inspectorOpen` and `viewports` on load.
  - **Stage 6 Live Cloud Regions (`resolveProviderRegions`):** Consumes `cloudRegions` payloads from the host to populate the `Region` picker dynamically across Azure, AWS, and Google Cloud.
  - **Stages 6 & 8 Workspace Readiness:** Surfaces `dependencyReport` (engine, lockfile state, locked provider versions) and `exportAuditReport` (reproducibility, lock entries, module count, unresolved reasons) in a compact collapsible **Workspace readiness** card inside `IssuesPanel`.
  - **Stage 7 Child Module Inspection:** Adds `requestModule` -> `moduleInspection` support on `module` resources in Inspector & Resource Workspace (`Child module interface` showing sourceKind, source, typed inputs with required/sensitive tags, outputs, and nested child modules).
  - **Honest Empty-Workspace Guard:** Disables hosted Validate & hides Save when no workspace architecture is loaded (`Sample preview` mode).

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| Studio `check`, `test`, `build` (`extensions/cloudforge/studio`) | Passed (**72/72 studio tests**, including `buildHostViewState` and `resolveProviderRegions`). |
| `node extensions/cloudforge/esbuild.webview.mts` + `--outputRoot` packaging dry-run | Passed (verified both Classic `media/canvas.{js,css}` and Studio `media/studio/{studio.js,studio.css,assets/catalogue/azure.json,assets/monaco/vs/loader.js}` staged automatically under `--outputRoot`). |
| PowerShell AST syntax check (`package-win32-x64.ps1`), `oxlint`, `hygiene` (`esbuild.webview.mts`) | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **62/62 root extension tests passed** (`0` skipped). |
| Headless Edge Playwright E2E (`studio-host-bridge-verify.mjs`) | **5/5 passed** (`0` console/page errors; verified outbound `viewState`, live Rust `FormSchema`, Stage 6 `Sweden Central` region hydration, Stage 7 `monitoring` child module inspection, Stage 8 `Reproducible` readiness card, Stage 9A `OpenTofu validate` reveal, and guarded save `Preview -> Apply -> Refresh`; screenshots inspected). |

**Next actions:**
1. Wire live Rust Stage 9B (`terraform plan -json` / `tofu plan -json`) once the Rust sidecar (`Z:\CloudForge-Backend`) adds guarded plan capture.
2. When ready to ship a new combined Windows x64 installer (including Multi-Cloud Authoring Polish + Opt-In Studio Preview + Stage 9A/9B), run `build/cloudforge/package-win32-x64.ps1` (pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` for signed releases).

### Studio-Only Architecture Canvas Cutover + Combined Windows x64 Installer & 5/5 Live Packaged-Desktop Smoke (2026-11-25)

Per user direction ("there shouldn't be a classic canvas only the new one worked on by codex"), removed the legacy classic canvas completely (`extensions/cloudforge/canvas-src/`, `media/canvas.{js,css}`, `cloudforge.canvasEngine` setting, and duplicate `cloudforge.openStudioCanvas` command) on `46049aac53bc6e14bd38d8e95e5a9ee25c81eaf4` (`origin/main` & `Z:\CloudForge-Code` `main`), shipped **Codex's React Flow Studio Canvas** as the sole Architecture Canvas (`8,138` lines of legacy canvas code deleted), and built & live-smoked the combined Windows x64 installer paired with Rust Stage 9A (`ef4be9d09b0b`).

- **Studio-Only Unification ([canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [canvasEngine.ts](extensions/cloudforge/src/canvas/canvasEngine.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [esbuild.webview.mts](extensions/cloudforge/esbuild.webview.mts), [build/lib/extensions.ts](build/lib/extensions.ts), [package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1), [App.tsx](extensions/cloudforge/studio/src/App.tsx), [ResourceCatalogue.tsx](extensions/cloudforge/studio/src/ResourceCatalogue.tsx)):**
  - `CloudForge: Open Architecture Canvas` (`cloudforge.openCanvas`) and opening any workspace/project architecture launch Studio directly; `Validate Architecture`, `Cancel Validation`, `Export Architecture Diagram / Report…`, and `Browse Template Library…` route directly into Studio's Checks & Validation, Export menu, and Templates tab.
  - `build/lib/extensions.ts` typechecks `extensions/cloudforge/studio/tsconfig.json` via `tsgo` during `vscode-win32-x64-min`, `esbuild.webview.mts` stages only `media/studio/`, and `package-win32-x64.ps1` forbids legacy `media/canvas.js`, `media/canvas-style.css`, and `canvas-src`.

| Artifact or check (run on `46049aac53b` + Rust Stage 9A `ef4be9d`) | Verified result |
| --- | --- |
| Studio `check`, `test`, `build`, TS7 (`studio/tsconfig.json`), Extension `esbuild.mts` & `esbuild.webview.mts`, TS6 & TS7, `oxlint`, `hygiene` | Passed (`0` errors, `0` warnings; **72/72 studio tests**, **62/62 root extension tests**). |
| Studio-only Windows x64 installer | [CloudForgeProofSetup-x64-46049aac53b.exe](Z:/CFStage/CloudForgeProofSetup-x64-46049aac53b.exe), unsigned (`ServiceSigned: false`), `324,337,655` bytes, SHA-256 `cffe61a72e6363a4eaa73db2161307aab15e30f037f8cf2877c91fef51404552`; Desktop `46049aac53bc6e14bd38d8e95e5a9ee25c81eaf4`; Rust Stage 9A `ef4be9d09b0b2ddf504ea1bb31172c116c72da19` (`3,670,016` bytes, SHA-256 `2a9954d61776602d74471e1d638ed86c14b404c1ed5139b1424a4db22eef03db`); VSIX `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`. |
| Payload hygiene & `serviceArtifact.ts --verify` | Passed (`media/studio/{studio.js,studio.css,assets/catalogue/azure.json,assets/monaco/vs/loader.js}` present; `canvas-src/`, `studio/`, `media/canvas.{js,css}`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed). |
| Live packaged-desktop smoke ([studio-packaged-smoke.mjs](Z:/CFStage/smoke/studio-packaged-smoke.mjs), [report.json](Z:/CFStage/smoke/run-studio-46049aac53b/report.json)) | **5/5 passed** (`01-packaged-studio-live-rust.png`, `02-packaged-studio-checks-and-readiness.png` visually inspected): opened a 5-resource Azure Terraform workspace via the live packaged Rust Stage 9A sidecar (`rev d2b77f24`, `5 in design`, zero classic canvas), loaded **139/139** icons (`0` broken) & `1,110 types` offline catalogue with `0px` body padding, rendered live **Monaco HCL** under strict CSP, ran live **Stage 4 Rust service validation (`complete coverage`)** + surfaced **Stage 8 Export Audit** & **Stage 9A detected `OpenTofu validate`**, and left **0** payload `cloudforge-service.exe` orphans after quit. |

**Next actions:**
1. User can run [CloudForgeProofSetup-x64-46049aac53b.exe](Z:/CFStage/CloudForgeProofSetup-x64-46049aac53b.exe) directly as an in-place upgrade over `%LOCALAPPDATA%\Programs\CloudForge Proof` (no uninstall needed; just close any running CloudForge Proof window first).
2. Wire live Rust Stage 9B (`terraform plan -json` / `tofu plan -json`) once guarded plan capture lands in `Z:\CloudForge-Backend`.

### Canvas Focus Mode & Bidirectional Corresponding Project Terraform File Linking (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **No unnecessary Windows installer rebuild was triggered** (the previously built installer [CloudForgeProofSetup-x64-46049aac53b.exe](Z:/CFStage/CloudForgeProofSetup-x64-46049aac53b.exe) remains verified at `46049aac53b`, and `Z:\CloudForge-Backend` / `extensions/cloudforge/studio/src/cloudlab-core/` remain untouched).

- **Canvas Focus Mode (Full-Screen Distraction-Free Canvas Workspace) ([extension.ts](extensions/cloudforge/src/extension.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [VisualTopbar.tsx](extensions/cloudforge/studio/src/VisualTopbar.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx), [webviewBridge.ts](extensions/cloudforge/studio/src/webviewBridge.ts), [editor-refinement.css](extensions/cloudforge/studio/src/editor-refinement.css)):**
  - Added **CloudForge: Toggle Canvas Focus Mode** (`cloudforge.toggleCanvasFocusMode`, shortcut `Ctrl+Alt+F` / `Cmd+Alt+F`) and a one-click **Focus Canvas** / **Exit Focus** pill in Studio's topbar (and compact menu).
  - Entering Focus Mode saves the user's prior `zenMode.centerLayout` and `zenMode.showTabs` settings, switches to edge-to-edge full-screen Zen Mode (`centerLayout: false`, `showTabs: 'none'`), hides Primary Side Bar, Chat Auxiliary Bar, Activity Bar, Panel, Status Bar, and Editor Tabs so the Studio Canvas fills the full VS Code application window (`3064×1689` inside `3072×1728` fullscreen), and restores the exact prior Workbench geometry & settings on Exit Focus, panel close, extension dispose, or **Open source** jump so the user is never trapped in a chromeless window.
- **Bidirectional Corresponding Project `.tf` File Linking ([extension.ts](extensions/cloudforge/src/extension.ts), [protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [model.ts](extensions/cloudforge/studio/src/model.ts), [terraformProjection.ts](extensions/cloudforge/studio/src/terraformProjection.ts), [serviceAdapter.ts](extensions/cloudforge/studio/src/serviceAdapter.ts), [serviceAdapter.test.ts](extensions/cloudforge/studio/src/serviceAdapter.test.ts), [ResourceFields.tsx](extensions/cloudforge/studio/src/ResourceFields.tsx), [CodePanel.tsx](extensions/cloudforge/studio/src/CodePanel.tsx), [ResourceWorkspace.tsx](extensions/cloudforge/studio/src/ResourceWorkspace.tsx), [DraftSaveDialog.tsx](extensions/cloudforge/studio/src/DraftSaveDialog.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx)):**
  - **Source File Provenance (Trust-Boundary Safe):** `parseGraph()` preserves validated single-filename `sourceFile` (`isValidTfFileName`, zero OS paths) and 1-based `sourceLine` from Rust `readArchitecture`'s `node.source` into `CanvasNodeSummary` -> Studio `Resource`.
  - **Per-File Scoped HCL & Guarded Save:** Sets `node.file = resourceSourceFile(resource)` so `cloudlab-core`'s untouched generator splits HCL by source `.tf` file (`projectResourceFiles`), defaults guarded saves to the selected resource's corresponding `.tf` file (`defaultTargetTfFile`), scopes `buildDraftSavePayload` to emit only that `.tf` file's resources (preserving cross-file Terraform references), and adds a clickable **Project Terraform files** pill selector (`main.tf`, `compute.tf`, `network.tf`, …) in `DraftSaveDialog`.
  - **Direct File Links & Live Reverse Sync:** `ResourceFields`, `CodePanel`, and `ResourceWorkspace` display the real `<sourceFile>:<sourceLine>` with inline **Open `<file>`** (jumps straight to the `.tf` file and line in Code OSS, exiting Focus Mode automatically) and **Save `<file>`** actions. Saving any `.tf` / `.tf.json` file in Code OSS triggers a debounced (`250 ms`) `workspace.onDidSaveTextDocument` reverse refresh of the Rust graph, Status Bar, Problems, and open Studio Canvas.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| Studio `check`, `test`, `build`, TS7 (`studio/tsconfig.json`) | Passed (**73/73 studio tests**, including multi-file `network.tf` / `compute.tf` scoped save verification). |
| Extension `esbuild.mts`, `esbuild.webview.mts`, TS6 & TS7, `oxlint`, `hygiene` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **63/63 root extension tests passed** (`0` skipped; includes `toggleFocusMode` protocol validation). |
| Headless Edge Playwright E2E (`studio-host-bridge-verify.mjs`) | **5/5 passed** (`0` console/page errors; verified Focus Mode pill sync, multi-file `network.tf`/`compute.tf`/`main.tf` project file chips, scoped `network.tf` HCL preview/apply, and `Open network.tf` jump; `04-hosted-guarded-save-dialog.png` inspected). |
| Live isolated Code OSS desktop verification (`.agents/skills/launch/scripts/launch.ps1` + `@playwright/cli` over CDP) | **Passed** (`0` page errors; verified `CloudForge: Open Architecture Canvas` -> `Focus Canvas (Full Screen)` entering true edge-to-edge fullscreen (`noauxiliarybar nosidebar noactivitybar nostatusbar fullscreen`, `sidebarW=0`, `auxW=0`, `statusH=0`, `tabsH=0`, `activityW=0`, editor `3064×1689` in `3072×1728`) -> `Exit Focus` restoring exact prior geometry (`editorRect 788×835`, `sidebarW=300`, `auxW=292`, `statusH=28`, `tabsH=32`); `05-live-codeoss-focus-mode.png` visually inspected). |

**Next actions:**
1. Rebuild the Windows x64 installer with `pwsh -NoProfile -ExecutionPolicy Bypass -File build/cloudforge/package-win32-x64.ps1` whenever ready to package Canvas Focus Mode + Corresponding `.tf` File Linking into an updated `CloudForgeProofSetup-x64-*.exe` (pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` for signed releases).
2. Wire live Rust Stage 9B (`terraform plan -json` / `tofu plan -json`) once guarded plan capture lands in `Z:\CloudForge-Backend`.

### Combined Windows x64 Installer (`d7c58cc29fe`) + 5/5 Live Packaged-Desktop Smoke (2026-11-25)

Built and live-smoked the updated Windows x64 installer from `Z:\CloudForge-Code` at `d7c58cc29fe4fec61e403f01ee8738a56223a5a0` (Studio-only Architecture Canvas + **Canvas Focus Mode** + **Bidirectional Corresponding Project `.tf` File Linking**), paired with Rust Stage 9A (`ef4be9d09b0b`).

| Artifact or check (run on `d7c58cc29fe` + Rust Stage 9A `ef4be9d`) | Verified result |
| --- | --- |
| Windows x64 installer | [CloudForgeProofSetup-x64-d7c58cc29fe.exe](Z:/CFStage/CloudForgeProofSetup-x64-d7c58cc29fe.exe), unsigned (`ServiceSigned: false`), `324,353,778` bytes, SHA-256 `7726000ada5f5526f6058aa1931a60f4a91a3084fc64673b8c151fd66d7d1652`; Desktop `d7c58cc29fe4fec61e403f01ee8738a56223a5a0`; Rust Stage 9A `ef4be9d09b0b2ddf504ea1bb31172c116c72da19` (`3,670,016` bytes, SHA-256 `2a9954d61776602d74471e1d638ed86c14b404c1ed5139b1424a4db22eef03db`); VSIX `7accf7857ea4f4717b6211a2b75f5b434faf477033203a8919b6d26b6abc1897`. |
| Payload hygiene & `serviceArtifact.ts --verify` | Passed (`media/studio/{studio.js,studio.css,assets/catalogue/azure.json,assets/monaco/vs/loader.js}` present; `canvas-src/`, `studio/`, `media/canvas.{js,css}`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed). |
| Live packaged-desktop smoke ([studio-focus-multifile-smoke.mjs](Z:/CFStage/smoke/studio-focus-multifile-smoke.mjs), [report.json](Z:/CFStage/smoke/run-studio-d7c58cc29fe/report.json)) | **5/5 passed** (`01-packaged-focus-mode.png`, `02-packaged-multifile-guarded-save.png` visually inspected): opened a 3-file Azure Terraform workspace (`main.tf`, `network.tf`, `compute.tf`, `5 in design`, `rev 00da2e16`) via the live bundled Rust Stage 9A sidecar; entered **Canvas Focus Mode** edge-to-edge fullscreen (`3064×1689` inside `3072×1728`, `sidebarW=0`, `auxW=0`, `statusH=0`, `tabsH=0`) and restored cleanly via **Exit Focus**; verified `snet_app` linked to `network.tf:8`, previewed & applied a live Rust guarded save writing ONLY `network.tf` (`address_prefixes = ["10.20.2.0/24"]`, refreshing `rev 00da2e16 -> rev 2b9bcd7a`) while leaving `main.tf` and `compute.tf` untouched; jumped directly to `network.tf` in Code OSS via **Open network.tf**; and left **0** payload `cloudforge-service.exe` orphans after quit. |

**Next actions:**
1. User can run [CloudForgeProofSetup-x64-d7c58cc29fe.exe](Z:/CFStage/CloudForgeProofSetup-x64-d7c58cc29fe.exe) directly (fresh install or in-place upgrade over `%LOCALAPPDATA%\Programs\CloudForge Proof`; no uninstall needed).
2. Wire live Rust Stage 9B (`terraform plan -json` / `tofu plan -json`) once guarded plan capture lands in `Z:\CloudForge-Backend`.

### Project Integrations Hardening, Quick Architecture Switcher & Built-In Workspace Layout Presets (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **Zero overlap with concurrent Claude Rust engine work (`Z:\CloudForge-Backend` untouched) or Codex Studio whiteboard work (`extensions/cloudforge/studio/` untouched); no unnecessary Windows installer rebuild triggered.**

- **Project Integration Bug Fixes & Hardening ([importSelections.ts](extensions/cloudforge/src/importSelections.ts), [model.ts](extensions/cloudforge/src/project/model.ts), [git.ts](extensions/cloudforge/src/project/git.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [index.ts](extensions/cloudforge/src/project/index.ts)):**
  - Enforced strict Windows reserved-name & staging-prefix validation (`isValidArchitectureName` / `isSafeFolderName` rejecting `CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`, `.cloudforge-staging-*`) across `createProject`, `createArchitecture`, `createArchitectureFromTemplate`, and `suggestArchitectureName`.
  - Fixed `repositoryRemote()` on Windows using normalized case-insensitive path matching (`normalizeFsPathForMatch`) and added `sanitizeRemoteUrl()` to strip embedded HTTP(S) `user:token@` credentials before forwarding remotes to `importRepository` (preserving SSH remotes).
  - Fixed `cloudforge.importRepository` inline `view/item/context` argument extraction (`{ index }` on unimported folders & `{ repository: { workspaceFolderIndex } }` on available repos so clicking inline Import no longer forces a redundant folder picker).
  - Fixed `cloneRepository` `onDidChangeWorkspaceFolders` listener leak when `updateWorkspaceFolders` fails and added a 5 s bounded timeout (`addFolderToWorkspace`), synchronized `refresh()` with `connecting`, surfaced `inspection.truncated` warnings during import, cleared `offered` state on `removeRepository`, added **Reset Ignored Import Prompts** (`cloudforge.resetIgnoredImports`), and added debounced (`500 ms`) `FileSystemWatcher` auto-refresh on `cloudforge.project.json` and `architectures/*/cloudforge.architecture.json`.
- **Multi-Architecture Explorer & Graph Ergonomics ([projectsView.ts](extensions/cloudforge/src/project/projectsView.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - Tracked `activeArchitectureId` in `ProjectController` and highlighted the active architecture in `CloudForge Project` (`active` badge + accent icon) alongside per-repository and local architecture counts.
  - Added **CloudForge: Switch Architecture…** (`cloudforge.switchArchitecture`, `Ctrl+Alt+A` / `Cmd+Alt+A`, `buildArchitectureSwitchItems`) with active/available/unavailable status and quick actions (New Architecture, Template Library, Clone Repository).
  - Added inline & context actions on `CloudForge Project` items: **Open Architecture Canvas**, **Open Canvas in Focus Mode**, **Validate Architecture**, **Reveal Architecture/Repository Folder in Explorer**, **Import Additional Roots…** (on available repos), and **Add Repository Folder to Workspace…** (`cloudforge.reattachRepository` on `notInWorkspace` repos).
  - Surfaced corresponding `<sourceFile>:<sourceLine>` (e.g., `azurerm_subnet · network.tf:8`) directly on native `CloudForge Graph` resource tree items and tooltips.
- **Built-In Workspace Layout Presets (Spike D, Zero Core Patches) ([workspacePresets.ts](extensions/cloudforge/src/project/workspacePresets.ts), [extension.ts](extensions/cloudforge/src/extension.ts)):**
  - Added **CloudForge: Switch Workspace Layout…** (`cloudforge.applyWorkspacePreset`, `Ctrl+Alt+L` / `Cmd+Alt+L`) with 3 presets: **Canvas Focus (Full Screen)**, **Architecture + Code (Split View)** (60% Canvas left / 40% `.tf` source right with Chat & Bottom Panel hidden), and **Project Overview (Default Workbench)**.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `node extensions/cloudforge/esbuild.mts`, TS6 (`tsc6`), TS7 (`tsc`), `oxlint`, `hygiene` (all 9 changed/added TS files) | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **69/69 root extension tests passed** (`0` skipped; includes 6 new test suites in [projectIntegrations.test.ts](extensions/cloudforge/test/projectIntegrations.test.ts)). |
| Live isolated Code OSS desktop verification (`.agents/skills/launch/scripts/launch.ps1` + `@playwright/cli` over CDP) | **Passed** (`0` page errors; verified `CloudForge: Switch Workspace Layout…` transitioning live through **Architecture + Code (Split View)** (`2` groups `649px / 433px` = exact 60/40, `auxW=0`, `sidebarW=300`), **Canvas Focus (Full Screen)** (`fullscreen=true`, `sidebarW=0`, `auxW=0`, `statusH=0`), and **Project Overview (Default Workbench)** (`1` group, `fullscreen=false`, `sidebarW=300`, `statusH=28`); screenshot visually inspected). |

**Next actions:**
1. User can keep using [CloudForgeProofSetup-x64-d7c58cc29fe.exe](Z:/CFStage/CloudForgeProofSetup-x64-d7c58cc29fe.exe), or rebuild the installer via `pwsh -NoProfile -ExecutionPolicy Bypass -File build/cloudforge/package-win32-x64.ps1` once Claude's Rust engine improvements and Codex's Studio whiteboard updates merge to package everything in one combined update.
2. Wire live Rust Stage 9B (`terraform plan -json` / `tofu plan -json`) once guarded plan capture lands in `Z:\CloudForge-Backend`.

### Stage 9B Desktop Integration: Guarded Local Engine Plan Capture (`runEnginePlan`) (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`), targeting the newly landed Rust Stage 9B service (`E:\Orca\CloudForge\umibozu`, commit `6d6c71df064760190df89b874bcb369f71c32d6c`, archived at `Z:\CFStage\service-6d6c71d\cloudforge-service.exe`, SHA-256 `b243f0d00ef93bc0243cb915e3083aa5c826e7aae1bd471174b112b6f9be7c10`). **Zero overlap with Claude (`Z:\CloudForge-Backend` untouched) or Codex (`extensions/cloudforge/studio/` untouched); no unnecessary Windows installer rebuild triggered.**

- **Electron Main Broker & Workbench Bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts)):**
  - Allowlisted `runEnginePlan` across `CloudForgeServiceMethod`, `validateCloudForgeServiceParams` (strict opaque IDs, optional 64-hex `expectedSourceRevision`, optional `engine: 'openTofu' | 'terraform'`, zero paths/extra keys), and `_cloudforge.callService` active-workspace/architecture scope guard.
  - Configured a dedicated `120 s` broker timeout (`enginePlanTimeoutMs = 2 * 60 * 1000`) covering Rust's 60 s `plan` + 30 s `show -json` budget so long plans never spuriously time out at 30 s.
- **Extension Protocol, Strict Sanitized Adapter & Native Plan Review ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [index.ts](extensions/cloudforge/src/project/index.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts)):**
  - Added canonical Stage 9B protocol types (`CanvasEnginePlanReport`, `CanvasEnginePlanSummary`, `CanvasEnginePlanResourceChange`, `CanvasEnginePlanOutputChange`, `requestEnginePlan` -> `enginePlanReport`), strict allowlist parser `parseEnginePlanReport` (stripping any unexpected literal/sensitive fields, enforcing `500` resource / `200` output / `64` attribute-path / `100` diagnostic bounds), and zero-secret formatter `formatEnginePlanReportText`.
  - Added **CloudForge: Preview Local Plan (OpenTofu / Terraform)** (`cloudforge.runEnginePlan`, shortcut **`Ctrl+Alt+P`** / `Cmd+Alt+P`, `CloudForge Graph` title action, and `CloudForge Project` architecture context action `cloudforge.planProjectArchitecture`). Runs credential-free local plan capture with progress notification, syncs returned diagnostics to VS Code **Problems**, writes a clean zero-secret report to the **`CloudForge Plan`** Output Channel, and opens an interactive **Local Plan Review QuickPick** where selecting any resource change focuses that node in the Studio Canvas and opens its `.tf` source location.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `esbuild.mts`, TS6 & TS7 (`extensions/cloudforge/tsconfig.json`), TS7 (`src/tsconfig.json`), `oxlint` & `hygiene` (all 11 changed TS files) | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **70/70 root extension tests passed** (`0` skipped; includes new Stage 9B adapter/formatter/protocol test suite). |
| `node build/next/index.ts transpile` + `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **43/43 Electron-main tests passed** (including `runEnginePlan` validation, extra-key/path rejection, and 120 s timeout forwarding). |
| Live Stage 9B Rust RPC smoke (`stage9b-live-rpc-verify.mjs` against real `Z:\CFStage\service-6d6c71d\cloudforge-service.exe`, commit `6d6c71d`) | **2/2 passed**: live `openTofu 1.13.9` `status: "planned"` (`202 ms`, `env_name` + sensitive `secret_out`, zero secret sentinel leaks, zero workspace files written) and live `status: "failed"` on uninitialized provider (`Inconsistent dependency lock file` sanitized NDJSON diagnostic). |

**Next actions:**
1. Once Codex's Studio whiteboard branch merges cleanly into `main`, wire Studio's `IssuesPanel` / topbar to consume the ready `requestEnginePlan` -> `enginePlanReport` Webview protocol (no extension-host or Electron-main changes needed).
2. When ready to ship one combined Windows x64 installer containing PR #1 Studio whiteboard upgrades + Project Integrations + Stage 9B Local Plan Capture, run `pwsh -NoProfile -ExecutionPolicy Bypass -File build/cloudforge/package-win32-x64.ps1` against `Z:\CFStage\service-6d6c71d\cloudforge-service.exe` (`ServiceCommit`: `6d6c71df064760190df89b874bcb369f71c32d6c`, `ServiceSha256`: `b243f0d00ef93bc0243cb915e3083aa5c826e7aae1bd471174b112b6f9be7c10`).

### Workbench Architecture Tooling Suite: Multi-Target IaC Export, Readiness/Policy/Cost Audit, Provider Upgrade Diff & Explain Resource (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **Zero overlap with Claude (`Z:\CloudForge-Backend` untouched) or Codex (`extensions/cloudforge/studio/` untouched); no unnecessary Windows installer rebuild triggered.**

- **Pure Report & Upgrade Helpers ([architectureTools.ts](extensions/cloudforge/src/project/architectureTools.ts), [architectureTools.test.ts](extensions/cloudforge/test/architectureTools.test.ts)):**
  - Added `groupUpgradeableSnapshots` (groups imported snapshots by provider with numeric version sorting for 2+ snapshot providers), `sanitizeExportStem`, `formatReadinessReportText`, `formatSchemaDiffReportText`, and `formatResourceExplanationMarkdown`.
- **Four Native Workbench Commands ([extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - **CloudForge: Export Multi-Target IaC / Markdown Report… (`cloudforge.exportMultiTarget`):** Previews and optionally saves **Architecture Markdown Reports** (`.md`, including live Stage 6 provider lock tables via `renderArchitectureMarkdownReport`), **Azure Bicep** (`.bicep`), **Azure ARM JSON** (`.json`), **AWS CloudFormation YAML** (`.yaml`), and **Kubernetes YAML** (`.yaml`) via `generateTargetIac` with honest `mapped / unmapped` counts.
  - **CloudForge: Inspect Readiness, Policy & Cost… (`cloudforge.inspectArchitectureReadiness`):** Combines live Rust Stage 6 `inspectDependencies`, Stage 8 `auditExportReadiness`, offline `evaluateArchitecturePolicies`, and transparent offline `estimateArchitectureCost` (explicit known/unknown coverage) into the **`CloudForge Readiness`** Output Channel and an interactive QuickPick that jumps straight to resource findings in Canvas & `.tf` source.
  - **CloudForge: Diff Provider Schema Upgrade… (`cloudforge.diffProviderSchema`):** Lets users pick any two imported versions of a provider from live Rust `listCatalogueSnapshots`, runs live Stage 8 `diffCatalogueSnapshots` against the active architecture, logs the structured upgrade report to **`CloudForge Schema Diff`**, and lets users click impacted resources to inspect them in Canvas & source.
  - **CloudForge: Explain Resource… (`cloudforge.explainResource`):** Available from Command Palette and inline on every `CloudForge Graph` resource tree item (`view == cloudforge.resources && viewItem == cloudForgeResource`). Combines `explainResource`, live/bundled provider schema provenance, upstream/downstream/transitive blast-radius counts, policy findings, and offline cost basis into a clean read-only Markdown preview.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `node extensions/cloudforge/esbuild.mts`, TS6 (`tsc6`), TS7 (`tsc`), `oxlint` & `hygiene` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **74/74 root extension tests passed** (`0` skipped; includes 4 new test suites in [architectureTools.test.ts](extensions/cloudforge/test/architectureTools.test.ts)). |

**Next actions:**
1. Once Codex's Studio whiteboard branch merges into `main`, wire Studio's `IssuesPanel` / topbar to consume the ready `requestEnginePlan` -> `enginePlanReport` Webview protocol (no extension-host or Electron-main changes needed).
2. When ready to ship one combined Windows x64 installer containing PR #1 Studio whiteboard upgrades + Project Integrations + Stage 9B Local Plan Capture + Workbench Architecture Tooling Suite, run `pwsh -NoProfile -ExecutionPolicy Bypass -File build/cloudforge/package-win32-x64.ps1` against `Z:\CFStage\service-6d6c71d\cloudforge-service.exe` (`ServiceCommit`: `6d6c71df064760190df89b874bcb369f71c32d6c`, `ServiceSha256`: `b243f0d00ef93bc0243cb915e3083aa5c826e7aae1bd471174b112b6f9be7c10`).













### Studio Semantic Undo Survives Live Refreshes (2026-11-25)

Branch `claude/project-thread-dnlp5o` from `main` (`156a0fdc`). Scope: `extensions/cloudforge/studio` plus this entry. No Rust, protocol, installer or classic-canvas changes.

- A live `graph` refresh of the **same** architecture now dispatches `rebase` instead of `replace` ([historyRebase.ts](extensions/cloudforge/studio/src/historyRebase.ts), [model.ts](extensions/cloudforge/studio/src/model.ts), [App.tsx](extensions/cloudforge/studio/src/App.tsx)). Every past/future snapshot is three-way merged against the state the refresh replaced: what the refresh added, changed or removed (resources, board items, connections, variables, groups, layer order, name) is taken from the service in every step; everything else keeps the user's own step. Steps that become no-ops are dropped; dangling parents, connections and group members are pruned. Switching to a different architecture still uses `replace` and starts a fresh history.
- The hosted `Modified` badge now compares the present against the last loaded architecture instead of `past.length > 0`, so a save-echo refresh with retained undo steps reads clean.

| Check | Result |
| --- | --- |
| Studio `check`, `build` | Passed (`0` errors). |
| Studio `test` | **76/76 passed** (adds [historyRebase.test.ts](extensions/cloudforge/studio/src/historyRebase.test.ts): echo refresh keeps undo/redo, external addition survives undo/redo, external removal prunes history, different architecture resets). |

Follow-up on the same branch (see [STUDIO-CONTINUATION-2026-11-25.md](extensions/cloudforge/studio/STUDIO-CONTINUATION-2026-11-25.md)): drawing links, edge styling, groups and layer order now carry through refresh; menu-driven multi-object resize added; 81/81 tests.

Not verified: hosted browser/Code OSS run of the refresh path (`studio-host-bridge-verify.mjs` lives on the Windows checkout). Known projection limits found while tracing, unchanged here: `projectGraphSnapshotToArchitecture` always takes the architecture name from the snapshot, and rebuilds connections from service edges, so user drawing links and `groups`/`layerOrder` are not carried through a refresh. Next: carry those through the projection, then the whiteboard gaps (multi-object resize, rotation, freehand, free connector endpoints).

### Stage 9B Guarded Local CLI Plan Capture (`runEnginePlan`) in Studio + Combined Windows x64 Installer, Live Smoke & Installed Upgrade (2026-11-25)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`c61fbaf3eb15142a2dcd508ddc53e98680a79e9a`, fast-forward merged onto `Z:\CloudForge-Code` `main` on top of `cb3f48ca729`). Packaged end-to-end with Rust `Z:\CloudForge-Backend` Stage 9B service revision `6d6c71df064760190df89b874bcb369f71c32d6c` (`3,745,280` bytes, SHA-256 `b243f0d00ef93bc0243cb915e3083aa5c826e7aae1bd471174b112b6f9be7c10`, archived at `Z:\CFStage\service-6d6c71d\cloudforge-service.exe`).

- **Electron-main broker & Workbench bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts)):**
  - Added strict parameter & active-window scope validation for `runEnginePlan` (`{ workspaceId, architectureId, expectedSourceRevision?, engine?: "openTofu" | "terraform" }`, zero filesystem paths) with a dedicated 95 s broker timeout budget (`enginePlanTimeoutMs`) matching Rust's 60 s plan + 30 s show limits.
- **Extension host & Studio Checks & Validation UI ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [webviewBridge.ts](extensions/cloudforge/studio/src/webviewBridge.ts), [IssuesPanel.tsx](extensions/cloudforge/studio/src/IssuesPanel.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx)):**
  - Added `parseEnginePlanReport`, `requestEnginePlan` / `enginePlanReport` protocol messages, and a live **OpenTofu / Terraform plan** button + sanitized plan summary card inside Studio's **Checks & validation** panel (`+create ~update ±replace -delete`, `resourceChanges` with `actionKind` / `changedAttributePaths` / `sensitive`, `outputChanges` with `sensitive`, and sanitized failure diagnostics — zero literal/secret values or OS paths).

| Artifact or check (run on `c61fbaf3eb1` + Rust Stage 9B `6d6c71d`) | Verified result |
| --- | --- |
| Studio `check`, `test`, `build` & Extension `tsc`, `esbuild.mts`, `esbuild.webview.mts`, `hygiene`, `oxlint` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **70/70 root extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **43/43 Electron-main tests passed**. |
| Combined Studio + Whiteboard + Project Hardening + Stage 9B Windows x64 installer | [CloudForgeProofSetup-x64-c61fbaf3eb1.exe](Z:/CFStage/CloudForgeProofSetup-x64-c61fbaf3eb1.exe), unsigned (`ServiceSigned: false`), `324,350,528` bytes, SHA-256 `a4d1879d20f21513d0ad16ca1fa1448215253a7ef28935d0044da59489ba74e5`; Rust Stage 9B `6d6c71df064760190df89b874bcb369f71c32d6c` (`b243f0d0...`), VSIX `7accf785...`. |
| Payload hygiene & `serviceArtifact.ts --verify` | Passed (`media/studio/{studio.js,studio.css,assets/catalogue/azure.json,assets/monaco/vs/loader.js}` present; `media/canvas.js`, `studio/`, `canvas-src/`, `tsconfig.typecheck.tsbuildinfo` absent; `serviceArtifact.ts --verify` passed on built payload and installed app). |
| Live Stage 9B Studio packaged-desktop smoke ([stage9b-studio-smoke.mjs](Z:/CFStage/smoke/stage9b-studio-smoke.mjs), [report-stage9b-c61fbaf3eb1.json](Z:/CFStage/smoke/report-stage9b-c61fbaf3eb1.json)) | **4/4 passed** ([01-packaged-studio-stage9b-plan.png](Z:/CFStage/smoke/run-stage9b-c61fbaf3eb1/01-packaged-studio-stage9b-plan.png) visually inspected): detected `OpenTofu 1.13.9` under the no-`PATH` sidecar; ran live `OpenTofu 1.13.9 validate -json passed (101 ms)`; ran live `OpenTofu 1.13.9 plan` (`+0 ~0 ±0 -0`, `176 ms`, `output.label` + `output.secret_out · sensitive`, zero secret literals, zero OS paths, zero files written inside workspace); `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Silent per-user upgrade (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`c61fbaf3eb1` + Rust Stage 9B `6d6c71d`), `tsconfig.typecheck.tsbuildinfo` absent, `consent.json` SHA-256 `ee409e0c...` preserved. |

**Next actions:**
1. When ready for signed releases, install a Windows Authenticode certificate on the build host and pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.
2. Next roadmap slice (on user approval): explicit-opt-in offline provider mirror / `init -backend=false` & `providers schema -json` extraction into the Stage 3 catalogue, or AI Builder vertical slice from `Z:\CloudForge-Backend\docs\research\bb-agent-ide.md`.

### Built-In Terraform / OpenTofu Editor Language & Canvas-Linked Code Intelligence (2026-11-25)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` (fast-forward merged to `Z:\CloudForge-Code` `main` and pushed to `origin/main`). **Zero overlap with Claude (`Z:\CloudForge-Backend` untouched) or Codex (`extensions/cloudforge/studio/` untouched); zero core VS Code patches; no unnecessary Windows installer rebuild triggered.**

- **Built-in Terraform / OpenTofu Language Grammar & Editor Configuration ([package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [terraform.language-configuration.json](extensions/cloudforge/terraform.language-configuration.json), [terraform.tmLanguage.json](extensions/cloudforge/syntaxes/terraform.tmLanguage.json)):**
  - Registered built-in `terraform` language support for `.tf`, `.tfvars`, `.tofu`, and `.tftest.hcl` (Code OSS previously had no built-in Terraform grammar, opening `.tf` files as Plain Text), complete with `#` / `//` / `/* */` comment toggling, bracket matching, auto-closing pairs, folding markers, indentation rules, and a backtracking-safe HCL2 TextMate grammar.
  - Added opt-out setting `cloudforge.editor.codeLens` (default `true`), `onLanguage:terraform` activation event, command `cloudforge.revealNodeInCanvas`, and right-click `editor/context` actions (**Reveal Resource in Canvas** & **Explain Resource…**) for Terraform editors.
- **Pure Bounded HCL2 Parser & Graph Intelligence ([terraformLanguage.ts](extensions/cloudforge/src/editor/terraformLanguage.ts), [terraformLanguage.test.ts](extensions/cloudforge/test/terraformLanguage.test.ts)):**
  - Linear-time, bounded (512 KiB / 2,000 blocks) `parseTerraformDocumentBlocks` handling nested blocks, comments, strings with `${...}` interpolations, heredocs (`<<EOF` / `<<-EOF`), and unclosed trailing blocks.
  - Added `extractTerraformReferenceAtPosition`, `findTerraformBlockAtLine`, `matchBlockToGraphNode` (with Windows case-insensitive multi-file `sourceFile` disambiguation), `matchReferenceToGraphNode`, `findBlockDefinitionInText` (including `local.<key>` inside `locals {}`), and offline Markdown hover builders (`buildTerraformNodeHoverMarkdown`, `buildTerraformSchemaOnlyHoverMarkdown`).
- **Native Workbench Language Providers & Canvas Reveal ([providers.ts](extensions/cloudforge/src/editor/providers.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts)):**
  - Registered `DocumentSymbolProvider` (Outline view, Breadcrumbs, `Ctrl+Shift+O`), `CodeLensProvider` (`Open CloudForge Canvas`, `Preview Local Plan`, per-resource `Reveal in Canvas` & `Explain` refreshed automatically whenever the active architecture graph updates), `HoverProvider` (live/bundled schema provenance, upstream/downstream topology neighbors, offline cost estimate, and trusted command links), and intra-workspace `DefinitionProvider` (`F12` / `Ctrl+Click` across `.tf` / `.tofu` files).
  - Added `CloudForgeCanvasPanel.revealNode(graph, nodeId)` with pending-selection replay on Webview `ready`, and enhanced `cloudforge.revealNodeInCanvas` & `cloudforge.explainResource` to resolve the resource under the active `.tf` editor cursor automatically.

| Check (no full desktop/installer rebuild) | Verified result |
| --- | --- |
| `node extensions/cloudforge/esbuild.mts`, TS6 (`tsc6`), TS7 (`tsc`), `oxlint` & `hygiene` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=Z:\CloudForge-Backend node --test extensions/cloudforge/test/*.test.ts` | **80/80 root extension tests passed** (`0` skipped; includes 6 new test suites in [terraformLanguage.test.ts](extensions/cloudforge/test/terraformLanguage.test.ts)). |
| Live isolated Code OSS verification (`.agents/skills/launch` + `@playwright/cli` on `tf-workspace/main.tf`) | Passed (`0` page errors; screenshot `07-live-codeoss-terraform-editor.png` visually inspected): confirmed `Terraform` status bar language mode, 5 distinct TextMate syntax token classes, live Breadcrumbs (`main.tf > azurerm_resource_group.hub`), `Ctrl+Shift+O` Go to Symbol (`azurerm_resource_group.hub`, `azurerm_virtual_network.hub`), and rendered CloudForge Schema hover widget. |

**Next actions:**
1. Continue delivering high-value, conflict-free desktop/Workbench features outside `Z:\CloudForge-Backend` (Claude) and `extensions/cloudforge/studio/**` (Codex), e.g., Terraform completion/snippets & HCL diagnostics quick-fixes, or live multi-file Architecture Diff / Checkpoint comparison in native VS Code diff editors.
2. When ready to package a new Windows x64 installer incorporating all post-`c61fbaf3eb1` Workbench improvements (Architecture Tooling Suite + Built-in Terraform Editor Intelligence) and Codex's merged Studio whiteboard updates, run `pwsh -NoProfile -ExecutionPolicy Bypass -File build/cloudforge/package-win32-x64.ps1` against the latest verified Rust service artifact.

### Stage 10 Offline Provider Mirror, Offline `init -backend=false -lockfile=readonly`, & Mirror-to-Catalogue Schema Extraction + Combined Windows x64 Installer, Live Smoke & Installed Upgrade (2026-11-25)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`fbf68e378c07c499a713167b1c72f1e57d282510`, fast-forward merged onto `Z:\CloudForge-Code` `main` on top of `1ee303bf105`, so this packaged installer also carries the Architecture Tooling Suite and Built-in Terraform/OpenTofu Editor Intelligence). Packaged end-to-end with Rust `Z:\CloudForge-Backend` Stage 10 service revision `73c5a6590ca3f4f4dc2c5e4d5157f08f783ff1ac` (`3,883,520` bytes, SHA-256 `28b57bb22bf43208653f8a234d90cdcae6cfaa74bcb3951e948281c6ce3598cc`, archived at `Z:\CFStage\service-73c5a65\cloudforge-service.exe`).

- **Electron-main broker & Workbench bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts)):**
  - Added strict parameter & active-window scope validation for `listMirrorPackages`, `checkOfflineMirrorReadiness`, `runEngineInitOffline` (125 s broker timeout budget), and `extractProviderSchemaFromMirror` (245 s broker timeout budget) — zero filesystem paths accepted from the extension host or Webview.
- **Extension host, Command Palette & Studio Workspace Readiness ([protocol.ts](extensions/cloudforge/src/canvas/protocol.ts), [serviceAdapters.ts](extensions/cloudforge/src/canvas/serviceAdapters.ts), [serviceAdapters.test.ts](extensions/cloudforge/test/serviceAdapters.test.ts), [canvasPanel.ts](extensions/cloudforge/src/canvas/canvasPanel.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json), [webviewBridge.ts](extensions/cloudforge/studio/src/webviewBridge.ts), [IssuesPanel.tsx](extensions/cloudforge/studio/src/IssuesPanel.tsx), [App.tsx](extensions/cloudforge/studio/src/App.tsx)):**
  - Added `parseMirrorPackages`, `parseOfflineMirrorReadiness`, `parseEngineInitOfflineReport`, `offlineMirrorReadiness` / `requestEngineInitOffline` / `engineInitOfflineReport` Webview messages, Command Palette commands **CloudForge: Initialize Architecture Offline from Mirror** (`cloudforge.initArchitectureOffline`) and **CloudForge: Extract Provider Schema from Local Mirror…** (`cloudforge.extractMirrorSchema`), and Studio's live **Offline mirror** status + **Offline init** action inside the **Workspace readiness** card.

| Artifact or check (run on `fbf68e378c0` + Rust Stage 10 `73c5a65`) | Verified result |
| --- | --- |
| Studio `check`, `test` (**99/99**), `build` & Extension `esbuild.mts`, `esbuild.webview.mts`, `hygiene` (9 paths), `oxlint` (4 paths) | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **75/75 root extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **44/44 Electron-main tests passed**. |
| Combined Studio + Tooling + Terraform Editor + Stage 10 Windows x64 installer | [CloudForgeProofSetup-x64-fbf68e378c0.exe](Z:/CFStage/CloudForgeProofSetup-x64-fbf68e378c0.exe), unsigned (`ServiceSigned: false`), `324,489,908` bytes, SHA-256 `c36093bfd782a0ad4d0f729e62648dc8870f971f1bdb22de12f4d7c6ef43396d`; Rust Stage 10 `73c5a6590ca3f4f4dc2c5e4d5157f08f783ff1ac` (`28b57bb2...`), VSIX `7accf785...`. |
| Payload hygiene & `serviceArtifact.ts --verify` | Passed (`STUDIO_JS=True`, `STUDIO_CSS=True`, `LEGACY_CANVAS_JS=False`, `TSBUILDINFO=False`; `serviceArtifact.ts --verify` passed on built payload and installed app). |
| Live Stage 10 Studio packaged-desktop smoke ([stage10-studio-smoke.mjs](Z:/CFStage/smoke/stage10-studio-smoke.mjs), [report-stage10-fbf68e378c0.json](Z:/CFStage/smoke/report-stage10-fbf68e378c0.json)) | **5/5 passed** ([01-packaged-studio-stage10-offline-init.png](Z:/CFStage/smoke/run-stage10-fbf68e378c0/01-packaged-studio-stage10-offline-init.png) visually inspected): Stage 10 `checkOfflineMirrorReadiness` surfaced `Offline mirror: Offline ready · 0 ready · lock absent` and the **Offline init** button in Studio's Workspace readiness card; live `runEngineInitOffline` succeeded (`OpenTofu 1.13.9 offline init: initialized (101 ms)`); Stage 9A `validate -json` passed (`101 ms`); Stage 9B `plan` rendered `+0 ~0 ±0 -0` with `output.label` & `output.secret_out · sensitive` (`178 ms`, zero secret or OS path leaks); `0` payload `cloudforge-service.exe` orphans remained after quit. |
| Silent per-user upgrade (`%LOCALAPPDATA%\Programs\CloudForge Proof`) | Exit code `0`; installed `serviceArtifact.ts --verify` passed (`fbf68e378c0` + Rust Stage 10 `73c5a65`), `INSTALLED_STUDIO_JS=True`, `INSTALLED_TSBUILDINFO=False`, `consent.json` SHA-256 `ee409e0c...` preserved. |

**Next actions:**
1. When ready for signed releases, install a Windows Authenticode certificate on the build host and pass `-SignCertificateThumbprint <40-hex>` + `-RequireSignedService` to `build/cloudforge/package-win32-x64.ps1`.
2. Next roadmap slice (on user approval): explicit-opt-in verified provider archive download/staging into the Stage 10 mirror store (or local ZIP import into `MirrorStore`), or the AI Builder vertical slice from `Z:\CloudForge-Backend\docs\research\bb-agent-ide.md`.

### Stage 10B & 10C Local Mirror Archive Import, Lease-Guarded Eviction, Integrity Audit, & Quota Cleanup Planning (2026-11-25)

Implemented on `fxrazor/auto-open-and-stage3-4` in `Z:\CloudForge-Code\.claude\worktrees\auto-open-stage3-4` (`d97f8f4a954` Stage 10B → `d1cc562f0c3` Stage 10C, fast-forward merged onto `Z:\CloudForge-Code` `main`), paired with Rust `Z:\CloudForge-Backend` Stage 10B/10C service `b1f57acf8a20fb7b6f90a8177c26aab2b2017060` (`4,027,904` bytes, SHA-256 `bb7d2ac833d17e365cb70a7fa9d4a6f980ea309db873dee25396c7f4d71d91e0`, archived at `Z:\CFStage\service-b1f57ac\cloudforge-service.exe`).

- **Electron-main broker & Workbench bridge ([cloudForgeService.ts](src/vs/code/electron-main/cloudForgeService.ts), [cloudForgeServiceChannel.ts](src/vs/code/electron-main/cloudForgeServiceChannel.ts), [cloudForgeService.contribution.ts](src/vs/workbench/electron-browser/cloudForgeService.contribution.ts), [cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts)):**
  - Added strict parameter validation for `importMirrorPackage` (rejecting any extension-supplied `archivePath` and supplying it strictly from Electron-main's native `.zip` dialog `pickMirrorArchive`, blocking UNC/device paths with `SCOPE_DENIED`, with a 65 s timeout), `evictMirrorPackage`, `verifyMirrorIntegrity` (65 s timeout), and `planMirrorCleanup` (active-window scope check when scoped to an architecture).
- **Extension host & Command Palette ([extension.ts](extensions/cloudforge/src/extension.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - Added **CloudForge: Import Provider Archive (.zip) into Local Mirror…** (pre-fills first missing provider from active architecture readiness), **CloudForge: Remove Package from Local Provider Mirror…** (modal confirmation + reclaimed bytes), **CloudForge: Verify Local Provider Mirror Integrity**, and **CloudForge: Plan Local Mirror Quota Cleanup…** (one-click eviction of unpinned candidates while marking active-architecture locked providers protected).

| Check (run on `d1cc562f0c3` + Rust Stage 10C `b1f57ac`) | Verified result |
| --- | --- |
| `node build/hygiene.ts` (5 paths), `node build/oxlint.ts` (4 paths), `node extensions/cloudforge/esbuild.mts` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **84/84 root extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & `scripts\test.bat --run src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts --run src/vs/code/test/electron-main/cloudForgeService.test.ts` | **45/45 Electron-main tests passed** (includes `importMirrorPackage` native `.zip` picker, UNC refusal, and 65 s timeout assertions). |
| Windows x64 installer packaging & installed upgrade | Deferred in this turn because `Z:\CFStage` had an active sibling `ISCC.exe` build and `CloudForge Proof.exe` was running. Ready to package with `Z:\CFStage\service-b1f57ac\cloudforge-service.exe` (`b1f57ac`, SHA-256 `bb7d2ac833d17e365cb70a7fa9d4a6f980ea309db873dee25396c7f4d71d91e0`) once `Z:\CFStage` is idle. |

**Next actions:**
1. Once `Z:\CFStage` is idle and `CloudForge Proof.exe` is closed, package `d1cc562f0c3` (or latest `main`) with `Z:\CFStage\service-b1f57ac\cloudforge-service.exe` via `build/cloudforge/package-win32-x64.ps1`, run live smoke, and upgrade `%LOCALAPPDATA%\Programs\CloudForge Proof`.
2. Next roadmap slice (on user approval): signed release build (`-SignCertificateThumbprint` + `-RequireSignedService`) or the AI Builder vertical slice from `Z:\CloudForge-Backend\docs\research\bb-agent-ide.md`.

### Full CloudForge Desktop Product Package (`CloudForgeSetup-x64.exe`), Codex `studio-whiteboard-2` Merge, Terraform Autocomplete, & Branded Cold-Launch Welcome (2026-11-25 / 2026-11-26)

Delivered from `E:\Orca\CloudForge-Code\dace` (`fxrazor/continue-project-handoff-review`) onto `origin/main` (packaged commit **`8f3ce7bf340b0ae3631e3eddd84cb82f0931a869`**, plus cold-launch onboarding polish on top of `5b66f85cdba`), combining Stage 10 (`a8e8cfd4609`), Codex's committed whiteboard branch (`6890be48e34`), Terraform Autocomplete (`ba487796b2d`), and full **CloudForge** desktop product branding (`8f3ce7bf340`). Packaged with Rust Stage 10 service `73c5a6590ca3f4f4dc2c5e4d5157f08f783ff1ac` (`3,883,520` bytes, SHA-256 `28b57bb22bf43208653f8a234d90cdcae6cfaa74bcb3951e948281c6ce3598cc`).

- **Merged Codex `codex/studio-whiteboard-2` (`9bdf2d3c157` -> `6890be48e34`):**
  - Clean zero-conflict merge of all 9 committed whiteboard passes (rotated drawing Appearance dimensions, PenOptions color/weight presets, 4-corner anchored & clamped resize geometry, explicit React Flow `zIndexMode="manual"`, loose & reconnectable design connection endpoints, and architecture name preservation across hosted refresh), preserving Stage 9B & Stage 10 Studio controls. Codex's subsequent annotation follow-up (`64d86b5d17d`) and Technical Graph checkpoint (`5b66f85cdba`) have also landed on `origin/main`.
- **Terraform Autocomplete & Schema-Aware Snippets (`ba487796b2d`, [terraformCompletions.ts](extensions/cloudforge/src/editor/terraformCompletions.ts), [providers.ts](extensions/cloudforge/src/editor/providers.ts), [extension.ts](extensions/cloudforge/src/extension.ts), [terraformCompletions.test.ts](extensions/cloudforge/test/terraformCompletions.test.ts)):**
  - Added bounded multi-file `.tf` / `.tofu` symbol indexing (`var.*`, `local.*`, `module.*`, `data.*`, `<resource_type>.<name>.<attr>`), top-level HCL2 & resource block snippets, required-first schema attribute & nested block completions, schema option value completions, and live cached Stage 3/10 provider schema integration.
- **Full CloudForge Desktop Product Branding (`8f3ce7bf340`, [product.json](product.json), [app.ts](src/vs/code/electron-main/app.ts), [code.iss](build/win32/code.iss), [package-win32-x64.ps1](build/cloudforge/package-win32-x64.ps1), [README.md](build/cloudforge/README.md), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - Graduated `product.json` from `CloudForge Proof` / `cloudforge-proof` to full **`CloudForge`** / **`cloudforge`** (`dataFolderName: ".cloudforge"`, `sharedDataFolderName: ".cloudforge-shared"`, `win32DirName: "CloudForge"`, `win32AppUserModelId: "CloudForge.Desktop"`, `urlProtocol: "cloudforge"`, fresh distinct Windows AppId GUIDs).
  - Updated Electron-main sidecar guard (`app.ts`), Inno Setup (`OutputBaseFilename=CloudForgeSetup-x64` + `[InstallDelete]` for `cloudforge-service`), and `package-win32-x64.ps1` (also gating built-in Terraform grammar assets in the packaged extension payload).
- **Branded Cold-Launch Welcome Fix ([startupPage.ts](src/vs/workbench/contrib/welcomeGettingStarted/browser/startupPage.ts)):**
  - Suppressed the upstream first-run `"Welcome to VS Code — Sign in to use GitHub Copilot"` experimental onboarding modal (`onboarding-a-overlay`) when `productService.applicationName` is `'cloudforge'` or `'cloudforge-proof'`, so cold profiles open directly to CloudForge's main Welcome page without a VS Code / Copilot sign-in gate.

| Artifact or check (`8f3ce7bf340` + Rust Stage 10 `73c5a65`, plus cold-launch fix) | Verified result |
| --- | --- |
| Studio `check`, `test` (**128/128** on `6890be48e34`), `build`, `esbuild.webview.mts` | Passed (`0` errors). |
| Extension `esbuild.mts`, TS6, TS7, core `src/tsconfig.json` TS7, `oxlint`, `hygiene` | Passed (`0` errors, `0` warnings). |
| `CLOUDFORGE_REPO=E:\Orca\CloudForge\umibozu node --test extensions/cloudforge/test/*.test.ts` | **84/84 root extension tests passed** (`0` skipped). |
| `node build/next/index.ts transpile` & Electron-main tests | **44/44 Electron-main tests passed**. |
| Full Windows x64 CloudForge Installer | [CloudForgeSetup-x64-8f3ce7bf340.exe](Z:/CFStage/CloudForgeSetup-x64-8f3ce7bf340.exe), unsigned (`ServiceSigned: false`), `324,543,853` bytes, SHA-256 `dc44cb4c14c009a7fcce6778ba68ef6337971f3990ac383d70a1f12a6c4c6788`; Rust Stage 10 `73c5a659...` (`28b57bb2...`), VSIX `7accf785...`. |
| Live packaged-desktop smoke ([cloudforge-product-smoke.mjs](Z:/CFStage/smoke/cloudforge-product-smoke.mjs), [report-cloudforge-8f3ce7bf340.json](Z:/CFStage/smoke/report-cloudforge-8f3ce7bf340.json)) | **5/5 passed** ([01-packaged-cloudforge-terraform-editor.png](Z:/CFStage/smoke/run-cloudforge-8f3ce7bf340/01-packaged-cloudforge-terraform-editor.png) & [02-packaged-cloudforge-studio-stage10.png](Z:/CFStage/smoke/run-cloudforge-8f3ce7bf340/02-packaged-cloudforge-studio-stage10.png) visually inspected): verified `CloudForge` branding (no `Proof`), `Terraform` language mode + 6 token classes + Breadcrumbs + CloudForge Schema Hover, live Stage 10 offline init (`76 ms`), live Stage 9A validate (`76 ms`), live Stage 9B plan (`202 ms`, zero secret/path leaks), and `0` payload `cloudforge-service.exe` orphans on quit. |
| Per-user Windows install (`%LOCALAPPDATA%\Programs\CloudForge\CloudForge.exe`) | Exit code `0`; `serviceArtifact.ts --verify` passed (`nameLong=CloudForge`, `applicationName=cloudforge`, `commit=8f3ce7bf340`, Rust Stage 10 `73c5a65`). Note: legacy `CloudForge Proof` in `%LOCALAPPDATA%\Programs\CloudForge Proof` can be uninstalled via Windows Installed Apps without affecting `CloudForge`. |
| Cold-launch onboarding suppression ([startupPage.ts](src/vs/workbench/contrib/welcomeGettingStarted/browser/startupPage.ts)) | Verified via `src/tsconfig.json` TS7, `oxlint`, `hygiene`, and isolated cold-profile Code OSS launch (`.onboarding-a-overlay` absent). |

**Next actions:**
1. When ready to cut the next combined `CloudForgeSetup-x64.exe` update incorporating all overnight `origin/main` work (Stage 10B/10C mirror import/eviction/integrity, CloudForge side panel, Codex's annotation follow-up + Technical Graph Phase 0, and this cold-launch onboarding fix), run `build/cloudforge/package-win32-x64.ps1` against the latest verified Rust service artifact (`Z:\CFStage\service-b1f57ac\cloudforge-service.exe`).

### Multi-Window Project Support & Windows Taskbar Jump List Fix (2026-11-26)

Implemented on `fxrazor/continue-project-handoff-review` in `E:\Orca\CloudForge-Code\dace` and pushed to `origin/main`. **Zero overlap with Claude (`Z:\CloudForge-Backend` untouched) or Codex (`extensions/cloudforge/studio/**` untouched).**

- **Root Cause & Fix for Taskbar "New Window" Opening Bare Electron ([app.ts](src/vs/code/electron-main/app.ts), [workspacesHistoryMainService.ts](src/vs/platform/workspaces/electron-main/workspacesHistoryMainService.ts)):**
  - Unbuilt dev runs (`scripts\code.bat` / `.build\electron\CloudForge.exe`) shared the installed `CloudForge.Desktop` Windows AppUserModelId and wrote `program: .build\electron\CloudForge.exe -n` into Windows's taskbar Jump List, causing right-click -> **New Window** on the installed CloudForge icon to launch bare Electron (`default_app.asar`).
  - Appended `.Dev` to `win32AppUserModelId` whenever `!environmentMainService.isBuilt` and skipped `updateWindowsJumpList()` on unbuilt dev runs so dev launches never corrupt the installed CloudForge taskbar Jump List.
- **Optional Multi-Window CloudForge Projects ([model.ts](extensions/cloudforge/src/project/model.ts), [controller.ts](extensions/cloudforge/src/project/controller.ts), [index.ts](extensions/cloudforge/src/project/index.ts), [package.json](extensions/cloudforge/package.json), [package.nls.json](extensions/cloudforge/package.nls.json)):**
  - Added setting `cloudforge.projects.openInNewWindow` (`"ask" | "newWindow" | "currentWindow"`, default `"ask"`) so creating a project while another folder is open lets the user open it in a new window (`{ forceNewWindow: true }`) or replace the current window.
  - Added **CloudForge: Open Project in New Window…** (`cloudforge.openProjectInNewWindow`) in Command Palette and the `CloudForge Project` view menu, automatically detecting a single `.code-workspace` file inside a chosen project folder and opening it in an independent CloudForge window (which receives its own isolated `cloudforge-service.exe` sidecar via `CloudForgeServiceBroker`).
- **Tests ([cloudForgeServiceChannel.test.ts](src/vs/code/test/electron-main/cloudForgeServiceChannel.test.ts), [projectIntegrations.test.ts](extensions/cloudforge/test/projectIntegrations.test.ts)):**
  - Verified **97/97** root extension tests, **48/48** Electron-main tests (including dynamic multi-window broker isolation & per-window sidecar teardown), `esbuild.mts`, TS6, TS7, core `src/tsconfig.json` TS7, `oxlint`, and `hygiene`.

**Next actions:**
1. Cut a fresh `CloudForgeSetup-x64.exe` build whenever ready to ship this Jump List fix, optional multi-window project UX, cold-launch Welcome fix, Stage 10B/10C mirror commands, CloudForge side panel, and Codex's latest Studio updates together.

#### Packaged Upgrade Verification (`d8c253fd95b` + Rust `f6ccff1af12a`, 2026-11-26)
- **Installer:** [CloudForgeSetup-x64-d8c253fd95b.exe](Z:/CFStage/CloudForgeSetup-x64-d8c253fd95b.exe) (`324,910,951` bytes, SHA-256 `2269158abd048c8f5d46e62ff57b2601e5f1675ef28608f5ca59675c228b33e1`, unsigned `ServiceSigned: false`), paired with Rust service `f6ccff1af12a8c60911b8e9977f7127700d2df5c` (`4,847,104` bytes, SHA-256 `ee20be59e58febef29b01877ae117914605284ae94d69871ed89fdfa31ba35ba`) and VSIX `7accf785...`.
- **Live Packaged Smoke ([report-cloudforge-d8c253fd95b.json](Z:/CFStage/smoke/report-cloudforge-d8c253fd95b.json)):** **5/5 passed** ([01-packaged-cloudforge-terraform-editor.png](Z:/CFStage/smoke/run-cloudforge-d8c253fd95b/01-packaged-cloudforge-terraform-editor.png) & [02-packaged-cloudforge-studio-stage10.png](Z:/CFStage/smoke/run-cloudforge-d8c253fd95b/02-packaged-cloudforge-studio-stage10.png) visually inspected): confirmed `CloudForge` title branding, zero VS Code onboarding modal on cold launch, Terraform grammar + Breadcrumbs + Schema Hover, CloudForge Side Panel Activity Bar icon, Codex provider mark/version selector, live Stage 10 offline init (`101 ms`), Stage 9A validate (`75 ms`), Stage 9B plan (`176 ms`, zero secret/path leaks), and `0` payload `cloudforge-service.exe` orphans on quit.
- **Installed Upgrade (`%LOCALAPPDATA%\Programs\CloudForge\CloudForge.exe`):** Silent per-user upgrade exited `0`; `serviceArtifact.ts --verify` passed (`nameLong=CloudForge`, `applicationName=cloudforge`, `commit=d8c253fd95b`, Rust `f6ccff1af12a`).

## Studio Canvas and Code Sync — Auto/Restricted and editor caret fix — 3 December 2026

- Isolated Code worktree: `C:\Users\dalep\.codex\worktrees\canvas-code-sync\CloudForge-Code`, branch `codex/canvas-code-sync`; implemented from `8bcc840c7573733ce312724b76c68b76ed00eadd`, then rebased onto fetched `origin/main` at `d77b2ab4e9f` before integration.
- Implemented Auto/Restricted sync in `extensions/cloudforge/studio/src/CodePanel.tsx`, `ResourceWorkspace.tsx`, and `App.tsx`. Restricted remains the default and is persisted per user. Auto applies valid Terraform edits to the shared Studio architecture after a short pause, then saves only the edited source file through the existing Rust guarded preview/apply flow. Saves serialize against the returned source revision; invalid/additional Terraform remains manual. Native VS Code dirty buffers are not autosaved.
- Fixed the Studio editor's external value synchronization in `extensions/cloudforge/studio/src/CodeEditor.tsx`: preserve/clamp the Monaco selection across model replacement, relayout after local fonts load, and use Monaco's monospace stack in the fallback textarea. This directly addresses the reported visible-caret/Backspace mismatch in `azurerm_resource_group.main.name`.
- Added a compact sync-mode selector and mode-specific editing guidance to both Studio code surfaces. `git diff --check` and the Studio TypeScript check passed. Tests and full webview/desktop builds were not run.
- **Remaining:** manually reproduce the reported caret case in the hosted Studio and exercise Auto/Restricted with edits, invalid intermediate syntax, a concurrent disk revision, and edits made during an in-flight auto-save. Verify no unrelated source file changes occur.

## Technical Graph — stale icon recovery — 3 December 2026

- Isolated Code worktree: `C:\Users\dalep\.codex\worktrees\canvas-code-sync\CloudForge-Code`, branch `codex/studio-icon-recovery`, based on `origin/main` `4a6ded8536aa83e86a4a06ed9db6f6ccde20e706`.
- Repaired stale persisted catalogue icon paths from the currently loaded type-to-icon map in `extensions/cloudforge/studio/src/coreIcons.ts` / `catalogue.ts`. Explicit resource `iconOverride` remains authoritative.
- Added one-time provider-specific fallback behavior to both Technical Graph card and network icon renderers in `extensions/cloudforge/studio/src/TechnicalGraph.tsx`; added a regression case for stale saved paths in `extensions/cloudforge/studio/src/serviceAdapter.test.ts`.
- Follow-up review keys both image elements by provider and icon path so a corrected catalogue image resets failed-image fallback/hidden state.
- Checks: Studio TypeScript check passed; focused service-adapter and Technical Graph tests passed **62/62**; `git diff --check` passed. The screenshot scenario has not yet been manually reproduced in a running desktop/webview.
- **Next action:** review the code diff, then manually confirm old and current Azure resource icons load in the packaged Technical Graph and inspect browser console/network failures if any remain.

## Studio saved template layout repair — 3 December 2026

- Isolated Code worktree: `C:\Users\dalep\.codex\worktrees\template-layout-reopen\CloudForge-Code`, branch `codex/studio-template-layout-reopen`, based on `origin/main` `755f42ec16ea381561c3c8d52403d3058a330b47`.
- The template containment work is already present in this baseline. Reopening older diagrams with saved node positions bypassed the first-open arrange pass, leaving legacy VNet/subnet placements unchanged.
- Shared geometry checks now drive both template insertion and saved-layout recovery. On the first complete projection of a saved resource-only diagram with containment or sibling-overlap violations, Studio reruns the existing hierarchy-aware arranger; valid saved layouts keep their layout. Recovery is suppressed when saved frames or annotations exist, because those overlays are not projected into `assembled.items` on reopen; incomplete graphs also cannot trigger recovery.
- Files: `extensions/cloudforge/studio/src/autoLayout.ts`, `templateLayout.ts`, `serviceAdapter.ts`, and `serviceAdapter.test.ts`.
- Checks after review fixes: Studio TypeScript check passed; focused service adapter, auto-layout, and template-layout tests passed **39/39** and `git diff --check` passed. Review coverage reproduced the saved-overlay positioning regression before fixing it and checks overlay/partial-graph preservation and stable positions on a second reopen. The hosted/packaged Studio has not been manually checked.
- Separate remaining gap: `buildHostViewState` currently writes empty frames/annotations and reopening projects only restores drawing items from `previousArchitecture`; durable Studio drawing persistence needs its own implementation.
- Limitation: saved state has no template-origin marker, so intentionally overlapping resource-only diagrams can also trigger recovery on reopen. Saved drawing overlays suppress recovery, and valid non-overlapping layouts retain their positions.
- **Next:** reopen an affected Terraform template project in a current packaged Code OSS build and verify that subnet workloads and nested containers render in their expected parents.

## Studio Auto mode: restore explicit additional-Terraform review — 3 December 2026

- Worktree `C:/cf-autosave-followup`, branch `codex/autosave-followup`, base `755f42ec16ea381561c3c8d52403d3058a330b47`. Desktop Studio only; ownership is `extensions/cloudforge/studio/src/CodePanel.tsx` and this handoff entry.
- Fixed the explicit Review action in Auto mode: it previously re-entered the automatic path, which either returned immediately for existing additional Terraform or repeated the needs-review error for newly added additional Terraform. Explicit actions now reach the existing guarded review flow. Ordinary explicitly applied edits in Auto mode still request the existing automatic file save.
- Checks: Studio TypeScript passed; focused `providerForms.test.ts` and `attributeBlocks.test.ts` passed 18/18; `git diff --check` passed. These suites cover HCL preservation, schema guards and code application; the Review button has not been exercised in a running webview.
- Outstanding source-audit findings in `App.tsx`: one global latest request can discard a pending edit to a different file; queued preview/apply work does not recheck Auto/Restricted mode; a successful apply can return to idle before its new source revision refresh. These remain separate follow-up work, not fixes in this slice.
- Next action: exercise Review with existing and newly added additional Terraform in Auto mode in the hosted Studio, then prioritize the multi-file save queue and mode/revision races above.

## 10 December 2026 live Terraform Windows verification candidate
Branch codex/live-terraform-windows based on 0b6741e9ade0, in the canvas-code-sync worktree. Ported e0eb38a55633 onto current main while retaining the newer queue scope, saved revision and native buffer guards. Files include extension.ts plus Studio App, CodePanel, ResourceWorkspace, and the old selector style. The extension and Studio webview built, and Studio typecheck and all 518 tests passed. The installed executable activated the candidate using an isolated development profile and two-file bench project. Native accessibility was unavailable and the capture showed the foreground game, so neither the Problems click nor the live edit round trip was verified. Verify both in the isolated Windows window before merging. The installed extension files were left as shipped.

## 10 December 2026 Windows live-edit smoke
Branch codex/live-terraform-windows, based on 97ba0633067f. The packaged executable ran the staged extension and Studio in the isolated cf-live-win-8899f70e fixture. The main inspector was still using the draft dispatcher. App.tsx now routes its ResourceFields edits through the shared live dispatcher. Typecheck and production webview build passed.
- Native Problems opened architectures/bench/problems-fixture.tf at line 2 column 1 after OpenTofu reported an unsupported block. Renaming the test file out of the Terraform directory cleared the native Problems row.
- Editing the resource group Name in the inspector immediately changed the Canvas node. Editing the Studio Terraform name then updated the Canvas and form, and app.tf on disk contained rg-code-live.
- Merge gate remains open. During the follow-up native unsaved-buffer check, a transient name reached the Canvas, but replacing the buffer with valid rg-native-live left the earlier transient name projected and Studio showed a source conflict. Disk retained rg-code-live. Reproduce consecutive unsaved native generations on a clean project after a Studio save and determine whether local draft rebasing mistakes an older native projection for a Studio edit. Verify the corrected round trip before merging.

## Windows verification of Canvas Problems and native live projection
Branch codex/live-terraform-windows, based on e50efb4dc470 and remote main 0b6741e9ade0. Ported the CloudForge canvas checks publication from installed revision d103960eea01's lineage without its unrelated features. Native Problems resolve against the local architecture folder and an existing file. Studio rebases successive native editor projections against the last accepted projection while keeping the disk baseline separate.
Verified with installed Windows executable d103960eea01 and the candidate extension loaded in an isolated development profile. Clicking the CloudForge canvas invalid IPv4 CIDR entry opened architectures/bench/network.tf at line 1 column 1. Two consecutive unsaved edits to app.tf reached the Canvas in order without a source conflict. The file on disk still held rg-code-live. Studio typecheck, 518 Studio tests, the Canvas checks protocol test and both builds passed. The production installation was not replaced.

## 10 December 2026 app audit
Branch codex/app-audit-dec10 in the canvas-code-sync worktree, based on Desktop c8be90cda1e6 and Backend adfe6d5126e4. Fixed Restore Center flush waiting, independent Terraform save queue progress, and Studio duplicate Terraform addresses. See [app audit handoff](docs/cloudforge/app-audit-2026-12-10.md) for file ownership, red/green evidence, test results, and the Windows validation backlog. Next test the two races and Problems using the regular installed app after a new package is available.

## Editable Forms Expansion A1-A4 + catalogue audit fixes + form layout refinement — 11 December 2026

- Branch `fXrazor/docs-handoff-investigation-findings` (worktree `E:\Orca\CloudForge-Code\basketstar`), merged to `main`: audit fixes `c64d2efd15f6`, provider comparison + curated Batch 2 `fd6dc1b59875`, form layout refinement `df539a023edf`. Specs: `spec/SPEC-catalogue-audit-fixes.md`, `spec/SPEC-form-layout-refinement.md`; evidence: `CLOUD-AUDIT-REPORT.md`, `docs/cloudforge/PROVIDER-COVERAGE-COMPARISON.md`, `docs/cloudforge/HANDOFF-editable-forms-expansion.md`.
- Curated catalogue: **110 resources** (48 azurerm / 35 aws / 27 google) with 9-field A1 metadata on top-level attrs, official-docs tutorial links on every AWS/GCP resource, complete ref chains (0 broken), disk/EBS/compute chains fixed. Generated catalogue (4,271 types) remains the full-schema source via `ensureTypes()`.
- Form layout: Basics (placement, region, required progress, required-block anchors) → Connections → Recommended → Advanced → Blocks → Terraform & source → Presentation. `riskGuidance` inline; descriptions inline only for Essential. Fixed latent bug where Recommended/Advanced sections were unreachable after the tier IIFE return.
- Cross-region diagnostics (Azure container location, GCP zone vs subnet region) with tests; GCP zone resources get a Region picker; VMSS `sku` uses live Azure VM offerings.
- Block/nested help links: all 72 block definitions now carry `helpUrl`, plumbed through `BlockDefinition` and rendered as a docs link in block summaries.
- Checks (newly verified 11 Dec 2026): Studio `tsc --noEmit` clean; `pnpm test` 538/538 on merged `main`.
- Remaining gaps: provider schema recapture at latest registry versions (azurerm 5.16.0 / aws 6.75.0 / google 8.12.0; pipeline needs `Z:\CLOUDLAB FORGE 3.0` source + terraform binary, both present), per-architecture default-region UI, Rust host payloads for EBS/GCP disk-type pickers, Workbench visual pass (icons, keyboard, narrow widths).
- Next action: run the schema recapture + import pipeline against `Z:\CLOUDLAB FORGE 3.0`, then re-run `PROVIDER-COVERAGE-COMPARISON.md` generation and the Studio test suite.

## Provider schema recapture + provider-switching/deployment workflow — 11 December 2026

- Branch `fXrazor/docs-handoff-investigation-findings` (worktree `E:\Orca\CloudForge-Code\basketstar`), merged to `main` after the entry above. Specs: `spec/SPEC-provider-switching-workflow.md`.
- **Schema recapture done:** generated catalogues regenerated at azurerm **5.16.0** (1,115 resources), aws **6.75.0** (1,775), google **8.12.0** (1,423) — 4,313 total, via `capture-provider-schemas.mjs` (terraform 1.15.8) + `import-provider-forms.mjs --source Z:\CLOUDLAB FORGE 3.0`. Icon seed regenerated; 42 `unreviewed` provider-intelligence records added for new types; provider pins in `catalog/index.ts` updated; `fieldImpact` pins extended to the new versions. Comparison regenerated in `docs/cloudforge/PROVIDER-COVERAGE-COMPARISON.md`.
- **Provider workflow:** palette follows canvas selection; per-architecture `defaultRegions` (model field + `setDefaultRegion` undoable action + `defaultRegionFor` helper) used at all placement sites and editable from the palette provider popover; mixed-provider badge in the top bar (`architectureProviders` helper).
- **Deployment pre-flight:** DeployPanel shows workspace/engine/local-checks readiness from the same findings App computes; Deploy is disabled while local errors exist (host native confirmation unchanged).
- Checks (newly verified 11 Dec 2026): Studio `tsc --noEmit` clean; `pnpm test` 524/524 on branch, 538/538+ on merged `main` (main also carries sessionSteps suites).
- Remaining gaps: Workbench visual pass (icons, keyboard, narrow widths), Rust host payloads for EBS/GCP disk-type pickers, registry-module palette (backend), IAM-variant curation (generated-only by design).
- Next action: packaged-build smoke of provider switching + deploy pre-flight in the hosted app.

## Editable Forms Expansion — handoff complete, merged to main (11 December 2026)

- Branch `fXrazor/docs-handoff-investigation-findings` (worktree `E:\Orca\CloudForge-Code\basketstar`) is fully merged to `main` and fast-forward synced. Merge chain on `main`: audit fixes `c64d2efd15f6`, Batch 2 + comparison `fd6dc1b59875`, form layout refinement `df539a023edf`, block help links `b9780fa839d3`, schema recapture + provider workflow `6f41c075040e`, chore untrack `e3d631600e23`.
- **Catalogue:** 110 curated resources (48 azurerm / 35 aws / 27 google) with A1 metadata, official-docs tutorial links on every AWS/GCP resource, complete ref chains (0 broken), disk/EBS/compute chains fixed. Generated catalogue recaptured at azurerm **5.16.0** (1,115), aws **6.75.0** (1,775), google **8.12.0** (1,423) = 4,313 types; icon seed + provider-intelligence records regenerated.
- **Forms:** Basics → Connections → Recommended → Advanced → Blocks → Terraform & source → Presentation; inline risk guidance; tier-aware hints; region picker for GCP zone resources; VMSS live SKUs; catalogue-loading state. Latent unreachable Recommended/Advanced bug fixed.
- **Provider workflow:** palette follows canvas selection; per-architecture `defaultRegions` (undoable `setDefaultRegion`); mixed-provider top-bar badge; Deploy pre-flight checklist with Deploy gated on local errors.
- **Checks (newly verified 11 Dec 2026):** Studio `tsc --noEmit` clean; `pnpm test` 540/540 on merged `main` (before this docs-only entry).
- **Remaining gaps (unchanged):** Workbench visual pass (icons, keyboard, narrow widths); Rust host payloads for EBS/GCP disk-type pickers; registry-module palette (backend); IAM-variant curation (generated-only by design); next provider recapture when registry latest advances beyond 5.16.0/6.75.0/8.12.0.
- **Next action:** packaged-build smoke of provider switching, form layout, and deploy pre-flight in the hosted app; then delete this branch.

## Expression editor compact cards — 11 December 2026

- Branch `fXrazor/docs-handoff-investigation-findings` (worktree `E:\Orca\CloudForge-Code\basketstar`), merged to `main`.
- Completed Terraform expressions now render as a small card: head row (label + raw-expression chip), one-line summary with the resolved value inline and the Edit-expression toggle on the same row, referenced resources/variables as small grid cards, and one actions row with **Edit in Terraform** and **Set value in form instead** side by side (previously stacked full-width rows; the raw expression was its own full-width row). No expression logic, bindings, or describeExpression wording changed.
- Builder (expanded on demand only, low-code formula style): per-mode helper line — Variable ("change it once, every field using it follows"), Resource attribute ("live attribute… follows when that resource changes"), Text template ("text joined from literal pieces and values") — also as button tooltips; template segments are small cards (label + remove in a header row, controls below); HCL and preview share one baseline row.
- Checks (newly verified 11 Dec 2026): Studio `tsc --noEmit` clean; `pnpm test` 540/540; server render of a hydrated-style NSG reference field confirmed head/summary/actions order, both code actions inside the actions row, and the builder hidden by default.
- Type/target sizes follow the existing form scale (12px form text, 28–30px controls/buttons); the height saving comes from co-locating rows and the card grid, not smaller text. The raw-expression chip wraps in full rather than truncating.
- Remaining gap: packaged-build visual check at narrow inspector widths.

### 21 Dec 19:30 — Recovered local work (claude/project-thread-uucbc7) reviewed

The Remote Control sweep committed old local worktree edits (cf-studio-next, murex, 1682, snipefish, cf-issues, cf-recovery) to `claude/project-thread-uucbc7`. Reviewed against main:

- Brought onto this branch (19627fba): `rekeyArchitecture` now rekeys `meta.dependsOn` + test; Technical Graph scope-lane styling (tinted lane, uppercase type label).
- Left out on purpose: `VmSkuPicker.tsx` + `scripts/verify-vm-sku.ts` (replaced by LiveOfferingPicker in #96); `templates/index.ts` `applyNewArchitectureFiles(target, …)` (breaks the extension host, which still passes sourceRevision); a second `invalidateOfferings` case in App.tsx (main already handles it); `unifiedDiagnostics.ts` (does not compile, nothing imports it); extension.ts running validate + a validation run on every side-panel load (slow, nothing reads the counts); `connectedCopyPosition` refactor (no behaviour change).
- Orphan tests left out: `describeInputConflicts` (sidePanel.test.ts) and list-entry format checks (templateLibraryUi.test.ts) have no source on any branch; their source may be in the patches at `E:\CFStage\recovered`.

### 21 Dec 20:45 — Recovered patches merged where they still fit

Went through every patch in `recovered-patches/` (branch claude/project-thread-uucbc7, copies in `E:\CFStage\recovered`) hunk by hunk against this branch.

- Merged: template wizard checks every entry of a list input (regions, naming prefixes, address ranges), from cf-issues.patch, with its test; Ctrl+Arrow / + handle connected copies now pan the canvas just enough to keep the source and the new copy in view (`spawnConnected` in DesignCanvas, `connectedCopyPosition` in canvasOperations), from cf-studio-next.patch.
- Already on main in a newer form: snipefish (input conflict labels now come from `conflictDetails`, alias providers, per-architecture var file), 1682 (offering caches already drop stale loads via TimedCache generation; VM SKU picker replaced by LiveOfferingPicker), d3f9 (coordinator Deployment Centre), canvas-code-sync, cf-recovery, yellowtail rename stash.
- Left out on purpose: murex (8 Dec): unified diagnostics replaced by the diagnostic-counts work, its selection bar replaced by the #97 line bar, and its inspector badges/inline help/field filter predate the tiered form and the compact layout Dale asked for. cf-issues template-target check: main already checks workspace and architecture before writing.

### 22 Dec 08:45 — A removed resource came back without its references

Dale removed a VM, brought it back, and `network_interface_ids` was gone. Cause: `hydrateResourceValues` read a reference or `var.x` from the files into `resourceRefs`/`fieldBindings` but left no entry in `settings`, and the generator only writes fields that have one. Saved files kept the line, but a block rebuilt from the canvas (undo of a saved delete, a jump in Steps this session) was written without it. Bound fields now keep a blank entry, as `bindResourceRef` already did. Test: `boundFieldRestore.test.ts`. Restore Center restores whole files and was not the failing path in the reproduction. Not yet tried in the Windows app.

## Variable loading, alignment, fonts and size menus (22 Dec)

- `onStudioInput` and `onReadResourceValues` now recover a reconnected project once (`callWritable`), so a variable value no longer sticks on "Loading…".
- Compact (icon) groups and frames are box-selectable like other icons.
- Align is an icon grid; font, font size, icon size and resize are in-canvas menus. Fonts live in `studio/src/fonts.ts` (Windows-installed faces, nothing downloaded).
- Pushed to `claude/project-thread-dun4ng`; not merged, not installed. PR 106 is still open.

## Deleted variables stayed in the code (22 Dec)

- Save and Save All (`changedFilePayloads`) never carried `variable` changes; only the live auto-save did, and it silently skipped them when the file declarations had not loaded (e.g. after `SCOPE_DENIED`).
- Both fixed on `claude/project-thread-dun4ng`; not merged or installed.

## Set a secret without leaving the variable form (22 Dec)

- "Set secret" now shows for an unsaved sensitive string variable: it saves the declaration, keeps the form open and opens the protected box once the `.tf` file declares it.
- The protected box was not exercised in the desktop app. Not merged or installed.

## Explained variable workflow (22 Dec)

- The variable list has "How variables work"; the form is numbered (name and type, is it a secret, value) and says where each value is kept. Not merged or installed.
