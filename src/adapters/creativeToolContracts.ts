import { videoEditOperationSchema } from "../generated/videoEditOperationSchema";
import { z } from "zod";
import { MCP_AI_STYLE_FIELD_DESCRIPTION } from "./aiStylePresetExamples";

export { DEFAULT_MCP_AI_STYLE } from "./aiStylePresetExamples";

/**
 * Creative MCP inputs use `z.object` (unknown keys stripped), not
 * `z.strictObject` (unknown keys rejected). ChatGPT Apps may send fields from a
 * stale published plugin schema; rejecting them fails the call, triggers a
 * retry with a narrower body, and duplicates the media-preview widget. Extra
 * keys are ignored and never forwarded to the API.
 */

/**
 * Aspect ratio as a width:height pair (e.g. 16 and 9 for 16:9). Not pixel
 * dimensions. Matches the Developer API `AspectRatio` shape.
 */
export const creativeAspectRatioSchema = z
  .object({
    width: z
      .number()
      .positive()
      .describe("Aspect-ratio width unit (e.g. 16 for 16:9)."),
    height: z
      .number()
      .positive()
      .describe("Aspect-ratio height unit (e.g. 9 for 16:9)."),
  })
  .describe(
    "Output aspect ratio as width:height units (not pixels). Example: { width: 16, height: 9 }.",
  );

const imageQualitySchema = z
  .enum(["LOW", "STANDARD", "HIGH", "MAX"])
  .describe("Generation quality. Omit to use workspace settings.");

const videoQualitySchema = z
  .enum(["LOW", "STANDARD", "HIGH", "MAX"])
  .describe("Video generation quality. Omit to use workspace settings.");

const storyboardImageQualitySchema = z
  .enum(["LOW", "STANDARD", "HIGH", "MAX"])
  .describe(
    "Image generation quality for scene opening frames. Omit to use HIGH. Does not change video generation quality.",
  );

const styleSchema = z
  .string()
  .min(1)
  .optional()
  .describe(MCP_AI_STYLE_FIELD_DESCRIPTION);

const languageSchema = z
  .string()
  .optional()
  .describe("Output language as a BCP-47 code, such as en, es, or fr.");

const voiceIdSchema = z
  .string()
  .optional()
  .describe(
    "Catalog display name (e.g. Matilda) or voice id from list_tts_voices.",
  );

const avatarQualitySchema = imageQualitySchema.describe(
  "Avatar generation quality tier. Applies when actorEntityId is provided. Omit to use workspace settings.",
);

const actorEntityIdSchema = z
  .string()
  .optional()
  .describe(
    "Id of an ACTOR entity (vg_enti_...) from list_entities or create_entity. Built-in catalog actors (isBuiltIn: true) are ready to use directly even when references is empty; custom actors need an attached image reference. When set, narration is delivered by that actor avatar.",
  );

const autoExportSchema = z
  .boolean()
  .optional()
  .describe(
    "When true (the default), the run stays in progress until an MP4 is ready. Use downloadUrl from the result. Set false only if you will call start_video_edits and then export_project yourself.",
  );

export const scriptToVideoInputSchema = z.object({
  videoEdits: z
    .array(videoEditOperationSchema)
    .optional()
    .describe(
      "Ordered video edits applied after the workflow builds its output.",
    ),
  script: z.string().min(1).describe("Narration script, spoken verbatim."),
  style: styleSchema,
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: imageQualitySchema.optional(),
  language: languageSchema,
  voiceId: voiceIdSchema,
  actorEntityId: actorEntityIdSchema,
  avatarQuality: avatarQualitySchema.optional(),
  autoExport: autoExportSchema,
});

export const voiceoverToVideoInputSchema = z.object({
  videoEdits: z
    .array(videoEditOperationSchema)
    .optional()
    .describe(
      "Ordered video edits applied after the workflow builds its output.",
    ),
  fileId: z.string().describe("Uploaded voiceover audio file id."),
  style: styleSchema,
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: imageQualitySchema.optional(),
  language: languageSchema,
  autoExport: autoExportSchema,
});

