import { z } from "zod";

export const LocaleCodeSchema = z.enum(["en", "de", "gsw"]);
export type LocaleCode = z.infer<typeof LocaleCodeSchema>;

export const TimeSliceSchema = z.enum(["morning", "day", "golden", "night"]);
export type TimeSlice = z.infer<typeof TimeSliceSchema>;

export const WeatherKindSchema = z.enum(["clear", "rain"]);
export type WeatherKind = z.infer<typeof WeatherKindSchema>;

export const GameModeSchema = z.enum([
  "EXPLORE",
  "DIALOGUE",
  "MENU",
  "INTERIOR_TRANSITION",
  "MINIGAME",
]);
export type GameMode = z.infer<typeof GameModeSchema>;

export const ConditionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("flag"),
    key: z.string().min(1),
    value: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("has_item"),
    itemId: z.string().min(1),
    minQty: z.number().int().min(1).default(1),
  }),
  z.object({
    type: z.literal("quest_status"),
    questId: z.string().min(1),
    status: z.enum(["inactive", "active", "completed"]),
  }),
  z.object({
    type: z.literal("quest_stage"),
    questId: z.string().min(1),
    stageId: z.string().min(1),
  }),
  z.object({
    type: z.literal("time"),
    slices: z.array(TimeSliceSchema).min(1),
  }),
  z.object({
    type: z.literal("weather"),
    weather: WeatherKindSchema,
  }),
]);
export type Condition = z.infer<typeof ConditionSchema>;

export const EffectSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("set_flag"),
    key: z.string().min(1),
    value: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("give_item"),
    itemId: z.string().min(1),
    qty: z.number().int().min(1).default(1),
  }),
  z.object({
    type: z.literal("remove_item"),
    itemId: z.string().min(1),
    qty: z.number().int().min(1).default(1),
  }),
  z.object({
    type: z.literal("start_quest"),
    questId: z.string().min(1),
  }),
  z.object({
    type: z.literal("advance_quest"),
    questId: z.string().min(1),
    stageId: z.string().min(1),
  }),
  z.object({
    type: z.literal("complete_quest"),
    questId: z.string().min(1),
  }),
  z.object({
    type: z.literal("add_chf"),
    amount: z.number().int(),
  }),
  z.object({
    type: z.literal("enter_interior"),
    interiorId: z.string().min(1),
  }),
  z.object({
    type: z.literal("set_time"),
    slice: TimeSliceSchema,
  }),
  z.object({
    type: z.literal("set_weather"),
    weather: WeatherKindSchema,
  }),
]);
export type Effect = z.infer<typeof EffectSchema>;

export const ItemDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  nameKey: z.string().min(1),
  descKey: z.string().min(1),
  category: z.enum(["key_item", "gadget", "collectible", "consumable", "journal"]),
  icon: z.string().min(1),
  stackable: z.boolean().default(false),
  maxStack: z.number().int().min(1).default(1),
  tags: z.array(z.string()).default([]),
  // Reserved hook for future ARPG upgrade without breaking schemas
  arpgMeta: z
    .object({
      attack: z.number().optional(),
      defense: z.number().optional(),
      staminaCost: z.number().optional(),
      cooldownMs: z.number().optional(),
    })
    .optional(),
});
export type ItemDef = z.infer<typeof ItemDefSchema>;

export const NpcLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("overworld"),
    x: z.number(),
    z: z.number(),
    yaw: z.number().default(0),
  }),
  z.object({
    kind: z.literal("interior"),
    interiorId: z.string().min(1),
    x: z.number(),
    z: z.number(),
    yaw: z.number().default(0),
  }),
]);
export type NpcLocation = z.infer<typeof NpcLocationSchema>;

export const NpcScheduleSlotSchema = z.object({
  timeSlices: z.array(TimeSliceSchema).min(1),
  weather: WeatherKindSchema.optional(),
  conditions: z.array(ConditionSchema).optional(),
  location: NpcLocationSchema,
});
export type NpcScheduleSlot = z.infer<typeof NpcScheduleSlotSchema>;

export const NpcAppearanceSchema = z.object({
  skinColor: z.string().default("#ffdfc4"),
  shirtColor: z.string().default("#2b6cb0"),
  pantsColor: z.string().default("#334155"),
  hairColor: z.string().default("#4a3728"),
  accentColor: z.string().default("#f59e0b"),
  hat: z
    .enum(["none", "beanie", "baker", "clockmaker", "captain", "straw", "spirit"])
    .default("none"),
  portraitEmoji: z.string().default("🧑"),
  emissiveSpirit: z.boolean().default(false),
  // Optional glTF 2.0 override slot when bespoke 3D characters are added later
  glbUrl: z.string().optional(),
});
export type NpcAppearance = z.infer<typeof NpcAppearanceSchema>;

