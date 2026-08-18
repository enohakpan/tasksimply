# TaskSimply accuracy eval (5-ticket regression gate)

These tickets are the **anti-overfit suite**. After any agent/search/prompt change:

1. Run `npm run eval:tickets` (workspace must see `C:/Users/USER/eassist`, or set `EASSIST_ROOT`).
2. Require green checks on **all five** — not just the ticket you were tuning.
3. Manually skim `eval/last-report.json` subtask Where/status: would an engineer actually implement there?

| Key | Role in the suite |
|-----|-------------------|
| INT-2210 | Multi-repo scenario routing (Pearl/NCOT) |
| INT-2154 | Pearl HTML/render bug (not NCOT) |
| OR-518 | Oracle↔Oyster reporting query (tags) |
| OR-270 | Oracle HD time-logged reporting |
| OR-497 | Negative case — plan incomplete when feature absent |

```bash
npm run eval:tickets
npx tsx eval/run-eval.mts --only=OR-497,INT-2210
```

Fixtures: `jira-fixtures-raw.json` (Jira snapshot).  
Goldens: `goldens.json` (must-include / must-reject / status rules).
