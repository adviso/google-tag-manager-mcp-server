import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { GtmAuthProvider } from "../types/index.js";
import type { GtmRuntime } from "../utils/createGtmRuntime.js";
import {
  BUILT_IN_CONFIRM_NAME_DESCRIPTION,
  BUILT_IN_REMOVE_DESCRIPTION,
  BULK_CONFIRM_NAME_DESCRIPTION,
  BULK_DELETE_DESCRIPTION,
  CONFIRM_NAME_DESCRIPTION,
  guardedBulkUpdate,
  guardedRemove,
  REMOVE_DESCRIPTION,
  WORKSPACE_DELETE_TOOLS,
} from "./workspaceDelete.js";
import {
  checkDefaultWorkspaceWrite,
  CONFIRM_BEFORE_DELETE_RULE,
  DEFAULT_WORKSPACE_RULE,
  isWriteTool,
} from "./defaultWorkspace.js";

/**
 * Adviso build: no destructive or administrative operations.
 *
 * Three layers, on purpose:
 * 1. Schema: blocked actions (and the 'deleted' change status of bulkUpdate)
 *    are removed from each tool's input schema, so the model never sees them.
 * 2. Runtime: every call is checked again before the handler runs, in case a
 *    client sends something that is not in the schema.
 * 3. OAuth: the scopes in constants/scopes.ts cannot publish, delete
 *    containers, or manage users and accounts.
 *
 * Exception (switch GTM_MCP_ALLOW_WORKSPACE_DELETE, off by default): 'remove'
 * of workspace entities and 'deleted' in bulkUpdate, routed through the guards
 * of ./workspaceDelete.ts, which also require 'confirmName' to match the
 * entity's name. Accounts, containers, workspaces, versions and environments
 * still cannot be deleted, and nothing can be published.
 *
 * Writes to the Default Workspace are refused at runtime (./defaultWorkspace.ts)
 * unless GTM_MCP_ALLOW_DEFAULT_WORKSPACE_WRITES is "true".
 *
 * The policy wraps `registerTool` through a Proxy (like the worker's
 * `withHostNotice`), so no upstream tool file is modified. `registerGtmTools`
 * passes the cache runtime explicitly, so the proxy's different identity does
 * not split the runtime that tools would otherwise look up by server object.
 */

/** Tools that are not registered at all. */
export const BLOCKED_TOOLS = new Set<string>(["gtm_user_permission"]);

/** Actions blocked on every tool. */
export const BLOCKED_ACTIONS_EVERYWHERE = new Set<string>([
  "publish",
  "remove",
  "delete",
  "undelete",
]);

/** Extra actions blocked on specific tools. */
export const BLOCKED_ACTIONS_BY_TOOL: Record<string, string[]> = {
  gtm_account: ["update"],
  // Changes stay in a workspace; the user creates versions in the GTM UI.
  gtm_workspace: ["createVersion"],
};

/** Values of `changeStatus` that are refused (bulkUpdate, resolveConflict). */
export const BLOCKED_CHANGE_STATUS = new Set<string>(["deleted"]);

const NOTICE =
  " Destructive actions are disabled in this Adviso build: ask the user to do them in the GTM UI.";

/**
 * Text appended to every result of a tool, for tools whose upstream content
 * describes actions this build does not allow (the guide's publish step and
 * user permission audit).
 */
export const RESULT_ADDENDA: Record<string, string> = {
  gtm_guide:
    "\n\n---\nAdviso build: creating versions, publishing, deleting/removing entities and managing users or accounts are not available through this server. Where this guide says to create a version, publish, remove or use gtm_user_permission, stop once the changes are in the workspace and ask the user to review the workspace and do that step in the GTM UI. Writes to the Default Workspace are refused: create a dedicated workspace per change.",
};

/** Guide addendum when workspace deletion is switched on. */
export const GUIDE_ADDENDUM_WITH_DELETE =
  "\n\n---\nAdviso build: creating versions, publishing and managing users or accounts are not available through this server. Where this guide says to create a version, publish or use gtm_user_permission, stop once the changes are in the workspace and ask the user to review the workspace and do that step in the GTM UI. Writes to the Default Workspace are refused: create a dedicated workspace per change.\n\nDeleting entities is available inside a workspace only: 'remove' on gtm_tag, gtm_trigger, gtm_variable, gtm_folder, gtm_template, gtm_client, gtm_transformation and gtm_zone, 'remove' (disable) on gtm_built_in_variable, and changeStatus 'deleted' in gtm_workspace 'bulkUpdate'. To delete safely:\n1. 'get' the entity and confirm with the user, by name, that it is the right one. Pass that exact name in 'confirmName' (on the change item for bulkUpdate): a missing or different name is refused.\n2. Check that nothing still uses it (tags firing on a trigger, {{Variable}} references, setup/teardown tags, entities built from a template, folder content). The server refuses a deletion while something depends on it and names the dependents. To remove an entity together with the only things that use it, send them in one 'bulkUpdate'.\n3. Pass the fingerprint from that 'get'. A stale fingerprint is refused.\n4. The result contains the full JSON of the deleted entity: keep it in case it must be recreated.\nA deletion only affects the workspace: nothing goes live until a version is created and published. 'getStatus' lists it as 'deleted' and the entity tool's 'revert' restores it. Accounts, containers, workspaces, versions and environments cannot be deleted through this server.";