export const slideshowToVideoInputSchema = z.object({
  videoEdits: z
    .array(videoEditOperationSchema)
    .optional()
    .describe(
      "Ordered video edits applied after the workflow builds its output.",
    ),
  fileId: z.string().describe("Uploaded PDF or slideshow file id."),
  slideScripts: z
    .array(z.string())
    .optional()
    .describe("Optional narration for each slide, in order."),
  aspectRatio: creativeAspectRatioSchema.optional(),
  language: languageSchema,
  voiceId: voiceIdSchema,
  actorEntityId: actorEntityIdSchema,
  avatarQuality: avatarQualitySchema.optional(),
  slideshowThemeEntityId: z
    .string()
    .optional()
    .describe(
      "Optional id of a SLIDESHOW_THEME entity (vg_enti_...) whose reference board defines the shared slide design system. Omit when converting an uploaded deck's original pages; VideoGen derives a theme from those pages in the background.",
    ),
  autoExport: autoExportSchema,
});

const optionalEntityIdListSchema = ({ description }: { description: string }) =>
  z.array(z.string()).optional().describe(description);

const storyboardSceneSchema = z.object({
  prompt: z
    .string()
    .min(1)
    .describe("Visual description of what should appear in this scene."),
  voiceoverScript: z
    .string()
    .optional()
    .describe("Words spoken during this scene."),
  title: z
    .string()
    .optional()
    .describe("Scene label used to identify the shot."),
  durationSeconds: z
    .number()
    .int()
    .min(1)
    .max(30)
    .nullable()
    .optional()
    .describe("Requested scene playback duration in seconds."),
  actorEntityIds: optionalEntityIdListSchema({
    description:
      "Ids of ACTOR entities (vg_enti_...) to feature in this scene. Built-in catalog actors (isBuiltIn: true) work directly even when references is empty; for custom actors, call create_entity and add_entity_reference first.",
  }),
  productEntityIds: optionalEntityIdListSchema({
    description:
      "Ids of PRODUCT entities (vg_enti_...) to feature in this scene. Built-in catalog products (isBuiltIn: true) work directly even when references is empty; for custom products, call create_entity and add_entity_reference first.",
  }),
  visualStyleEntityId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Id of a VISUAL_STYLE entity (vg_enti_...) that guides this scene's look. Built-in visual styles (isBuiltIn: true) work directly even when references is empty.",
    ),
});

export const storyboardToVideoInputSchema = z.object({
  videoEdits: z
    .array(videoEditOperationSchema)
    .optional()
    .describe(
      "Ordered video edits applied after the workflow builds its output.",
    ),
  scenes: z
    .array(storyboardSceneSchema)
    .min(1)
    .describe(
      "Ordered scenes. Every scene requires a visual prompt. Put productEntityIds, actorEntityIds, or visualStyleEntityId on each scene that should use that entity's reference images.",
    ),
  actorEntityIds: optionalEntityIdListSchema({
    description:
      "ACTOR entity ids (vg_enti_...) to keep attached to the project. Also set actorEntityIds on each scene that should show that actor.",
  }),
  productEntityIds: optionalEntityIdListSchema({
    description:
      "PRODUCT entity ids (vg_enti_...) to keep attached to the project. Also set productEntityIds on each scene that should show that product.",
  }),
  style: styleSchema,
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: storyboardImageQualitySchema.optional(),
  autoExport: autoExportSchema,
});

