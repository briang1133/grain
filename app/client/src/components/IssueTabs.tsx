import { NavLink } from "react-router";

/** Tabs across an issue's screens. */
export default function IssueTabs({ issueKey }: { issueKey: string }) {
  return (
    <nav className="tabs" aria-label="Issue documents">
      <NavLink to={`/issues/${issueKey}`} end>
        Issue
      </NavLink>
      <NavLink to={`/issues/${issueKey}/prd`}>PRD</NavLink>
      <NavLink to={`/issues/${issueKey}/trd`}>TRD</NavLink>
      <NavLink to={`/issues/${issueKey}/verify`}>Verify</NavLink>
      <NavLink to={`/issues/${issueKey}/activity`}>Activity</NavLink>
    </nav>
  );
}
