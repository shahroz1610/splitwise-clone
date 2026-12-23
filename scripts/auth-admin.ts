import { SetupError, type LocalStack } from "./local-stack";
import { emailedCode } from "./mailbox";

/** The parts of the local Auth admin API that the seed and the tests need. */
export function authAdmin(stack: LocalStack) {
  return {
    /** Create an account that can sign in straight away. False if the address is taken. */
    async createUser({ email, password, name }: { email: string; password: string; name: string }): Promise<boolean> {
      const res = await fetch(`${stack.apiUrl}/auth/v1/admin/users`, {
        method: "POST",
        headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}`, "content-type": "application/json" },
        body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { name } }),
      });
      if (res.ok) return true;
      const body = (await res.json().catch(() => ({}))) as { error_code?: string };
      if (body.error_code === "email_exists") return false;
      throw new Error(`Could not create ${email}: ${res.status} ${JSON.stringify(body)}`);
    },

    /**
     * Wait until sign-up emails contain a code. Auth starts before it can load the templates in supabase/templates, and for
     * about ten seconds it sends its own emails, which only have a link. Found out by signing up throwaway accounts.
     */
    async waitForEmailCodes() {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const email = `startup-check-${crypto.randomUUID()}@example.com`;
        const res = await fetch(`${stack.apiUrl}/auth/v1/signup`, {
          method: "POST",
          headers: { apikey: stack.anonKey, "content-type": "application/json" },
          body: JSON.stringify({ email, password: crypto.randomUUID() }),
        }).catch(() => null);
        if (res?.ok) {
          const { id } = (await res.json()) as { id: string };
          const code = await emailedCode(stack, email).catch(() => null);
          await fetch(`${stack.apiUrl}/auth/v1/admin/users/${id}`, {
            method: "DELETE",
            headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}` },
          });
          if (code) return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new SetupError("Supabase Auth isn't sending sign-up codes. Try `bun run db:stop`, then `bun run db:start`.");
    },
  };
}
