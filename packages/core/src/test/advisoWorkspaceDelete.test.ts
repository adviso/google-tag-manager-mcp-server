import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Tool } from "@modelcontextprotocol/server";
import { createHarness, McpHarness } from "./mcpHarness.js";
import { FetchCall, json, useGoogleApiStub } from "./googleApiStub.js";
import {
  ALLOW_WORKSPACE_DELETE_ENV,
  isWorkspaceDeleteEnabled,
} from "../adviso/workspaceDelete.js";
import {
  GUIDE_ADDENDUM_WITH_DELETE,
  isActionBlocked,
} from "../adviso/safetyPolicy.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const api = useGoogleApiStub();
const WS = "accounts/1/containers/2/workspaces/3";
const ids = { accountId: "1", containerId: "2", workspaceId: "3" };

/** In-memory workspace answered by the stubbed Google API. */
interface FakeWorkspace {
  usageContext: string[];
  tags: any[];
  triggers: any[];
  variables: any[];
  builtIns: any[];
  folders: any[];
  templates: any[];
  clients: any[];
  transformations: any[];
}

let ws: FakeWorkspace;

const COLLECTIONS: Record<string, [keyof FakeWorkspace, string, string]> = {
  tags: ["tags", "tag", "tagId"],
  triggers: ["triggers", "trigger", "triggerId"],
  variables: ["variables", "variable", "variableId"],
  folders: ["folders", "folder", "folderId"],
  templates: ["templates", "template", "templateId"],
  clients: ["clients", "client", "clientId"],
  transformations: ["transformations", "transformation", "transformationId"],
  built_in_variables: ["builtIns", "builtInVariable", "type"],
};