export const promptToVideoClipInputSchema = z.object({
  prompt: z
    .string()
    .min(1)
    .describe(
      "The whole video in plain language: subject, action, setting, style, any spoken lines, and any on-screen text. Put exact spoken words in spokenDialogue when you want verbatim speech.",
    ),
  imageFileIds: z
    .array(z.string())
    .max(4)
    .optional()
    .describe(
      "Reference images to guide the generated appearance. Use fileId values from upload_file, get_file, or list_files.",
    ),
  entityIds: z
    .array(z.string())
    .optional()
    .describe(
      "Actor, product, or visual-style entity ids (vg_enti_...) from list_entities or create_entity. Built-in catalog entities (isBuiltIn: true) are ready to use directly even when references is empty; custom entities use their attached references.",
    ),
  spokenDialogue: z
    .string()
    .optional()
    .describe(
      "Optional exact words to speak as native speech (supported on every quality tier: LOW, STANDARD, HIGH, MAX). When omitted, speech is inferred from prompt if the prompt describes someone speaking.",
    ),
  voiceDescription: z
    .string()
    .optional()
    .describe(
      "Optional natural-language voice description for native speech (e.g. 'Warm, energetic young woman's voice'). Best-effort guidance — named catalog voiceId values are not accepted here. When omitted, an attached ACTOR entity's voice or speaker cues in prompt are used.",
    ),
  generationMode: z
    .enum(["AUTO", "SINGLE_CLIP", "SEQUENCE_OF_CLIPS", "FREEFORM_COMPOSITION"])
    .optional()
    .describe(
      "Leave unset (AUTO) unless the user asks for a specific format. SINGLE_CLIP is one continuous shot, SEQUENCE_OF_CLIPS cuts several shots together, FREEFORM_COMPOSITION animates designed text and graphics with footage.",
    ),
  durationSeconds: z
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "Requested video length in seconds. Omit to fit the prompt. SINGLE_CLIP is limited to the quality's clip range.",
    ),
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: videoQualitySchema.optional(),
  autoExport: autoExportSchema,
});

export const videoToVideoInputSchema = z
  .object({
    videoEdits: z
      .array(videoEditOperationSchema)
      .optional()
      .describe("Ordered video edits applied after generation."),
    videoFileId: z
      .string()
      .optional()
      .describe(
        "Uploaded video file id to restyle. Provide this or videoUrl, not both.",
      ),
    videoUrl: z
      .string()
      .max(2048)
      .optional()
      .describe(
        "Public http(s) link to a video page or video file to restyle. The run imports it, so no upload is needed. Provide this or videoFileId, not both.",
      ),
    prompt: z.string().min(1).describe("How the restyled video should look."),
    trimStartSeconds: z
      .number()
      .min(0)
      .optional()
      .describe(
        "Second of the video where the restyled part starts. Defaults to 0.",
      ),
    trimEndSeconds: z
      .number()
      .min(0)
      .optional()
      .describe(
        "Second of the video where the restyled part ends. The restyled part must be 2 to 120 seconds long. Defaults to the start plus 120 seconds, capped at the end of the video.",
      ),
    imageFileIds: z
      .array(z.string())
      .max(10)
      .optional()
      .describe("Optional reference image file ids that guide the look."),
    quality: z
      .enum(["LOW", "STANDARD", "HIGH", "MAX"])
      .optional()
      .describe(
        "Restyle quality (LOW, STANDARD, HIGH, or MAX). Higher tiers cost more and follow the source more faithfully. Defaults to HIGH.",
      ),
    audio: z
      .enum(["KEEP_ORIGINAL", "GENERATE"])
      .optional()
      .describe(
        "KEEP_ORIGINAL keeps the source audio under the restyled picture. GENERATE uses newly generated audio. Defaults to KEEP_ORIGINAL.",
      ),
    autoExport: autoExportSchema,
  })
  .refine((input) => (input.videoFileId == null) !== (input.videoUrl == null), {
    message: "Provide exactly one of videoFileId or videoUrl.",
  });

export const translateVideoInputSchema = z.object({
  videoEdits: z
    .array(videoEditOperationSchema)
    .optional()
    .describe(
      "Ordered video edits applied after the workflow builds its output.",
    ),
  videoFileId: z
    .string()
    .describe(
      "Uploaded video file id whose speech should be translated. Use fileId from upload_file or list_files.",
    ),
  outputLanguages: z
    .array(z.string())
    .min(1)
    .max(10)
    .describe(
      "Languages to translate into, as BCP-47 codes such as es, fr, or de. Each language becomes its own editable video in the same project.",
    ),
  sourceLanguage: z
    .string()
    .optional()
    .describe(
      "Language spoken in the source video, as a BCP-47 code. Omit to detect it automatically.",
    ),
  autoExport: autoExportSchema.describe(
    "When true (the default), the run stays in progress until an MP4 of the first successful language is ready. Export other languages with export_project and the editableVideoId from the run's outputs.",
  ),
});

