import type { CallToolResult } from "@modelcontextprotocol/server";
import type { GtmAuthProvider } from "../types/index.js";
import type { GtmRuntime } from "../utils/createGtmRuntime.js";
import {
  createErrorResponse,
  getTagManagerClient,
  type TagManagerClient,
} from "../utils/index.js";

/**
 * Adviso build: guarded deletion of entities inside a workspace.
 *
 * A deletion in a workspace does not reach live traffic until a version is
 * created and published (both blocked in this build), and 'revert' undoes it.
 * It is still checked before Google is called:
 * - the switch below is on (off by default);
 * - every ID is numeric, so the path can only be a workspace entity path;
 * - the caller's fingerprint matches the entity as it is now;
 * - nothing left in the workspace still uses the entity.
 * The result carries the full JSON of what was deleted.
 */

/** Environment variable that turns the feature on ("true"). Off by default. */
export const ALLOW_WORKSPACE_DELETE_ENV = "GTM_MCP_ALLOW_WORKSPACE_DELETE";

export function isWorkspaceDeleteEnabled(
  env: Record<string, string | undefined> | undefined,
): boolean {
  return env?.[ALLOW_WORKSPACE_DELETE_ENV] === "true";
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Entity = Record<string, any>;

type Kind =
  | "tag"
  | "trigger"
  | "variable"
  | "folder"
  | "template"
  | "client"
  | "transformation"
  | "zone"
  | "builtInVariable";

interface KindSpec {
  /** Label used in messages. */
  label: string;
  /** Argument of the tool, and field of the entity, that holds the ID. */
  idField: string;
  /** API collection under `workspaces/{w}/`. */
  collection: string;
  /** Key of the entity in a bulkUpdate change. */
  bulkKey: string;
}

const KINDS: Record<Kind, KindSpec> = {
  tag: { label: "tag", idField: "tagId", collection: "tags", bulkKey: "tag" },
  trigger: {
    label: "trigger",
    idField: "triggerId",
    collection: "triggers",
    bulkKey: "trigger",
  },
  variable: {
    label: "variable",
    idField: "variableId",
    collection: "variables",
    bulkKey: "variable",
  },
  folder: {
    label: "folder",
    idField: "folderId",
    collection: "folders",
    bulkKey: "folder",
  },
  template: {
    label: "template",
    idField: "templateId",
    collection: "templates",
    bulkKey: "customTemplate",
  },
  client: {
    label: "client",
    idField: "clientId",
    collection: "clients",
    bulkKey: "client",
  },
  transformation: {
    label: "transformation",
    idField: "transformationId",
    collection: "transformations",
    bulkKey: "transformation",
  },
  zone: {
    label: "zone",
    idField: "zoneId",
    collection: "zones",
    bulkKey: "zone",
  },
  builtInVariable: {
    label: "built-in variable",
    idField: "type",
    collection: "built_in_variables",
    bulkKey: "builtInVariable",
  },
};

/** Tools whose 'remove' action is allowed (workspace scope) when the switch is on. */
export const WORKSPACE_DELETE_TOOLS: Record<string, Kind> = {
  gtm_tag: "tag",
  gtm_trigger: "trigger",
  gtm_variable: "variable",
  gtm_folder: "folder",
  gtm_template: "template",
  gtm_client: "client",
  gtm_transformation: "transformation",
  gtm_zone: "zone",
  gtm_built_in_variable: "builtInVariable",
};

const KIND_BY_BULK_KEY = Object.fromEntries(
  (Object.keys(KINDS) as Kind[]).map((k) => [KINDS[k].bulkKey, k]),
) as Record<string, Kind>;

export const REMOVE_DESCRIPTION =
  " 'remove' deletes the entity in the workspace only; nothing goes live until a version is created and published. Undo with 'revert'. 'remove' requires the 'fingerprint' from a fresh 'get' and 'confirmName', the exact name of the entity as confirmed with the user; it is refused if the name does not match, or while another entity still uses this one, and returns the full JSON of the deleted entity.";

export const BUILT_IN_REMOVE_DESCRIPTION =
  " 'remove' disables the built-in variables listed in 'types' in the workspace only; nothing goes live until a version is created and published. Undo with 'revert'. It requires 'confirmName', the exact names of these built-in variables as confirmed with the user, and is refused if they do not match or while a tag, trigger or variable still references them.";

export const BULK_DELETE_DESCRIPTION =
  " In 'bulkUpdate', changeStatus 'deleted' deletes the entity in the workspace only; nothing goes live until a version is created and published. Undo with the entity tool's 'revert'. Each deleted entity needs its ID, current fingerprint (from 'get') and a 'confirmName' on its change item: the exact entity name as confirmed with the user. Dependencies are checked on the state after the whole batch, so a tag and the trigger only it uses can be deleted together.";

/** Description of the 'confirmName' parameter of 'remove'. */
export const CONFIRM_NAME_DESCRIPTION =
  "Required for 'remove': the exact name of the entity to delete, read with 'get' and confirmed with the user. The deletion is refused if it does not match the entity's current name.";
export const BUILT_IN_CONFIRM_NAME_DESCRIPTION =
  "Required for 'remove': the exact names of the built-in variables to disable (one per type, e.g. 'Page URL'), confirmed with the user. The removal is refused if they do not match.";
export const BULK_CONFIRM_NAME_DESCRIPTION =
  "Required when changeStatus is 'deleted': the exact name of the entity to delete, read with 'get' and confirmed with the user. The batch is refused if it does not match.";

/** Thrown for a refusal: shown to the model as is, Google is not called. */
export class DeleteRefused extends Error {}

const NUMERIC = /^\d+$/;
const BUILT_IN_TYPE = /^[A-Za-z0-9_]+$/;

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !NUMERIC.test(value))
    throw new DeleteRefused(
      `Deletion refused: '${field}' is required and must be a numeric GTM ID.`,
    );
  return value;
}

