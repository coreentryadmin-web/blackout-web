"use client";

import dynamic from "next/dynamic";
import { clsx } from "clsx";
import { PageShell } from "@/components/ui";
import { NightHawkDeskThemeProvider } from "@/features/nighthawk/components/NightHawkDeskThemeProvider";
import { NightHawkLoadingSkeleton } from "@/features/nighthawk/components/NightHawkLoadingSkeleton";
import { useIosNativeShell } from "@/hooks/useIosNativeShell";
import type { NightHawkSeedProps } from "@/features/nighthawk/lib/nighthawk-seed-props";

// Night Hawk is 0DTE-only: the Command screen (Mag 7 radar + 0DTE plays) replaces the
// old 0DTE / Swings / Legacy feed.
const NightHawkCommand = dynamic(
  () =>
    import("@/features/nighthawk/components/command/NightHawkCommand").then((m) => m.NightHawkCommand),
  {
    ssr: false,
    loading: () => <NightHawkLoadingSkeleton />,
  }
);

/** /nighthawk page frame — radar ambient + v2 column polish. */
export function NighthawkPageShell(_props: { seed?: NightHawkSeedProps | null }) {
  const nativeShell = useIosNativeShell();

  return (
    <NightHawkDeskThemeProvider>
      <PageShell
        fullBleed
        contentClassName={clsx(
          nativeShell
            ? "nighthawk-page-content-native !py-0"
            : "nighthawk-page-content !py-0"
        )}
        className={clsx(
          "ios-native-page ios-native-page-nighthawk nh-v2-page nighthawk-page-shell",
          // Never "nighthawk-page-shell-fill": that locks the page to one screen, for a deck whose
          // panes scroll by themselves. This page is longer than a screen and has no such panes.
          nativeShell && "nighthawk-page-shell-native"
        )}
      >
        <div
          className={clsx(
            "nighthawk-page-root flex max-w-none flex-col",
            nativeShell
              ? "nighthawk-page-inner-native min-h-[calc(100dvh-var(--ios-header-offset)-var(--ios-tab-offset))]"
              : "px-2 py-1 md:px-2 md:py-1.5"
          )}
        >
          {/* PageHeader removed — view toggle identifies the desk. */}
          <NightHawkCommand />
        </div>
      </PageShell>
    </NightHawkDeskThemeProvider>
  );
}
