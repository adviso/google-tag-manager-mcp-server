import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, McpHarness } from "./mcpHarness.js";
import { getTagManagerClient, TagManagerClient } from "../utils/index.js";
import { GtmAuthProvider } from "../types/index.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Real Google Tag Manager API, on a TEST container only. Skipped unless:
 *   GTM_IT_ACCESS_TOKEN  OAuth access token with tagmanager.edit.containers
 *   GTM_IT_ACCOUNT_ID    account of the test container
 *   GTM_IT_CONTAINER_ID  test container; its name must contain "test",
 *                        "sandbox" or "qa", so a client container is refused
 * The test works in a workspace it creates and deletes at the end. It never
 * creates a version or publishes.
 *
 *   GTM_IT_ACCESS_TOKEN=$(gcloud auth print-access-token) \
 *   GTM_IT_ACCOUNT_ID=... GTM_IT_CONTAINER_ID=... \
 *   npx vitest run src/test/advisoWorkspaceDelete.integration.test.ts
 */
const token = process.env.GTM_IT_ACCESS_TOKEN;
const accountId = process.env.GTM_IT_ACCOUNT_ID;
const containerId = process.env.GTM_IT_CONTAINER_ID;
const enabled = Boolean(token && accountId && containerId);

describe.skipIf(!enabled)("workspace deletion on a real test container", () => {
  const auth: GtmAuthProvider = { getAccessToken: async () => token! };
  const containerPath = `accounts/${accountId}/containers/${containerId}`;
  let gtm: TagManagerClient;
  let harness: McpHarness;
  let workspaceId: string;
  let liveBefore:
    | { containerVersionId?: string | null; fingerprint?: string | null }
    | undefined;

  const call = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<any> => {
    const res: any = await harness.client
      .callTool({ name, arguments: { accountId, containerId, ...args } })
      .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }));
    return {
      ...res,
      text: (res.content as { text: string }[]).map((c) => c.text).join("\n"),
    };
  };

  async function live(): Promise<typeof liveBefore> {
    try {
      const res = await gtm.accounts.containers.versions.live({
        parent: containerPath,
      });
      return {
        containerVersionId: res.data.containerVersionId,
        fingerprint: res.data.fingerprint,
      };
    } catch {
      return undefined; // never published
    }
  }

  beforeAll(async () => {
    gtm = await getTagManagerClient(auth);
    const container = await gtm.accounts.containers.get({
      path: containerPath,
    });
    if (!/test|sandbox|qa/i.test(container.data.name ?? ""))
      throw new Error(
        `Refusing to run on container "${container.data.name}": its name must contain test, sandbox or qa.`,
      );
    liveBefore = await live();
    const ws = await gtm.accounts.containers.workspaces.create({
      parent: containerPath,
      requestBody: {
        name: `MCP IT delete ${new Date().toISOString()}`,
        description:
          "Created by advisoWorkspaceDelete.integration.test.ts; deleted at the end.",
      },
    });
    workspaceId = ws.data.workspaceId!;
    harness = await createHarness({ auth, allowWorkspaceDelete: true });
  }, 60_000);

  afterAll(async () => {
    await harness?.close();
    if (workspaceId)
      await gtm.accounts.containers.workspaces.delete({
        path: `${containerPath}/workspaces/${workspaceId}`,
      });
  }, 60_000);

  it("refuses a used trigger, a stale fingerprint, then deletes the tag", async () => {
    const trigger = JSON.parse(
      (
        await call("gtm_trigger", {
          action: "create",
          workspaceId,
          createOrUpdateConfig: { name: "IT - trigger", type: "pageview" },
        })
      ).text,
    );
    const tag = JSON.parse(
      (
        await call("gtm_tag", {
          action: "create",
          workspaceId,
          createOrUpdateConfig: {
            name: "IT - tag",
            type: "html",
            parameter: [
              { type: "template", key: "html", value: "<script></script>" },
            ],
            firingTriggerId: [trigger.triggerId],
          },
        })
      ).text,
    );

    const used = await call("gtm_trigger", {
      action: "remove",
      workspaceId,
      triggerId: trigger.triggerId,
      fingerprint: trigger.fingerprint,
    });
    expect(used.isError).toBe(true);
    expect(used.text).toContain('tag "IT - tag"');

    const stale = await call("gtm_tag", {
      action: "remove",
      workspaceId,
      tagId: tag.tagId,
      fingerprint: "0",
    });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("fingerprint does not match");

    const done = await call("gtm_tag", {
      action: "remove",
      workspaceId,
      tagId: tag.tagId,
      fingerprint: tag.fingerprint,
    });
    expect(done.isError, done.text).not.toBe(true);
    expect(JSON.parse(done.text).deleted.name).toBe("IT - tag");

    const gone = await call("gtm_tag", {
      action: "get",
      workspaceId,
      tagId: tag.tagId,
    });
    expect(gone.isError).toBe(true);
  }, 120_000);

  it("deletes a tag from the base version, lists it as deleted, and revert restores it", async () => {
    const tags = await gtm.accounts.containers.workspaces.tags.list({
      parent: `${containerPath}/workspaces/${workspaceId}`,
    });
    const all = tags.data.tag ?? [];
    const candidate = all.find(
      (t) =>
        !all.some((o) =>
          [...(o.setupTag ?? []), ...(o.teardownTag ?? [])].some(
            (s) => s.tagName === t.name,
          ),
        ),
    );
    if (!candidate) {
      console.warn(
        "No tag in the test container's base version: getStatus/revert part skipped.",
      );
      return;
    }

    const res = await call("gtm_tag", {
      action: "remove",
      workspaceId,
      tagId: candidate.tagId,
      fingerprint: candidate.fingerprint,
    });
    expect(res.isError, res.text).not.toBe(true);

    const status = JSON.parse(
      (await call("gtm_workspace", { action: "getStatus", workspaceId })).text,
    );
    expect(status.workspaceChange).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          changeStatus: "deleted",
          tag: expect.objectContaining({ tagId: candidate.tagId }),
        }),
      ]),
    );

    const reverted = await call("gtm_tag", {
      action: "revert",
      workspaceId,
      tagId: candidate.tagId,
    });
    expect(reverted.isError, reverted.text).not.toBe(true);
    const back = await call("gtm_tag", {
      action: "get",
      workspaceId,
      tagId: candidate.tagId,
    });
    expect(JSON.parse(back.text).name).toBe(candidate.name);
  }, 120_000);

  it("leaves the published version intact", async () => {
    expect(await live()).toEqual(liveBefore);
  });

  it("still cannot delete the workspace, the container or a version", async () => {
    for (const [name, args] of [
      ["gtm_workspace", { action: "remove", workspaceId }],
      ["gtm_container", { action: "remove" }],
      [
        "gtm_version",
        {
          action: "delete",
          containerVersionId: liveBefore?.containerVersionId ?? "1",
        },
      ],
    ] as const) {
      const res = await call(name, args);
      expect(res.isError, `${name} ${args.action}`).toBe(true);
    }
    const ws = await gtm.accounts.containers.workspaces.get({
      path: `${containerPath}/workspaces/${workspaceId}`,
    });
    expect(ws.data.workspaceId).toBe(workspaceId);
  });
});