interface Scope {
  accountId: string;
  containerId: string;
  workspaceId: string;
  /** `accounts/{a}/containers/{c}/workspaces/{w}` - never a version or live. */
  path: string;
}

function workspaceScope(args: Record<string, unknown>): Scope {
  const accountId = requireId(args.accountId, "accountId");
  const containerId = requireId(args.containerId, "containerId");
  const workspaceId = requireId(args.workspaceId, "workspaceId");
  return {
    accountId,
    containerId,
    workspaceId,
    path: `accounts/${accountId}/containers/${containerId}/workspaces/${workspaceId}`,
  };
}

function api(client: TagManagerClient, collection: string): any {
  return (client.accounts.containers.workspaces as any)[collection];
}

/** What a dependency check reads: the workspace content that can use an entity. */
interface WorkspaceState {
  tags: Entity[];
  triggers: Entity[];
  variables: Entity[];
  clients: Entity[];
  transformations: Entity[];
}

type StateKey = keyof WorkspaceState;

const LIST_KEYS: Record<StateKey, { collection: string; field: string }> = {
  tags: { collection: "tags", field: "tag" },
  triggers: { collection: "triggers", field: "trigger" },
  variables: { collection: "variables", field: "variable" },
  clients: { collection: "clients", field: "client" },
  transformations: { collection: "transformations", field: "transformation" },
};

/** Lists that a kind's dependency check reads. Clients and transformations only exist in server containers. */
const NEEDS: Record<Kind, StateKey[]> = {
  tag: ["tags"],
  trigger: ["tags", "triggers"],
  variable: ["tags", "triggers", "variables", "clients", "transformations"],
  builtInVariable: [
    "tags",
    "triggers",
    "variables",
    "clients",
    "transformations",
  ],
  template: ["tags", "variables", "clients", "transformations"],
  folder: ["tags", "triggers", "variables", "clients", "transformations"],
  client: [],
  transformation: [],
  zone: [],
};

const SERVER_ONLY: StateKey[] = ["clients", "transformations"];

async function listAll(
  client: TagManagerClient,
  scope: Scope,
  key: StateKey,
): Promise<Entity[]> {
  const { collection, field } = LIST_KEYS[key];
  const items: Entity[] = [];
  let pageToken: string | undefined;
  do {
    const res = await api(client, collection).list({
      parent: scope.path,
      pageToken,
    });
    items.push(...((res.data?.[field] as Entity[]) ?? []));
    pageToken = res.data?.nextPageToken || undefined;
  } while (pageToken);
  return items;
}