/** Whether `action` is blocked on `toolName`; `allowWorkspaceDelete` re-opens 'remove' on workspace entity tools. */
export function isActionBlocked(
  toolName: string,
  action: unknown,
  allowWorkspaceDelete = false,
): boolean {
  if (typeof action !== "string") return false;
  if (
    allowWorkspaceDelete &&
    action === "remove" &&
    toolName in WORKSPACE_DELETE_TOOLS
  )
    return false;
  return (
    BLOCKED_ACTIONS_EVERYWHERE.has(action) ||
    (BLOCKED_ACTIONS_BY_TOOL[toolName] ?? []).includes(action)
  );
}

/**
 * Whether the call carries a refused change status. 'resolveConflict' can
 * never delete; `allowWorkspaceDelete` re-opens 'deleted' in `changes`
 * (bulkUpdate), whose entries then go through the guards.
 */
export function hasBlockedChange(
  args: Record<string, unknown>,
  allowWorkspaceDelete = false,
): boolean {
  if (
    typeof args.changeStatus === "string" &&
    BLOCKED_CHANGE_STATUS.has(args.changeStatus)
  )
    return true;
  const changes = args.changes;
  return (
    !allowWorkspaceDelete &&
    Array.isArray(changes) &&
    changes.some((c) =>
      BLOCKED_CHANGE_STATUS.has(
        (c as { changeStatus?: unknown })?.changeStatus as string,
      ),
    )
  );
}

