"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { authClient, useSession } from "@/lib/auth-client";

// What the callback adds to the return address when Google refuses.
const ERROR_PARAMS = ["error", "error_description"];

/** This page's own address, without what a failed attempt left on it. */
function returnPath(): string {
  const params = new URLSearchParams(window.location.search);
  ERROR_PARAMS.forEach((name) => params.delete(name));
  return `${window.location.pathname}${params.size ? `?${params}` : ""}`;
}

/** Where a restricted share sends an account that signed up with a password:
 * an invite counts for a proven address, and connecting the Google account
 * that holds the address proves it. Google returns here, and the share opens
 * when the account is on its list. */
export function ConfirmShareEmail() {
  const t = useTranslations("share.confirm");
  const { data: session } = useSession();
  const refused = useSearchParams().has("error");
  const [step, setStep] = useState<"idle" | "leaving" | "unreachable">("idle");

  const connect = async () => {
    setStep("leaving");
    const here = returnPath();
    try {
      const { error } = await authClient.linkSocial({ provider: "google", callbackURL: here, errorCallbackURL: here });
      if (error) {
        setStep("unreachable");
      }
    } catch {
      setStep("unreachable");
    }
  };

  const problem = step === "unreachable" ? t("unreachable") : refused && step === "idle" ? t("refused") : null;
  return (
    <div className="flex max-w-sm flex-col items-center gap-3 text-center">
      <p className="text-sm text-muted-foreground">{t("prompt")}</p>
      {session?.user.email ? <p className="text-sm font-medium break-all">{session.user.email}</p> : null}
      <Button onClick={() => void connect()} disabled={step === "leaving"} aria-busy={step === "leaving"}>
        {t("connect")}
      </Button>
      {problem ? <p role="alert" className="text-sm">{problem}</p> : null}
    </div>
  );
}
