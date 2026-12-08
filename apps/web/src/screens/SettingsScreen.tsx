import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { ChevronLeft } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { AiSection } from "@/components/settings/AiSection";
import { NameField, TokenField } from "@/components/settings/fields";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { TokensSection } from "@/components/settings/TokensSection";
import { ToolServersSection } from "@/components/settings/ToolServersSection";
import { checkToken, errorMessage, signOut } from "@/lib/api";
import { authStore } from "@/lib/stores/auth";
import { aiSettingsQuery } from "@/lib/queries/ai-settings";
import { toolServersQuery } from "@/lib/queries/tool-servers";
import { settingsBackTo } from "@/lib/settings-nav";
import { cleanName, settingsStore } from "@/lib/stores/settings";
import { useStore } from "@/lib/stores/store";
import { toast } from "@/lib/stores/toast";
import { cn } from "@/lib/utils";

/**
 * Settings, one page (decision 45): You (the name in the change log),
 * Access (the token), AI (the assistant's provider) and Tool servers (the
 * assistant's outside tools, decision 53). `/settings/ai` and
 * `/settings/tools` open it at that section. The back link returns to the page Settings
 * was opened from, or to the trips.
 *
 * Signed in (decisions 51 and 52): You shows who is signed in, with Sign
 * out; Access tokens takes the place of Access (the shared token is not
 * accepted then); AI and Tool servers only read for someone who is not an
 * admin.
 */
export function SettingsScreen({ section }: { section?: "ai" | "tools" }) {
  const location = useLocation();
  const navigate = useNavigate();
  const backTo = settingsBackTo(location.state);
  const aiHeading = useRef<HTMLHeadingElement>(null);
  const toolsHeading = useRef<HTMLHeadingElement>(null);
  // Signed in (decision 51), the name comes from the sign-in and there is no
  // shared token: You shows who is signed in, with Sign out.
  const signedIn = useStore(authStore, (s) => s.mode === "oidc");
  const isAdmin = useStore(authStore, (s) => s.user?.isAdmin ?? false);

  // A section's place is only known once the sections above it are loaded;
  // scrolling before then would stop short of it.
  const aiSettled = useQuery(aiSettingsQuery).status !== "pending";
  const toolsSettled = useQuery(toolServersQuery).status !== "pending";
  const arrived = useRef<string | null>(null);

  // A new page starts at its top, not where the trip was scrolled to; on
  // /settings/ai or /settings/tools that section's heading is at the top
  // instead, with focus (so a screen reader starts there too). Once per arrival.
  useEffect(() => {
    if (arrived.current === location.key) return;
    if (!section) {
      arrived.current = location.key;
      window.scrollTo(0, 0);
      return;
    }
    if (!aiSettled || (section === "tools" && !toolsSettled)) return;
    arrived.current = location.key;
    const heading = (section === "ai" ? aiHeading : toolsHeading).current;
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
  }, [section, location.key, aiSettled, toolsSettled]);

  const back = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    // Opened from a page in this tab: step back to it, as the browser's own
    // back button would (its scroll position included). Otherwise (a
    // reload in a new tab, a typed address) go to it without a new entry.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    const from = (location.state as { from?: unknown } | null)?.from;
    if (from === backTo && idx > 0) navigate(-1);
    else navigate(backTo, { replace: true });
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 w-full max-w-xl items-center gap-1 px-2 md:max-w-2xl md:px-5">
          <a href={backTo} onClick={back} aria-label="Back" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "text-muted-foreground")}>
            <ChevronLeft className="size-5" />
          </a>
          <h1 className="min-w-0 flex-1 truncate font-display text-xl">Settings</h1>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-10 px-5 pt-8 pb-24 md:max-w-2xl md:px-8">
        {signedIn ? (
          <>
            <SignedInSection />
            <TokensSection />
          </>
        ) : (
          <>
            <YouSection />
            <AccessSection />
          </>
        )}
        <AiSection headingRef={aiHeading} readOnly={signedIn && !isAdmin} />
        <ToolServersSection headingRef={toolsHeading} readOnly={signedIn && !isAdmin} />
        <p className="border-t pt-8 text-sm text-muted-foreground">The theme follows your device&rsquo;s light or dark setting.</p>
      </main>
    </div>
  );
}

/** Who is signed in, and signing out (sign-in mode). */
function SignedInSection() {
  const id = useId();
  const client = useQueryClient();
  const user = useStore(authStore, (s) => s.user);
  const [busy, setBusy] = useState(false);

  const out = async () => {
    setBusy(true);
    try {
      await signOut();
      client.clear();
      authStore.signedOut();
    } catch (err) {
      toast.error(errorMessage(err, "Signing out did not work."));
      setBusy(false);
    }
  };

  return (
    <SettingsSection id={id} title="You" note="Your name and username come from your account, so they are changed there.">
      <div className="flex flex-col gap-4">
        <p>
          Signed in as <span className="font-medium">{user?.displayName}</span>{" "}
          <span className="text-muted-foreground">({user?.username})</span>
        </p>
        <Button variant="outline" className="w-full sm:w-auto sm:self-start" disabled={busy} onClick={() => void out()}>
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </SettingsSection>
  );
}

/** Your name, as the change log shows it; on this device only. */
function YouSection() {
  const id = useId();
  const saved = useStore(settingsStore, (s) => s.name);
  const [name, setName] = useState(saved);
  const changed = cleanName(name) !== "" && cleanName(name) !== saved;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!changed) return;
    settingsStore.saveName(name);
    setName(cleanName(name));
    toast.info("Your name is saved");
  };

  return (
    <SettingsSection id={id} title="You" note="Your name and the access token below are kept on this device only.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <NameField value={name} onChange={setName} />
        <Button type="submit" className="w-full sm:w-auto sm:self-start" disabled={!changed}>
          Save
        </Button>
      </form>
    </SettingsSection>
  );
}

/**
 * The access token. What is typed is tried against the server before it is
 * saved, so a mistyped token is refused here, in a sentence, instead of
 * locking the app behind the token prompt. Save is always there: with the
 * saved token unchanged it only checks it.
 */
function AccessSection() {
  const id = useId();
  const client = useQueryClient();
  const saved = useStore(settingsStore, (s) => s.token);
  const [token, setToken] = useState(saved);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (checking) return;
    setChecking(true);
    setProblem(null);
    try {
      if (!(await checkToken(token))) {
        setProblem(
          token.trim()
            ? "The server refused this token. The saved one is still in use."
            : "This server needs a token. The saved one is still in use.",
        );
      } else if (token.trim() === saved) {
        toast.info("The server accepts this token");
      } else {
        settingsStore.saveToken(token);
        setToken(token.trim());
        // Anything refused with the old token loads again.
        void client.invalidateQueries();
        toast.info("The access token is saved");
      }
    } catch (err) {
      setProblem(`${errorMessage(err)} The saved token is still in use.`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <SettingsSection id={id} title="Access">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <TokenField
          value={token}
          onChange={(value) => {
            setToken(value);
            setProblem(null);
          }}
          invalid={problem !== null}
        />
        {problem ? (
          <p role="alert" className="text-sm text-attention">
            {problem}
          </p>
        ) : null}
        <Button type="submit" className="w-full sm:w-auto sm:self-start" disabled={checking}>
          {checking ? "Checking…" : "Save"}
        </Button>
      </form>
    </SettingsSection>
  );
}