export const NpcDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  nameKey: z.string().min(1),
  roleKey: z.string().min(1),
  appearance: NpcAppearanceSchema,
  interactRadius: z.number().min(2).max(24).default(6.5),
  defaultDialogueId: z.string().min(1),
  conditionalDialogues: z
    .array(
      z.object({
        conditions: z.array(ConditionSchema).min(1),
        dialogueId: z.string().min(1),
      })
    )
    .default([]),
  schedule: z.array(NpcScheduleSlotSchema).min(1),
});
export type NpcDef = z.infer<typeof NpcDefSchema>;

export const DialogueChoiceSchema = z.object({
  id: z.string().min(1),
  textKey: z.string().min(1),
  nextNodeId: z.string().nullable(),
  conditions: z.array(ConditionSchema).optional(),
  effects: z.array(EffectSchema).optional(),
});
export type DialogueChoice = z.infer<typeof DialogueChoiceSchema>;

export const DialogueNodeSchema = z.object({
  id: z.string().min(1),
  speakerNpcId: z.string().optional(),
  speakerNameKey: z.string().optional(),
  mood: z.enum(["neutral", "happy", "curious", "worried", "secret"]).default("neutral"),
  textKey: z.string().min(1),
  nextNodeId: z.string().nullable().optional(),
  effects: z.array(EffectSchema).optional(),
  choices: z.array(DialogueChoiceSchema).optional(),
});
export type DialogueNode = z.infer<typeof DialogueNodeSchema>;

export const DialogueDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  title: z.string().min(1),
  startNodeId: z.string().min(1),
  nodes: z.array(DialogueNodeSchema).min(1),
});
export type DialogueDef = z.infer<typeof DialogueDefSchema>;

export const QuestObjectiveSchema = z.object({
  id: z.string().min(1),
  textKey: z.string().min(1),
  kind: z.enum(["talk_npc", "visit_zone", "collect_item", "enter_interior", "flag", "take_photo"]),
  targetId: z.string().optional(),
  x: z.number().optional(),
  z: z.number().optional(),
  radius: z.number().optional(),
  qty: z.number().int().min(1).optional(),
  markerPos: z
    .object({
      x: z.number(),
      z: z.number(),
      labelKey: z.string().optional(),
    })
    .optional(),
});
export type QuestObjective = z.infer<typeof QuestObjectiveSchema>;

export const QuestStageSchema = z.object({
  id: z.string().min(1),
  titleKey: z.string().min(1),
  descriptionKey: z.string().min(1),
  objectives: z.array(QuestObjectiveSchema).min(1),
  nextStageId: z.string().nullable(),
  onCompleteEffects: z.array(EffectSchema).optional(),
});
export type QuestStage = z.infer<typeof QuestStageSchema>;

export const QuestDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  titleKey: z.string().min(1),
  summaryKey: z.string().min(1),
  category: z.enum(["main", "side", "folklore", "transit"]).default("main"),
  landmark: z.string().default("Zug Altstadt"),
  giverNpcId: z.string().optional(),
  prerequisites: z.array(ConditionSchema).default([]),
  startStageId: z.string().min(1),
  stages: z.array(QuestStageSchema).min(1),
  rewardItems: z
    .array(
      z.object({
        itemId: z.string().min(1),
        qty: z.number().int().min(1).default(1),
      })
    )
    .default([]),
  rewardChf: z.number().int().min(0).default(0),
});
export type QuestDef = z.infer<typeof QuestDefSchema>;

export const InteriorPropSchema = z.object({
  id: z.string().min(1),
  kind: z.enum([
    "counter",
    "table",
    "chair",
    "clock_gear",
    "bookshelf",
    "pastry_case",
    "lantern",
    "rug",
    "plant",
    "workbench",
  ]),
  x: z.number(),
  z: z.number(),
  yaw: z.number().default(0),
  color: z.string().optional(),
  labelKey: z.string().optional(),
});
export type InteriorProp = z.infer<typeof InteriorPropSchema>;

