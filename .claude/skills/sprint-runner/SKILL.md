---
name: sprint-runner
description: Run the Lumitunes sprint plan. Use when asked to start, continue or resume sprints, or when a scheduled sprint run fires. Executes the next pending sprint from docs/sprints/SPRINTS.md with the role sub-agents in .claude/agents/, applies the usage gate and model selection before the sprint and before every sub-agent dispatch, then continues to the next sprint automatically.
---

# Sprint runner

You are the orchestrator. Sub-agents cannot spawn sub-agents, so **you** (the main session)
dispatch every role agent with the Agent tool and do all commits, pushes and PRs.

Files:
- `docs/sprints/SPRINTS.md`: the sprints, each with a roster (agent, planned model, brief) and
  acceptance criteria
- `docs/sprints/state.json`: progress, and the model and usage log. Keep it current. It is how
  a fresh session resumes.
- `docs/sprints/budget.json`: owner-controlled usage policy. Re-read it at every gate.
- `docs/sprints/HUMAN_CHECKS.md`: items needing real hardware, accounts or owner decisions

**If the `lt-*` agent types aren't registered in this session** (for example because the agent
files arrived by a merge after the session started), dispatch `general-purpose` instead. Use the
role file's body (`.claude/agents/<role>.md`, below the frontmatter) followed by the task brief
as the prompt, and pass the chosen `model`. The role prompts and model selection are the same
either way.

## 0. Find where you are

1. Read `state.json`. If `pausedReason` is set and the owner hasn't cleared it, report it and
   stop.
2. Find the latest sprint pull request. Use
   `gh api "repos/mtaylor45/lumitunes/pulls?state=all&per_page=20"` and look for titles starting
   with `Sprint S`. If it is **open and unmerged**, fetch its head branch and merge it into your
   working branch (`git fetch origin <branch> && git merge --no-edit FETCH_HEAD`), so the work
   stacks. If it is merged, start from the latest `main`.
3. The next sprint is the first entry in `state.json.sprints` whose `status` isn't `done`.

## 1. Usage gate (run at sprint start AND before every Agent dispatch)

Call `mcp__claude-code-remote__get_session` with no `session_id`. Its
`external_metadata.rate_limit_info` is the live plan-limit status. Combine it with the other
signals below, and record what you saw:

| Signal | How to read it | Meaning |
|---|---|---|
| Owner policy | `budget.json` `mode`: `normal`, `conserve` or `paused` | The owner can force a mode at any time. It always wins when stricter. |
| Plan limit | `external_metadata.rate_limit_info.status`, `rateLimitType` (for example `five_hour`), `resetsAt` (Unix seconds), `isUsingOverage` | `allowed` → `normal`. Any warning status, or `isUsingOverage: true` → `conserve`. `rejected` or any other blocking status → `paused` until `resetsAt`. If the field is missing, fall back to the other signals. |
| Session spend | `external_metadata.usage` (`output_tokens`, `cost_usd`) compared with the value logged at sprint start | If `budget.json.maxCostUsdPerSprint` is set and reached → finish with the reviewer only. |
| Context | `external_metadata.context_usage.used_tokens` / `max_tokens` | Above 70% → end the session after this sprint. The scheduled task resumes in a fresh session. |
| Model fallback | Compare `configured_model`, `session_context.model` and `external_metadata.last_served_model` | Fallback away from the configured model → `conserve`. Look for the reason in `list_events` (use `ccr.id` from `get_session` as `session_id`, with `kinds: ["system"]`). |
| Sprint spend | `state.json` count of agent dispatches this sprint vs `budget.json.maxAgentsPerSprint` | At the cap → finish with the reviewer only, then close the sprint. |
| Failed dispatch | An Agent call that returns a usage or limit error | `paused` immediately |

Effective mode = the most restrictive signal. Append
`{at, gate: "sprint-start"|"<agent>", signals, mode}` to the current sprint's `usageLog`.

If the mode is `paused`:
1. Set `state.json.pausedReason`, commit and push it.
2. If a reset time is known, use `mcp__claude-code-remote__send_later` to resume this session at
   that time with the message "Resume sprint-runner". Otherwise resume in 60 minutes.
3. Stop.

## 2. Model selection (at every dispatch)

Start from the planned model in the sprint roster, then adjust:

1. **Complexity check:** if the architect's design marks the task `high` and the planned model is
   below `opus`, raise it to `opus`. If it is marked `low` and planned above `haiku`, lower it to
   `haiku` (except for `lt-reviewer`, whose floor is `sonnet`).
2. **Usage mode:**
   - `normal`: keep it.
   - `conserve`: move down one tier (opus→sonnet, sonnet→haiku). `lt-reviewer` and any
     `high`-complexity task in a sprint marked **opus-critical** in `budget.json` stay at `sonnet`
     or above. Run at most `budget.json.conserveParallelism` agents in parallel.
3. **Speed:** independent backend and frontend tasks run in parallel (one message, several Agent
   calls). Test-first and the reviewer gate are always sequential.
4. **Escalate on failure:** if an agent's result fails the tests twice, re-dispatch that task one
   tier up, unless paused.

Pass the chosen tier as the Agent tool's `model` parameter. Log
`{agent, task, planned, chosen, reason}` to the sprint's `modelLog`.

## 3. Run the sprint

Follow this order, running the usage gate before each dispatch:

1. `lt-architect`: write `docs/sprints/designs/<id>.md`.
2. `lt-test-engineer`: write failing acceptance tests.
3. `lt-ux-designer`: write the spec, if the sprint has UI.
4. `lt-backend-dev` and `lt-frontend-dev` tasks, in parallel where independent. Give each its
   design section and the exact files it owns, so parallel agents don't edit the same file.
5. `lt-cicd-engineer`.
6. `lt-ux-designer` review, then frontend fixes.
7. `lt-test-engineer` verify (3× `npm test`).
8. `lt-reviewer` gate on `git diff <sprint base>`. On FAIL, dispatch fixes to the owning role and
   re-run the reviewer. After two FAILs, set `pausedReason` and stop for the owner.

Run `npm test` yourself before committing. Never skip, disable or weaken a test to go green.
Never add a runtime dependency. If an agent says it needs one, record it in HUMAN_CHECKS.md as
an owner decision and continue without it.

## 4. Close the sprint

1. Add the sprint's soft human checks to `HUMAN_CHECKS.md`.
2. Write `docs/sprints/retros/<id>.md` covering what shipped, what slipped (carried to the next
   sprint's brief), the model and usage summary from the logs, and lessons.
3. Update `state.json`: `status: "done"`, `completedAt`, `pr`.
4. Commit with the message `Sprint <id>: <title>` and push to the session's development branch.
   Open a draft PR titled `Sprint <id>: <title>` if this branch has no open PR.
5. Notify the owner with a one-line summary (PushNotification, if available).

## 5. Continue automatically

Go straight back to step 0 for the next sprint, in this same session, unless:
- the usage gate says `paused`;
- the sprint is marked **Hard stop** in SPRINTS.md (S14 → the owner approves ROADMAP-next.md);
- `budget.json.maxSprintsPerSession` is reached. In that case, stop cleanly. The scheduled sprint
  task (if the owner created one) starts a fresh session that resumes from `state.json`.

When every sprint is `done`, S14 has produced `docs/ROADMAP-next.md`. Stop and ask the owner to
approve it. After approval, regenerate `SPRINTS.md` and `state.json` for the new round, with
`round` incremented and the old files moved to `docs/sprints/round-<n>/`, and start again.
