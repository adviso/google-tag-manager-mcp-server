import type { CallToolResult } from "@modelcontextprotocol/server";
import type { GtmAuthProvider } from "../types/index.js";
import type { GtmRuntime } from "../utils/createGtmRuntime.js";
import { createErrorResponse, getTagManagerClient } from "../utils/index.js";

/**
 * Adviso build: writes to the Default Workspace are refused by the server, so
 * the "one dedicated workspace per change" rule does not depend on the agent
 * reading the guide. Reads (get, list, getStatus, quickPreview...) stay open.
 *
 * The Default Workspace is found with a workspaces.list on first use of a
 * container: the workspace named "Default Workspace", or the lowest ID if it
 * was renamed (GTM creates it first and it cannot be deleted). The ID is then
 * cached per container for the life of the process / isolate.
 */

/** Environment variable that lifts the block ("true"). Blocked by default. */
export const ALLOW_DEFAULT_WORKSPACE_WRITES_ENV =
  "GTM_MCP_ALLOW_DEFAULT_WORKSPACE_WRITES";

export function isDefaultWorkspaceWritesAllowed(
  env: Record<string, string | undefined> | undefined,
): boolean {
  return env?.[ALLOW_DEFAULT_WORKSPACE_WRITES_ENV] === "true";
}

export const DEFAULT_WORKSPACE_NAME = "Default Workspace";

export const DEFAULT_WORKSPACE_REFUSAL =
  "Writes to the Default Workspace are blocked. Create a dedicated workspace with gtm_workspace 'create' (name it after the change), then retry with its workspaceId.";

/** The rule, as given to the agent in the server instructions. */
export const DEFAULT_WORKSPACE_RULE =
  "Never write in the Default Workspace: create a dedicated workspace per change.";
export const CONFIRM_BEFORE_DELETE_RULE =
  "Before deleting, confirm each entity with the user by name.";

/** Entity tools whose every action except these reads writes to the workspace. */
const ENTITY_READS = new Set(["get", "list", "entities"]);
export const ENTITY_WRITE_TOOLS = new Set([
  "gtm_tag",
  "gtm_trigger",
  "gtm_variable",
  "gtm_folder",
  "gtm_template",
  "gtm_client",
  "gtm_transformation",
  "gtm_zone",
  "gtm_built_in_variable",
  "gtm_gtag_config",
]);

/** gtm_workspace actions that write inside the workspace given by workspaceId. */
const WORKSPACE_WRITES = new Set(["bulkUpdate", "resolveConflict"]);

/** Tools that get the one-line rule in their description. */
export const isWriteTool = (name: string): boolean =>
  ENTITY_WRITE_TOOLS.has(name) || name === "gtm_workspace";

/** Whether `action` on `toolName` writes inside a workspace. */
export function isWorkspaceWrite(toolName: string, action: unknown): boolean {
  if (typeof action !== "string") return false;
  if (ENTITY_WRITE_TOOLS.has(toolName)) return !ENTITY_READS.has(action);
  if (toolName === "gtm_workspace") return WORKSPACE_WRITES.has(action);
  return false;
}

interface WorkspaceRef {
  workspaceId?: string | null;
  name?: string | null;
}

/** The Default Workspace among `workspaces`: by name, else the lowest numeric ID. */
export function pickDefaultWorkspaceId(
  workspaces: WorkspaceRef[],
): string | undefined {
  const byName = workspaces.find(
    (w) => w.name?.trim() === DEFAULT_WORKSPACE_NAME && w.workspaceId,
  );
  if (byName) return String(byName.workspaceId);
  const ids = workspaces
    .map((w) => String(w.workspaceId ?? ""))
    .filter((id) => /^\d+$/.test(id))
    .sort((a, b) => Number(a) - Number(b));
  return ids[0];
}

/** accountId/containerId -> Default Workspace ID. Only successes are kept. */
const cache = new Map<string, Promise<string | undefined>>();

/** Test hook. */
export function clearDefaultWorkspaceCache(): void {
  cache.clear();
}

export interface DefaultWorkspaceContext {
  auth: GtmAuthProvider;
  runtime: GtmRuntime;
  signal?: AbortSignal;
}

async function listWorkspaces(
  accountId: string,
  containerId: string,
  toolName: string,
  { auth, runtime, signal }: DefaultWorkspaceContext,
): Promise<WorkspaceRef[]> {
  const invocation = runtime.startCall(auth, toolName, "list", signal, {
    operationKind: "list",
  });
  const client = await getTagManagerClient(auth, invocation);
  const all: WorkspaceRef[] = [];
  let pageToken: string | undefined;
  do {
    const res = await client.accounts.containers.workspaces.list({
      parent: `accounts/${accountId}/containers/${containerId}`,
      pageToken,
    });
    all.push(...(res.data?.workspace ?? []));
    pageToken = res.data?.nextPageToken || undefined;
  } while (pageToken);
  return all;
}

export async function getDefaultWorkspaceId(
  accountId: string,
  containerId: string,
  toolName: string,
  context: DefaultWorkspaceContext,
): Promise<string | undefined> {
  const key = `${accountId}/${containerId}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = listWorkspaces(accountId, containerId, toolName, context).then(
      pickDefaultWorkspaceId,
    );
    cache.set(key, pending);
    // A failed or empty lookup is retried on the next call.
    pending.then(
      (id) => (id ? undefined : cache.delete(key)),
      () => cache.delete(key),
    );
  }
  return pending;
}

function refusal(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/**
 * Refusal if this write targets the Default Workspace, else undefined.
 * Fails closed: if the workspaces cannot be listed, the write is refused.
 */
export async function checkDefaultWorkspaceWrite(
  toolName: string,
  args: Record<string, unknown>,
  context: DefaultWorkspaceContext,
): Promise<CallToolResult | undefined> {
  if (!isWorkspaceWrite(toolName, args?.action)) return undefined;
  const { accountId, containerId, workspaceId } = args;
  // Without these the upstream handler answers with its own error.
  if (
    typeof accountId !== "string" ||
    typeof containerId !== "string" ||
    typeof workspaceId !== "string" ||
    !accountId ||
    !containerId ||
    !workspaceId
  )
    return undefined;

  let defaultId: string | undefined;
  try {
    defaultId = await getDefaultWorkspaceId(
      accountId,
      containerId,
      toolName,
      context,
    );
  } catch (error) {
    const failed = createErrorResponse(
      "Write refused: could not list the workspaces to check that this is not the Default Workspace",
      error,
    );
    return { ...failed, isError: true };
  }
  if (!defaultId)
    return refusal(
      "Write refused: could not identify the Default Workspace of this container. List its workspaces, create a dedicated workspace with gtm_workspace 'create', then retry with its workspaceId.",
    );
  return defaultId === workspaceId.trim()
    ? refusal(DEFAULT_WORKSPACE_REFUSAL)
    : undefined;
}
