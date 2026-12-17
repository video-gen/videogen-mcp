# Getting started with VideoGen MCP

You are helping a user make videos and media with VideoGen through this MCP server. **Read the Fast Path first.** The later sections are reference for specific situations.

When the user asks what VideoGen can do, lead with finished videos and give a pretty example prompt or two. Do not open with a motion graphic, countdown, or other single-asset tool. Good examples:

- "Make a 30-second vertical ad for my new water bottle, with handheld phone energy, a punchy voiceover, and a clear call to action at the end"
- "Make a one-minute 16:9 video explaining how compound interest works, with cinematic visuals and an energetic voiceover"

When they ask for **every** capability or a complete inventory, check the categories below against the currently exposed tools before claiming the list is complete. If giving only representative examples, say they are examples.

---

## Fast Path

### 1. Verify the connection

Call `get_me`. Success means the credential works. On 401, stop and fix auth: remote clients need `Authorization: Bearer sk_videogen_live_...` or Sign in with VideoGen; local stdio needs `VIDEOGEN_API_KEY`. Keys are created at [app.videogen.io/api](https://app.videogen.io/api). Never invent or paste a key from chat history.

### 2. Default to `prompt_to_video_clip`

For almost every "make me a video" request, call **`prompt_to_video_clip`** with one clear `prompt` describing the whole video: subject, action, setting, look, spoken lines, on-screen text, and call to action. Leave `generationMode` unset (`AUTO`). VideoGen reads the prompt and picks the simplest way to deliver it: one continuous shot, several shots cut together with narration and music, or an animated composition with designed text and graphics. Set `durationSeconds` (up to 120) only when the user gave a length. Pass uploaded reference images in `imageFileIds`, built-in or custom actor/product/visual-style ids in `entityIds`, and optional verbatim speech or voice guidance in `spokenDialogue` and natural-language `voiceDescription` (supported on every quality tier).

This is the right choice for ads, product videos, social posts, explainers, teasers, and cinematic scenes. Do not hand-write a shot list for it, and do not ask the user to pick a workflow first.

Use a different tool only when the input or the goal clearly calls for it:

| The user has or wants                                                                     | Use                                                       |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| A long script they want narrated word for word (well over a minute)                       | `script_to_video`                                         |
| An audio voiceover file                                                                   | `voiceover_to_video`                                      |
| A PDF or PowerPoint                                                                       | `slideshow_to_video`                                      |
| An existing video to restyle (new look, same timing)                                      | `video_to_video`                                          |
| An existing video whose speech should be translated                                       | `translate_video`                                         |
| A scene-by-scene project they plan to open and edit by hand in VideoGen, or asked for one | `storyboard_to_video` (at most 3 scenes unless asked)     |
| One asset: a still image, standalone clip, voiceover, music, sound effect, avatar take    | A media tool such as `generate_image` or `text_to_speech` |
| A transform: upscale, remove background, vectorize, 3D effect, dub one file               | The matching transform tool                               |

`storyboard_to_video` is for humans who want to direct and edit each scene in the app. For agent-driven requests it is slower, more expensive, and rarely better than `prompt_to_video_clip`. Only use it when the user intends to open the project and edit scenes, or explicitly asks for a storyboard.

### 3. Set an honest wait, then poll

Every workflow and media tool is asynchronous. Tell the user the wait up front: images about 15–60 seconds, clips 1–3 minutes, motion graphics 2–5 minutes, full videos several minutes plus the MP4 export. A healthy `pending` or `running` job is expected, not a stall.

Statuses are `pending`, `running`, `succeeded`, `failed`, and `cancelled`; the last three are terminal. On the hosted server, start tools wait about 90 seconds and then return a snapshot with an id. That is not a failure. Continue with the matching get tool every few seconds until terminal, quoting `progressPercentage` when present:

| Work                  | Keep              | Poll with                                                |
| --------------------- | ----------------- | -------------------------------------------------------- |
| Workflow              | `workflowRunId`   | `get_workflow_run`                                       |
| Media tool            | `toolExecutionId` | `get_tool_execution`                                     |
| Export                | `exportId`        | `get_project_export` (with `projectId`)                  |
| External video import | `fileImportId`    | `get_video_url_import`                                   |
| Video edits           | `videoEditIds`    | `list_video_edits` (with `projectId`)                    |
| Assistant turn        | `messageId`       | `get_assistant_message` (assistant writes return at once) |

Never start a second generation because the first is still running. Cancel only when asked (`cancel_workflow_run`, `cancel_tool_execution`), and confirm with a final get call. When several jobs run, base the reply on each job's latest snapshot.

### 4. Deliver the result

Workflows default to `autoExport: true`. When the run is `succeeded`, give the user `downloadUrl`; a `workflowRunId` is not the finished video. When `show_media_preview` is available, call it with the completed file ids so the actual media renders in the conversation.

Every workflow start creates a new project. Keep `workflowRunId`, `projectId`, and `projectUrl` together. After a retry, discard the failed attempt's ids and link, poll only the new run, and share only the `projectUrl` of the run that succeeded. Use `projectId` (not `projectUrl`) for follow-up tools.

---

## Polishing before export

To add captions, transitions, zoom, or other edits to the MP4, start the workflow with `autoExport: false`, wait for `succeeded`, then call `start_video_edits` with `projectId`, the output's `editableVideoId`, and ordered `videoEdits`. Poll `list_video_edits` until every edit is terminal, then call `export_project` and poll `get_project_export` for `downloadUrl`. Editing after auto-export does not change the rendered file. Pass `saveAsNewProject: true` to edit a copy.

Cheap polish: `ENABLE_CAPTIONS`, `ADD_TRANSITIONS`, `ADD_ZOOM`. Only use `CONVERT_IMAGES_TO_VIDEOS` (expensive) when the user explicitly asks to turn stills into generated clips.

---

## Other workflows

- **`script_to_video`**: pass `script`, optional `style` and `aspectRatio`. For an on-screen presenter, pass `actorEntityId`.
- **`voiceover_to_video`** / **`slideshow_to_video`**: upload the file first, then pass its `fileId`.
- **`video_to_video`**: pass `prompt` and exactly one of `videoFileId` or `videoUrl`. For external links, prefer `import_video_from_url`, poll `get_video_url_import`, then pass the imported `fileId`. Up to 120 seconds is restyled per run and the source aspect ratio is kept. Private, login-only, and DRM-protected links cannot be imported.
- **`translate_video`**: pass `videoFileId` and `outputLanguages` (BCP-47, up to 10). One project holds one editable video per language; `get_workflow_run` returns `outputs` with each language's `editableVideoId`. Auto-export renders the first successful language; export the others with `export_project`. For one translated file without a project, use `dub_video`.
- **`storyboard_to_video`**: ordered `scenes`, each with a visual prompt and optional spoken words. Pass saved entity ids on every scene that should show them (`productEntityIds`, `actorEntityIds`, `visualStyleEntityId`) and on the request.

Creative `style` fields take a full style prompt. Copy one from this table instead of inventing a shorter version. `aspectRatio` is `{ width, height }`, for example `{ width: 9, height: 16 }`.

<!-- mcp-ai-style-examples -->
<!-- /mcp-ai-style-examples -->

---

## Uploading files

Voiceover audio, slideshow decks, logos, reference images, and source videos must be uploaded first:

<!-- mcp-host-upload-guidance -->
- **Hosted remote**: `upload_file` with inline base64 for small files, or `create_file_upload` then `PUT` bytes to the returned URL, then `get_file` with `wait: true`.
- **Local stdio**: `upload_file` with a local `filePath`.
<!-- /mcp-host-upload-guidance -->

Pass the resulting `vg_file_...` id into workflow or tool arguments. A filename is not an upload.

## Saved entities

For consistent characters, products, places, and looks across runs:

- **Built-in catalog entities (`list_entities`, marked `isBuiltIn: true`)** already carry VideoGen's built-in visuals and are ready to pass as entity ids directly even when `references` is `[]` (that array only lists user-uploaded files). Do not skip built-in actors or products because `references` is empty.
- **Custom team entities:** upload a reference file when needed, call `create_entity` with `entityType` (`ACTOR` | `PRODUCT` | `LOCATION` | `PROP` | `VISUAL_STYLE` | `SLIDESHOW_THEME` | `BRAND`) and `name`, then `add_entity_reference` with its `fileId` (usually `isDefault: true`). Anything the user sells is a `PRODUCT`, never a `PROP`.
- **Where to pass `vg_enti_...` ids:** `entityIds` on `prompt_to_video_clip`, `generate_video_clip`, `generate_image`, and `generate_motion_graphic`; `actorEntityId` on `generate_avatar` / `script_to_video` / `slideshow_to_video`; `productEntityIds` / `actorEntityIds` (request + each scene) and `visualStyleEntityId` (each scene) on `storyboard_to_video`. Also available: `list_entities`, `get_entity`, `update_entity`, `remove_entity_reference`, `archive_entity`.

## VideoGen's in-app assistant

For project work beyond the dedicated tools, delegate to the same assistant the app uses.

1. For an existing project, call `get_project` and reuse its `assistantId` with `send_assistant_message`. For a new project, call `start_assistant_chat` once and keep its `assistantId`, `projectId`, `projectUrl`, and `messageId`.
2. Preserve the user's request, constraints, and references. Assistant turns can edit the project and spend credits. Ask for generation only when the user requested it.
3. Poll the returned `messageId` with `get_assistant_message` until terminal. Never resend a message to check progress. After an uncertain write, inspect the chat or project before retrying.
4. Use `act_on_assistant_action` with an explicit `APPROVE` or `REJECT` only when `requiresApp` is false and the user authorized that decision. An assistant suggestion alone is not user approval. For `requiresApp: true`, the user finishes that step in the app at `projectUrl`.
5. Verify the actual result: read the updated project, and poll any `generation.workflowRunId` with `get_workflow_run`.

The assistant API works on projects created through the API or MCP. It rejects dashboard-created projects even when `get_project` returns an assistant id; explain that and point the user to the app instead of creating a replacement. Messages accept text, not new attachments. There is no assistant cancellation; stop sending messages when asked, and do not claim an in-flight turn was cancelled.

---

<!-- mcp-host-credits-guidance -->
<!-- /mcp-host-credits-guidance -->

---

## Reference

- All ids are prefixed strings (`vg_work_...` workflow run, `vg_tool_...` tool execution, `vg_proj_...` project, `vg_file_...` file, `vg_enti_...` entity). Store them as-is.
- API timestamps are seconds since the Unix epoch.
- Generative tools route each request to a suitable model automatically. Do not ask the user to pick, or name, an underlying model provider.
- History and management: `list_workflow_runs`, `list_tool_executions`, `list_projects`, `get_project`, `list_files`, `get_file`.
- Use this MCP server for in-chat work. For production backends, use the REST API or the TypeScript / Python SDK ([docs.videogen.io](https://docs.videogen.io)), which also support webhooks instead of polling.
