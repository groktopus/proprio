import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { useTouchedInboxPages } from "@/hooks/useTouchedInboxPages";

export function TouchedInboxPageControls({ query, loadOlder }: Pick<ReturnType<typeof useTouchedInboxPages>, "query" | "loadOlder">) {
  const loadFailed = query.isFetchNextPageError;
  const refreshFailed = query.isRefetchError && !loadFailed;
  const canContinue = query.hasNextPage || refreshFailed;
  const blocked = query.isFetchingNextPage || (refreshFailed && query.isFetching);
  const statusRef = useRef<HTMLSpanElement>(null);
  const buttonHadFocus = useRef(false);
  useLayoutEffect(() => {
    if (!canContinue && buttonHadFocus.current) {
      statusRef.current?.focus({ preventScroll: true });
      buttonHadFocus.current = false;
    }
  }, [canContinue]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span ref={statusRef} tabIndex={canContinue ? undefined : -1} role="status" className="text-sm text-muted-foreground">
        {query.isFetchingNextPage ? "Loading older tasks…"
          : loadFailed ? "Couldn’t load older tasks."
          : refreshFailed ? "Couldn’t refresh tasks."
          : !canContinue ? "No more older tasks." : ""}
      </span>
      {canContinue && (
        <Button
          variant="outline"
          size="sm"
          aria-disabled={blocked}
          onFocus={() => { buttonHadFocus.current = true; }}
          onBlur={() => { buttonHadFocus.current = false; }}
          onClick={() => {
            if (blocked) return;
            if (refreshFailed) void query.refetch({ cancelRefetch: false });
            else loadOlder();
          }}
        >
          {loadFailed ? "Retry loading older tasks" : refreshFailed ? "Retry refresh" : "Load older tasks"}
        </Button>
      )}
    </div>
  );
}
