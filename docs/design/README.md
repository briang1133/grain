# Design reference

Seven screens were mocked up on a design canvas. Their source files are in `mockups/`. They are `.dc.html` design-canvas components: they depend on a canvas runtime (`support.js`) that is not in this repo, so they will not render if opened directly. Read them for layout, wording, states and the color tokens. Do not copy them into the app as code.

All content in the mockups is made-up sample data.

## Screens

| File | Screen | In MVP | What to take from it |
|---|---|---|---|
| `Main.dc.html` | Board | Yes (M1) | Six columns tagged with ADLC stage; card anatomy; blue means an agent is working, orange means waiting on a person; "Waiting on me" filter |
| `Prd.dc.html` | PRD | Yes (M1) | Sections; requirements with IDs and acceptance checks; coverage panel; "propose a change" reopens the TRD |
| `Issue.dc.html` | TRD | Yes (M1, M2) | Lifecycle strip; PRD/TRD/Evidence tabs; expandable model layout; open decision with agent recommendation; human gate; edit mode with commit bar |
| `Verify.dc.html` | Verify evidence | Yes (M2) | Ordered quality gates; data diff tiles; effect on reported numbers; SQL box; "accept and open PR" gate; who will see different numbers |
| `Catalog.dc.html` | Agents and skills | Read-only in M6 | Agents by ADLC stage; the five-part agent spec; AI does, human does, human decides |
| `Settings.dc.html` | Setup | First-run version in M6 | The eight connections; config as a file; who agents run as. Ignore the Snowflake switch for the MVP |
| `Loop.dc.html` | Production | No | Later release |

## Conventions the mockups establish

- Two status colors carry meaning everywhere: blue for agent activity, orange for anything waiting on a person. They are always paired with text, never color alone.
- Risk tier chips: Low, Medium, High risk.
- File paths, table names and IDs are shown in a monospace face.
- Every screen has a light and dark mode toggle in the header. Color tokens for both themes are defined at the top of each mockup's style block as CSS variables on `.grain` and `.grain.light`.
- In light mode, panels are white on a grey page with visible borders, and input fields are white with a strong border.

## Things the mockups show that the MVP changed

- The Setup mockup lists dbt as the transformation engine. The MVP engine is Lakeflow declarative pipelines.
- The TRD mockup's file paths are dbt-style (`models/mart/...sql`, `.yml`). In the MVP these are pipeline SQL under `pipelines/`.
- There are no mockups yet for metric view or dashboard issues. Their TRD layouts and Verify panels are described in M3 and M4.