export const generateImageInputSchema = z.object({
  prompt: z.string().min(1).describe("Description of the image to generate."),
  imageFileIds: z
    .array(z.string())
    .max(4)
    .optional()
    .describe(
      "Reference images to guide the generated appearance. Use fileId values from upload_file, get_file, or list_files.",
    ),
  entityIds: z
    .array(z.string())
    .optional()
    .describe(
      "Actor, product, or visual-style entity ids (vg_enti_...) from list_entities or create_entity. Built-in catalog entities (isBuiltIn: true) work directly even when references is empty; custom entities use their attached reference files.",
    ),
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: imageQualitySchema.optional(),
});

export const generateVideoClipInputSchema = z
  .object({
    prompt: z
      .string()
      .min(1)
      .optional()
      .describe("Description of the video to generate."),
    startFrameFileId: z
      .string()
      .optional()
      .describe(
        "Optional opening-frame still file id. Used as the first frame when no video references are attached. Can be combined with videoFileIds at every quality. With video references, this image guides appearance without guaranteeing an exact first frame.",
      ),
    imageFileIds: z
      .array(z.string())
      .optional()
      .describe(
        "Reference images to guide the generated appearance. Use fileId values from upload_file, get_file, or list_files. Can be combined with videoFileIds at every quality.",
      ),
    entityIds: z
      .array(z.string())
      .optional()
      .describe(
        "Actor, product, or visual-style entity ids (vg_enti_...) from list_entities or create_entity. Built-in catalog entities (isBuiltIn: true) work directly even when references is empty; custom entities use their attached references.",
      ),
    videoFileIds: z
      .array(z.string())
      .optional()
      .describe(
        "Reference videos for motion or style guidance, without guaranteeing exact reproduction. Can be combined with startFrameFileId or imageFileIds at every quality.",
      ),
    audioFileIds: z
      .array(z.string())
      .optional()
      .describe(
        "Optional reference audio file ids used to lip-sync from a recording. Use spokenDialogue to have the model speak a line it generates itself.",
      ),
    spokenDialogue: z
      .string()
      .optional()
      .describe(
        "Exact line the subject should speak as native lip-synced speech (supported on every quality tier: LOW, STANDARD, HIGH, MAX). The model synthesizes the voice from this text.",
      ),
    voiceDescription: z
      .string()
      .optional()
      .describe(
        "Optional natural-language voice description for spokenDialogue (e.g. 'Warm, confident young woman's voice'). Best-effort guidance — named catalog voiceId values are not accepted here. When omitted, an attached ACTOR entity's voice or a clear natural voice is used.",
      ),
    generateAudio: z
      .boolean()
      .optional()
      .describe("Whether the result must include generated audio."),
    suppressBackgroundMusic: z
      .boolean()
      .optional()
      .describe(
        "When true, the clip will not include a musical soundtrack. Spoken dialogue and environmental sound are still allowed. Use this when background music will be added separately.",
      ),
    durationSeconds: z
      .number()
      .int()
      .min(1)
      .max(30)
      .nullable()
      .optional()
      .describe(
        "Requested clip playback duration in seconds. Omit or pass null for automatic timing.",
      ),
    aspectRatio: creativeAspectRatioSchema.optional(),
    quality: videoQualitySchema.optional(),
  })
  .refine(
    (input) =>
      input.prompt != null ||
      input.startFrameFileId != null ||
      (input.imageFileIds?.length ?? 0) > 0 ||
      (input.videoFileIds?.length ?? 0) > 0 ||
      (input.audioFileIds?.length ?? 0) > 0 ||
      (input.spokenDialogue != null && input.spokenDialogue.trim().length > 0),
    {
      message:
        "Provide a prompt, spokenDialogue, or at least one reference media file.",
    },
  );

export const textToSpeechInputSchema = z.object({
  text: z.string().min(1).describe("Words to synthesize as spoken audio."),
  voiceId: z
    .string()
    .describe(
      "Catalog display name (e.g. Matilda) or voice id from list_tts_voices.",
    ),
  language: z
    .string()
    .nullable()
    .optional()
    .describe(
      "ISO-639-1 pronunciation language hint, such as en or es. Omit or pass null to leave pronunciation language selection automatic.",
    ),
  speed: z
    .number()
    .min(0.5)
    .max(2)
    .optional()
    .describe(
      "Speech-rate multiplier relative to the voice's normal speed (1).",
    ),
});

