# TaskSimply

Personal VS Code / Cursor extension that turns a Jira ticket into copy-pasteable subtasks, then scores each one against local (and optional GitHub) code changes.

## Quick start

1. Ensure `.env` has `OPENAI_API_KEY` (optional: Jira + `GIT_BASE_BRANCH`).
2. `npm install` then `npm run compile`
3. Press **F5** to launch the Extension Development Host
4. Open the **TaskSimply** Activity Bar icon
5. Paste a Jira URL or description → **Run** → **Copy**

## What it does

- Infers a sensible subtask breakdown from the ticket text
- Scans all workspace git repos for branch / status / diffs vs `main`/`master`
- Optionally uses `gh` for PR/compare context when authenticated
- Marks each subtask **completed**, **partial**, or **incomplete** with short evidence
- Does **not** write to Jira (copy-paste only)

## Settings

| Setting | Purpose |
|---|---|
| `tasksimply.openaiApiKey` | OpenAI key (or `OPENAI_API_KEY` in `.env`) |
| `tasksimply.openaiModel` | Default `gpt-4o-mini` |
| `tasksimply.jiraBaseUrl` / `jiraEmail` / `jiraApiToken` | Read-only Jira URL fetch |
| `tasksimply.gitBaseBranch` | Preferred compare base (default `main`) |
| `tasksimply.enableGithubScan` | Toggle optional `gh` scan |

## Commands

- `TaskSimply: Open Panel`
- `TaskSimply: Run on Ticket Input`
- `TaskSimply: Copy Last Result`
