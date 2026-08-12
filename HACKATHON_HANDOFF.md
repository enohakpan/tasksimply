# TaskSimply — Hackathon Handoff Plan

**Challenge theme:** AI automation / agentic AI  
**Project:** TaskSimply (VS Code / Cursor extension)  
**Owner prep status:** Scaffold ready, tooling installed, API keys ready  
**Build day:** Wednesday  

---

## 1. One-sentence pitch

TaskSimply is a personal editor extension that reads a Jira ticket (URL or pasted description), scans local (and optionally GitHub) changes across the workspace, then generates copy-pasteable Jira subtasks marked **completed**, **partial** or **incomplete** based on what the code already proves.

---

## 2. Product behavior (what to build)

### User flow
1. User opens TaskSimply from the **Activity Bar** (sidebar icon + panel).
2. User pastes either:
   - a **Jira ticket URL**, or
   - the **task description** text.
3. User clicks **Run**.
4. Agent:
   - understands the ticket intent (no formal acceptance criteria required),
   - invents a sensible subtask breakdown,
   - scans **all workspace repos** for local git changes,
   - optionally checks GitHub changes for the current branch/PR using whatever GitHub auth is available in the editor,
   - marks each subtask **completed**, **partial** or **incomplete** with short evidence.
5. User clicks **Copy** and pastes subtasks into Jira manually.

### Important product rules
- **Do not create/update Jira issues via API** in the MVP (copy-paste only).
- **No fixed GitHub org/app** — use the account/session already available on the machine/editor.
- **Local git is required.** GitHub compare is a strong secondary path.
- **Multi-root / multi-repo aware** — if the workspace has multiple folders/repos, scan all of them.
- **Idempotent intent across runs:**
  - Before work: generate subtasks mostly **incomplete**.
  - After work: same style of breakdown, with matching items marked **completed**.
- First run may invent the plan from the ticket text. Later runs should prefer consistency (same titles where possible) and re-score status from diffs.

### Example output shape
```text
Ticket: Integrate SentinelOne alerts into Pearl

Subtasks:
1. [COMPLETED] Add webhook auth + payload parsing in Oyster
   Evidence: oyster/src/webhooks/sentinelOneAuth.ts, local diff on branch feature/s1
2. [INCOMPLETE] Map threat payload to Pearl ticket fields
   Evidence: none found
3. [PARTIAL] Add smoke/test coverage for webhook path
   Evidence: none found

Coverage: 1/3 complete
```

---

## 3. Out of scope for Wednesday MVP

- Writing subtasks directly to Jira
- Company-wide GitHub App / OAuth productization
- Perfect AC parsing (tickets may have no AC)
- Auto-closing parent tickets
- Fancy multi-agent swarm frameworks
- Publishing to Marketplace (local Extension Development Host / .vsix is enough)

---

## 4. Current repo status

Location: `C:\Users\USER\TaskSimply`

Already done:
- Yeoman VS Code extension scaffold (TypeScript + **esbuild**)
- Extension id/name: `tasksimply` / `TaskSimply`
- Hello World command works once Extension Host launches
- `launch.json` opens TaskSimply folder (avoids loading huge workspaces)
- Inline esbuild problem matcher in `.vscode/tasks.json`
- Compile path verified: `npm run compile`

Not done yet (Wednesday work):
- Activity Bar icon + sidebar webview
- Ticket input + Run + Copy UI
- Jira URL fetch (read-only)
- Multi-repo git scanner
- Optional GitHub change scanner
- LLM planning + status scoring
- Structured subtask output

---

## 5. Tools & stack

### Runtime / extension
| Tool | Purpose |
|---|---|
| **Cursor** (VS Code-compatible) | Dev host + target editor |
| **VS Code Extension API** | Commands, Activity Bar, webview sidebar |
| **TypeScript** | Extension code |
| **esbuild** | Fast bundle (`esbuild.js`, `watch:esbuild`) |
| **npm** | Dependencies / scripts |
| **@vscode/vsce** | Optional `.vsix` packaging later |

### Change detection
| Tool | Purpose |
|---|---|
| **Git CLI** | Local `status` / `diff` / `log` vs base branch |
| **VS Code multi-root workspace APIs** | Detect multiple repos/folders |
| **GitHub CLI (`gh`)** and/or GitHub REST | Remote/PR/compare when available |
| Editor/machine GitHub auth | Personal use; no fixed org binding |

### Ticket understanding
| Tool | Purpose |
|---|---|
| Pasted description | Always supported |
| **Jira Cloud REST API (read-only)** | Optional: resolve issue from URL |
| Atlassian email + API token | Auth for read-only fetch |

### Agent brain
| Tool | Purpose |
|---|---|
| **OpenAI API** (primary) or Anthropic | Infer subtasks + score completion from ticket + diffs |
| Structured JSON output | Stable machine-readable subtask list |
| Simple tool/function calling loop (custom is fine) | Gather evidence → reason → respond |

### Secrets / config
Store in extension settings and/or local `.env` (never commit secrets):

```env
OPENAI_API_KEY=
# optional
JIRA_BASE_URL=https://eassist.atlassian.net
JIRA_EMAIL=
JIRA_API_TOKEN=
GIT_BASE_BRANCH=main
```

