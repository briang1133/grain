# `.grain/`

Configuration for [Grain](https://github.com/briang1133/grain), the analytics development lifecycle app that works on this repo.

| File | What it holds |
|---|---|
| `grain.yml` | Platform, environments, warehouse, engine, secret references and asset paths. Format: Grain's `docs/config.md` |
| `policy.yml` | Risk tiers and the human gates each tier requires. A starting point until Grain's policy schema (Grain M5) |
| `agents/<name>.md` | One file per agent: Trigger, Input, Action, Output, Handoff, and optionally Who does what. Grain reads them from the default branch only, so work on an issue cannot change its own agent |
| `skills/<name>/SKILL.md` | The team's standards, one skill per folder: frontmatter with `name` and `description`, then one rule per `## <rule-id>: <title>` heading. The standards agent checks each changed model against them. Read from the default branch only, like the agents |

Grain reads these files; it never runs anything from them. Agents build only in per-issue dev schemas (`workspace.grain_dev_<issue>`) and never write to `dental_claims`. Changes to this folder go through pull requests like any other file.
