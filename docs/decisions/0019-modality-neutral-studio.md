---
status: proposed
date: 2026-12-25
amends: ADR-0011
amended-by: ADR-0020
---

# ADR-0019: A modality-neutral Studio with typed task cards

This ADR proposes a project home and one-window project tabs around a modality-neutral workspace. Projects keep typed task cards and outputs while each model remains behind a task-specific execution adapter; this amends ADR-0011 without claiming the direction is built.

## Context and problem statement

MossStudio's Studio and MossInfer contract are built around image generation, while OpenMOSS now publishes or serves capabilities across speech, video, music, and audio-video generation. The question is whether each capability should become a separate application-like workspace, or whether one project should hold typed tasks and their artifacts across modalities. The target must preserve the beginner-first Studio while leaving room for different local runners, remote hosts, and hosted APIs.

OpenAI's [Skydive](https://openai.com/index/meet-skydive/) is a desktop computer-use feature, not a real-time model. It is relevant as an interaction benchmark. MossStudio can give an Agent structured, first-party actions on creative projects; optional live voice and vision are separate capabilities.

This ADR amends [ADR-0011](0011-rail-navigation-and-node-board.md): the board and typed connections remain, but the product gains a project home, top-level project tabs, and modality-specific task cards. The product is MOSS-first and creator-first, while local execution and user-provided third-party APIs remain easy, first-class choices.

## Decision drivers

- Keep the first task understandable to a new user and retain the current image workflow.
- Let one project keep related inputs, task runs, and outputs across modalities.
- Show controls and valid connections according to the selected task, not a permanent prompt form.
- Avoid treating one image engine or one chat API as the universal inference contract.
- Make local execution, remote execution, hosted data transfer, and hosted cost visible before use.
- Integrate MOSS's official models and platform without making a paid MOSS endpoint the default or making local use depend on an account.
- Make third-party API setup straightforward for each capability that actually supports the selected protocol.
- Keep Agent actions inside the existing capability and approval boundaries.

## Considered options

1. Make each modality a project type and give each type its own workspace.
2. Keep projects modality-neutral and create typed task cards inside them.
3. Use a single unrestricted node graph for every model and processing step.

## Decision outcome

Chosen option: 2. A project is the persistent creative context; a task card describes one user-facing operation such as image generation, speech synthesis, or video understanding. A project is not locked to the task type selected first. A starter action may create a project and its first typed card together, without asking the user to commit to a modality for the lifetime of the project.

### MOSS-first without commercial bias

- MOSS models, official platform services, documentation, and examples receive first-party integration and a clear home in the capability directory. This is product focus, not a reason to default a user to a paid endpoint.
- Local MOSS execution, an optional MOSS account for hosted services, and user-provided third-party APIs are visible routes when supported by the selected task. Local use does not require an account. A user can connect a compatible external endpoint without navigating a hidden advanced-only flow.
- Provider setup is capability-specific. An OpenAI-compatible chat endpoint is not presumed to support image generation, TTS, or video. Each adapter advertises the task and protocol it can actually run.
- Do not select a paid route silently. Before remote execution, show the provider and data transfer; before paid execution, show verifiable price/quota information or state clearly that it is unavailable, then require explicit confirmation.
- MOSS account, credit, and billing integration depends on official platform support for desktop authorization and usage data. Use an official authorization flow if available; do not collect the account password or reuse browser session cookies. Until verified, the account flow remains a feasibility item, not an assumed API contract.

### Creator-centered Agent

- The OMP runtime is the Agent kernel. Creator-facing behavior comes from domain tools, reference sources, and task workflows, not from exposing a programmer-oriented terminal or an unrestricted computer-control loop.
- Creative modes can act as a design mentor, reference researcher, or production collaborator. They adapt explanations to the user's chosen level: plain language by default, with art and graphic-design terms explained or used directly when requested.
- Reference research uses configured, attributable sources. Results show the source and link; any media used in a project keeps provenance and known license information. The Agent does not silently copy or republish a reference image.
- Agent writes and external calls continue through task-specific capabilities and the existing approval boundary. OMP does not receive implicit access to every project or arbitrary website automation.

### Realtime interaction and computer use

- Skydive is a useful comparison for a desktop Agent that can translate natural-language requests into computer actions. Within MossStudio, prefer native, typed project actions over screen-coordinate clicking because the app owns the project and can validate the task directly. Operating other desktop applications is a separate capability, not a prerequisite for the Studio Agent.
- MOSS-Live is the candidate for full-duplex voice conversation and interruption handling. MOSS-VL-Realtime is the candidate for continuous video understanding. They may be composed, but their public descriptions do not establish that either one alone reproduces Skydive's computer-use behavior.
- Live voice, camera, or screen input is an optional interaction mode. It is off until the user starts it, visibly indicates which inputs are active, states whether media is sent to a hosted service, and uses the same project-scoped task and approval boundaries as other Agent actions.
- Product parity is not assumed from model descriptions. Evaluate latency, interruption handling, visual grounding, task completion, privacy, and cost with representative creator workflows before claiming equivalence.

### Home and navigation

