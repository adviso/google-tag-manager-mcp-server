import { McpServer } from "@modelcontextprotocol/server";
import type { GtmRuntime } from "../utils/createGtmRuntime.js";

/** Called on every tool invocation: implementations cache and refresh internally. */
export interface GtmAuthProvider {
  getAccessToken(): Promise<string>;
}

export type GtmToolContext = {
  auth: GtmAuthProvider;
  runtime?: GtmRuntime;
  /**
   * Adviso: allows 'remove' of workspace entities and 'deleted' in bulkUpdate,
   * with guards. Hosts set it from GTM_MCP_ALLOW_WORKSPACE_DELETE. Off by default.
   */
  allowWorkspaceDelete?: boolean;
  /**
   * Adviso: allows writes to the Default Workspace, which are refused
   * otherwise. Hosts set it from GTM_MCP_ALLOW_DEFAULT_WORKSPACE_WRITES.
   */
  allowDefaultWorkspaceWrites?: boolean;
};

export type GtmToolRegistration = (
  server: McpServer,
  context: GtmToolContext,
) => void;
