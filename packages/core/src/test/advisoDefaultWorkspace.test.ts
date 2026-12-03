import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, McpHarness } from "./mcpHarness.js";
import { FetchCall, json, useGoogleApiStub } from "./googleApiStub.js";
import {
  ALLOW_DEFAULT_WORKSPACE_WRITES_ENV,
  clearDefaultWorkspaceCache,
  DEFAULT_WORKSPACE_REFUSAL,
  DEFAULT_WORKSPACE_RULE,
  isDefaultWorkspaceWritesAllowed,
  pickDefaultWorkspaceId,
} from "../adviso/defaultWorkspace.js";
import { ADVISO_INSTRUCTIONS } from "../adviso/instructions.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const api = useGoogleApiStub();
const CONTAINER = "accounts/1/containers/2";
const base = { accountId: "1", containerId: "2" };
const DEFAULT = "3";
const DEDICATED = "7";

let workspaces: { workspaceId: string; name: string }[];
let listFails: boolean;

const TAG = {
  ...base,
  workspaceId: DEFAULT,
  tagId: "13",
  name: "Orphan tag",
  type: "html",
  fingerprint: "fp-13",
  firingTriggerId: [],
};

function fakeGoogle(call: FetchCall): Response {
  const path = new URL(call.url).pathname.replace(/^\/tagmanager\/v2\//, "");
  if (path === CONTAINER && call.method === "GET")
    return json({ usageContext: ["web"] });
  if (path === `${CONTAINER}/workspaces` && call.method === "GET")
    return listFails
      ? json({ error: { code: 403, message: "forbidden" } }, 403)
      : json({ workspace: workspaces });
  const tag = path.match(/workspaces\/(\d+)\/tags\/13$/);
  if (tag && call.method === "GET")
    return json({ ...TAG, workspaceId: tag[1] });
  if (/workspaces\/\d+\/tags$/.test(path) && call.method === "GET")
    return json({ tag: [] });
  if (call.method === "DELETE") return new Response(null, { status: 204 });
  return json({});
}

const workspaceLists = (): FetchCall[] =>
  api.calls.filter(
    (c) => c.method === "GET" && c.url.endsWith(`${CONTAINER}/workspaces`),
  );
const writes = (): FetchCall[] => api.calls.filter((c) => c.method !== "GET");

let harness: McpHarness | undefined;

async function call(
  name: string,
  args: Record<string, unknown>,
  options: Parameters<typeof createHarness>[0] = {},
): Promise<any> {
  harness = await createHarness({
    allowDefaultWorkspaceWrites: false,
    ...options,
  });
  return harness.client
    .callTool({ name, arguments: args })
    .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
}

const textOf = (res: any): string =>
  (res.content as { text: string }[]).map((c) => c.text).join("\n");

const updateTag = (workspaceId: string): Record<string, unknown> => ({
  action: "update",
  ...base,
  workspaceId,
  tagId: "13",
  fingerprint: "fp-13",
  createOrUpdateConfig: { name: "Orphan tag", type: "html" },
});

beforeEach(() => {
  clearDefaultWorkspaceCache();
  listFails = false;
  workspaces = [
    { workspaceId: DEFAULT, name: "Default Workspace" },
    { workspaceId: DEDICATED, name: "Ajout balise GA4" },
  ];
  api.respond = fakeGoogle;
});

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("switch", () => {
  it("lifts the block only for the exact string 'true'", () => {
    expect(
      isDefaultWorkspaceWritesAllowed({
        [ALLOW_DEFAULT_WORKSPACE_WRITES_ENV]: "true",
      }),
    ).toBe(true);
    for (const v of [undefined, "", "false", "1", "TRUE"])
      expect(
        isDefaultWorkspaceWritesAllowed({
          [ALLOW_DEFAULT_WORKSPACE_WRITES_ENV]: v,
        }),
      ).toBe(false);
  });
});

describe("detection", () => {
  it("picks the workspace named Default Workspace", () => {
    expect(
      pickDefaultWorkspaceId([
        { workspaceId: "2", name: "Other" },
        { workspaceId: "9", name: "Default Workspace" },
      ]),
    ).toBe("9");
  });

  it("picks the lowest ID when it was renamed", () => {
    expect(
      pickDefaultWorkspaceId([
        { workspaceId: "12", name: "B" },
        { workspaceId: "4", name: "Espace principal" },
        { workspaceId: "30", name: "C" },
      ]),
    ).toBe("4");
  });
});

describe("writes in the Default Workspace", () => {
  it("refuses an update with the actionable message, without writing", async () => {
    const res = await call("gtm_tag", updateTag(DEFAULT));
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe(DEFAULT_WORKSPACE_REFUSAL);
    expect(writes()).toHaveLength(0);
  });

  it("lets the same update through in a dedicated workspace", async () => {
    const res = await call("gtm_tag", updateTag(DEDICATED));
    expect(res.isError).not.toBe(true);
    expect(writes()).toHaveLength(1);
    expect(writes()[0].url).toContain(`workspaces/${DEDICATED}/tags/13`);
  });

  it.each([
    ["gtm_tag", { action: "create", createOrUpdateConfig: { name: "x" } }],
    ["gtm_trigger", { action: "revert", triggerId: "5" }],
    ["gtm_variable", { action: "create", createOrUpdateConfig: { name: "x" } }],
    ["gtm_folder", { action: "create", createOrUpdateConfig: { name: "x" } }],
    ["gtm_built_in_variable", { action: "create", types: ["pageUrl"] }],
    ["gtm_gtag_config", { action: "create", createOrUpdateConfig: {} }],
    ["gtm_workspace", { action: "resolveConflict", changeStatus: "added" }],
    [
      "gtm_workspace",
      {
        action: "bulkUpdate",
        changes: [
          {
            changeStatus: "added",
            entity: {
              tag: { ...base, workspaceId: DEFAULT, tagId: "new_1", name: "x" },
            },
          },
        ],
      },
    ],
  ])("refuses %s %o", async (name, args) => {
    const res = await call(name, { ...base, workspaceId: DEFAULT, ...args });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("Default Workspace are blocked");
    expect(writes()).toHaveLength(0);
  });

  it("refuses a remove there too, before any deletion guard", async () => {
    const res = await call(
      "gtm_tag",
      {
        action: "remove",
        ...base,
        workspaceId: DEFAULT,
        tagId: "13",
        fingerprint: "fp-13",
        confirmName: "Orphan tag",
      },
      { allowWorkspaceDelete: true },
    );
    expect(textOf(res)).toBe(DEFAULT_WORKSPACE_REFUSAL);
    expect(api.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("detects a renamed Default Workspace by its lowest ID", async () => {
    workspaces = [
      { workspaceId: DEDICATED, name: "Ajout balise GA4" },
      { workspaceId: DEFAULT, name: "Espace principal" },
    ];
    const res = await call("gtm_tag", updateTag(DEFAULT));
    expect(textOf(res)).toBe(DEFAULT_WORKSPACE_REFUSAL);
  });

  it("lists the workspaces once per container, then uses the cache", async () => {
    await call("gtm_tag", updateTag(DEDICATED));
    await harness!.close();
    await call("gtm_tag", updateTag(DEFAULT));
    expect(workspaceLists()).toHaveLength(1);
  });

  it("refuses the write when the workspaces cannot be listed", async () => {
    listFails = true;
    const res = await call("gtm_tag", updateTag(DEDICATED));
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("could not list the workspaces");
    expect(writes()).toHaveLength(0);
  });

  it("lets every write through when the switch is on", async () => {
    const res = await call("gtm_tag", updateTag(DEFAULT), {
      allowDefaultWorkspaceWrites: true,
    });
    expect(res.isError).not.toBe(true);
    expect(workspaceLists()).toHaveLength(0);
    expect(writes()).toHaveLength(1);
  });
});

describe("reads in the Default Workspace", () => {
  it.each([
    ["gtm_tag", { action: "get", tagId: "13" }],
    ["gtm_tag", { action: "list" }],
    ["gtm_workspace", { action: "get" }],
    ["gtm_workspace", { action: "getStatus" }],
    ["gtm_workspace", { action: "quickPreview" }],
  ])("allows %s %o without listing workspaces", async (name, args) => {
    const res = await call(name, { ...base, workspaceId: DEFAULT, ...args });
    expect(textOf(res)).not.toContain("Default Workspace are blocked");
    expect(workspaceLists()).toHaveLength(0);
  });
});

describe("confirmName on deletion", () => {
  const remove = (extra: Record<string, unknown>): Record<string, unknown> => ({
    action: "remove",
    ...base,
    workspaceId: DEDICATED,
    tagId: "13",
    fingerprint: "fp-13",
    ...extra,
  });
  const deletes = (): FetchCall[] =>
    api.calls.filter((c) => c.method === "DELETE");

  it("refuses a remove without confirmName", async () => {
    const res = await call("gtm_tag", remove({}), {
      allowWorkspaceDelete: true,
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("'confirmName' is required");
    expect(deletes()).toHaveLength(0);
  });

  it("refuses a remove with a wrong name, without revealing the real one", async () => {
    const res = await call("gtm_tag", remove({ confirmName: "Other tag" }), {
      allowWorkspaceDelete: true,
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("does not match");
    expect(textOf(res)).not.toContain("Orphan tag");
    expect(deletes()).toHaveLength(0);
  });

  it("deletes when confirmName matches", async () => {
    const res = await call("gtm_tag", remove({ confirmName: "Orphan tag" }), {
      allowWorkspaceDelete: true,
    });
    expect(res.isError).not.toBe(true);
    expect(deletes()).toHaveLength(1);
  });

  it("refuses a bulkUpdate 'deleted' entry without or with a wrong confirmName", async () => {
    for (const confirmName of [undefined, "Other tag"]) {
      const res = await call(
        "gtm_workspace",
        {
          action: "bulkUpdate",
          ...base,
          workspaceId: DEDICATED,
          changes: [
            {
              changeStatus: "deleted",
              ...(confirmName ? { confirmName } : {}),
              entity: {
                tag: {
                  ...base,
                  workspaceId: DEDICATED,
                  tagId: "13",
                  fingerprint: "fp-13",
                },
              },
            },
          ],
        },
        { allowWorkspaceDelete: true },
      );
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("confirmName");
      await harness!.close();
      harness = undefined;
    }
    expect(api.calls.filter((c) => c.url.includes("bulk_update"))).toHaveLength(
      0,
    );
  });
});

describe("the rule is visible to the agent", () => {
  it("is in the server instructions", () => {
    expect(ADVISO_INSTRUCTIONS).toContain(
      "Never write in the Default Workspace: create a dedicated workspace per change. Before deleting, confirm each entity with the user by name.",
    );
  });

  it("is in the description of every write tool, and only there", async () => {
    harness = await createHarness({ allowWorkspaceDelete: true });
    const { tools } = await harness.client.listTools();
    const writeTools = [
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
      "gtm_workspace",
    ];
    for (const t of tools) {
      const has = (t.description ?? "").includes(DEFAULT_WORKSPACE_RULE);
      expect(has, t.name).toBe(writeTools.includes(t.name));
    }
    const tag = tools.find((t) => t.name === "gtm_tag") as any;
    expect(tag.description).toContain("confirm each entity with the user");
    expect(tag.inputSchema.properties.confirmName).toBeDefined();
  });
});
