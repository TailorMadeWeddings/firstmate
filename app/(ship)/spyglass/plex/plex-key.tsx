"use client";

import { Check, Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { makePlexKey } from "../actions";

/** Making the Plex Mac's key. It's shown once. */
export function PlexKey({ linked }: { linked: boolean }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  const make = () => {
    if (linked && !window.confirm("Make a new key? The old one stops working, so run setup again on the Plex Mac with the new one.")) return;
    startTransition(async () => {
      const made = await makePlexKey();
      setKey("key" in made ? made.key : null);
      setError("error" in made ? made.error : null);
      setCopied(false);
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <Button size="sm" variant="secondary" className="self-start" onClick={make} disabled={pending}>
        {linked ? "New key" : "Make a key"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {key && (
        <div className="flex flex-col gap-2 rounded-xl bg-muted/60 p-3">
          <p className="text-sm font-medium">Your key. Copy it now: it won&apos;t be shown again.</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-background px-2 py-1.5 text-xs">{key}</code>
            <Button size="sm" variant="secondary" aria-label="Copy the key" onClick={() => navigator.clipboard.writeText(key).then(() => setCopied(true))}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