async function loadState(
  client: TagManagerClient,
  scope: Scope,
  kinds: Kind[],
): Promise<WorkspaceState> {
  const needed = new Set(kinds.flatMap((k) => NEEDS[k]));
  if (SERVER_ONLY.some((k) => needed.has(k))) {
    const container = await client.accounts.containers.get({
      path: `accounts/${scope.accountId}/containers/${scope.containerId}`,
    });
    const usage = container.data?.usageContext ?? [];
    if (!usage.includes("server")) SERVER_ONLY.forEach((k) => needed.delete(k));
  }
  const state: WorkspaceState = {
    tags: [],
    triggers: [],
    variables: [],
    clients: [],
    transformations: [],
  };
  for (const key of Object.keys(state) as StateKey[]) {
    if (needed.has(key)) state[key] = await listAll(client, scope, key);
  }
  return state;
}

const named = (label: string, e: Entity): string =>
  `${label} "${e.name ?? "(unnamed)"}"`;

const sameName = (a: unknown, b: unknown): boolean =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.trim() !== "" &&
  a.trim() === b.trim();

function missingConfirmName(label: string): DeleteRefused {
  return new DeleteRefused(
    `Deletion refused: 'confirmName' is required. Run 'get' on the ${label}, confirm with the user by name that it is the one to delete, then retry with its exact name in 'confirmName'.`,
  );
}

function wrongConfirmName(label: string): DeleteRefused {
  return new DeleteRefused(
    `Deletion refused: 'confirmName' does not match the current name of this ${label}. Run 'get' again, confirm the entity with the user by name, then retry with its exact name.`,
  );
}

/** Names given in 'confirmName' for built-in variables: a string or a list. */
function confirmNames(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value))
    return value.filter((v): v is string => typeof v === "string");
  return [];
}

/** True if `value` appears anywhere in the parameter tree as a trigger reference. */
function referencesTrigger(node: unknown, triggerId: string): boolean {
  if (Array.isArray(node))
    return node.some((n) => referencesTrigger(n, triggerId));
  if (!node || typeof node !== "object") return false;
  const p = node as Entity;
  if (p.type === "triggerReference" && p.value === triggerId) return true;
  return Object.values(p).some((v) => referencesTrigger(v, triggerId));
}

/**
 * Entities in `state` that still use `target`, described by type and name.
 * `state` is the workspace as it will be after the deletion(s).
 */
export function findDependents(
  kind: Kind,
  target: Entity,
  state: WorkspaceState,
  containerId: string,
): string[] {
  const out: string[] = [];
  switch (kind) {
    case "trigger": {
      const id = String(target.triggerId);
      for (const tag of state.tags) {
        if ((tag.firingTriggerId ?? []).map(String).includes(id))
          out.push(`${named("tag", tag)} (firing trigger)`);
        if ((tag.blockingTriggerId ?? []).map(String).includes(id))
          out.push(`${named("tag", tag)} (blocking trigger)`);
      }
      for (const trigger of state.triggers) {
        if (String(trigger.triggerId) === id) continue;
        if (referencesTrigger(trigger.parameter, id))
          out.push(`${named("trigger", trigger)} (trigger group)`);
      }
      break;
    }
    case "variable":
    case "builtInVariable": {
      if (!target.name) break;
      // Search the JSON text, so the needle is JSON-escaped the same way.
      const needle = JSON.stringify(`{{${target.name}}}`).slice(1, -1);
      const scan = (label: string, list: Entity[], self?: string): void => {
        for (const e of list) {
          if (self && String(e.variableId) === self) continue;
          if (JSON.stringify(e).includes(needle)) out.push(named(label, e));
        }
      };
      const self = kind === "variable" ? String(target.variableId) : undefined;
      scan("tag", state.tags);
      scan("trigger", state.triggers);
      scan("variable", state.variables, self);
      scan("client", state.clients);
      scan("transformation", state.transformations);
      break;
    }
    case "tag": {
      for (const tag of state.tags) {
        if (String(tag.tagId) === String(target.tagId)) continue;
        if (
          (tag.setupTag ?? []).some((s: Entity) => s?.tagName === target.name)
        )
          out.push(`${named("tag", tag)} (setup tag)`);
        if (
          (tag.teardownTag ?? []).some(
            (s: Entity) => s?.tagName === target.name,
          )
        )
          out.push(`${named("tag", tag)} (teardown tag)`);
      }
      break;
    }
    case "template": {
      // Entities built from a custom template have type cvt_<containerId>_<templateId>.
      const id = String(target.templateId);
      const uses = (e: Entity): boolean =>
        typeof e.type === "string" &&
        (e.type === `cvt_${containerId}_${id}` ||
          new RegExp(`^cvt_[^_]+_${id}$`).test(e.type));
      for (const [label, list] of [
        ["tag", state.tags],
        ["variable", state.variables],
        ["client", state.clients],
        ["transformation", state.transformations],
      ] as const)
        for (const e of list) if (uses(e)) out.push(named(label, e));
      break;
    }
    case "folder": {
      const id = String(target.folderId);
      for (const [label, list] of [
        ["tag", state.tags],
        ["trigger", state.triggers],
        ["variable", state.variables],
        ["client", state.clients],
        ["transformation", state.transformations],
      ] as const)
        for (const e of list)
          if (String(e.parentFolderId ?? "") === id) out.push(named(label, e));
      break;
    }
    default:
      break;
  }
  return [...new Set(out)];
}

