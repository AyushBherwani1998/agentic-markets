import type { ReactNode } from "react";
import { PixelIcon } from "./PixelIcon";

/**
 * Full-screen frame shared by the log-on, setup and "welcome" screens:
 * dark blue top bar, blue field, dark blue bottom bar. With `left` and `right`
 * it lays out the classic split: logo + prompt on the left, a divider, and
 * tiles on the right. Stacks on narrow screens.
 */
export function LogOnShell({
  left,
  right,
  children,
  topRight,
  bottomLeft,
  bottomRight,
}: {
  left?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  topRight?: ReactNode;
  bottomLeft?: ReactNode;
  bottomRight?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh w-full flex-col bg-field text-white">
      <header className="rt-bar-top flex min-h-[72px] items-center gap-3 px-4 sm:min-h-[88px] sm:px-10">
        {topRight ? (
          <>
            <PixelIcon name="logo" size={32} />
            <span className="text-2xl font-bold">JobHook</span>
            <span className="flex-1" />
            <span className="text-right text-base text-on-bar">{topRight}</span>
          </>
        ) : null}
      </header>

      <main className="relative flex flex-1 flex-col overflow-x-hidden">
        {/* stepped light glow, top-left */}
        <div aria-hidden className="pointer-events-none absolute top-0 left-0 hidden h-[300px] w-[520px] bg-field-light/60 md:block" />
        <div aria-hidden className="pointer-events-none absolute top-0 left-0 hidden h-[180px] w-[360px] bg-field-light/60 md:block" />

        {left !== undefined || right !== undefined ? (
          <div className="relative mx-auto flex w-full max-w-6xl flex-1 flex-col items-stretch justify-center gap-8 px-4 py-10 md:flex-row md:items-center md:gap-0 md:px-10">
            <div className="flex flex-col items-start gap-4 md:w-1/2 md:items-end md:pr-12 md:text-right">
              {left}
            </div>
            <div aria-hidden className="h-[3px] w-full bg-divider md:h-[440px] md:w-[3px]" />
            <div className="flex flex-col gap-3 md:w-1/2 md:pl-10">{right}</div>
          </div>
        ) : (
          <div className="relative flex flex-1 flex-col">{children}</div>
        )}
      </main>

      <footer className="rt-bar-bottom flex min-h-[80px] flex-wrap items-center justify-between gap-4 px-4 py-3 sm:min-h-[90px] sm:px-10">
        <div>{bottomLeft}</div>
        <div className="max-w-xl text-right text-base leading-5 text-on-bar">{bottomRight}</div>
      </footer>
    </div>
  );
}

/** Big logo + product name used on the left side of the split. */
export function LogOnBrand({ prompt }: { prompt?: ReactNode }) {
  return (
    <>
      <div className="flex items-center gap-4">
        <PixelIcon name="logo" size={64} />
        <h1 className="rt-shadow-text m-0 text-5xl leading-none font-bold sm:text-6xl">JobHook</h1>
      </div>
      {prompt ? <p className="m-0 text-xl leading-7 sm:text-2xl">{prompt}</p> : null}
    </>
  );
}
