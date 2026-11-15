import { Card, CardContent, CardHeader, CardTitle } from "@databricks/appkit-ui/react";
import { useEffect, useState } from "react";

type Hello = {
  user: string | null;
  commit: string;
  lakebase: { ok: boolean; role?: string; error?: string };
  engines: string[];
  database: { state: string; version?: number; error?: string };
};

export default function App() {
  const [hello, setHello] = useState<Hello | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/hello")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setHello)
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <main className="mx-auto max-w-2xl p-8">
      <Card>
        <CardHeader>
          <CardTitle>Grain</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {error && <p>Could not reach the server: {error}</p>}
          {!hello && !error && <p>Loading…</p>}
          {hello && (
            <>
              <p>Signed in as {hello.user ?? "unknown"}.</p>
              <p>Commit {hello.commit}.</p>
              <p>Engines: {hello.engines.join(", ")}.</p>
              <p>
                Database:{" "}
                {hello.database.state === "ready"
                  ? `version ${hello.database.version}`
                  : hello.database.state === "failed"
                    ? `migration failed: ${hello.database.error}`
                    : "migrating…"}
              </p>
              <p>
                Lakebase:{" "}
                {hello.lakebase.ok ? `connected as ${hello.lakebase.role}` : `error: ${hello.lakebase.error}`}
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
