import { createBrowserRouter, RouterProvider } from "react-router";
import Board from "./pages/Board.tsx";
import Setup from "./pages/Setup.tsx";
import Shell from "./Shell.tsx";

const router = createBrowserRouter([
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <Board /> },
      { path: "setup", element: <Setup /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