function dependencyRefusal(
  kind: Kind,
  target: Entity,
  dependents: string[],
): string {
  const what = named(KINDS[kind].label, target);
  if (kind === "folder")
    return `Deletion refused: ${what} is not empty. It still contains: ${dependents.join(", ")}. Move these out of the folder (or delete them) first.`;
  return `Deletion refused: ${what} is still used by: ${dependents.join(", ")}. Update or delete these first, or delete them in the same 'bulkUpdate'.`;
}

function staleFingerprint(kind: Kind, target: Entity): DeleteRefused {
  return new DeleteRefused(
    `Deletion refused: the fingerprint does not match the current ${named(KINDS[kind].label, target)}. It changed since you read it. Run 'get' again, check the entity, then retry with the new fingerprint.`,
  );
}

async function getEntity(
  client: TagManagerClient,
  scope: Scope,
  kind: Kind,
  id: string,
): Promise<Entity> {
  const res = await api(client, KINDS[kind].collection).get({
    path: `${scope.path}/${KINDS[kind].collection}/${id}`,
  });
  return res.data as Entity;
}

async function getBuiltIns(
  client: TagManagerClient,
  scope: Scope,
  types: string[],
): Promise<Entity[]> {
  const enabled: Entity[] = [];
  let pageToken: string | undefined;
  do {
    const res = await api(client, "built_in_variables").list({
      parent: scope.path,
      pageToken,
    });
    enabled.push(...((res.data?.builtInVariable as Entity[]) ?? []));
    pageToken = res.data?.nextPageToken || undefined;
  } while (pageToken);
  const missing = types.filter((t) => !enabled.some((b) => b.type === t));
  if (missing.length)
    throw new DeleteRefused(
      `Deletion refused: these built-in variables are not enabled in the workspace: ${missing.join(", ")}.`,
    );
  return enabled.filter((b) => types.includes(b.type));
}