function fakeGoogle(call: FetchCall): Response {
  const url = new URL(call.url);
  const path = url.pathname.replace(/^\/tagmanager\/v2\//, "");
  if (path === "accounts/1/containers/2" && call.method === "GET")
    return json({ usageContext: ws.usageContext });
  if (path === `${WS}/bulk_update`) return json({ changes: [] });
  const rest = path.startsWith(`${WS}/`) ? path.slice(WS.length + 1) : "";
  const [collection, id] = rest.split("/");
  const spec = COLLECTIONS[collection];
  if (!spec) return json({ error: { code: 404, message: "not found" } }, 404);
  const [key, field, idField] = spec;
  const list = ws[key] as any[];
  if (call.method === "GET" && !id) return json({ [field]: list });
  if (call.method === "GET") {
    const found = list.find((e) => String(e[idField]) === id);
    return found
      ? json(found)
      : json({ error: { code: 404, message: "not found" } }, 404);
  }
  if (call.method === "DELETE") return new Response(null, { status: 204 });
  return json({});
}

const deletes = (): FetchCall[] =>
  api.calls.filter((c) => c.method === "DELETE");
const bulkUpdates = (): FetchCall[] =>
  api.calls.filter((c) => c.url.includes("bulk_update"));

function freshWorkspace(): FakeWorkspace {
  return {
    usageContext: ["web"],
    tags: [
      {
        ...ids,
        tagId: "10",
        name: "GA4 - Event - purchase",
        type: "gaawe",
        fingerprint: "fp-tag-10",
        firingTriggerId: ["20"],
        blockingTriggerId: ["21"],
        parameter: [
          { type: "template", key: "eventName", value: "{{DLV - event}}" },
        ],
        parentFolderId: "40",
      },
      {
        ...ids,
        tagId: "11",
        name: "Consent - Setup",
        type: "html",
        fingerprint: "fp-tag-11",
        firingTriggerId: [],
      },
      {
        ...ids,
        tagId: "12",
        name: "Main tag with setup",
        type: "cvt_2_70",
        fingerprint: "fp-tag-12",
        firingTriggerId: ["22"],
        setupTag: [{ tagName: "Consent - Setup" }],
      },
      {
        ...ids,
        tagId: "13",
        name: "Orphan tag",
        type: "html",
        fingerprint: "fp-tag-13",
        firingTriggerId: ["23"],
      },
    ],
    triggers: [
      {
        ...ids,
        triggerId: "20",
        name: "CE - purchase",
        type: "customEvent",
        fingerprint: "fp-trg-20",
      },
      {
        ...ids,
        triggerId: "21",
        name: "Block - internal",
        type: "customEvent",
        fingerprint: "fp-trg-21",
      },
      {
        ...ids,
        triggerId: "22",
        name: "All Pages",
        type: "pageview",
        fingerprint: "fp-trg-22",
      },
      {
        ...ids,
        triggerId: "23",
        name: "Only orphan",
        type: "pageview",
        fingerprint: "fp-trg-23",
      },
      {
        ...ids,
        triggerId: "24",
        name: "Unused",
        type: "pageview",
        fingerprint: "fp-trg-24",
      },
      {
        ...ids,
        triggerId: "25",
        name: "Group - checkout",
        type: "triggerGroup",
        fingerprint: "fp-trg-25",
        parameter: [
          {
            type: "list",
            key: "triggerIds",
            list: [{ type: "triggerReference", value: "26" }],
          },
        ],
      },
      {
        ...ids,
        triggerId: "26",
        name: "In a group",
        type: "pageview",
        fingerprint: "fp-trg-26",
      },
    ],
    variables: [
      {
        ...ids,
        variableId: "30",
        name: "DLV - event",
        type: "v",
        fingerprint: "fp-var-30",
      },
      {
        ...ids,
        variableId: "31",
        name: "Self ref",
        type: "jsm",
        fingerprint: "fp-var-31",
        parameter: [
          { type: "template", key: "javascript", value: "{{Self ref}}" },
        ],
      },
    ],
    builtIns: [
      { ...ids, type: "pageUrl", name: "Page URL" },
      { ...ids, type: "clickText", name: "Click Text" },
    ],
    folders: [
      { ...ids, folderId: "40", name: "GA4", fingerprint: "fp-fld-40" },
      { ...ids, folderId: "41", name: "Empty", fingerprint: "fp-fld-41" },
    ],
    templates: [
      {
        ...ids,
        templateId: "70",
        name: "Vendor template",
        fingerprint: "fp-tpl-70",
      },
      {
        ...ids,
        templateId: "71",
        name: "Unused template",
        fingerprint: "fp-tpl-71",
      },
    ],
    clients: [],
    transformations: [],
  };
}

beforeEach(() => {
  ws = freshWorkspace();
  api.respond = fakeGoogle;
});

const TOOL_COLLECTION: Record<string, string> = {
  gtm_tag: "tags",
  gtm_trigger: "triggers",
  gtm_variable: "variables",
  gtm_folder: "folders",
  gtm_template: "templates",
  gtm_client: "clients",
  gtm_transformation: "transformations",
  gtm_zone: "zones",
};
const BULK_COLLECTION: Record<string, string> = {
  tag: "tags",
  trigger: "triggers",
  variable: "variables",
  folder: "folders",
  customTemplate: "templates",
  client: "clients",
  transformation: "transformations",
  builtInVariable: "built_in_variables",
};

/** Current name of an entity of the fake workspace, if any. */
function nameIn(collection: string, id: unknown): string | undefined {
  const spec = COLLECTIONS[collection];
  if (!spec) return undefined;
  const [key, , idField] = spec;
  return (ws[key] as any[]).find((e) => String(e[idField]) === String(id))
    ?.name;
}

/**
 * These tests are about other guards: give 'remove' and 'deleted' changes the
 * entity's real name unless the test sets 'confirmName' itself.
 */
function withConfirmName(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (args.action === "remove" && !("confirmName" in args)) {
    if (name === "gtm_built_in_variable")
      return {
        ...args,
        confirmName: ((args.types as string[]) ?? []).map(
          (t) => nameIn("built_in_variables", t) ?? t,
        ),
      };
    const collection = TOOL_COLLECTION[name];
    const idField = collection && COLLECTIONS[collection]?.[2];
    const found = idField && nameIn(collection, args[idField]);
    return found ? { ...args, confirmName: found } : args;
  }
  if (args.action === "bulkUpdate" && Array.isArray(args.changes))
    return {
      ...args,
      changes: (args.changes as any[]).map((c) => {
        if (c?.changeStatus !== "deleted" || "confirmName" in c) return c;
        const key = Object.keys(c.entity ?? {})[0];
        const collection = BULK_COLLECTION[key];
        const idField = collection && COLLECTIONS[collection]?.[2];
        const found = idField && nameIn(collection, c.entity[key][idField]);
        return found ? { ...c, confirmName: found } : c;
      }),
    };
  return args;
}

async function harnessWith(allow: boolean): Promise<{
  harness: McpHarness;
  tools: Tool[];
  call: (name: string, args: Record<string, unknown>) => Promise<any>;
}> {
  const harness = await createHarness({ allowWorkspaceDelete: allow });
  const { tools } = await harness.client.listTools();
  const call = (name: string, args: Record<string, unknown>): Promise<any> =>
    harness.client
      .callTool({ name, arguments: withConfirmName(name, args) })
      .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
  return { harness, tools, call };
}

const textOf = (res: any): string =>
  (res.content as { text: string }[]).map((c) => c.text).join("\n");

describe("switch", () => {
  it("is on only for the exact string 'true'", () => {
    expect(
      isWorkspaceDeleteEnabled({ [ALLOW_WORKSPACE_DELETE_ENV]: "true" }),
    ).toBe(true);
    for (const v of [undefined, "", "false", "1", "TRUE", "yes"])
      expect(
        isWorkspaceDeleteEnabled({ [ALLOW_WORKSPACE_DELETE_ENV]: v }),
      ).toBe(false);
    expect(isWorkspaceDeleteEnabled(undefined)).toBe(false);
  });
});

describe("workspace deletion switched off (default)", () => {
  let h: Awaited<ReturnType<typeof harnessWith>>;
  beforeAll(async () => {
    h = await harnessWith(false);
  });
  afterAll(async () => h.harness.close());

  it("does not offer 'remove' and refuses it with the current message", async () => {
    const tag = h.tools.find((t) => t.name === "gtm_tag") as any;
    expect(tag.inputSchema.properties.action.enum).not.toContain("remove");

    const res = await h.call("gtm_tag", {
      action: "remove",
      ...ids,
      tagId: "13",
      fingerprint: "fp-tag-13",
    });
    // Rejected by the narrowed schema first, as before this feature.
    expect(res.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
    // The runtime guard behind it keeps the current message.
    expect(isActionBlocked("gtm_tag", "remove")).toBe(true);
    expect(isActionBlocked("gtm_tag", "remove", true)).toBe(false);
    expect(isActionBlocked("gtm_container", "remove", true)).toBe(true);
    expect(isActionBlocked("gtm_workspace", "remove", true)).toBe(true);
  });

  it("refuses 'deleted' in bulkUpdate", async () => {
    const res = await h.call("gtm_workspace", {
      action: "bulkUpdate",
      ...ids,
      changes: [
        {
          changeStatus: "deleted",
          entity: { tag: { ...ids, tagId: "13", fingerprint: "fp-tag-13" } },
        },
      ],
    });
    expect(res.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });
});

describe("workspace deletion switched on", () => {
  let h: Awaited<ReturnType<typeof harnessWith>>;
  beforeAll(async () => {
    h = await harnessWith(true);
  });
  afterAll(async () => h.harness.close());

  const tool = (name: string): any => h.tools.find((t) => t.name === name);

  describe("schemas and descriptions", () => {
    it.each([
      "gtm_tag",
      "gtm_trigger",
      "gtm_variable",
      "gtm_folder",
      "gtm_template",
      "gtm_client",
      "gtm_transformation",
      "gtm_zone",
      "gtm_built_in_variable",
    ])("offers 'remove' on %s, described as workspace only", (name) => {
      expect(tool(name).inputSchema.properties.action.enum).toContain("remove");
      expect(tool(name).description).toContain("workspace only");
      expect(tool(name).description).toContain("revert");
    });

    it("still hides deletion of accounts, containers, workspaces, versions and environments", () => {
      for (const name of [
        "gtm_account",
        "gtm_container",
        "gtm_workspace",
        "gtm_version",
        "gtm_environment",
        "gtm_gtag_config",
      ]) {
        const values: string[] =
          tool(name)?.inputSchema.properties.action.enum ?? [];
        for (const bad of [
          "remove",
          "delete",
          "undelete",
          "publish",
          "createVersion",
        ])
          expect(values, `${name} exposes '${bad}'`).not.toContain(bad);
      }
    });

    it("offers 'deleted' in bulkUpdate and describes it", () => {
      const ws = tool("gtm_workspace");
      expect(
        ws.inputSchema.properties.changes.items.properties.changeStatus.enum,
      ).toEqual(["added", "updated", "deleted"]);
      expect(ws.description).toContain(
        "'deleted' deletes the entity in the workspace only",
      );
    });

    it("updates the guide addendum", async () => {
      const res = await h.call("gtm_guide", { topic: "safeEditing" });
      expect(res.content.at(-1).text).toBe(GUIDE_ADDENDUM_WITH_DELETE);
    });
  });

  describe("still blocked", () => {
    it.each([
      ["gtm_container", { action: "remove", accountId: "1", containerId: "2" }],
      ["gtm_workspace", { action: "remove", ...ids }],
      [
        "gtm_version",
        {
          action: "delete",
          accountId: "1",
          containerId: "2",
          containerVersionId: "5",
        },
      ],
      [
        "gtm_version",
        {
          action: "publish",
          accountId: "1",
          containerId: "2",
          containerVersionId: "5",
          fingerprint: "x",
        },
      ],
      [
        "gtm_environment",
        {
          action: "remove",
          accountId: "1",
          containerId: "2",
          environmentId: "6",
        },
      ],
      ["gtm_workspace", { action: "createVersion", ...ids }],
    ])("%s %o", async (name, args) => {
      const res = await h.call(name, args);
      expect(res.isError).toBe(true);
      expect(api.calls).toHaveLength(0);
    });

    it("refuses 'deleted' in resolveConflict", async () => {
      const res = await h.call("gtm_workspace", {
        action: "resolveConflict",
        ...ids,
        fingerprint: "x",
        changeStatus: "deleted",
        entity: { tag: { ...ids, tagId: "13" } },
      });
      expect(res.isError).toBe(true);
      expect(api.calls).toHaveLength(0);
    });
  });

  describe("guard: explicit workspace", () => {
    it("refuses a workspaceId that is not a plain numeric ID", async () => {
      for (const workspaceId of ["", "3/../../versions/5", "live"]) {
        const res = await h.call("gtm_tag", {
          action: "remove",
          ...ids,
          workspaceId,
          tagId: "13",
          fingerprint: "fp-tag-13",
        });
        expect(res.isError).toBe(true);
        expect(textOf(res)).toContain("workspaceId");
      }
      expect(api.calls).toHaveLength(0);
    });
  });

  describe("guard: fingerprint", () => {
    it("requires a fingerprint before calling Google", async () => {
      const res = await h.call("gtm_tag", {
        action: "remove",
        ...ids,
        tagId: "13",
      });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("'fingerprint' is required");
      expect(api.calls).toHaveLength(0);
    });

    it("refuses a stale fingerprint and does not delete", async () => {
      const res = await h.call("gtm_tag", {
        action: "remove",
        ...ids,
        tagId: "13",
        fingerprint: "old",
      });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("fingerprint does not match");
      expect(textOf(res)).toContain('tag "Orphan tag"');
      expect(deletes()).toHaveLength(0);
    });
  });

  describe("success", () => {
    it("deletes an unused tag in the workspace and returns its full JSON", async () => {
      const res = await h.call("gtm_tag", {
        action: "remove",
        ...ids,
        tagId: "13",
        fingerprint: "fp-tag-13",
      });
      expect(res.isError).not.toBe(true);
      const body = JSON.parse(textOf(res));
      expect(body.success).toBe(true);
      expect(body.message).toContain("workspace only");
      expect(body.deleted).toEqual(ws.tags[3]);

      expect(deletes().map((c) => new URL(c.url).pathname)).toEqual([
        `/tagmanager/v2/${WS}/tags/13`,
      ]);
      // The DELETE is the last request: every check ran before it.
      expect(api.calls.at(-1)!.method).toBe("DELETE");
    });

    it.each([
      [
        "gtm_trigger",
        { triggerId: "24", fingerprint: "fp-trg-24" },
        "triggers/24",
      ],
      [
        "gtm_variable",
        { variableId: "31", fingerprint: "fp-var-31" },
        "variables/31",
      ],
      [
        "gtm_folder",
        { folderId: "41", fingerprint: "fp-fld-41" },
        "folders/41",
      ],
      [
        "gtm_template",
        { templateId: "71", fingerprint: "fp-tpl-71" },
        "templates/71",
      ],
    ])(
      "deletes with %s when nothing depends on it",
      async (name, extra, path) => {
        const res = await h.call(name, { action: "remove", ...ids, ...extra });
        expect(res.isError, textOf(res)).not.toBe(true);
        expect(deletes().map((c) => new URL(c.url).pathname)).toEqual([
          `/tagmanager/v2/${WS}/${path}`,
        ]);
      },
    );

    it("disables an unreferenced built-in variable", async () => {
      const res = await h.call("gtm_built_in_variable", {
        action: "remove",
        ...ids,
        types: ["clickText"],
      });
      expect(res.isError, textOf(res)).not.toBe(true);
      expect(JSON.parse(textOf(res)).deleted).toEqual([ws.builtIns[1]]);
      const [del] = deletes();
      expect(new URL(del.url).searchParams.getAll("type")).toEqual([
        "clickText",
      ]);
    });
  });

  describe("guard: dependencies", () => {
    it("refuses a trigger still used as firing trigger, naming the tag", async () => {
      const res = await h.call("gtm_trigger", {
        action: "remove",
        ...ids,
        triggerId: "20",
        fingerprint: "fp-trg-20",
      });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain('trigger "CE - purchase" is still used by');
      expect(textOf(res)).toContain(
        'tag "GA4 - Event - purchase" (firing trigger)',
      );
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a trigger still used as blocking trigger", async () => {
      const res = await h.call("gtm_trigger", {
        action: "remove",
        ...ids,
        triggerId: "21",
        fingerprint: "fp-trg-21",
      });
      expect(textOf(res)).toContain(
        'tag "GA4 - Event - purchase" (blocking trigger)',
      );
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a trigger that is part of a trigger group", async () => {
      const res = await h.call("gtm_trigger", {
        action: "remove",
        ...ids,
        triggerId: "26",
        fingerprint: "fp-trg-26",
      });
      expect(textOf(res)).toContain(
        'trigger "Group - checkout" (trigger group)',
      );
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a variable referenced as {{Name}}", async () => {
      ws.triggers[2].filter = [
        {
          type: "equals",
          parameter: [
            { type: "template", key: "arg0", value: "{{DLV - event}}" },
          ],
        },
      ];
      ws.variables.push({
        ...ids,
        variableId: "32",
        name: "Lookup",
        type: "smm",
        parameter: [
          { type: "template", key: "input", value: "{{DLV - event}}" },
        ],
      });
      const res = await h.call("gtm_variable", {
        action: "remove",
        ...ids,
        variableId: "30",
        fingerprint: "fp-var-30",
      });
      expect(res.isError).toBe(true);
      for (const dep of [
        'tag "GA4 - Event - purchase"',
        'trigger "All Pages"',
        'variable "Lookup"',
      ])
        expect(textOf(res)).toContain(dep);
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a built-in variable that is still referenced", async () => {
      ws.tags[3].parameter = [
        { type: "template", key: "html", value: "<p>{{Page URL}}</p>" },
      ];
      const res = await h.call("gtm_built_in_variable", {
        action: "remove",
        ...ids,
        types: ["pageUrl"],
      });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain(
        'built-in variable "Page URL" is still used by: tag "Orphan tag"',
      );
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a tag used as setup tag", async () => {
      const res = await h.call("gtm_tag", {
        action: "remove",
        ...ids,
        tagId: "11",
        fingerprint: "fp-tag-11",
      });
      expect(textOf(res)).toContain('tag "Main tag with setup" (setup tag)');
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a tag used as teardown tag", async () => {
      ws.tags[2].teardownTag = [{ tagName: "Orphan tag" }];
      const res = await h.call("gtm_tag", {
        action: "remove",
        ...ids,
        tagId: "13",
        fingerprint: "fp-tag-13",
      });
      expect(textOf(res)).toContain('tag "Main tag with setup" (teardown tag)');
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a template still used by a tag or a variable", async () => {
      ws.variables.push({
        ...ids,
        variableId: "33",
        name: "From template",
        type: "cvt_2_70",
      });
      const res = await h.call("gtm_template", {
        action: "remove",
        ...ids,
        templateId: "70",
        fingerprint: "fp-tpl-70",
      });
      expect(textOf(res)).toContain('tag "Main tag with setup"');
      expect(textOf(res)).toContain('variable "From template"');
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a template still used by a client in a server container", async () => {
      ws.usageContext = ["server"];
      ws.clients.push({
        ...ids,
        clientId: "80",
        name: "Custom client",
        type: "cvt_2_71",
      });
      const res = await h.call("gtm_template", {
        action: "remove",
        ...ids,
        templateId: "71",
        fingerprint: "fp-tpl-71",
      });
      expect(textOf(res)).toContain('client "Custom client"');
      expect(deletes()).toHaveLength(0);
    });

    it("refuses a folder that is not empty", async () => {
      const res = await h.call("gtm_folder", {
        action: "remove",
        ...ids,
        folderId: "40",
        fingerprint: "fp-fld-40",
      });
      expect(textOf(res)).toContain('folder "GA4" is not empty');
      expect(textOf(res)).toContain('tag "GA4 - Event - purchase"');
      expect(deletes()).toHaveLength(0);
    });
  });

  describe("bulkUpdate", () => {
    const bulk = (changes: unknown[]): Promise<any> =>
      h.call("gtm_workspace", { action: "bulkUpdate", ...ids, changes });

    it("allows deleting a tag and the trigger only it uses together", async () => {
      const res = await bulk([
        {
          changeStatus: "deleted",
          entity: { tag: { ...ids, tagId: "13", fingerprint: "fp-tag-13" } },
        },
        {
          changeStatus: "deleted",
          entity: {
            trigger: { ...ids, triggerId: "23", fingerprint: "fp-trg-23" },
          },
        },
      ]);
      expect(res.isError, textOf(res)).not.toBe(true);
      expect(bulkUpdates()).toHaveLength(1);
      expect(textOf(res)).toContain('"name": "Orphan tag"');
      expect(textOf(res)).toContain('"name": "Only orphan"');
      expect(textOf(res)).toContain("workspace only");
    });

    it("allows deleting a trigger when the same batch updates its tag to stop using it", async () => {
      const res = await bulk([
        {
          changeStatus: "updated",
          entity: { tag: { ...ws.tags[3], firingTriggerId: ["22"] } },
        },
        {
          changeStatus: "deleted",
          entity: {
            trigger: { ...ids, triggerId: "23", fingerprint: "fp-trg-23" },
          },
        },
      ]);
      expect(res.isError, textOf(res)).not.toBe(true);
      expect(bulkUpdates()).toHaveLength(1);
    });

    it("refuses deleting a trigger that a tag kept in the batch still uses", async () => {
      const res = await bulk([
        {
          changeStatus: "deleted",
          entity: {
            trigger: { ...ids, triggerId: "23", fingerprint: "fp-trg-23" },
          },
        },
      ]);
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain('tag "Orphan tag" (firing trigger)');
      expect(bulkUpdates()).toHaveLength(0);
    });

    it("refuses when a tag added in the batch uses the deleted trigger", async () => {
      const res = await bulk([
        {
          changeStatus: "added",
          entity: {
            tag: {
              ...ids,
              tagId: "new_1",
              name: "New tag",
              type: "html",
              firingTriggerId: ["24"],
            },
          },
        },
        {
          changeStatus: "deleted",
          entity: {
            trigger: { ...ids, triggerId: "24", fingerprint: "fp-trg-24" },
          },
        },
      ]);
      expect(textOf(res)).toContain('tag "New tag"');
      expect(bulkUpdates()).toHaveLength(0);
    });

    it("refuses a deleted entry without fingerprint, or with a stale one", async () => {
      let res = await bulk([
        { changeStatus: "deleted", entity: { tag: { ...ids, tagId: "13" } } },
      ]);
      expect(textOf(res)).toContain("fingerprint");
      res = await bulk([
        {
          changeStatus: "deleted",
          entity: { tag: { ...ids, tagId: "13", fingerprint: "old" } },
        },
      ]);
      expect(textOf(res)).toContain("fingerprint does not match");
      expect(bulkUpdates()).toHaveLength(0);
    });

    it("refuses a deleted entry for another workspace", async () => {
      const res = await bulk([
        {
          changeStatus: "deleted",
          entity: {
            tag: {
              ...ids,
              workspaceId: "9",
              tagId: "13",
              fingerprint: "fp-tag-13",
            },
          },
        },
      ]);
      expect(res.isError).toBe(true);
      expect(api.calls).toHaveLength(0);
    });

    it("refuses deleting a Google tag config", async () => {
      const res = await bulk([
        {
          changeStatus: "deleted",
          entity: {
            gtagConfig: { ...ids, gtagConfigId: "1", fingerprint: "x" },
          },
        },
      ]);
      expect(res.isError).toBe(true);
      expect(api.calls).toHaveLength(0);
    });

    it("leaves batches without deletions unchanged", async () => {
      const res = await bulk([
        { changeStatus: "updated", entity: { tag: ws.tags[3] } },
      ]);
      expect(res.isError).not.toBe(true);
      expect(api.calls.map((c) => c.url)).toEqual([
        expect.stringContaining("bulk_update"),
      ]);
    });
  });
});