Prep folder template also exists at: `C:\Users\USER\hackathon-prep\.env.example`

### Already available on prep machine
- Node, npm, Git, `gh` (logged in), Cursor
- `yo`, `generator-code`, `vsce`, TypeScript
- TaskSimply scaffold compiled successfully

---

## 6. Suggested architecture

```text
Sidebar Webview
  ├─ input: Jira URL or description
  ├─ button: Run
  └─ output: subtasks + Copy

Extension host (Node)
  ├─ jira.ts        → parse URL, optional GET issue
  ├─ gitLocal.ts    → scan workspace folders, collect diffs
  ├─ github.ts      → optional gh/API compare for current branches
  ├─ agent.ts       → LLM: plan subtasks + mark status + evidence
  └─ extension.ts   → register view/command, wire Run
```

### Core functions to implement
1. `getTicketContext(input)` → `{ key?, summary, description }`
2. `collectLocalChanges(workspaceFolders, baseBranch)` → per-repo diff summary
3. `collectGithubChanges(repos)` → optional PR/compare summary
4. `analyzeTask(ticket, evidence)` → `{ subtasks[], coverage }`
5. `formatForJira(result)` → copy-paste text

### LLM responsibilities
- Infer work breakdown from ticket text alone
- Map evidence → completed/incomplete
- Stay conservative: if unsure, mark **incomplete** and say why
- Keep titles short and Jira-friendly

---

## 7. Wednesday build plan

### Morning — MVP vertical slice
1. Add Activity Bar container + webview sidebar (`TaskSimply`).
2. Build simple panel UI: textarea, Run, results, Copy.
3. Implement local multi-repo git scanner (branch, status, diff vs `main`/`master`).
4. Wire OpenAI call with pasted description + local diff → JSON subtasks.
5. Render completed/incomplete + copy-to-clipboard.

**Demo checkpoint:** paste description on an unfinished branch → mostly incomplete; make a change → re-run → relevant item flips to completed.

### Afternoon — polish / differentiators
1. Jira URL read-only fetch.
2. GitHub optional path via `gh` (graceful fallback if unavailable).
3. Better multi-repo labeling in evidence (`oyster:`, `pearl:`, etc.).
4. Persist last result in webview state.
5. Harden prompts for consistent subtask titles across re-runs.
6. Package `.vsix` if time (`vsce package`) for easy sideload.

### Stretch (only if ahead)
- “Strict mode” vs “lenient mode”
- Export Markdown / Jira bullet formats
- Show raw evidence drawer
- Command Palette: `TaskSimply: Run on current ticket`

---

## 8. Demo script (2 minutes)

1. Open a multi-repo workspace (or TaskSimply + a sample dirty repo).
2. Open TaskSimply sidebar.
3. Paste a real Jira description/URL.
4. Run on a branch with little/no work → subtasks mostly **incomplete**.
5. Point at real local changes (or make a small matching edit).
6. Re-run → matching subtasks **completed**, leftovers still incomplete.
7. Copy output → paste into Jira.

Narrative: *“It plans the work from the ticket, then audits your local/GitHub changes like an agent with tools — no Jira write access required.”*

---

## 9. Dev commands

```powershell
cd C:\Users\USER\TaskSimply
npm install
npm run compile
# press F5 in Cursor → Extension Development Host
# Command palette smoke test: "Hello World"
```

Watch/build tasks:
- `npm run watch:esbuild`
- `npm run watch:tsc`
- Default build task runs both via `.vscode/tasks.json`

---

## 10. Definition of done (hackathon)

Must have:
- [ ] Sidebar icon + panel in editor
- [ ] Paste description and Run
- [ ] Local git scan (multi-folder if present)
- [ ] LLM-generated subtasks with completed/incomplete
- [ ] Copy for Jira

Should have:
- [ ] Jira URL fetch (read-only)
- [ ] GitHub optional scan via existing auth/`gh`
- [ ] Clear evidence lines per subtask

Nice to have:
- [ ] `.vsix` package
- [ ] Stable titles across re-runs
- [ ] Coverage summary (`2/5 complete`)

---

## 11. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Extension Host slow / timeout on F5 | Launch only TaskSimply folder (already set); avoid opening huge eassist workspace in the Host window |
| LLM invents different subtasks every run | Seed from previous output titles; instruct model to reuse titles when scoring |
| Huge diffs blow token limits | Summarize by file list + short hunks / truncated patch |
| No GitHub auth in some environments | Local-first; show “GitHub unavailable” without failing the run |
| Ticket text vague | Still produce best-effort plan; mark uncertain items incomplete |

---

## 12. Handoff notes for the builder

- Keep MVP personal and local — speed over platformization.
- Treat the LLM as a planner/auditor; treat git/`gh`/Jira-read as tools.
- Prefer boring reliable UX: one panel, one Run button, obvious statuses.
- Do not block the demo on Jira write permissions.
- If pressed for time, ship **description paste + local git + LLM + copy** first.

**Success looks like:** a teammate pastes a ticket, hits Run, and immediately gets useful Jira subtasks reflecting real code progress.
