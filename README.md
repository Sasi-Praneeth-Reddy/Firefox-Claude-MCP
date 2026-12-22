# Firefox Claude MCP

Let Claude control your own Firefox: the real browser, with your tabs and sign-ins. Works with Claude Code and the Claude desktop app.

```
Claude  <--MCP over stdio-->  server/index.js  <--WebSocket on 127.0.0.1:8765-->  Firefox extension
```

There are two parts, and you need both:

- `server/` is a Node MCP server. Claude starts it and calls its tools.
- `extension/` is a Firefox add-on ("MCP Browser Bridge") that connects to the server and carries out each call in your tabs.

This is an independent project. It is not affiliated with Anthropic or Mozilla.

## Want a one-click install?

Right now the add-on is not listed on addons.mozilla.org, so you have to load it yourself (steps below). **If you would use this and want a normal "Add to Firefox" install, please [open an issue](https://github.com/Sasi-Praneeth-Reddy/Firefox-Claude-MCP/issues) saying so, or add a 👍 to an existing one.** If enough people ask, I will publish it as a public add-on.

## Setup

Requires Node 18 or newer and Firefox 142 or newer.

### 1. Get the code and install the server

```bash
git clone https://github.com/Sasi-Praneeth-Reddy/Firefox-Claude-MCP.git
cd Firefox-Claude-MCP/server
npm install
```

### 2. Load the extension in Firefox

**Quick way (temporary):**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and pick `extension/manifest.json`.

Firefox removes a temporary add-on when it restarts, so you repeat this each session.

**Permanent way (sign your own copy):**

Firefox only keeps add-ons that Mozilla has signed. Signing for personal use is free and takes a few minutes.

1. In `extension/manifest.json`, change the `"id"` under `gecko` to something of your own, for example `mcp-bridge-yourname@local`. Every signed add-on needs an ID nobody else has registered, and the one in this repo is already taken.
2. Zip the files inside `extension/` (the files themselves, not the folder).
3. Sign in at the [Add-on Developer Hub](https://addons.mozilla.org/developers/), click **Submit a New Add-on**, and choose **On your own** as the distribution method.
4. Upload the zip. Answer **No** when asked whether you need to submit source code.
5. When the version shows **Approved**, download the `.xpi` and install it from `about:addons` (gear icon, **Install Add-on From File**).

### 3. Register the server with Claude

Use the full path to `server/index.js` on your machine.

**Claude Code:**

```bash
claude mcp add firefox -- node /absolute/path/to/Firefox-Claude-MCP/server/index.js
```

**Claude desktop app:** add this to `claude_desktop_config.json`.

```json
{
  "mcpServers": {
    "firefox": {
      "command": "node",
      "args": ["/absolute/path/to/Firefox-Claude-MCP/server/index.js"]
    }
  }
}
```

The file is at:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

On Windows, double every backslash in the path, for example `C:\\Users\\you\\Firefox-Claude-MCP\\server\\index.js`.

Quit the desktop app completely before editing the file (on Windows, from the system tray), because the app rewrites this file and can overwrite an edit made while it is running. Then reopen it.

### 4. Try it

Ask Claude: "List my Firefox tabs." The extension's toolbar badge shows **on** once Claude has started the server.

## Tools

Names and inputs follow Anthropic's Claude in Chrome extension, so Claude works the same way in both browsers.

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

## Chat sidebar

Click the toolbar button, or press Alt+Shift+C, to open claude.ai in Firefox's sidebar with your normal sign-in and plan. For the chat to control Firefox, the Claude desktop app has to be running on the same computer, signed in to the same account, with the server registered in it (step 3). The extension only opens the page; it doesn't read your chats.

## Staying in control

- **Its own tab group.** Claude works only in an orange "Claude" tab group. It can't act on your other tabs unless it brings one in with `tabs_use_mcp`. Drag a tab out of the group to take it back.
- **Stop.** While Claude is acting, the page shows "Claude is using this tab" with a Stop button. Right-clicking the toolbar button also offers Stop and Resume. Pages can't press either.
- **Dialogs.** Confirm and prompt boxes opened by Claude's actions are dismissed unless Claude asks to accept them, and it is told what they said.

## Upgrading from 0.1

Update both halves: run `npm install` in `server/` again, and install the new version of the extension. The 0.1 tools (`tabs_list`, `click`, `type`, `screenshot` and so on) are replaced by the ones above.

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

## Limits

- Firefox gives extensions no way to send real mouse and keyboard input, which Chrome does. Clicks and keys are simulated, and the browser's own reactions to them are imitated. Most sites, React apps and rich-text editors work; a few that insist on real input won't, and menus that open only through CSS `:hover` stay shut (use `javascript_tool`).
- `find` matches words, not meaning.
- Console messages from the first instant of a very fast page load can be missed.
- No download handling, and no site-by-site permission list: approve actions in your Claude app.
- Uses Manifest V2, which Firefox still supports.

Bug reports and pull requests are welcome.