- Home leads with a direct creation composer for text and supported reference images, followed by a compact recent-project list. When no global language-model provider is configured, a slow, non-modal attention cue offers the existing global API settings and an external link to the MOSI platform; the app does not collect credentials in Home or claim a native MOSI sign-in. A dense capability-card directory is not part of the default surface; supported task types appear in the project workflow as they become usable. Tutorials and reference material open on demand in an in-app, non-modal overlay. Audio/video input and richer in-conversation controls remain future slices.
- Opening a project creates or selects a project tab in the main window. Task cards and capability work remain in that project instead of opening a new native window. A tab represents a project context, not every model or task. The first Home prototype opens a selected project in the existing Studio; the multi-project tab lifecycle is not implemented yet.
- A new project can start blank or from a task-oriented starter. An empty project offers a small, curated task picker; it does not expose a general-purpose model pipeline graph.
- The home capability directory distinguishes a capability from its provider. It shows whether a usable local, owned-remote, or hosted execution path is available and links to model terms and service pricing where applicable.

### Projects and task cards

- The project owns typed task cards and their artifacts. Each task card declares its inputs, parameters, outputs, required capabilities, and valid connections. Selecting a card determines its inspector and input layout.
- Cards connect only through declared, validated input/output types. The board remains a work-oriented surface rather than exposing every internal model stage or arbitrary pipeline edge.
- Existing image cards and their saved projects remain a supported compatibility path. The image schema is not replaced by a universal bag of optional fields. A future schema migration must be versioned and preserve existing projects and generated images.
- Images, audio, video, text, and other outputs are typed artifacts with explicit provenance to the task and model that created them. They remain browseable and reusable from the project and the app-wide library.

### Capabilities, providers, and jobs

The execution boundary separates four concerns:

1. **Task definition:** input/output types, parameter schema, and card UI for a user-facing operation.
2. **Capability and model catalog:** which models and releases satisfy the task, with source, terms, and availability metadata.
3. **Execution adapter:** the task-specific request and response contract for a local runner, compatible remote service, or hosted API.
4. **Job and artifact lifecycle:** common identity, queue state, progress, cancellation, errors, and persisted outputs where the adapter supports them.

The shared job layer does not flatten provider-specific settings into one universal parameter object. `EngineFeatures` stays image-engine-specific, and the existing language-model providers stay chat providers. MossInfer remains the image-generation adapter. Existing provider credential handling, process ownership, SSH/Worker connections, job activity, and Agent authorization are reused only where their contracts fit. A remote host is not assumed to support every model or protocol.

### Agent and approvals

The Agent has a global shell entry point that can expand into a panel from home or a project tab. It receives only the explicitly selected context, such as the active project and task card. A project switch changes that context visibly; it does not silently grant access to every project.

The global entry point does not merge Moss Bot, the board assistant, and external MCP Agents into one permission source. Tool calls continue through their existing caller scopes and approval rules. Writes, remote execution, file upload, and paid API use require the applicable confirmation.

### First-run experience

OOBE prepares the app and offers a clear next action without requiring configuration for every modality. The first task checks the actual capabilities available for that operation and offers a suitable local, owned-remote, official MOSS hosted, or user-provided API route. The user can defer provider setup and still reach the home surface.

Before a hosted route sends project content, the UI names the provider and what leaves the computer. Before paid execution, it shows the current price/quota source and asks for confirmation. If the provider does not publish verifiable pricing, the UI says so and requires explicit confirmation before submitting. A model being downloadable does not imply the app may redistribute it; model-card terms remain attached to the exact release.

### Not built

This is a product and architecture direction, not a claim that the full design is built. The 2.1 prototype implements a project Home route, real recent-project listing and opening, a capability directory with explicit availability, a reference window, and a global Moss Bot entry. The project schema, image engine, and Moss Bot permission boundaries remain unchanged. Typed task cards, top-level project tabs, additional modality execution, MOSS account and billing, and live input are not built.

## Consequences

- Good: a project can contain related work across modalities without forcing users to manage a separate app or project for each model.
- Good: an image-only user can keep the existing image path, while a later task card can add its own controls and outputs.
- Good: local, remote, and hosted routes become visible as execution choices with separate privacy and cost information.
- Good: MOSS receives first-party support without requiring a MOSS account or steering users to paid services; compatible third-party APIs remain straightforward to connect.
- Bad: typed task cards and artifacts require project schema design, migration, and compatible library behavior.
- Bad: top-level project tabs and a richer home add shell state that must be designed for small windows and many open projects.
- Bad: each new model family needs a maintained adapter and verified model/service terms; a catalog entry alone does not make an engine compatible.
- Bad: official account, credit, billing, and live interaction work depends on platform APIs and terms that have not yet been verified.

## Open questions

- Which non-image capability is the first vertical slice: MOSS-TTS-Nano, hosted speech, MOSS-VL, or another task?
- Should tutorial overlays be movable/resizable, and should their placement persist per project?
- Which model release and runner can be supported on the first target hardware, including CPU-only and remote cases?
- What project-schema migration preserves current image boards while allowing typed non-image tasks?
- Which hosted-service terms, price/quota data, and usage reporting can be shown reliably before API integration?
- Does the MOSS platform offer a supported desktop authorization flow and usage/credit API?
- Which third-party protocols should be supported first for image, speech, and video tasks?
- Which reference sites are allowed, attributable, and useful enough to include by default?
- How should project tabs behave when there are more open projects than fit in the title bar?

## More information

- [OpenMOSS model and hosted API survey](../records/2026-12-25-openmoss-model-survey.md)
- [OpenAI: Meet Skydive](https://openai.com/index/meet-skydive/)
- [Why the Studio is a node board](../explanation/studio-design.md)
- [The Studio node board](../reference/studio-node-board.md)
- [Engines and remote hosts](../reference/engines.md)
- [ADR-0017: Register Studio nodes and workbench actions in source](0017-studio-tool-hub-and-node-registry.md)
- [ADR-0018: Moss Bot unified notebook mode powered by omp RPC](0018-moss-bot-mode.md)
