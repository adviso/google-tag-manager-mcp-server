# google-tag-manager-mcp-server

A local MCP server for the Google Tag Manager API. It runs on your machine and authenticates with credentials you provide, so no data passes through anyone else's server.

If you would rather not manage credentials, use the hosted server instead — it handles Google OAuth for you, see the [repository README](../../README.md).

Testing an unreleased fix or contributing to this repo? Don't use `npx` here — see [Test your changes locally](../../README.md#test-your-changes-locally) in the repository README instead, it builds from source so your changes are actually included.

## Usage

Add it to your MCP client. Nothing to install first — `npx` fetches it on demand:

```json
{
  "mcpServers": {
    "gtm-mcp-server": {
      "command": "npx",
      "args": ["-y", "google-tag-manager-mcp-server"],
      "env": {
        "GOOGLE_SERVICE_ACCOUNT_KEY": "{\"type\":\"service_account\", ... }"
      }
    }
  }
}
```

## Credentials

Set one of these in the server's environment.

### Service account (recommended)

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a service account and enable the **Tag Manager API** for its project.
2. Create a JSON key for it.
3. In GTM, add the service account's email (`...@....iam.gserviceaccount.com`) as a user on each account or container it should manage.

See it plugged into an MCP client config in [Usage](#usage) above. The key can also be split into `GOOGLE_CLIENT_EMAIL` + `GOOGLE_PRIVATE_KEY`. For Google Workspace domain-wide delegation, add `GOOGLE_IMPERSONATED_USER`.

### OAuth refresh token

Acts as one specific Google account — useful when GTM access cannot be shared with a service account.

```json
{
  "mcpServers": {
    "gtm-mcp-server": {
      "command": "npx",
      "args": ["-y", "google-tag-manager-mcp-server"],
      "env": {
        "GOOGLE_CLIENT_ID": "...",
        "GOOGLE_CLIENT_SECRET": "...",
        "GOOGLE_REFRESH_TOKEN": "..."
      }
    }
  }
}
```

### Access token

```json
{
  "mcpServers": {
    "gtm-mcp-server": {
      "command": "npx",
      "args": ["-y", "google-tag-manager-mcp-server"],
      "env": {
        "GOOGLE_ACCESS_TOKEN": "..."
      }
    }
  }
}
```

Expires within the hour and is not refreshed — debugging only.

Optionally, `GTM_SCOPES` overrides the requested scopes (space or comma separated). The default set covers everything the tools do, from reading containers to publishing versions.

## Deleting entities in a workspace (Adviso build)

Deletion is off by default. Set `GTM_MCP_ALLOW_WORKSPACE_DELETE=true` (CLI environment, or a var of the worker) to allow `remove` on `gtm_tag`, `gtm_trigger`, `gtm_variable`, `gtm_folder`, `gtm_template`, `gtm_client`, `gtm_transformation`, `gtm_zone` and `gtm_built_in_variable`, and the `deleted` change status in `gtm_workspace` `bulkUpdate`. Each deletion needs a numeric workspace ID and the entity's current fingerprint, is refused while another entity still uses it, and returns the full JSON of the deleted entity. Deletions stay in the workspace until a version is published, and `revert` undoes them. Accounts, containers, workspaces, versions and environments cannot be deleted, and nothing can be published. Remove the variable (or set it to anything but `true`) to turn the feature off.

## Default Workspace (Adviso build)

Writes to the Default Workspace are refused: `create`, `update`, `remove`, `revert` and the other write actions of `gtm_tag`, `gtm_trigger`, `gtm_variable`, `gtm_folder`, `gtm_template`, `gtm_client`, `gtm_transformation`, `gtm_zone`, `gtm_built_in_variable` and `gtm_gtag_config`, and `bulkUpdate` and `resolveConflict` of `gtm_workspace`. Reads (`get`, `list`, `getStatus`, `quickPreview`) still work there. The server finds the Default Workspace with a workspace list on first use of a container (by name, or the lowest ID if it was renamed) and caches its ID. Set `GTM_MCP_ALLOW_DEFAULT_WORKSPACE_WRITES=true` to lift the block.

With deletion on, every `remove` needs `confirmName`, the exact name of the entity, and every `deleted` change of `bulkUpdate` needs a `confirmName` on its change item. A missing or different name is refused.

## List caching

The CLI caches tag, trigger, and variable lists for 30 seconds by default. Set `GTM_SNAPSHOT_CACHE_ENABLED=false` in the MCP server's environment to disable caching. Changes made in the GTM UI can remain invisible until expiry; `fresh: true` forces a new list scan. Resource `get` calls always reach Google.

## Tools

One tool per GTM resource, each taking an `action` parameter (`list`, `get`, `create`, `update`, `remove`, …):

`gtm_account`, `gtm_container`, `gtm_workspace`, `gtm_tag`, `gtm_trigger`, `gtm_variable`, `gtm_built_in_variable`, `gtm_folder`, `gtm_client`, `gtm_template`, `gtm_transformation`, `gtm_zone`, `gtm_environment`, `gtm_version`, `gtm_version_header`, `gtm_gtag_config`, `gtag_destination`, `gtm_user_permission`, plus `gtm_guide` (best-practice guidance) and `gtm_auth_status` (credential diagnostics).

The tools themselves live in [`google-tag-manager-mcp-core`](https://www.npmjs.com/package/google-tag-manager-mcp-core), which you can reuse to build a server with your own authentication.

## Troubleshooting

The server logs to stderr — your MCP client shows it in its server logs. If it exits immediately, the message says which environment variable is missing. If tools fail with 401/403 errors, run `gtm_auth_status`: it reports whether the token is accepted, when it expires and which scopes are missing.

Some clients cap the combined server name + tool name at 60 characters; keep the server name short (`gtm-mcp-server`) so no tools get filtered out.

## License

Apache-2.0
