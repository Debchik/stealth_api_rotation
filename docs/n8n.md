# Artёmio and n8n

[Русский](n8n.ru.md) · [Artёmio guide](../README.md)

Use **Settings → MCP → Outgoing webhooks** to send a completed result. Use **Connect n8n** to call an n8n tool from chat. Webhooks work even when MCP is off.

## 20 workflows

Under **n8n workflows**, click **Save JSON…** or download a template below. Each file includes a setup note on the n8n canvas. Workflows import inactive and contain no credentials.

| JSON | Action in Artёmio | Configure in n8n |
| --- | --- | --- |
| [Notes → Google Docs](../src/main/n8n/workflows/notes-google-docs.json) | **Session → Generate notes** or **Update notes**, including automatic notes. | Connect Google Docs and enter a writable document URL. Each update appends a dated copy of the complete notes. |
| [Notes → Notion](../src/main/n8n/workflows/notes-notion.json) | Generate or update session notes. | Give the Notion integration access to the parent page and enter its ID. Each delivery creates a new child page with the full notes. |
| [Notes → Confluence](../src/main/n8n/workflows/notes-confluence.json) | Generate or update session notes. | Connect Confluence Cloud, choose a site and enter the space ID. Review and publish the draft in Confluence. |
| [Notes → Google Drive](../src/main/n8n/workflows/notes-google-drive.json) | Generate or update session notes. | Connect Google Drive and choose a drive and a folder. Check who can access that folder. Each delivery creates a separate UTF-8 `.txt` file with the date and time in its name. |
| [Summary → Telegram](../src/main/n8n/workflows/summary-telegram.json) | **General → Recap** or **Team meeting → Summarize**. | Connect a bot, start a chat with it and set the chat ID. Long summaries are split into messages. |
| [Summary → Microsoft Teams](../src/main/n8n/workflows/summary-teams.json) | **General → Recap** or **Team meeting → Summarize**. | Connect a work or school account with OAuth2. Choose a team and a channel where you can post. Long summaries are split into plain text messages. |
| [Summary → Discord](../src/main/n8n/workflows/summary-discord.json) | **General → Recap** or **Team meeting → Summarize**. | Give the bot permission to post in your channel. Choose **Discord Bot API** credentials on **HTTP Request** and replace `REPLACE_CHANNEL_ID` in the URL with the numeric channel ID. The workflow splits long summaries into messages and disables mention notifications and link previews. |
| [Summary → Airtable](../src/main/n8n/workflows/summary-airtable.json) | **General → Recap** or **Team meeting → Summarize**. | Create three fields named `event_id` (primary, single line text), `created_at` (single line text for UTC time) and `summary` (long text). Connect Airtable, choose a base and table, and keep automatic field mapping. Each delivery creates a record. |
| [Tasks → GitHub](../src/main/n8n/workflows/tasks-github.json) | **Team meeting → Tasks**. | Set the owner and repository and enable Issues. Each list becomes one issue. Check repository visibility and mentions before sending. |
| [Tasks → Jira](../src/main/n8n/workflows/tasks-jira.json) | **Team meeting → Tasks**. | Connect Jira Cloud. Choose a project and an issue type that does not require a parent. Each list becomes one issue with the full list in the description. |
| [Tasks → Linear](../src/main/n8n/workflows/tasks-linear.json) | **Team meeting → Tasks**. | Connect Linear with an API key and choose a team. Each list becomes one issue with the full list in the description. |
| [Tasks → Trello](../src/main/n8n/workflows/tasks-trello.json) | **Team meeting → Tasks**. | Connect Trello and enter the list ID from your board. Each delivery creates a card. Text longer than 8,000 characters is split across numbered cards. |
| [Tasks → Asana](../src/main/n8n/workflows/tasks-asana.json) | **Team meeting → Tasks**. | Choose a workspace and a project in that workspace. Each delivery creates a single task with the full list in its notes. |
| [Tasks → ClickUp](../src/main/n8n/workflows/tasks-clickup.json) | **Team meeting → Tasks**. | Choose a workspace, space and list. If the list is in a folder, turn off **Folderless List** and select the folder. Each delivery creates one task with a Markdown description. |
| [Tasks → Todoist](../src/main/n8n/workflows/tasks-todoist.json) | **Team meeting → Tasks**. | Connect Todoist and choose a project. The task description contains the list. The workflow leaves the due date and assignee unset and splits lists over 8,000 characters into numbered tasks. |
| [Answer → Slack and MCP](../src/main/n8n/workflows/answer-slack.json) | Under a completed reply, choose **··· → Send via webhook…** to share the selected version. | Invite the bot to the channel. Configure credentials and channel ID on both Slack nodes. Set up the MCP branch below. |
| [Answer → Outlook and MCP](../src/main/n8n/workflows/answer-outlook.json) | Under the selected reply, choose **··· → Send via webhook…** or call `draft_outlook_email` via MCP. | Connect the same mailbox to both Outlook nodes. Configure **MCP Server Trigger** as described below. Both paths save a draft without recipients. |
| [Answer → Gmail and MCP](../src/main/n8n/workflows/answer-gmail.json) | Under the selected reply, choose **··· → Send via webhook…** or call `create_gmail_draft` via MCP. | Connect the same account to both Gmail nodes. Configure **MCP Server Trigger** as described below. Both paths save a draft without recipients. |
| [Session end → Google Sheets](../src/main/n8n/workflows/session-google-sheets.json) | End a recording session. Pausing does not trigger the workflow. | Set the spreadsheet ID. Create a tab called `Sessions` with `event_id` and `ended_at` in A1 and B1. The row contains only the event ID and UTC time. |
| [Meeting → Google Calendar](../src/main/n8n/workflows/meeting-google-calendar.json) | Call `schedule_meeting` via MCP in chat. | Connect Google Calendar and choose a calendar in the `schedule_meeting` node. Configure **MCP Server Trigger** as described below. |

