/** Multi-step workflow and stateful entity engine covering Suno, Midjourney, Kling 4.0, ElevenLabs, and MiniMax H3. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { IndexModelEntry, WorkflowSpec } from './catalog.js';
import { assertOutsideInstallation } from './state.js';

export interface EntityCandidate {
  entity_type: string;
  id: string;
  index: number;
  label?: string;
}

export interface ExtractedEntities {
  byType: Record<string, string[]>;
  items: EntityCandidate[];
}

export interface EntityResolutionResult {
  status: 'ok' | 'selection_required' | 'missing_required';
  params: Record<string, unknown>;
  resolved_entity?: EntityCandidate;
  entity_type?: string;
  field?: string;
  candidates?: EntityCandidate[];
  reason?: string;
}

/**
 * Evaluate a simple dot/array path such as `data.musics[].music_id` or `data.job_id`
 * against a V3 task `data` object. 100% preserves `ep_`/`ol_` entity ID prefixes.
 */
function extractPathValues(
  root: Record<string, unknown>,
  rawPath: string,
): Array<{ id: string; label?: string }> {
  const path = rawPath.replace(/^data\./, '');
  const segments = path.split('.');
  let nodes: Array<{ value: unknown; parent?: Record<string, unknown> }> = [{ value: root }];

  for (const segment of segments) {
    const isArray = segment.endsWith('[]');
    const key = isArray ? segment.slice(0, -2) : segment;
    const next: Array<{ value: unknown; parent?: Record<string, unknown> }> = [];
    for (const node of nodes) {
      if (!node.value || typeof node.value !== 'object' || Array.isArray(node.value)) continue;
      const obj = node.value as Record<string, unknown>;
      const child = obj[key];
      if (isArray) {
        if (Array.isArray(child)) {
          for (const item of child) next.push({ value: item, parent: item && typeof item === 'object' ? item as Record<string, unknown> : obj });
        }
      } else if (child !== undefined) {
        next.push({ value: child, parent: obj });
      }
    }
    nodes = next;
  }

  const out: Array<{ id: string; label?: string }> = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (typeof node.value !== 'string') continue;
    // Preserve exact string including ep_ / ol_ prefix; only trim outer whitespace if accidentally padded.
    const id = node.value.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const parent = node.parent;
    const label = typeof parent?.title === 'string' && parent.title.trim()
      ? parent.title.trim()
      : typeof parent?.name === 'string' && parent.name.trim()
        ? parent.name.trim()
        : typeof parent?.preview_index === 'number'
          ? `preview #${parent.preview_index}`
          : undefined;
    out.push({ id, ...(label ? { label } : {}) });
  }
  return out;
}

/** Extract all stateful entities produced by a completed V3 task without altering ID prefixes. */
export function extractProducedEntities(
  workflow: WorkflowSpec | undefined,
  data: Record<string, unknown> | null | undefined,
): ExtractedEntities {
  const byType: Record<string, string[]> = {};
  const items: EntityCandidate[] = [];
  if (!data || typeof data !== 'object') return { byType, items };

  const add = (entityType: string, extracted: Array<{ id: string; label?: string }>) => {
    if (!extracted.length) return;
    const existing = byType[entityType] ?? [];
    for (const entry of extracted) {
      if (!existing.includes(entry.id)) {
        existing.push(entry.id);
        items.push({ entity_type: entityType, id: entry.id, index: existing.length - 1, ...(entry.label ? { label: entry.label } : {}) });
      }
    }
    byType[entityType] = existing;
  };

  if (workflow?.producesEntity && workflow.producesEntityField) {
    add(workflow.producesEntity, extractPathValues(data, workflow.producesEntityField));
  }

  // Fallback heuristics for standard V3 entity fields when workflow metadata wasn't attached.
  const heuristics: Array<[string, string]> = [
    ['music_id', 'data.musics[].music_id'],
    ['music_id', 'data.stems[].music_id'],
    ['video_id', 'data.videos[].video_id'],
    ['job_id', 'data.job_id'],
    ['element_id', 'data.elements[].element_id'],
    ['element_id', 'data.element_id'],
    ['design_task_id', 'data.design_task_id'],
    ['voice_id', 'data.voice_id'],
    ['persona_id', 'data.persona_id'],
    ['model_id', 'data.model_id'],
    ['source_task_id', 'data.source_task_id'],
    ['draft_cache', 'data.draft_cache'],
    ['interaction_id', 'data.interaction_id'],
  ];
  for (const [type, field] of heuristics) {
    if (!byType[type]?.length) {
      add(type, extractPathValues(data, field));
    }
  }

  return { byType, items };
}

