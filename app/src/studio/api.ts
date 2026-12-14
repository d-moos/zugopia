import {
  ContentBundleSchema,
  DialogueDefSchema,
  FeedbackItemSchema,
  InteriorDefSchema,
  ItemDefSchema,
  NpcDefSchema,
  QuestDefSchema,
  ScenarioDefSchema,
  UiThemeSchema,
  type ContentBundle,
  type FeedbackItem,
  type LocaleCode,
  type UiTheme,
} from "../rpg/schema";
import { z } from "zod";

export type CollectionName =
  | "quests"
  | "dialogues"
  | "npcs"
  | "items"
  | "interiors"
  | "scenarios";

const COLLECTION_SCHEMAS = {
  quests: QuestDefSchema,
  dialogues: DialogueDefSchema,
  npcs: NpcDefSchema,
  items: ItemDefSchema,
  interiors: InteriorDefSchema,
  scenarios: ScenarioDefSchema,
};

export async function fetchStudioBundle(): Promise<ContentBundle> {
  const resp = await fetch("/__studio/api/bundle", { cache: "no-store" });
  if (!resp.ok) {
    // Fallback to static bundle in production preview mode
    const fallback = await fetch("/content/bundle.json", { cache: "no-store" });
    if (!fallback.ok) throw new Error(`Failed to load content bundle (${resp.status})`);
    return ContentBundleSchema.parse(await fallback.json());
  }
  return ContentBundleSchema.parse(await resp.json());
}

export async function saveEntity(
  collection: CollectionName,
  id: string,
  payload: unknown
): Promise<{ ok: boolean; error?: string }> {
  const validated = COLLECTION_SCHEMAS[collection].safeParse(payload);
  if (!validated.success) {
    const issue = validated.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join(" · ");
    return { ok: false, error: `Schema validation failed — ${issue}` };
  }

  const resp = await fetch(`/__studio/api/content/${collection}/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validated.data),
  });
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok) {
    return { ok: false, error: body.error ?? `Save failed (${resp.status})` };
  }
  return { ok: true };
}

export async function deleteEntity(
  collection: CollectionName,
  id: string
): Promise<{ ok: boolean; error?: string }> {
  const resp = await fetch(`/__studio/api/content/${collection}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok) {
    return { ok: false, error: body.error ?? `Delete failed (${resp.status})` };
  }
  return { ok: true };
}

export async function saveLocaleTable(
  locale: LocaleCode,
  table: Record<string, string>
): Promise<{ ok: boolean; error?: string }> {
  const resp = await fetch(`/__studio/api/locales/${locale}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(table),
  });
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok) {
    return { ok: false, error: body.error ?? `Failed to save ${locale}.json (${resp.status})` };
  }
  return { ok: true };
}

export async function saveUiTheme(
  theme: UiTheme
): Promise<{ ok: boolean; error?: string }> {
  const parsed = UiThemeSchema.safeParse(theme);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" · ") };
  }
  const resp = await fetch("/__studio/api/ui-theme", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(parsed.data),
  });
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok) return { ok: false, error: body.error ?? `Save failed (${resp.status})` };
  return { ok: true };
}

export async function saveFeedbackQueue(
  items: FeedbackItem[]
): Promise<{ ok: boolean; error?: string }> {
  const parsed = z.array(FeedbackItemSchema).safeParse(items);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" · ") };
  }
  const resp = await fetch("/__studio/api/feedback", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(parsed.data),
  });
  const body = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!resp.ok) return { ok: false, error: body.error ?? `Save failed (${resp.status})` };
  return { ok: true };
}
