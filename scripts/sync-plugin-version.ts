// Claude Code reads an npm-sourced plugin's version only from plugin.json, so it must follow the package version.
const pkg = await Bun.file("packages/mcp/package.json").json();
const path = "packages/mcp/.claude-plugin/plugin.json";
const manifest = await Bun.file(path).json();
await Bun.write(path, `${JSON.stringify({ ...manifest, version: pkg.version }, null, 2)}\n`);
