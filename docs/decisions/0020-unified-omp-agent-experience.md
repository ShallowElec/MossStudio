---
status: proposed
date: 2026-12-25
amends: ADR-0016, ADR-0018, ADR-0019
---

# ADR-0020: One OMP creator Agent across Home and Studio

This proposal makes OMP the shared runtime for MossStudio's built-in creator Agent and gives it one conversation UI across Home and Studio.
It preserves caller-specific permissions and keeps the existing Studio Assistant as a separate, supported experience.

## Context and problem statement

MossStudio has an OMP-powered Moss Bot, the existing built-in Studio Assistant, and ACP/MCP external Agents. Home now has a direct text-and-image composer, but the conversation UI and context still live in the Studio Bot mode. The creator experience needs one OMP creator Agent across Home and Moss Bot, with explicit scope, without turning external plugins or callers into trusted code. The Studio Assistant remains available independently; this proposal does not migrate or remove it.

The question is how to share the OMP session, tool catalog, context controls, and conversation UI while retaining project, folder, and caller boundaries.

## Decision drivers

- Make a creator-focused Agent the first visible interaction, with Standard, pure Chat, and generic OMP modes.
- Reuse OMP sessions and cache-friendly prompt/tool updates instead of maintaining a second built-in chat loop.
- Let people choose global, project, or folder scope and make every scope change visible.
- Admit compatible OMP plugins without bypassing MossStudio's capability and approval boundaries.
- Preserve the Studio Assistant, external Agent isolation, project undo behavior, and existing user settings.

## Considered options

1. Keep Home and Moss Bot separate, while retaining the Studio Assistant unchanged.
2. Share one OMP session and conversation UI between Home and Moss Bot, with caller-specific authorization; keep the Studio Assistant as a separate experience.
3. Give every mode and plugin unrestricted access through one Agent principal.

## Decision outcome

Chosen option: 2. Option 1 keeps duplicate Home/Bot sessions and UI. Option 3 removes the caller and file-scope boundaries required by ADR-0016 and ADR-0018.

### Modes and first-run choice

- **Standard mode** is the recommended default. It uses the built-in creator tool pack for drawing and work tasks, subject to the selected scope and existing approvals. Visible creator Skills may guide reference discovery, explain art and graphic-design terms, and describe composition; they do not imply unapproved web access.
- **Pure Chat** has no project tools, file access, or command execution.
- **Generic OMP Agent** uses OMP-compatible plugins and skills selected by the user, still mediated by MossStudio's capability boundary.
- OOBE offers a mode selector when Moss Bot is enabled. Standard is preselected; the choice uses the same persisted mode as Home and Moss Bot and remains changeable there. Existing installations retain their current mode until the user chooses otherwise.

The first implementation slice persists the three modes and exposes the selector during setup, on Home, and in the shared Moss Bot chat. Pure Chat omits host tools, capability and skill directories, and project synchronization, and rejects attached project/canvas references. Generic OMP currently uses the existing authorized MossStudio tools; third-party plugin import is not implemented yet.

### Shared conversation and scope

- Home shows the Agent composer in the center. Its left Agent entry is inactive while the central composer is the active surface. Other pages open the same Agent UI and active conversation from the left panel.
- Home and panel entry points share conversation history and active context. Opening a project or changing scope is explicit; it does not silently grant access to every project.
- Scope options are **global**, **project**, and **folder**. Folder scope starts from a user-selected root and applies the same path validation in main as other Agent actions. The model picker follows the active scope.
- Model selection is capability-based. Full-duplex MOSS-VL interaction is an optional capability, not a requirement for the shared Agent or its three modes.
- The rail uses the existing Assistant icon rather than a Bot glyph.

### Scope rollout

- Scope is persisted with the conversation and is shared when that conversation is opened from Home or Studio.
- Changing scope creates and activates a new dedicated conversation. It never retags an existing conversation or reuses its history across scopes.
- **Global** exposes app-level resources only. It does not imply access to every project's content.
- **Project** binds project tools and attached project references to the selected project ID; calls cannot drift to another active project.
- **Folder** is not offered in the first scope slice. It remains unavailable until main canonicalizes a native folder-picker result and validates every read and write against it, rejecting network paths and symlink escapes; project mutation tools must also be unavailable in this scope.
- The Agent language-model choice follows the conversation scope. The existing global provider is the default; project conversations may select their own provider and otherwise inherit the global choice.
- The first implementation slice persists global/project scope on Moss Bot conversations, creates a separate conversation on Home scope changes, and enforces global/project access in main. Folder containment and its symlink/path tests remain future work.

