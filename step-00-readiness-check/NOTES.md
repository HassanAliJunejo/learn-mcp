# Step 00: Readiness Check Results

## Tool Versions
- node: v26.14.0
- npm: 11.21.3
- git: 2.47.1 (Git for Windows)
- npx wrangler: 4.168.0

## Check Results
| Check | Passed? | What I Read |
|-------|---------|-------------|
| 1. Git & GitHub | Yes | Forked repo to `HassanAliJunejo/learn-mcp`, cloned with GitHub Desktop, can read diffs, commit, tag, and push |
| 2. The terminal | Yes | Ran `node --version`, `npm --version`, `git --version`, `npx wrangler --version`; all print versions. Node v26.14.0 ≥ 24.22.1. Set and read env var `$env:STOCKROOM_ENV = "dev"` in PowerShell; confirmed it resets in a new terminal |
| 3. Reading TypeScript | Yes | Read the `checkStock` function: returns validation error for non-integer quantity; `await` pauses for the `fetch` promise; returns `{ ok: false, message: "Stock service answered 404" }` for 404 responses |
| 4. HTTP, JSON & APIs | Yes | Familiar with REST, JSON, fetch, status codes, environment variables for secrets (from prior work and book chapters 14.7) |
| 5. SQL basics | Yes | Know SELECT, INSERT, UPDATE, DELETE, JOINs, constraints, transactions, and basic schema design (from prior work and book chapters 19.2, 19.3) |
| 6. Keeping secrets safe | Yes | Use `.dev.vars` locally, `wrangler secret put` for deployed Workers, never commit secrets, use row-level security for tenant isolation (from book chapters 14.7, 17.8, field guides F0, F1, F6) |
| 7. Working with Claude in a Claude project | Yes | Created Claude project with local `learn-mcp` folder and GitHub fork added; project instructions include "never commit or push"; installed `mcp-server-dev` plugin; started thread and verified setup with the check prompt |

## Reflection
- What I learned: I learned how to set up the complete development environment for the CCDV-F Bootcamp, including Git, Cloudflare, Wrangler, and Node.js.
- What was hard: I faced a Wrangler login permission error (spawn EPERM), but I solved it and also upgraded Node.js to the required version.
- What I will learn next: I want to learn how to build and deploy my first remote MCP server using Cloudflare Workers.

## Next Step
- Passed all seven checks → start Step 01: `step-01-hello-world`