/** Read persisted entities from a prior `run.json` or `task.json` record. */
export async function readEntitiesFromRecord(recordPath: string): Promise<ExtractedEntities> {
  const resolved = resolve(recordPath);
  assertOutsideInstallation(resolved);
  const raw = JSON.parse(await readFile(resolved, 'utf8')) as Record<string, unknown>;
  const byType: Record<string, string[]> = {};
  const items: EntityCandidate[] = [];

  const absorb = (entities: unknown, data?: Record<string, unknown> | null) => {
    if (entities && typeof entities === 'object' && !Array.isArray(entities)) {
      for (const [type, ids] of Object.entries(entities as Record<string, unknown>)) {
        if (!Array.isArray(ids)) continue;
        const list = byType[type] ?? [];
        for (const id of ids) {
          if (typeof id === 'string' && id.trim() && !list.includes(id.trim())) {
            list.push(id.trim());
            items.push({ entity_type: type, id: id.trim(), index: list.length - 1 });
          }
        }
        if (list.length) byType[type] = list;
      }
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const extracted = extractProducedEntities(undefined, data);
      for (const candidate of extracted.items) {
        const existingItem = items.find(i => i.entity_type === candidate.entity_type && i.id === candidate.id);
        if (existingItem) {
          if (!existingItem.label && candidate.label) existingItem.label = candidate.label;
        } else {
          const list = byType[candidate.entity_type] ?? [];
          list.push(candidate.id);
          byType[candidate.entity_type] = list;
          items.push({ ...candidate, index: list.length - 1 });
        }
      }
    }
  };

  if (raw.kind === 'aihub-run' && Array.isArray(raw.attempts)) {
    for (const attempt of [...raw.attempts].reverse()) {
      const res = (attempt as Record<string, unknown>)?.result as Record<string, unknown> | undefined;
      if (res?.entities || res?.data) absorb(res.entities, res.data as Record<string, unknown> | undefined);
      const taskRecord = (attempt as Record<string, unknown>)?.task_record;
      if (typeof taskRecord === 'string') {
        try {
          const nested = JSON.parse(await readFile(resolve(taskRecord), 'utf8')) as Record<string, unknown>;
          const sub = nested.submission as { state?: string; task?: { data?: Record<string, unknown> | null } } | undefined;
          absorb(nested.entities, sub?.state === 'known' ? sub.task?.data : undefined);
        } catch { /* Ignore missing child task files if parent already stored entities. */ }
      }
    }
  } else {
    const sub = raw.submission as { state?: string; task?: { data?: Record<string, unknown> | null } } | undefined;
    absorb(raw.entities, sub?.state === 'known' ? sub.task?.data : undefined);
  }
  return { byType, items };
}

function inputFieldName(rawField: string): string {
  return rawField.replace(/^input\./, '');
}

/**
 * Validate and optionally fill the required upstream entity on `followup` actions.
 * Never blindly chooses the first entity when a prior record produced multiple (e.g. Suno 2 tracks).
 */
export async function resolveRequiredEntity(
  workflow: WorkflowSpec | undefined,
  params: Record<string, unknown>,
  options: { fromRecord?: string; entityIndex?: number } = {},
): Promise<EntityResolutionResult> {
  if (!workflow || workflow.role !== 'followup' || !workflow.requiresEntityField || !workflow.requiresEntity) {
    return { status: 'ok', params };
  }
  const field = inputFieldName(workflow.requiresEntityField);
  const existing = params[field];
  if (typeof existing === 'string' && existing.trim()) {
    return { status: 'ok', params };
  }
  if (Array.isArray(existing) && existing.length > 0) {
    return { status: 'ok', params };
  }

  // Try hydrating from `from_record` if supplied.
  if (options.fromRecord) {
    const extracted = await readEntitiesFromRecord(options.fromRecord);
    const matching = extracted.items.filter(item => item.entity_type === workflow.requiresEntity);
    if (matching.length === 1) {
      return {
        status: 'ok',
        params: { ...params, [field]: matching[0]!.id },
        resolved_entity: matching[0]!,
      };
    }
    if (matching.length > 1) {
      if (options.entityIndex !== undefined) {
        if (!Number.isInteger(options.entityIndex) || options.entityIndex < 0 || options.entityIndex >= matching.length) {
          return {
            status: 'selection_required',
            params,
            entity_type: workflow.requiresEntity,
            field,
            candidates: matching,
            reason: `entity_index 超出范围（可选 0..${matching.length - 1}），请明确选择目标 ${workflow.requiresEntity}。`,
          };
        }
        const chosen = matching[options.entityIndex]!;
        return {
          status: 'ok',
          params: { ...params, [field]: chosen.id },
          resolved_entity: chosen,
        };
      }
      return {
        status: 'selection_required',
        params,
        entity_type: workflow.requiresEntity,
        field,
        candidates: matching,
        reason: `前序记录包含 ${matching.length} 个 ${workflow.requiresEntity} 候选，请明确指定目标 ID 或 entity_index，不自动盲选第一条。`,
      };
    }
  }

  if (workflow.requiresEntityOptional === true) {
    return { status: 'ok', params };
  }

  return {
    status: 'missing_required',
    params,
    entity_type: workflow.requiresEntity,
    field,
    reason: `此后续动作需要前序产出的 ${workflow.requiresEntity}（字段 ${field}），请直接传入或通过 from_record 指定前序任务记录。`,
  };
}

/** Filter models for default new-creation recommendations: only `!workflow || workflow.role === 'entry'`. */
export function filterModelsForRole(
  models: IndexModelEntry[],
  allowedRoles: ReadonlySet<'entry' | 'setup' | 'followup' | 'utility'>,
): IndexModelEntry[] {
  return models.filter(model => {
    if (!model.workflow) return allowedRoles.has('entry');
    return allowedRoles.has(model.workflow.role);
  });
}
