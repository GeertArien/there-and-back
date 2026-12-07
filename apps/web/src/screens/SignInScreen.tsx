import { Button } from "@/components/ui/button";
import { signIn } from "@/lib/stores/auth";

/**
 * What a server that signs people in shows before anyone has: the name and
 * one button. The identity provider does the rest and sends the browser
 * back to the page it was on.
 */
export function SignInScreen() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-6 pb-24">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-3xl">There &amp; Back</h1>
        <p className="text-muted-foreground">Sign in to see your trips.</p>
      </div>
      <Button className="w-full" onClick={() => signIn()}>
        Sign in
      </Button>
    </main>
  );
}