function text(body: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

function refusalResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export interface GuardedDeleteContext {
  auth: GtmAuthProvider;
  runtime: GtmRuntime;
  signal?: AbortSignal;
}

/** 'remove' on one of WORKSPACE_DELETE_TOOLS, with every guard. Never calls the upstream handler. */
export async function guardedRemove(
  toolName: string,
  args: Record<string, unknown>,
  { auth, runtime, signal }: GuardedDeleteContext,
): Promise<CallToolResult> {
  const kind = WORKSPACE_DELETE_TOOLS[toolName];
  try {
    const scope = workspaceScope(args);
    const spec = KINDS[kind];

    let ids: string[];
    if (kind === "builtInVariable") {
      ids = Array.isArray(args.types) ? (args.types as string[]) : [];
      if (!ids.length || !ids.every((t) => BUILT_IN_TYPE.test(String(t))))
        throw new DeleteRefused(
          "Deletion refused: 'types' must list the built-in variable types to disable.",
        );
    } else {
      ids = [requireId(args[spec.idField], spec.idField)];
      if (typeof args.fingerprint !== "string" || !args.fingerprint)
        throw new DeleteRefused(
          `Deletion refused: 'fingerprint' is required for 'remove'. Run 'get' on the ${spec.label} first and pass its fingerprint.`,
        );
    }
    const givenNames = confirmNames(args.confirmName);
    if (!givenNames.length || givenNames.some((n) => !n.trim()))
      throw missingConfirmName(spec.label);

    // One budget for the whole check-then-delete sequence.
    const invocation = runtime.startCall(auth, toolName, "remove", signal, {
      operationKind: "list",
    });
    const client = await getTagManagerClient(auth, invocation);

    const targets =
      kind === "builtInVariable"
        ? await getBuiltIns(client, scope, ids)
        : [await getEntity(client, scope, kind, ids[0])];

    if (
      kind !== "builtInVariable" &&
      targets[0].fingerprint !== args.fingerprint
    )
      throw staleFingerprint(kind, targets[0]);

    // Every target named, and nothing named that is not a target.
    if (
      givenNames.length !== targets.length ||
      !targets.every((t) => givenNames.some((n) => sameName(n, t.name)))
    )
      throw wrongConfirmName(spec.label);

    const state = await loadState(client, scope, [kind]);
    if (kind === "builtInVariable") {
      // Disabling several at once: one may reference another only in theory; check each.
      for (const target of targets) {
        const deps = findDependents(kind, target, state, scope.containerId);
        if (deps.length)
          throw new DeleteRefused(dependencyRefusal(kind, target, deps));
      }
      await api(client, spec.collection).delete({
        path: `${scope.path}/built_in_variables`,
        type: ids,
      });
    } else {
      const deps = findDependents(kind, targets[0], state, scope.containerId);
      if (deps.length)
        throw new DeleteRefused(dependencyRefusal(kind, targets[0], deps));
      await api(client, spec.collection).delete({
        path: `${scope.path}/${spec.collection}/${ids[0]}`,
      });
    }

    return text({
      success: true,
      message:
        kind === "builtInVariable"
          ? `Disabled ${targets.map((t) => `"${t.name}"`).join(", ")} in the workspace only. Nothing goes live until a version is created and published. Undo with 'revert'.`
          : `Deleted ${named(spec.label, targets[0])} in the workspace only. Nothing goes live until a version is created and published. 'getStatus' lists it as deleted; undo with 'revert'.`,
      deleted: kind === "builtInVariable" ? targets : targets[0],
    });
  } catch (error) {
    if (error instanceof DeleteRefused) return refusalResult(error.message);
    return createErrorResponse(
      `Error performing remove on ${KINDS[kind].label}`,
      error,
    );
  }
}

interface BulkDeletion {
  kind: Kind;
  id: string;
  fingerprint?: string;
  confirmName: string;
}

function bulkEntity(
  change: Entity,
): { key: string; entity: Entity } | undefined {
  const entity = change?.entity;
  if (!entity || typeof entity !== "object") return undefined;
  const key = Object.keys(entity).find(
    (k) => entity[k] && typeof entity[k] === "object",
  );
  return key ? { key, entity: entity[key] } : undefined;
}

const STATE_BY_KIND: Partial<Record<Kind, StateKey>> = {
  tag: "tags",
  trigger: "triggers",
  variable: "variables",
  client: "clients",
  transformation: "transformations",
};

/**
 * Checks the 'deleted' entries of a bulkUpdate. Returns the copies of the
 * entities that will be deleted, or throws DeleteRefused.
 */
async function checkBulkDeletes(
  args: Record<string, unknown>,
  { auth, runtime, signal }: GuardedDeleteContext,
): Promise<Entity[]> {
  const scope = workspaceScope(args);
  const changes = (args.changes as Entity[]) ?? [];

  const deletions: BulkDeletion[] = [];
  for (const change of changes) {
    if (change?.changeStatus !== "deleted") continue;
    const found = bulkEntity(change);
    const kind = found && KIND_BY_BULK_KEY[found.key];
    if (!found || !kind)
      throw new DeleteRefused(
        `Deletion refused: 'deleted' is only allowed for ${Object.values(KINDS)
          .map((k) => k.bulkKey)
          .join(", ")} entities.`,
      );
    const { entity } = found;
    if (typeof change.confirmName !== "string" || !change.confirmName.trim())
      throw missingConfirmName(KINDS[kind].label);
    for (const f of ["accountId", "containerId", "workspaceId"] as const)
      if (entity[f] !== undefined && String(entity[f]) !== scope[f])
        throw new DeleteRefused(
          `Deletion refused: a deleted ${KINDS[kind].label} has ${f} ${entity[f]}, not the workspace of this request.`,
        );
    if (kind === "builtInVariable") {
      if (!BUILT_IN_TYPE.test(String(entity.type ?? "")))
        throw new DeleteRefused(
          "Deletion refused: a deleted built-in variable needs its 'type'.",
        );
      deletions.push({
        kind,
        id: entity.type,
        confirmName: change.confirmName,
      });
      continue;
    }
    const id = requireId(entity[KINDS[kind].idField], KINDS[kind].idField);
    if (typeof entity.fingerprint !== "string" || !entity.fingerprint)
      throw new DeleteRefused(
        `Deletion refused: the deleted ${KINDS[kind].label} ${id} needs its current 'fingerprint' (from 'get').`,
      );
    deletions.push({
      kind,
      id,
      fingerprint: entity.fingerprint,
      confirmName: change.confirmName,
    });
  }
  if (!deletions.length) return [];

  const invocation = runtime.startCall(
    auth,
    "gtm_workspace",
    "bulkUpdate",
    signal,
    {
      operationKind: "list",
    },
  );
  const client = await getTagManagerClient(auth, invocation);

  // Current copies, and fingerprint check.
  const builtInTypes = deletions
    .filter((d) => d.kind === "builtInVariable")
    .map((d) => d.id);
  const builtIns = builtInTypes.length
    ? await getBuiltIns(client, scope, builtInTypes)
    : [];
  const targets: { kind: Kind; entity: Entity }[] = [];
  for (const d of deletions) {
    if (d.kind === "builtInVariable") {
      const builtIn = builtIns.find((b) => b.type === d.id)!;
      if (!sameName(d.confirmName, builtIn.name))
        throw wrongConfirmName(KINDS[d.kind].label);
      targets.push({ kind: d.kind, entity: builtIn });
      continue;
    }
    const current = await getEntity(client, scope, d.kind, d.id);
    if (current.fingerprint !== d.fingerprint)
      throw staleFingerprint(d.kind, current);
    if (!sameName(d.confirmName, current.name))
      throw wrongConfirmName(KINDS[d.kind].label);
    targets.push({ kind: d.kind, entity: current });
  }

  // State after the whole batch: deletions removed, updates replaced, additions added.
  const state = await loadState(
    client,
    scope,
    deletions.map((d) => d.kind),
  );
  for (const change of changes) {
    const found = bulkEntity(change);
    const kind = found && KIND_BY_BULK_KEY[found.key];
    const key = kind && STATE_BY_KIND[kind];
    if (!found || !kind || !key) continue;
    const idField = KINDS[kind].idField;
    const id = String(found.entity[idField] ?? "");
    const others = state[key].filter((e) => String(e[idField]) !== id);
    state[key] =
      change.changeStatus === "deleted" ? others : [...others, found.entity];
  }

  for (const { kind, entity } of targets) {
    const deps = findDependents(kind, entity, state, scope.containerId);
    if (deps.length)
      throw new DeleteRefused(dependencyRefusal(kind, entity, deps));
  }
  return targets.map((t) => ({ [KINDS[t.kind].bulkKey]: t.entity }));
}

/** Runs bulkUpdate through `handler` once its 'deleted' entries pass every guard. */
export async function guardedBulkUpdate(
  args: Record<string, unknown>,
  context: GuardedDeleteContext,
  handler: () => Promise<any>,
): Promise<CallToolResult> {
  let deleted: Entity[];
  try {
    deleted = await checkBulkDeletes(args, context);
  } catch (error) {
    if (error instanceof DeleteRefused) return refusalResult(error.message);
    return createErrorResponse(
      "Error checking the deletions of bulkUpdate",
      error,
    );
  }
  const result = await handler();
  if (!deleted.length || !result || result.isError) return result;
  return {
    ...result,
    content: [
      ...(result.content ?? []),
      {
        type: "text",
        text: JSON.stringify(
          {
            message:
              "Deleted in the workspace only. Nothing goes live until a version is created and published. Undo with the entity tool's 'revert'. Copies of the deleted entities follow.",
            deleted,
          },
          null,
          2,
        ),
      },
    ],
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