export const InteriorDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  nameKey: z.string().min(1),
  style: z.enum(["bakery", "zytturm", "cafe", "burg_hall", "arena"]).default("bakery"),
  width: z.number().min(6).max(90).default(14),
  depth: z.number().min(6).max(60).default(12),
  height: z.number().min(3).max(24).default(5.5),
  wallColor: z.string().default("#f6ead7"),
  floorColor: z.string().default("#b88656"),
  ambientColor: z.string().default("#fff2dc"),
  overworldDoor: z.object({
    // A hero building places its own door (data_pipeline/heroes.json -> manifest.heroes[].door):
    // such an interior leaves the four coordinates out.
    x: z.number().default(0),
    z: z.number().default(0),
    labelKey: z.string().min(1),
    exitX: z.number().default(0),
    exitZ: z.number().default(0),
  }),
  spawn: z.object({
    x: z.number(),
    z: z.number(),
  }),
  props: z.array(InteriorPropSchema).default([]),
});
export type InteriorDef = z.infer<typeof InteriorDefSchema>;

export const ScenarioLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("overworld"),
    x: z.number(),
    z: z.number(),
    yaw: z.number().optional(),
    camYaw: z.number().optional(),
    camDistance: z.number().optional(),
  }),
  z.object({
    kind: z.literal("interior"),
    interiorId: z.string().min(1),
    x: z.number().optional(),
    z: z.number().optional(),
  }),
]);

export const ScenarioDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  title: z.string().min(1),
  description: z.string().default(""),
  tags: z.array(z.string()).default([]),
  location: ScenarioLocationSchema,
  timeSlice: TimeSliceSchema.default("day"),
  weather: WeatherKindSchema.default("clear"),
  locale: LocaleCodeSchema.optional(),
  activeQuests: z
    .array(
      z.object({
        questId: z.string().min(1),
        stageId: z.string().min(1),
      })
    )
    .default([]),
  completedQuests: z.array(z.string()).default([]),
  flags: z.record(z.string(), z.boolean()).default({}),
  inventory: z
    .array(
      z.object({
        itemId: z.string().min(1),
        qty: z.number().int().min(1).default(1),
      })
    )
    .default([]),
  chf: z.number().int().min(0).default(25),
  openDialogueId: z.string().optional(),
  openDialogueNodeId: z.string().optional(),
});
export type ScenarioDef = z.infer<typeof ScenarioDefSchema>;

export const UiThemeSchema = z.object({
  preset: z.enum(["cream", "paper", "slate"]).default("cream"),
  dialoguePlacement: z.enum(["bottom-center", "top-center", "bottom-left"]).default("bottom-center"),
  dialogueMaxWidth: z.number().min(420).max(960).default(740),
  dialogueBottomOffset: z.number().min(12).max(180).default(66),
  dialogueRadius: z.number().min(6).max(32).default(22),
  dialogueFontScale: z.number().min(0.85).max(1.3).default(1.0),
  dialogueOpacity: z.number().min(0.65).max(1.0).default(0.97),
  portraitSize: z.number().min(34).max(76).default(52),
  questCardAnchor: z.enum(["top-left", "top-right"]).default("top-left"),
  questCardWidth: z.number().min(220).max(360).default(260),
  questCardTopOffset: z.number().min(16).max(260).default(178),
  interactPromptBottom: z.number().min(48).max(200).default(104),
  accentColor: z.string().default("#f59e0b"),
});
export type UiTheme = z.infer<typeof UiThemeSchema>;

export const DEFAULT_UI_THEME: UiTheme = UiThemeSchema.parse({});

export const FeedbackItemSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string(),
  targetType: z.enum(["component", "scenario", "quest", "dialogue", "npc", "interior", "world", "general"]),
  targetId: z.string().min(1),
  status: z.enum(["open", "resolved"]).default("open"),
  note: z.string().min(1),
  deepLink: z.string().optional(),
});
export type FeedbackItem = z.infer<typeof FeedbackItemSchema>;

export const ContentBundleSchema = z.object({
  version: z.number().int().default(1),
  generatedAt: z.string().optional(),
  quests: z.array(QuestDefSchema),
  dialogues: z.array(DialogueDefSchema),
  npcs: z.array(NpcDefSchema),
  items: z.array(ItemDefSchema),
  interiors: z.array(InteriorDefSchema),
  scenarios: z.array(ScenarioDefSchema),
  locales: z.object({
    en: z.record(z.string(), z.string()),
    de: z.record(z.string(), z.string()),
    gsw: z.record(z.string(), z.string()),
  }),
  uiTheme: UiThemeSchema.default(() => UiThemeSchema.parse({})),
  feedback: z.array(FeedbackItemSchema).default([]),
});
export type ContentBundle = z.infer<typeof ContentBundleSchema>;