### Conversation history list

- Home uses a conventional left-side list of persisted concierge conversations, ordered by most recently updated. Worker and maintenance threads are not shown as ordinary conversations.
- Creating a conversation persists a new concierge thread. Selecting an entry activates it in the main process and opens the shared Moss Bot workspace with its thread ID in the route.
- The Home composer sends to the selected thread instead of a fixed thread. Returning Home restores the active selection and highlights it.
- Project-bound concierge conversations show their project name when available; the conversation list does not grant or change project access.
- The Home layout keeps the conversation list wide enough to show titles and metadata, centers the Agent composer in the remaining work area, and places functional shortcuts and selectable prompt suggestions around it. Suggestions fill the composer and never submit automatically.
- Recent projects appear as a responsive card grid below the composer, with each card opening its existing project.

### OMP plugins and capability boundary

- The compatibility target is the OMP version pinned in `apps/desktop/resources/omp.json`. MossStudio currently launches it with `--no-extensions` and `--no-skills`, without explicit extension paths. The in-app Skills panel manages MossStudio-owned built-in, custom, and distilled Skills; it does not load OMP's ambient plugin or Skill directories.
- OMP extensions are executable JavaScript/TypeScript modules. In the pinned OMP contract, `--no-extensions` disables ambient discovery but explicit `--extension` and `--hook` paths can still load; `--trusted-extension` is an exact module-file allowlist, not an OS sandbox. An imported extension can use the OMP process's operating-system permissions outside MossStudio's host-tool approval registry.
- Third-party OMP extension import is not implemented. Before adding it, the manager must show origin, version, requested capability declarations, and enabled state, and obtain explicit trust. The UI must not imply that MossStudio tool approvals sandbox extension code.
- Skills are content rather than executable extension modules, but their instructions still pass through the model. Imported Skills must retain source attribution and remain subject to the same capability boundary as other prompt content.
- OMP's cache-friendly session and stable-prefix behavior remain the runtime boundary. Mode and tool changes use supported session/tool updates rather than duplicating a second Agent prompt loop.
- The exact OMP plugin manifest and extension points must be verified against the pinned version before import support is implemented.

### Migration and transition

- The existing Studio Assistant and its entry remain supported and are not removed by this proposal. Its tools, plans, approvals, and one-step undo behavior stay on their current path; parity with the OMP creator Agent is not a prerequisite for Home/Bot work.
- ACP/MCP callers may use equivalent capability descriptions, but remain distinct caller principals with their own approvals, audit, and opt-in settings. A shared UI does not share external credentials or silently import external context.
- Leaving Home may use a renderer-local transition snapshot that folds the Home surface into the lit Agent rail icon. The snapshot is transient, never written to disk, and respects reduced-motion preferences.
- Home and Moss Bot rollout remains staged behind the existing feature boundary until shared-session tests pass. No project data or existing provider settings are rewritten by the UI prototype.

### Consequences

- Good: one creator Agent and conversation history can be reached from Home or a project without maintaining separate built-in chat behavior.
- Good: the Standard mode can expose MossStudio's creator tools while pure Chat and generic OMP use remain deliberate choices.
- Bad: the supported Studio Assistant and OMP creator Agent continue to require separate maintenance; shared capabilities would need their own compatibility and caller-boundary tests.
- Bad: plugin compatibility depends on a pinned OMP contract and cannot be inferred from a plugin's name or manifest alone.

## Open questions

- Which built-in Skills and plugins are bundled, and which are user-importable in the first release?
- Which curated reference sources are available, and which require explicit user opt-in?
- Which OMP plugin APIs are stable in the bundled release, and how are plugin updates verified?
- What provider capabilities and permission UI are required before exposing full-duplex MOSS-VL interaction?
- Should the Home exit animation use the browser View Transition snapshot or a renderer-owned cloned layer when the API is unavailable?

## More information

- [ADR-0016: External Agents use MossStudio over MCP through a capability registry](0016-external-agents-over-mcp.md)
- [ADR-0018: Moss Bot unified notebook mode powered by omp RPC](0018-moss-bot-mode.md)
- [ADR-0019: A modality-neutral Studio with typed task cards](0019-modality-neutral-studio.md)
- [External Agents reference](../reference/external-agents.md)
- [OMP v19.6.0 extension loading](https://github.com/can1357/oh-my-pi/blob/v19.6.0/docs/extension-loading.md)
- [OMP v19.6.0 Skills](https://github.com/can1357/oh-my-pi/blob/v19.6.0/docs/skills.md)
