import { useEffect, useState } from "react";
import { api } from "./api.ts";

/** The signed-in user's email, or null until known. */
export function useMe(): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    api
      .me()
      .then((me) => setEmail(me.email))
      .catch(() => setEmail(null));
  }, []);
  return email;
}
