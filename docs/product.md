# Product

## The idea

Software teams are building "software factories": an issue tracker where agents carry each issue through triage, spec, implementation and review, and people approve. Grain is that idea rebuilt for analytics work, where the hard part is not whether code runs but whether the numbers are right.

The goal is for the board, the PRD, the TRD and the verify evidence to be where an analytics engineer spends most of the working day, entirely in the browser, with no command line or editor setup.

## Who uses it

The dbt Labs description of the ADLC treats these as hats a person wears, not job titles.

| Hat | What they do in Grain |
|---|---|
| Engineer | Owns issues, approves designs and evidence, edits specs and code |
| Analyst | Raises requests, answers requirement questions, checks numbers |
| Decision-maker | Signs off requirements for work that changes what they see |

The MVP serves the engineer. Requester and decision-maker views come later.

## The lifecycle

Grain follows the eight ADLC stages. The MVP covers the change side.

| Board column | ADLC stage | Who does the work | In MVP |
|---|---|---|---|
| Inbox | Intake | Triage agent sorts and sizes | Manual create only |
| Requirements | Plan | Agent drafts the PRD with the requester | Yes |
| Tech design | Plan | Agent turns the PRD into a TRD and task plan | Yes |
| Build | Develop | Agent codes on a branch, builds in a dev schema | Yes |
| Verify | Test | Tests, data diff, evidence pack | Yes |
| Review and ship | Deploy | Reviewer agent, then a person merges | Yes |
| Production page | Operate, Observe, Discover, Analyze | Signals that loop back to the inbox | No |

## Principles

1. Everything is a file. PRD, TRD, task plan, policy, agents and skills live in Git next to the code they describe. The board is a view over the repo and the warehouse.
2. Requirements carry IDs. Each PRD requirement has an ID (R1, R2). The TRD must cover every ID, and every test in the evidence pack points back to one. Changing a signed-off PRD marks the affected TRD sections stale and resets design approval.
3. Verification is the product. Code that compiles and passes tests can still produce wrong numbers. Verify produces an evidence pack: tests, a data diff between prod and the dev schema, the effect on reported metrics, and cost.
4. Risk is computed, not guessed. The tier comes from lineage (downstream models, dashboards, governed metrics, sensitive data) and from which layer the change touches. Rules live in a policy file in the repo.
5. Humans decide, agents do. Separate "AI does", "human does" and "human decides" for every stage. People approve at gates set by the risk tier.
6. Standards live in skills. A team's conventions are written once as skills that agents load, not remembered by each engineer.
7. Auditable always. Every agent action and human override is logged on the issue.

## Human gates by risk tier

| Tier | Approve design | Accept evidence | Approve pull request |
|---|---|---|---|
| Low | No | No | No, merges after CI |
| Medium | No | No | Yes |
| High | Yes | Yes | Yes |

## Quality gates in Verify

Run in strict order, each by a separate agent. Each leaves findings; a single fix agent applies them one at a time so changes do not collide.

1. Tests
2. Data diff
3. Cost and run time
4. Standards (naming, docs, style)
5. Sensitive data scan
6. Requirement coverage

## Sources that shaped this

- dbt Labs, "The Analytics Development Lifecycle": https://www.getdbt.com/resources/the-analytics-development-lifecycle
- Levi Strauss at GitHub Universe, "17 Agents, One SDLC": https://www.youtube.com/watch?v=-GpxKKgoWWg
- Warp, software factory overview: https://docs.warp.dev/platform/software-factory.md
- Linear, assign and delegate issues: https://linear.app/docs/assigning-issues
