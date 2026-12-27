# Encrypted history sync

Sync is off by default. Each [server](../scripts/sync-server.cjs) instance stores one person’s history. Any device with the server address, access token and sync key can access the entire history. Before connecting your first device, [back up](../README.md#data-and-account-usage) each profile.

## Run your own server

You’ll need Node.js and the `scripts/sync-server.cjs` file. There are no dependencies to install.

1. Generate a random access token and save it in a password manager. The following command prints the token to the terminal. Use a private terminal session that doesn’t log output.

   ```sh
   node -p "require('node:crypto').randomBytes(32).toString('base64url')"
   ```

2. Pass the token to the server process through the `ARTEMIO_SYNC_TOKEN` environment variable. To test the server, run the following commands from the repository root in Bash or Zsh. After the first command, paste the token and press Enter. The terminal won’t display the token as you enter it.

   ```sh
   read -rs ARTEMIO_SYNC_TOKEN
   export ARTEMIO_SYNC_TOKEN
   npm run sync:server
   ```

   If you downloaded just the script, run `node sync-server.cjs` instead. To run the server as a service, set the environment variable in the service configuration. By default, the server listens on `127.0.0.1:8790` and writes to `~/.artemio-sync/history.enc`. To change the host, port or file path, set `ARTEMIO_SYNC_HOST`, `PORT` or `ARTEMIO_SYNC_FILE`, respectively. Run only one server process per file.

3. To test on the same computer, use `http://127.0.0.1:8790/sync`. For other devices, set up HTTPS with a valid certificate. Keep the server listening on the loopback address and forward requests through a reverse proxy. Replace the domain in this Caddy example with your own.

   ```caddyfile
   sync.example.org {
       reverse_proxy /sync 127.0.0.1:8790
   }
   ```

   Use the final URL without redirects, query parameters or fragments. The proxy must allow GET and PUT requests, support transfers up to 64 MiB and forward the `Authorization`, `ETag`, `If-Match` and `If-None-Match` headers. Disable caching and keep tokens out of logs. [Conditional HTTP requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match) help prevent one device from overwriting changes made on another.

## Connect your devices

1. On the first computer, open **Settings → General settings → Encrypted sync → Set up sync**. Enter the server address, such as `https://sync.example.org/sync`, and the access token.
2. Click **Generate key**, then **Copy key**. Save the key in your password manager separately from the token. **Generate the key only once for the entire history.** The server never receives the key. Leave it out of the server’s environment variables.
3. Under **Also sync**, choose any additional data to sync on this device. Confirm that you’ve saved the key and click **Enable sync**. Check the server address in the confirmation window. After you confirm, wait for the **Last sync** time to appear.
4. On each additional computer, enter the same address, token and saved 43-character key. Don’t generate a new key. If the key is incorrect, Artёmio stops syncing before writing any data.

To test sync, add a note on one device. Click **Sync now** on that device, then on the other one. If the chat is open on the receiving device, switch to another chat and sync again.

## Optional data

All four options are off by default. Select the groups you want on each device. To change your selection later, turn off sync and reconnect with the same key. Update Artёmio on all devices before syncing optional data. Older versions can only read the previous snapshot format.

- **Sent images, document text and canvas images.** Sync includes images from messages and canvases, even those saved before you turned on sync. Document text syncs only for documents you send after enabling this option. On the receiving device, you can expand the document in the chat to read it. The original document files and their paths stay on the device where you sent them.
- **Appearance and language.** Sync includes themes, color, opacity, text size, interface and response languages, and settings for displaying and filtering questions. Permissions, provider connections and keyboard shortcuts stay local.
- **Materials.** Sync includes profiles, dictionaries, context text and the text of saved knowledge base documents. Linked folders, Obsidian vaults, automatic memory and the search index stay local. Artёmio asks for confirmation before applying incoming materials because it may include them in requests to the model.
- **Workspaces.** Sync includes named layouts. To use one, click **Apply** in the workspace list.

If the local and server versions of a group differ when you connect, or if you edit the group on both devices, Settings lets you choose **Keep local version** or **Use synced version**. Your choice replaces the entire group. The groups you select determine what Artёmio imports into the profile and uploads to the server. Any device with the key, token and server address can decrypt the entire snapshot.

## What happens to your data

- Artёmio syncs chat titles and messages, versions of replies, transcripts, answers to questions about transcript lines, agendas and text notes. Any text already in a message or note is part of the history.
- Incognito chats, drafts, unsent files, audio recordings, teleprompter scripts, project permissions, credentials, MCP servers and background tasks stay on the device. Incoming chats open in the **Global** materials profile without a link to a remote provider session.
- Artёmio pauses sync while recording, while the model is responding or while you’re using incognito mode. Otherwise, it checks the server about once a minute. When something changes, Artёmio transfers the entire encrypted snapshot. The size limit is 64 MiB.
- If you edit a chat on two devices at the same time, Artёmio keeps both versions. If you delete a chat on one device while editing it on another, Artёmio keeps the edit. Otherwise, deleting a chat removes it from the other devices too. The snapshot retains only the ID of each deleted entry.
- If replacing a chat would discard a local draft, attachment or project link, Artёmio saves a local copy labeled **Only on this device**. Further edits to that copy stay local. Artёmio also saves a local copy if you edit a chat after turning off sync and another device deletes it while sync is off.
- **Turn off sync** removes the connection settings from this device. Your local chats and the snapshot on the server remain intact. To revoke a lost device’s access to the server, change the token and reconnect your other devices. Changing the token leaves the encryption key and any previously downloaded copies intact.

The [client](../src/main/sync/vault.cjs) encrypts the snapshot on the device using AES-256-GCM with a fresh random initialization vector for each write. The server receives the access token and ciphertext and can see the size and timing of requests. The local SQLite database remains unencrypted. Artёmio protects connection settings using the operating system’s secure storage. If secure storage is unavailable, the settings last only until you quit the app. See the [Node.js crypto documentation](https://nodejs.org/api/crypto.html) and [Electron safeStorage documentation](https://www.electronjs.org/docs/latest/api/safe-storage).

Keep separate backups. The server stores only the latest snapshot. If you lose the key, you can’t recover data from that snapshot. If you still have your local history, set up sync again with a new key and a new, empty storage location on the server.