Summary and task events require the built-in quick action prompts. Custom prompts, retries from the reply menu, interrupted replies and ordinary chat messages do not trigger those workflows.

## Connect a webhook

1. In n8n, choose **Import from File**, open the JSON and configure the service from the table. Replace the `REPLACE_…` fields.
2. In the **Webhook** node, create a **Header Auth** credential. Set **Name** to `Authorization` and **Value** to `Bearer YOUR_TOKEN`. Use a separate secret for each endpoint. Publish the workflow and copy this node’s **Production URL**.
3. In Artёmio, choose the matching event. When several services are available, choose the **Destination**. Saving a template selects these fields for you. Paste the URL and enter the token without `Bearer`. Click **Save and enable**. Each destination has its own URL, token and switch. Existing URLs remain under **Default**.
4. Click **Send test event**, review the URL and JSON and confirm. The bundled filters stop tests and mismatched events before the destination nodes. For custom workflows, check `$json.body.test === false`.
5. Run the action in the table with non-sensitive content. “Webhook accepted” means the endpoint returned HTTP 2xx. Check the destination for the final result. If delivery is uncertain, check before retrying.

## Call an n8n tool through MCP

Import the Slack, Gmail, Outlook or Google Calendar workflow. Set **Bearer Auth** and a separate token on **MCP Server Trigger**, publish the workflow and copy that node’s **Production URL**. In Artёmio, go to **Settings → MCP → Enable MCP**, choose **Connect n8n**, enter the URL and token, then **Save and connect**. Approve the connection and allow the relevant tool. Give each workflow its own connection name.

### Gmail and Outlook

In chat, click **MCP**, describe the email and choose `create_gmail_draft` for Gmail or `draft_outlook_email` for Outlook. Review the subject and body before clicking **Allow once**.

```json
{
  "subject": "Meeting follow-up",
  "body": "Hello! We agreed to show the prototype on Friday."
}
```

Open **Drafts** in your mailbox, review the email, add recipients and send it manually. To use only the webhook, delete **MCP Server Trigger** and its connected tool from your copy. If Slack is also connected, you can decline posting to Slack and separately approve creating the draft.

### Google Calendar

In chat, click **MCP**, describe the meeting and select `schedule_meeting`. Enter a title and both times, including seconds and either a UTC offset or `Z`. This example schedules a 30-minute meeting at 10:00 UTC+03:00.

```json
{
  "title": "Demo",
  "start": "2027-05-10T10:00:00+03:00",
  "end": "2027-05-10T10:30:00+03:00"
}
```

Check both times before clicking **Allow once**. The end must be later than the start. The tool creates a private event without guests in the configured calendar immediately. Choose a test calendar for a trial run. This workflow only uses MCP.

### Slack

In chat, click **MCP**, ask a question, select `post_to_slack` and enter arguments such as `{"text":"The demo moved to Friday."}`. Check them before clicking **Allow once**. This tool posts to the channel configured in n8n and returns the result to the model. For webhooks alone, delete **MCP Server Trigger** and **post_to_slack** from your copy.

## Data and limits

Artёmio shows the destination and JSON before each POST. You can approve or decline each destination independently. Test events go only to the selected destination. Webhooks are disabled in incognito and Live. Artёmio excludes chat history, the title, raw transcript, attachments and audio. Generated text may itself contain sensitive details.

```json
{
  "version": 1,
  "id": "ef661aae-0511-4629-96a1-e22ee7ca1246",
  "event": "summary.created",
  "at": "2026-12-20T14:00:00.000Z",
  "test": false,
  "data": { "text": "The demo moved to Friday." }
}
```

For `notes.created`, `summary.created`, `action_items.created` and `answer.shared`, `data.text` can contain up to 100,000 characters. For `session.ended`, `data` is `{}`. Each new event has a fresh ID, also sent as the `Idempotency-Key` header. Requests time out after 15 seconds. There are no automatic retries, redirects or disk queues. Switching chats, editing webhook settings or quitting cancels pending deliveries. Previously accepted actions cannot be recalled.

Use HTTPS without a query string or fragment. HTTP is allowed on the same computer via `localhost`, `127.0.0.1` or `[::1]`. URLs are stored in plain text in local `webhooks.json` and `mcp.json` files outside profile exports. Artёmio uses OS encryption for tokens when available and otherwise holds them in memory until you quit. Re-enter the token when changing the URL. The templates disable execution data saving. Review retention and permissions in your own n8n instance and destination services.

Tested with n8n 2.50.20 and simulated third-party APIs. The templates use [Webhook](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/) v2.3 and [MCP Server Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-langchain.mcptrigger/) v2.
