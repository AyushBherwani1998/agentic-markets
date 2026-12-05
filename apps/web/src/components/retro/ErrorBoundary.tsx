"use client";

import { Component, type ReactNode } from "react";

/**
 * Keeps one panel's crash from taking down the whole desktop: shows the error
 * (so it can be reported) with a way out, instead of a blank app.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label: string; onReset?: () => void },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error(`[${this.props.label}]`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="flex flex-col gap-2 border-2 border-bar bg-white p-3 text-sm text-ink">
        <strong>{this.props.label} hit an error</strong>
        <code className="block max-h-40 overflow-auto bg-[#f4f2e8] p-2 text-xs break-words whitespace-pre-wrap">
          {this.state.error.message}
        </code>
        <div>
          <button
            type="button"
            className="rt-btn rt-press"
            onClick={() => {
              this.setState({ error: null });
              this.props.onReset?.();
            }}
          >
            {this.props.onReset ? "Close" : "Try again"}
          </button>
        </div>
      </div>
    );
  }
}