export const generateSoundEffectInputSchema = z.object({
  prompt: z.string().min(1).describe("Description of the sound effect."),
  durationSeconds: z
    .number()
    .min(0.5)
    .max(30)
    .nullable()
    .optional()
    .describe(
      "Requested sound-effect playback duration in seconds. Omit or pass null for automatic duration.",
    ),
});

export const generateMusicInputSchema = z.object({
  prompt: z
    .string()
    .min(1)
    .describe("Genre, mood, instrumentation, and tempo."),
  durationSeconds: z
    .number()
    .min(3)
    .max(600)
    .nullable()
    .optional()
    .describe(
      "Track length in seconds. Defaults to 180 seconds when omitted or null.",
    ),
});

const motionGraphicSubToolModeSchema = z
  .enum(["AUTO", "ENABLED", "DISABLED"])
  .describe(
    "AUTO uses the capability when the plan allows it. ENABLED requires it. DISABLED turns it off.",
  );

export const generateMotionGraphicInputSchema = z.object({
  prompt: z
    .string()
    .min(1)
    .describe("Description of the animated motion graphic."),
  fileIds: z
    .array(z.string())
    .optional()
    .describe(
      "Media to display or animate in the motion graphic. Use fileId values from upload_file, get_file, or list_files.",
    ),
  entityIds: z
    .array(z.string())
    .optional()
    .describe(
      "Actor, product, or visual-style entity ids (vg_enti_...) from list_entities or create_entity. Built-in catalog entities (isBuiltIn: true) work directly even when references is empty; custom entities use their attached references.",
    ),
  durationSeconds: z
    .number()
    .int()
    .min(1)
    .max(600)
    .nullable()
    .optional()
    .describe("Requested motion-graphic playback duration in seconds."),
  aspectRatio: creativeAspectRatioSchema.optional(),
  quality: z
    .enum(["LOW", "STANDARD", "HIGH", "MAX"])
    .optional()
    .describe(
      "Motion graphic quality. Higher tiers plan and write the animation for longer and cost more credits. Omit to use STANDARD.",
    ),
  transparentBackground: z
    .boolean()
    .default(true)
    .describe(
      "Render a transparent WebM for use as an overlay on other video or images. Defaults to true. Set to false for an opaque MP4.",
    ),
  subToolModes: z
    .object({
      generateImages: motionGraphicSubToolModeSchema
        .optional()
        .describe(
          "Control image generation within the motion graphic: AUTO lets the plan decide, ENABLED requires use, and DISABLED prevents use.",
        ),
      generateVideoClips: motionGraphicSubToolModeSchema
        .optional()
        .describe(
          "Control video-clip generation within the motion graphic: AUTO lets the plan decide, ENABLED requires use, and DISABLED prevents use.",
        ),
      generateVoiceover: motionGraphicSubToolModeSchema
        .optional()
        .describe(
          "Control voiceover synthesis within the motion graphic: AUTO lets the plan decide, ENABLED requires use, and DISABLED prevents use.",
        ),
      searchStockMedia: motionGraphicSubToolModeSchema
        .optional()
        .describe(
          "Control stock-media search within the motion graphic: AUTO lets the plan decide, ENABLED requires use, and DISABLED prevents use.",
        ),
    })
    .optional()
    .describe(
      "Optional per-capability controls for generated images, video clips, voiceover, and stock media. Omit to use AUTO for every capability.",
    ),
});

export const generateAvatarInputSchema = z.object({
  actorEntityId: z
    .string()
    .describe(
      "Id of an ACTOR entity (vg_enti_...) from list_entities or create_entity. Built-in catalog actors (isBuiltIn: true) are ready to use directly even when references is empty; custom actors need an attached image reference.",
    ),
  avatarQuality: avatarQualitySchema.optional(),
  audioFileId: z
    .string()
    .describe(
      "Speech recording for the actor to lip-sync. Use fileId from an audio upload, list_files, or a succeeded text_to_speech result.",
    ),
});

const imageFileIdSchema = z
  .string()
  .describe(
    "Image to transform. Use fileId from upload_file, list_files, or a succeeded image-generation result.",
  );
const videoFileIdSchema = z
  .string()
  .describe(
    "Video to transform. Use fileId from upload_file, list_files, or a succeeded video-generation result.",
  );

