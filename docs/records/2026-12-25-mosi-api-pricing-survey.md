---
status: record
date: 2026-12-25
---

# MOSS API protocol and pricing survey

This record captures the public MOSS API routes, authentication conventions, model capabilities, and prices shown on 2026-12-25.
Prices and model availability are time-sensitive; check the official pages again before implementing a paid integration.

## Method

The official [Quickstart](https://platform.moss.cn/docs/getting-started/quickstart), [Models](https://platform.moss.cn/docs/models), and [Pricing](https://platform.moss.cn/pricing) pages were inspected on 2026-12-25. No API key was created, no API request was sent, and no paid operation was run.

## API conventions

The platform uses `https://api.moss.cn` as its HTTP origin. The Quickstart sets `MOSS_API_ORIGIN` and `MOSS_API_KEY` as environment variables, then sends a `POST /v1/chat/completions` request with `Authorization: Bearer $MOSS_API_KEY`. Its example model is `nex-n2.6`.

The Models page documents OpenAI-compatible Chat Completions and Responses routes, plus Anthropic Messages compatibility. It does not imply that every model supports every route.

| API family or capability | Route | Authentication or notes |
| --- | --- | --- |
| Chat Completions | `POST /v1/chat/completions` | Bearer API key |
| Responses | `POST /v1/responses` | Bearer API key; used by MOSS-VL-1.0 |
| Anthropic Messages | `POST /v1/messages` | `x-api-key` and `anthropic-version: 2023-06-01` |
| Speech generation | `POST /v1/audio/speech` | Text plus a supported voice configuration |
| Multi-speaker speech | `POST /v1/audio/speech/speakers` | MOSS-TTSD route |
| Voice design | `POST /v1/audio/voice/generations` | Text description and audition text |
| Transcription | `POST /v1/audio/transcriptions` | Audio input |
| Image generation | `POST /v1/images/generations` | Model and image-generation parameters |
| Video generation | `POST /v1/videos/generations` | Listed for MOSS-MOVA-1.1 |
| Real-time audio/video | WebSocket `/v1/realtime` | MOSS-Live and MOSS-VL Realtime; MOSS-Live also lists WebRTC grant route `/v1/realtime/rtc/grants` |

For OpenAI SDK clients, the Models page says to set `base_url` to `https://api.moss.cn/v1`. Chat Completions and Responses use Bearer authentication. Anthropic Messages and input-token counting use `x-api-key` and the documented Anthropic version header.

## Model and route inventory

| Model or family | Capability shown by the platform | Route |
| --- | --- | --- |
| `nex-n2.6` | Text, image, and video input; text output | Chat Completions |
| `moss-vl-1.0` | Image/video understanding; text output | Responses |
| `moss-vl-realtime-1.0` | Continuous video frames and text to incremental text | WebSocket `/v1/realtime` |
| `moss-tts-2.0-flash-preview`, `moss-tts-2.0-pro-preview` | Single-voice speech generation | `/v1/audio/speech` |
| `moss-ttsd-1.0` | Multi-speaker speech generation | `/v1/audio/speech/speakers` |
| `moss-voice-design-2.0` | Voice design and audition audio | `/v1/audio/voice/generations` |
| `moss-transcribe-diarize-pro` | Audio transcription and speaker diarization | `/v1/audio/transcriptions` |
| `moss-image-base-1.0`, `moss-image-sft-1.0` | Text-to-image generation | `/v1/images/generations` |
| `moss-live-1.1` | Full-duplex real-time audio/video conversation | WebSocket `/v1/realtime`; WebRTC grant route also listed |
| `moss-mova-1.1` | Text and optional first/last-frame images to video with audio | `/v1/videos/generations` |

## Pricing snapshot

The platform presents RMB prices as the reference and settles API calls in points. The listed amount is based on actual usage. Prices below are the values displayed on 2026-12-25.

| Capability | Meter | RMB price | Points |
| --- | --- | --- | --- |
| `nex-n2.6` input, uncached | Per million tokens | ¥0.80 | 16 |
| `nex-n2.6` input, cached | Per million tokens | ¥0.23 | 4.60 |
| `nex-n2.6` output | Per million tokens | ¥2.80 | 56 |
| MOSS-TTS 2.0 Flash/Pro Preview | Per 10,000 input characters | ¥0.20 | 4 |
| MOSS-TTS 1.5 Flash, MOSS-TTS 1.0 Pro, MOSS-TTSD 1.0 | Per 10,000 input characters | ¥2.00 | 40 |
| MOSS-Voice-Design-2.0 | Per 10,000 input characters | ¥0.20 | 4 |
| MOSS-Transcribe-Diarize-Pro | Per audio/video hour | ¥2.00 | 40 |
| MOSS-Image Base/SFT, up to 1,048,576 total pixels | Per image | ¥0.20 | 4 |
| MOSS-Image Base/SFT, above 1,048,576 and up to 2,097,152 total pixels | Per image | ¥0.30 | 6 |
| Image prompt enhancement (`prompt_enhance: true`) | Per enhancement | ¥0.05 | 1 |
| MOSS-VL-1.0 input | Per million tokens | ¥1.00 | 20 |
| MOSS-VL-1.0 output | Per million tokens | ¥6.00 | 120 |
| MOSS-VL-Realtime-1.0 | Per session minute | ¥0.04 | 0.8 |
| MOSS-Live-1.1 voice active | Per active minute | ¥0.25 | 5 |
| MOSS-Live-1.1 audio/video active | Per active minute | ¥0.40 | 8 |
| MOSS-Live-1.1 voice standby | Per standby minute | ¥0.05 | 1 |
| MOSS-Live-1.1 audio/video standby | Per standby minute | ¥0.08 | 1.60 |
| MOSS-Live-1.1 successful web search | Per search | ¥0.02 | 0.40 |

The Pricing page says real-time usage under one minute is prorated. Image pricing is based on total pixels (`width × height`); prompt enhancement is an additional charge when enabled.

MOSS-MOVA-1.1 was listed as Beta and temporarily free at 0 points on the Models page. The platform announcement said billing would begin on 2026-12-28 at 15:00, but the inspected pages did not show the post-preview price.

## Not built

The public pages inspected here do not document an account sign-in flow, a balance or usage-ledger API, or payment endpoints. MOSI account login, balance display, and quota synchronization need separate verification before implementation.

For MossStudio, a hosted API integration needs model-specific capability metadata, secure API-key storage, and explicit handling of billable actions. A generic OpenAI-compatible provider should not be treated as proof that a model supports image, speech, video, or real-time input. Any price estimate shown in the app must be refreshable from the platform instead of being treated as a permanent constant.

## Sources

- [MOSS API Quickstart](https://platform.moss.cn/docs/getting-started/quickstart)
- [MOSS API Models](https://platform.moss.cn/docs/models)
- [MOSS API Pricing](https://platform.moss.cn/pricing)
- [MOSS-Live-1.1 model details and billing](https://platform.moss.cn/docs/models/moss-live-1.1#billing)
- [MOSS-MOVA-1.1 model page](https://platform.moss.cn/docs/models/moss-mova-1.1)
