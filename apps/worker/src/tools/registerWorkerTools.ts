import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type GtmAuthProvider,
  isDefaultWorkspaceWritesAllowed,
  isWorkspaceDeleteEnabled,
  registerGtmTools,
  withAdvisoInstructions,
} from "google-tag-manager-mcp-core";
import { createHostedGtmRuntime } from "../createHostedGtmRuntime";
import { McpAgentPropsModel } from "../models/McpAgentModel";
import {
  hostNoticeInstructions,
  showsHostNotice,
  withHostNotice,
} from "../utils/hostNotice";
import { removeMCPServerData } from "./removeMCPServerData";

/**
 * Constructor options for the `McpServer` of either route (`/mcp` and `/sse`):
 * always the Adviso communication convention, plus the notice on the old host.
 */
export function hostNoticeServerOptions(env: Env): { instructions: string } {
  return {
    instructions: withAdvisoInstructions(
      showsHostNotice(env) ? hostNoticeInstructions() : undefined,
    ),
  };
}

/**
 * Registers everything the worker serves, the same way for `/mcp` and `/sse`,
 * so the old-host behavior (notice wrapper, no Google revoke on sign-out)
 * can't be set up on one route and missed on the other.
 */
export function registerWorkerTools(
  server: McpServer,
  env: Env,
  {
    auth,
    props,
    oauth,
  }: {
    auth: GtmAuthProvider;
    props: McpAgentPropsModel;
    oauth: OAuthHelpers;
  },
): void {
  const oldHost = showsHostNotice(env);
  const target = oldHost ? withHostNotice(server) : server;

  const runtime = createHostedGtmRuntime(env, props);
  registerGtmTools(target, {
    auth,
    runtime,
    // Adviso: guarded deletion inside workspaces, a var so it can be turned
    // off without a code change.
    allowWorkspaceDelete: isWorkspaceDeleteEnabled(
      env as unknown as Record<string, string | undefined>,
    ),
    // Adviso: Default Workspace writes refused unless the var is "true".
    allowDefaultWorkspaceWrites: isDefaultWorkspaceWritesAllowed(
      env as unknown as Record<string, string | undefined>,
    ),
  });
  removeMCPServerData(target, {
    props,
    oauth,
    oldHost,
    clearSnapshots: (): Promise<void> => runtime.clear(),
  });
}
