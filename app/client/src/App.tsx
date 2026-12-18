import { createBrowserRouter, RouterProvider } from "react-router";
import Activity from "./pages/Activity.tsx";
import Board from "./pages/Board.tsx";
import Catalog from "./pages/Catalog.tsx";
import Issue from "./pages/Issue.tsx";
import NewIssue from "./pages/NewIssue.tsx";
import Prd from "./pages/Prd.tsx";
import Trd from "./pages/Trd.tsx";
import Verify from "./pages/Verify.tsx";
import Setup from "./pages/Setup.tsx";
import Shell from "./Shell.tsx";

const router = createBrowserRouter([
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <Board /> },
      { path: "issues/new", element: <NewIssue /> },
      { path: "issues/:key", element: <Issue /> },
      { path: "issues/:key/prd", element: <Prd /> },
      { path: "issues/:key/trd", element: <Trd /> },
      { path: "issues/:key/verify", element: <Verify /> },
      { path: "issues/:key/activity", element: <Activity /> },
      { path: "agents", element: <Catalog /> },
      { path: "setup", element: <Setup /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
