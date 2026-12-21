import type { Migration } from "../runner.ts";
import { migration0001 } from "./0001_issue_and_event.ts";
import { migration0002 } from "./0002_user_preference.ts";
import { migration0003 } from "./0003_issue_editing.ts";
import { migration0004 } from "./0004_gate.ts";
import { migration0005 } from "./0005_document_draft.ts";
import { migration0006 } from "./0006_document_commit.ts";
import { migration0007 } from "./0007_gate_snapshot.ts";
import { migration0008 } from "./0008_agent_run.ts";
import { migration0009 } from "./0009_agent_question.ts";
import { migration0010 } from "./0010_test_result.ts";
import { migration0011 } from "./0011_data_diff.ts";
import { migration0012 } from "./0012_pull_request.ts";
import { migration0013 } from "./0013_finding.ts";
import { migration0014 } from "./0014_finding_fix.ts";
import { migration0015 } from "./0015_deployment.ts";
import { migration0016 } from "./0016_risk_score.ts";
import { migration0017 } from "./0017_question_recommendation.ts";

/** Every migration, in order. Append new ones; never edit or reorder applied ones. */
export const MIGRATIONS: Migration[] = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
  migration0005,
  migration0006,
  migration0007,
  migration0008,
  migration0009,
  migration0010,
  migration0011,
  migration0012,
  migration0013,
  migration0014,
  migration0015,
  migration0016,
  migration0017,
];
