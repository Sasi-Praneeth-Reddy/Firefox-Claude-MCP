<p align="center"><img src="extension/icon.svg" width="88" alt="MCP Browser Bridge icon"></p>

# Firefox Claude MCP

Let Claude use your own Firefox: read pages, click, type, fill in forms, upload files and debug sites, in the real browser with your sign-ins. It works with the Claude desktop app and Claude Code, and adds a chat sidebar to Firefox.

![Claude filling in and submitting a form in Firefox](docs/demo.gif)

> An independent, unofficial project. Not affiliated with or endorsed by Anthropic or Mozilla.

## Features

- **Familiar tools.** The same tool names as Anthropic's Claude in Chrome extension, so Claude already knows how to use them.
- **Chat sidebar.** One click opens claude.ai beside your page, on your existing plan. No API key.
- **Its own tab group.** Claude leaves your other tabs alone unless you ask it to use one.
- **A Stop button** on every page Claude is working in.
- **Made for developers too.** Console messages, network requests, JavaScript, window resizing and GIF recording.
- **Local.** The server listens only on your computer.

## Would you use this?

The add-on isn't listed on addons.mozilla.org yet, so installing it takes a few steps. **If you'd like a normal "Add to Firefox" button, please [open an issue](https://github.com/Sasi-Praneeth-Reddy/Firefox-Claude-MCP/issues) saying so, or add a 👍 to an existing one.** If enough people ask, I'll publish it.

## Install

You need Node 18 or newer, Firefox 142 or newer, and the Claude desktop app or Claude Code.

### 1. Get the server

```bash
git clone https://github.com/Sasi-Praneeth-Reddy/Firefox-Claude-MCP.git
cd Firefox-Claude-MCP/server
npm install
```

### 2. Add it to Claude

**Claude desktop app**

1. Quit the app completely (on Windows, from the system tray). It rewrites its settings file, so an edit made while it's running can be lost.
2. Open `claude_desktop_config.json`:
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Linux: `~/.config/Claude/claude_desktop_config.json`
3. Add the `firefox` entry, with the full path on your computer. On Windows, double every backslash.

   ```json
   {
     "mcpServers": {
       "firefox": {
         "command": "node",
         "args": ["C:\\Users\\you\\Firefox-Claude-MCP\\server\\index.js"]
       }
     }
   }
   ```
4. Open the app again.

**Claude Code**

```bash
claude mcp add firefox -- node /full/path/to/Firefox-Claude-MCP/server/index.js
```

### 3. Load the extension

1. In Firefox, open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and pick `extension/manifest.json`.

The toolbar icon shows a green **on** badge once it's connected. Firefox forgets temporary add-ons when it restarts; to keep it, sign your own copy as below.

<details>
<summary><b>Keep it installed: sign your own copy (free)</b></summary>

Firefox only keeps add-ons that Mozilla has signed. Signing one for yourself doesn't publish it.

1. In `extension/manifest.json`, change the `id` under `gecko` to something of your own, such as `mcp-bridge-yourname@local`. The one in this repo is already registered.
2. Zip the files inside `extension/` (the files themselves, not the folder).
3. In the [Add-on Developer Hub](https://addons.mozilla.org/developers/), click **Submit a New Add-on** and choose **On your own**.
4. Upload the zip. Answer **No** to the source code question; there is no build step.
5. Once it's **Approved**, open the version page in Firefox and click the `.xpi` file to install it.

</details>

### 4. Try it

Start a new chat and ask:

> In Firefox, open duckduckgo.com, search for "weather in London", and show me a screenshot.

More to try:

- "Use the invoice tab I have open in Firefox and summarize it."
- "Open localhost:3000 in Firefox, submit the form, and tell me about any console errors or failed requests."
- "Record a GIF in Firefox of adding an item to the cart."

## Chat sidebar

Click the toolbar button, or press Alt+Shift+C, to open claude.ai in Firefox's sidebar with your normal sign-in and plan. For the chat to control Firefox, the Claude desktop app has to be running on the same computer, signed in to the same account, with the server added to it (step 2). The extension only opens the page; it doesn't read your chats.

## Staying in control

- **Its own tab group.** Claude works only in an orange "Claude" tab group. It can't act on your other tabs unless it brings one in with `tabs_use_mcp`. Drag a tab out of the group to take it back.
- **Stop.** While Claude is acting, the page shows "Claude is using this tab" with a Stop button. Right-clicking the toolbar button also offers Stop and Resume. Pages can't press either.
- **Dialogs.** Confirm and prompt boxes opened by Claude's actions are dismissed unless Claude asks to accept them, and it is told what they said.

## Tools

| Tool | What it does |
| --- | --- |
| `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp` | List, open and close Claude's tabs |
| `tabs_use_mcp` | Bring one of your own tabs into Claude's group, when you ask it to work there |
| `navigate` | Load a URL, or `back` / `forward` / `reload` |
| `computer` | Click, double-click, right-click, hover, drag, type, press keys, scroll, screenshot, zoom, wait |
| `read_page` | The page as an accessibility tree with element refs, including frames and shadow DOM |
| `find` | Find elements by description, e.g. "search bar" |
| `form_input` | Set text, numbers, dates, checkboxes, radios and dropdowns |
| `get_page_text` | Readable text of the page |
| `javascript_tool` | Run code as the page and return the result |
| `file_upload`, `upload_image` | Put files, or a screenshot, into a file input or drop area |
| `read_console_messages`, `read_network_requests` | See the page's console output, errors and requests |
| `resize_window` | Resize the window |
| `gif_creator` | Record a tab as an animated GIF |
| `browser_batch` | Run several steps in one call |

Screenshots saved to disk and GIFs go to `Downloads/firefox-mcp`.

## How it works

```
Claude  <-- MCP over stdio -->  server/index.js  <-- WebSocket, 127.0.0.1:8765 -->  Firefox extension
```

Claude starts the Node server, which passes each request to the extension, and the extension carries it out in Claude's tabs. The code is plain JavaScript with no build step.

## Using several Claude apps at once

Each Claude app starts its own copy of the server. The first copy holds the Firefox connection and later copies share it, so Claude Code and the desktop app can both be open. They all drive the same Firefox, so two sessions acting on the same tab at once will get in each other's way.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `FIREFOX_MCP_PORT` | `8765` | WebSocket port. Change `PORT` at the top of `extension/background.js` to match. |
| `FIREFOX_MCP_TIMEOUT_MS` | `45000` | How long to wait for Firefox to answer a call |
| `FIREFOX_MCP_UPLOAD_DIRS` | your home folder | Folders `file_upload` may read from, separated by `;` on Windows or `:` elsewhere |

## Security

This gives Claude the same access to your signed-in sites that you have. Consider a separate Firefox profile for it.

- The server listens on `127.0.0.1` only. It accepts the extension (a `moz-extension://` origin) and other copies of itself, and rejects connections from web pages.
- Page content can contain text written to steer an AI. Review what Claude is about to do on sites where a wrong click costs something, such as payments, sending messages, or deleting data.
- `javascript_tool` can do anything the page can. Remove that tool from `server/index.js` if you don't want it.
- `file_upload` refuses hidden files, key files and application data, and anything outside the allowed folders.
- The extension sends page content, screenshots, and the console and network activity of Claude's tabs to the local server, which passes them to Claude. It sends nothing anywhere else.

## Troubleshooting

- **The badge never shows "on".** The server only runs while Claude Code or the Claude desktop app is running and has loaded it. Check that first.
- **"firefox" is missing from the desktop app's connectors.** The config edit did not take. Quit the app fully, check the entry is still in the file, and check the JSON is valid.
- **The desktop app says the server failed to start.** It may not find `node`. Put the full path to the Node executable in `"command"`.
- **A tool fails on one page.** Firefox blocks extensions on `about:` pages, `addons.mozilla.org`, and a few other protected sites.
- **A sidebar chat says it can't reach Firefox.** Check that the desktop app is running. If it is, open the same chat in the desktop app, send one message there, then go back to the sidebar.
- **"The extension is older than this server."** The two halves are on different versions. Install the current extension.

## Limits

- Firefox gives extensions no way to send real mouse and keyboard input, which Chrome does. Clicks and keys are simulated, and the browser's own reactions to them are imitated. Most sites, React apps and rich-text editors work; a few that insist on real input won't, and menus that open only through CSS `:hover` stay shut (use `javascript_tool`).
- `find` matches words, not meaning.
- Console messages from the first instant of a very fast page load can be missed.
- No download handling, and no site-by-site permission list: approve actions in your Claude app.
- Uses Manifest V2, which Firefox still supports.

## Upgrading from 0.1

Update both halves: run `npm install` in `server/` again, and install the new version of the extension. The 0.1 tools (`tabs_list`, `click`, `type`, `screenshot` and so on) are replaced by the ones above.

## Contributing

Bug reports and pull requests are welcome. For a site that doesn't respond properly, include its address and what you asked Claude to do.
