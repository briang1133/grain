import { NavLink } from "react-router";

/** Tabs across an issue's screens. TRD and evidence arrive with their tasks. */
export default function IssueTabs({ issueKey }: { issueKey: string }) {
  return (
    <nav className="tabs" aria-label="Issue documents">
      <NavLink to={`/issues/${issueKey}`} end>
        Issue
      </NavLink>
      <NavLink to={`/issues/${issueKey}/prd`}>PRD</NavLink>
    </nav>
  );
}