function refusal(message: string): {
  isError: true;
  content: { type: "text"; text: string }[];
} {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/**
 * Drops blocked action names from the "operations: a, b, c." or
 * "including a, b, and c actions." list in a tool description.
 */
function cleanDescription(
  toolName: string,
  description: string,
  allowWorkspaceDelete: boolean,
): string {
  return description.replace(
    /(operations[^:]*:|including)([^.]*)/,
    (_m, head: string, list: string) => {
      const kept = list
        .split(",")
        .map((item) => item.trim())
        .filter((item) => {
          const name = item.replace(/^and\s+/, "").replace(/\s+actions?$/, "");
          return item && !isActionBlocked(toolName, name, allowWorkspaceDelete);
        });
      return `${head} ${kept.join(", ")}`;
    },
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function narrowAction(
  toolName: string,
  schema: any,
  allowWorkspaceDelete: boolean,
): any {
  const action = schema?.shape?.action;
  if (!action || !Array.isArray(action.options)) return schema;

  const allowed = action.options.filter(
    (o: string) => !isActionBlocked(toolName, o, allowWorkspaceDelete),
  );
  if (allowed.length === action.options.length) return schema;

  return schema.extend({
    action: z
      .enum(allowed as [string, ...string[]])
      .describe(
        `The operation to perform. Must be one of: ${allowed.map((a: string) => `'${a}'`).join(", ")}.`,
      ),
  });
}

/** Removes 'deleted' from the change status enum of `changes` items (bulkUpdate). */
function narrowChanges(schema: any): any {
  const changes = schema?.shape?.changes;
  const array = changes?.unwrap?.() ?? changes;
  const item = array?.element;
  const status = item?.shape?.changeStatus;
  if (!Array.isArray(status?.options)) return schema;

  const allowed = status.options.filter(
    (s: string) => !BLOCKED_CHANGE_STATUS.has(s),
  );
  if (allowed.length === status.options.length) return schema;

  const narrowedItem = item.extend({
    changeStatus: z
      .enum(allowed as [string, ...string[]])
      .describe(status.description ?? "What to do with this entity."),
  });
  let narrowed: any = z.array(narrowedItem);
  if (changes !== array) narrowed = narrowed.optional();
  if (changes.description) narrowed = narrowed.describe(changes.description);
  return schema.extend({ changes: narrowed });
}

function withAddendum(handler: any, text: string): any {
  return async (...args: unknown[]): Promise<any> => {
    const result = await handler(...args);
    if (!result || result.isError) return result;
    return {
      ...result,
      content: [...(result.content ?? []), { type: "text", text }],
    };
  };
}

export interface SafetyPolicyOptions {
  /** Needed to run guarded deletions and the Default Workspace check. */
  auth?: GtmAuthProvider;
  runtime?: GtmRuntime;
  /** GTM_MCP_ALLOW_WORKSPACE_DELETE. Off by default. */
  allowWorkspaceDelete?: boolean;
  /** GTM_MCP_ALLOW_DEFAULT_WORKSPACE_WRITES. Off (writes blocked) by default. */
  allowDefaultWorkspaceWrites?: boolean;
}

/** Adds the 'confirmName' parameter that guarded deletion requires. */
function withConfirmName(name: string, schema: any): any {
  if (name === "gtm_workspace") {
    const changes = schema?.shape?.changes;
    const array = changes?.unwrap?.() ?? changes;
    const item = array?.element;
    if (!item?.extend) return schema;
    const extendedItem = item.extend({
      confirmName: z
        .string()
        .optional()
        .describe(BULK_CONFIRM_NAME_DESCRIPTION),
    });
    let extended: any = z.array(extendedItem);
    if (changes !== array) extended = extended.optional();
    if (changes.description) extended = extended.describe(changes.description);
    return schema.extend({ changes: extended });
  }
  if (!(name in WORKSPACE_DELETE_TOOLS) || !schema?.extend) return schema;
  return schema.extend({
    confirmName:
      name === "gtm_built_in_variable"
        ? z
            .union([z.string(), z.array(z.string())])
            .optional()
            .describe(BUILT_IN_CONFIRM_NAME_DESCRIPTION)
        : z.string().optional().describe(CONFIRM_NAME_DESCRIPTION),
  });
}

function deleteDescription(name: string): string {
  if (name === "gtm_built_in_variable") return BUILT_IN_REMOVE_DESCRIPTION;
  if (name in WORKSPACE_DELETE_TOOLS) return REMOVE_DESCRIPTION;
  if (name === "gtm_workspace") return BULK_DELETE_DESCRIPTION;
  return "";
}

const getSignal = (extra: unknown): AbortSignal | undefined =>
  (extra as { signal?: AbortSignal } | undefined)?.signal;

const deletesInBatch = (args: Record<string, unknown>): boolean =>
  Array.isArray(args?.changes) &&
  args.changes.some(
    (c) => (c as { changeStatus?: unknown })?.changeStatus === "deleted",
  );

/** Returns a proxy of `server` that applies the policy to every registerTool call. */
export function withSafetyPolicy(
  server: McpServer,
  options: SafetyPolicyOptions = {},
): McpServer {
  const { auth, runtime } = options;
  const allowDelete = Boolean(options.allowWorkspaceDelete && auth && runtime);
  // Without auth and runtime the workspaces cannot be listed: nothing to check with.
  const guardDefault = Boolean(
    !options.allowDefaultWorkspaceWrites && auth && runtime,
  );
  const rule = allowDelete
    ? ` ${DEFAULT_WORKSPACE_RULE} ${CONFIRM_BEFORE_DELETE_RULE}`
    : ` ${DEFAULT_WORKSPACE_RULE}`;

  return new Proxy(server, {
    get(target, prop, receiver): unknown {
      if (prop !== "registerTool") return Reflect.get(target, prop, receiver);

      return (name: string, config: any, rawHandler: any): any => {
        if (BLOCKED_TOOLS.has(name)) return undefined;

        const addendum =
          name === "gtm_guide" && allowDelete
            ? GUIDE_ADDENDUM_WITH_DELETE
            : RESULT_ADDENDA[name];
        const handler = addendum
          ? withAddendum(rawHandler, addendum)
          : rawHandler;

        // A tool without an input schema takes no action: nothing to guard.
        if (!config?.inputSchema)
          return (target as any).registerTool(name, config, handler);

        const actionSchema = narrowAction(
          name,
          config.inputSchema,
          allowDelete,
        );
        const inputSchema = allowDelete
          ? withConfirmName(name, actionSchema)
          : narrowChanges(actionSchema);
        const actionNarrowed =
          actionSchema.shape?.action !== config.inputSchema.shape?.action;
        let description = actionNarrowed
          ? `${cleanDescription(name, config.description ?? "", allowDelete)}${NOTICE}`
          : config.description;
        if (allowDelete && deleteDescription(name))
          description = `${description ?? ""}${deleteDescription(name)}`;
        if (isWriteTool(name)) description = `${description ?? ""}${rule}`;
        const safeConfig = { ...config, description, inputSchema };

        const safeHandler = async (
          args: Record<string, unknown>,
          extra: unknown,
        ): Promise<unknown> => {
          if (isActionBlocked(name, args?.action, allowDelete)) {
            return refusal(
              `Action '${String(args.action)}' on ${name} is disabled in the Adviso build. Ask the user to do it in the GTM UI.`,
            );
          }
          if (args && hasBlockedChange(args, allowDelete)) {
            return refusal(
              "Changes with status 'deleted' are disabled in the Adviso build. Ask the user to remove the element in the GTM UI.",
            );
          }
          const context = {
            auth: auth!,
            runtime: runtime!,
            signal: getSignal(extra),
          };
          if (guardDefault) {
            const refused = await checkDefaultWorkspaceWrite(
              name,
              args,
              context,
            );
            if (refused) return refused;
          }
          if (!allowDelete) return handler(args, extra);

          // Only workspace entity tools get here with 'remove': others are blocked above.
          if (args?.action === "remove")
            return guardedRemove(name, args, context);
          if (deletesInBatch(args)) {
            if (name !== "gtm_workspace" || args.action !== "bulkUpdate")
              return refusal(
                "Changes with status 'deleted' are only allowed in gtm_workspace 'bulkUpdate'.",
              );
            return guardedBulkUpdate(args, context, () => handler(args, extra));
          }
          return handler(args, extra);
        };

        return (target as any).registerTool(name, safeConfig, safeHandler);
      };
    },
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */
