---
status: record
date: 2026-12-25
---

# OpenMOSS model and hosted API survey

OpenMOSS publishes work across image generation, speech, video understanding, music understanding, and synchronized audio-video generation. The survey separates code, checkpoints, local inference, hosted APIs, model terms, and pricing because those facts differ by product and release.

## Method

On 2026-12-25, the official OpenMOSS GitHub repositories, their READMEs, selected repository licenses, and linked model-card references were checked. No model was installed or run. Official API documentation links were confirmed from repository READMEs, but the documentation and pricing pages could not be retrieved in this research environment. A missing or unverified artifact is not evidence that a model is closed or unavailable.

The status below is a snapshot, not legal advice. Check the exact model card and service terms for the chosen release before downloading, redistributing, or sending user data to a hosted API.

## Model and service inventory

| Project | User-facing task | Public code, weights, or local inference | Hosted service evidence | License and pricing status |
| --- | --- | --- | --- | --- |
| [MOSS-Image](https://github.com/OpenMOSS/MOSS-Image) | Text/layout-to-image generation | The README links Base and SFT weights and local Python inference. | The README links the MOSI API Platform. | Repository pipeline code is Apache-2.0. Check each checkpoint's model card for weight terms. API pricing was not verified. |
| [MOSS-TTS](https://github.com/OpenMOSS/MOSS-TTS) | Speech synthesis, voice design, sound effects, and real-time speech | The family README links multiple downloadable model variants and local inference paths, including PyTorch-free inference. | The README links official single-voice API documentation. | The repository LICENSE is Apache-2.0. Verify the selected model card separately. API pricing was not verified. |
| [MOSS-TTS-Nano](https://github.com/OpenMOSS/MOSS-TTS-Nano) | Lightweight, streaming speech generation | The README links public weights and local CPU/ONNX inference, including a small model intended to run without a GPU. | The repository links online demos; a hosted production API was not established by this survey. | The repository LICENSE is Apache-2.0. Verify checkpoint terms. No API price was established. |
| [MOSS-TTSD](https://github.com/OpenMOSS/MOSS-TTSD) | Long-form, multi-speaker spoken dialogue | The README links public weights and local inference through SGLang. | The README links official dialogue API documentation. | The repository LICENSE is Apache-2.0. Verify checkpoint terms. API pricing was not verified. |
| [MOSS-VL](https://github.com/OpenMOSS/MOSS-VL) | Image/video understanding, including real-time streams | The README describes 11B open-weight variants and documents offline and real-time local inference. | The README links separate image/video understanding and real-time API documentation. | The repository LICENSE is Apache-2.0. Check each checkpoint's model card for weight terms. API pricing was not verified. |
| [MOSS-Live](https://github.com/OpenMOSS/MOSS-Live) | Full-duplex real-time voice and visual interaction | The public repository root contains READMEs, documentation, and assets; this survey did not find a local checkpoint or local inference entry point there. | The README links a Playground and real-time API documentation. | No root LICENSE or local checkpoint was listed in the repository root. This is insufficient to classify the service as closed-source. Service terms and pricing were not verified. |
| [MOSS-Music](https://github.com/OpenMOSS/MOSS-Music) | Music understanding, including musical structure and question answering | The README links Instruct and Thinking checkpoints and local inference. | No hosted API was established by this survey. | The README says the models are Apache-2.0. Hosted service and pricing status were not established. |
| [MOVA](https://github.com/OpenMOSS/MOVA) | Synchronized video and audio generation | The README links public checkpoints, inference code, training workflows, and local SGLang serving. | The README says its earlier API preview has been discontinued. | The repository LICENSE is Apache-2.0. Verify model-card terms for specific checkpoints. No current hosted price was established. |
| [OmniVAE](https://github.com/OpenMOSS/OmniVAE) | Audio/video encoding, reconstruction, and a component for downstream generation | The README links release assets and local workflows for audio, video, and joint audio-video. | No hosted API was established by this survey. | The repository README says Apache-2.0. Verify release-asset terms separately. Hosted service and pricing status were not established. |

## What this means for MossStudio

Treat a capability as more than a model name. Its catalog entry needs to distinguish:

- The user task and its input/output artifacts.
- The exact model release and where its code and weights come from.
- Whether a compatible local runner exists, and the runner's hardware and operating-system requirements.
- Whether an owned remote host or a hosted API can execute it.
- The model-card license, service terms, and current price or quota information, each with its own source and verification date.
- Whether input files leave the computer, and which confirmation is required before upload or paid execution.

The existing MossInfer engine contract and the language-model connection contract solve different problems. A multi-modal catalog should not infer that a chat endpoint can generate audio or that an image engine can run a video model. Use task-specific adapters and keep the shared job lifecycle narrow.

The API references confirmed in official READMEs include [MOSS-TTS single-voice API docs](https://platform.moss.cn/en/docs/scenarios/single-voice), [MOSS-TTSD dialogue API docs](https://platform.moss.cn/en/docs/scenarios/dialogue), [MOSS-VL image/video API docs](https://platform.moss.cn/en/docs/scenarios/image-video-understanding), and [MOSS-Live API docs](https://platform.moss.cn/en/docs/scenarios/moss-live/). Their active billing terms still need direct review before product integration.

## Sources

- [MOSS-Image README and LICENSE](https://github.com/OpenMOSS/MOSS-Image)
- [MOSS-TTS README and LICENSE](https://github.com/OpenMOSS/MOSS-TTS)
- [MOSS-TTS-Nano README and LICENSE](https://github.com/OpenMOSS/MOSS-TTS-Nano)
- [MOSS-TTSD README and LICENSE](https://github.com/OpenMOSS/MOSS-TTSD)
- [MOSS-VL README and LICENSE](https://github.com/OpenMOSS/MOSS-VL)
- [MOSS-Live README](https://github.com/OpenMOSS/MOSS-Live)
- [MOSS-Music README](https://github.com/OpenMOSS/MOSS-Music)
- [MOVA README and LICENSE](https://github.com/OpenMOSS/MOVA)
- [OmniVAE README](https://github.com/OpenMOSS/OmniVAE)
- [MOSS-Image-Base checkpoint](https://huggingface.co/OpenMOSS-Team/MOSS-Image-Base)
- [MOSS-Image-SFT checkpoint](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT)
- [MOSS-TTS model collection](https://huggingface.co/collections/OpenMOSS-Team/moss-tts)
- [MOSS-VL model collection](https://huggingface.co/collections/OpenMOSS-Team/moss-vl)
- [MOVA model collection](https://huggingface.co/collections/OpenMOSS-Team/mova)
- [OmniVAE release assets](https://huggingface.co/OpenMOSS-Team/OmniVAE)
