import { createBrowserRouter, RouterProvider } from "react-router";
import Board from "./pages/Board.tsx";
import Issue from "./pages/Issue.tsx";
import NewIssue from "./pages/NewIssue.tsx";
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
      { path: "setup", element: <Setup /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
