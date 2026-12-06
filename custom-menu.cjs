// Menu customization for Raganork-MD (https://github.com/souravkl11/raganork-md).
// Original project copyright Sourav K; GPL-3.0-or-later. Keep upstream LICENSE and NOTICE.
// Replace only the menu callback, retaining the original module registration.
const fs = require("node:fs");
const file = process.argv[2] || "/rgnk/plugins/commands.js";
const source = fs.readFileSync(file, "utf8");
const normalized = source.replace(/\r\n/g, "\n");
const marker = '    pattern: "menu",';
const startMarker = "  async (message, match) => {";
const endMarker = '\n);\nModule(\n  {\n    pattern: "games ?(.*)",';
const markerPos = normalized.indexOf(marker);
const start = normalized.indexOf(startMarker, markerPos);
const end = normalized.indexOf(endMarker, start);
if (markerPos < 0 || start < markerPos || end < start ||
    normalized.indexOf(marker, markerPos + marker.length) !== -1 ||
    !normalized.slice(start, end).includes("config.BOT_INFO")) {
  throw new Error("Upstream menu layout changed; review the menu patch before deploying.");
}
const replacement = "  async (message, match) => {\n    const prefix = helpPrefix();\n    const groups = new Map();\n    const seen = new Set();\n    for (const command of commands) {\n      if (!command.pattern) continue;\n      const name = commandName(command)?.trim();\n      if (!name || seen.has(name)) continue;\n      seen.add(name);\n      const key = command.use || \"general\";\n      if (!groups.has(key)) groups.set(key, []);\n      groups.get(key).push(prefix + name);\n    }\n    const clean = (value) => String(value || \"\").replace(/[\\r\\n]+/g, \" \").trim().slice(0, 100);\n    const [name, owner, imageSetting = \"default\"] = config.BOT_INFO.split(\";\");\n    const header = [\n      \"*\" + (clean(name) || Lang.MY_BOT) + \"*\",\n      \"Personal automation system\",\n      \"\",\n      \"Owner: \" + (clean(owner) || Lang.NA),\n      \"User: \" + clean(message.senderName),\n      \"Mode: \" + clean(config.MODE),\n      \"Version: \" + VERSION,\n      \"Commands: \" + seen.size,\n      \"\",\n      \"Use \" + prefix + \"info <command> for help.\"\n    ].join(\"\\n\");\n\n    const sections = [];\n    for (const [key, names] of groups) {\n      const label = String(category(key)).toUpperCase();\n      const rows = [];\n      let row = \"\";\n      for (const name of names) {\n        const next = row ? row + \"  ·  \" + name : name;\n        if (row && next.length > 36) {\n          rows.push(row);\n          row = name;\n        } else {\n          row = next;\n        }\n      }\n      if (row) rows.push(row);\n      sections.push(\"*\" + label + \" · \" + names.length + \"*\\n\" + rows.join(\"\\n\"));\n    }\n\n    // Keep the short identity caption separate from the long command list.\n    try {\n      let image;\n      const stored = mediaRef(imageSetting);\n      if (!imageSetting || imageSetting === \"default\" || stored) {\n        if (stored) image = (await loadMedia(stored))?.data;\n        image ??= await fs.promises.readFile(path.join(__dirname, \"utils\", \"images\", \"default.png\"));\n      } else {\n        image = { url: imageSetting };\n      }\n      await message.client.sendMessage(message.jid, { image, caption: header });\n    } catch (error) {\n      console.error(\"Error sending menu image:\", error);\n      await message.client.sendMessage(message.jid, { text: header });\n    }\n    let chunk = \"\";\n    for (const line of sections.join(\"\\n\\n\").split(\"\\n\")) {\n      const next = chunk ? chunk + \"\\n\" + line : line;\n      if (chunk && next.length > 3000) {\n        await message.client.sendMessage(message.jid, { text: chunk });\n        chunk = line;\n      } else {\n        chunk = next;\n      }\n    }\n    if (chunk) await message.client.sendMessage(message.jid, { text: chunk });\n  }";
fs.writeFileSync(file, normalized.slice(0, start) + replacement + normalized.slice(end));
console.log("Custom menu applied.");