export const vectorizeImageInputSchema = z.object({
  imageFileId: imageFileIdSchema,
});
export const removeImageBackgroundInputSchema = z.object({
  imageFileId: imageFileIdSchema,
});
export const removeVideoBackgroundInputSchema = z.object({
  videoFileId: videoFileIdSchema,
});
export const upscaleImageInputSchema = z.object({
  imageFileId: imageFileIdSchema,
});
export const upscaleVideoInputSchema = z.object({
  videoFileId: videoFileIdSchema,
});
export const image3dEffectInputSchema = z.object({
  imageFileId: imageFileIdSchema,
});
export const dubVideoInputSchema = z.object({
  videoFileId: videoFileIdSchema,
  targetLanguage: z
    .string()
    .describe(
      "Language to translate the speech into, as a BCP-47 code such as es, fr, or de.",
    ),
  sourceLanguage: z
    .string()
    .optional()
    .describe(
      "Language spoken in the source video, as a BCP-47 code. Omit to detect it automatically.",
    ),
});

const editableVideoIdSchema = z
  .string()
  .optional()
  .describe(
    "Video within the project to target (vg_vide_...), such as one language of a translate_video run. Use editableVideoId from get_workflow_run outputs. Omit to use the project's first video.",
  );

export const exportProjectInputSchema = z.object({
  projectId: z
    .string()
    .describe(
      "Editable project to render. Use projectId from a workflow result, list_projects, or get_project.",
    ),
  quality: z
    .enum(["STANDARD", "HIGH", "FULL_HIGH", "ULTRA_HIGH"])
    .optional()
    .describe(
      "MP4 resolution tier by shortest edge: STANDARD is 720p, HIGH and FULL_HIGH are 1080p, and ULTRA_HIGH is 2160p. Omit for FULL_HIGH.",
    ),
  editableVideoId: editableVideoIdSchema,
});

const remixEditSchema = z
  .enum(["CAPTIONS", "TRANSITIONS", "CONVERT_IMAGES_TO_VIDEOS", "ZOOM"])
  .describe(
    "CAPTIONS enables captions. TRANSITIONS adds section and asset transitions. CONVERT_IMAGES_TO_VIDEOS generates AI video clips from every still (expensive; same as Add Motion). ZOOM is cheap Ken Burns camera motion on stills. Use ZOOM for zoom, pan, or light motion. Never use CONVERT_IMAGES_TO_VIDEOS when the user asked for zoom.",
  );

/**
 * Older agents sent ANIMATE_IMAGES for this edit. Keep accepting that token
 * so existing callers do not break, but do not advertise it (it reads like
 * cheap motion).
 */
const remixEditInputSchema = z.preprocess((value) => {
  return value === "ANIMATE_IMAGES" ? "CONVERT_IMAGES_TO_VIDEOS" : value;
}, remixEditSchema);

export const remixProjectInputSchema = z.object({
  projectId: z
    .string()
    .describe(
      "Editable project to remix. Use projectId from a workflow result, list_projects, or get_project.",
    ),
  edits: z
    .array(remixEditInputSchema)
    .min(1)
    .describe(
      "Curated edits to apply in order. CONVERT_IMAGES_TO_VIDEOS generates AI video clips from every still and is expensive. Use ZOOM for cheap Ken Burns camera motion.",
    ),
  saveAsNewProject: z
    .boolean()
    .optional()
    .describe(
      "When true, duplicate the project and apply edits to the copy. When omitted, edit the original project in place. Cannot be combined with editableVideoId.",
    ),
  editableVideoId: editableVideoIdSchema,
});

export type CreativeAspectRatio = z.infer<typeof creativeAspectRatioSchema>;
export type RemixEdit = z.infer<
  typeof remixProjectInputSchema
>["edits"][number];

export const startVideoEditsInputSchema = z.object({
  projectId: z.string().describe("Project containing the video to edit."),
  editableVideoId: z
    .string()
    .describe(
      "The explicit video to edit. Use list_project_artifacts to find its id.",
    ),
  videoEdits: z.array(videoEditOperationSchema).min(1),
  saveAsNewProject: z
    .boolean()
    .optional()
    .describe("Apply these edits to a copy of this video’s project."),
});
