"use client";

import { useEffect, useRef } from "react";
import { clsx } from "clsx";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import {
  VECTOR_BOARD_REASON_OPTIONS,
  type VectorBoardStatusFilter,
  type VectorBoardTierFilter,
} from "@/features/nighthawk/lib/vector-board-filters";
import type { VectorClosureReasonFilter } from "@/features/nighthawk/lib/vector-pick-log-board-utils";

const STATUS_OPTIONS: { id: VectorBoardStatusFilter; label: string }[] = [
  { id: "all", label: "All status" },
  { id: "open", label: "Open" },
  { id: "winner", label: "Winners" },
  { id: "runner", label: "Runners" },
  { id: "caution", label: "Caution" },
  { id: "closed", label: "Closed" },
  { id: "invalidated", label: "Stressed" },
];

const TIER_OPTIONS: { id: VectorBoardTierFilter; label: string }[] = [
  { id: "all", label: "All tiers" },
  { id: "elite", label: "Elite" },
  { id: "standard", label: "Standard" },
];

export function VectorBoardFiltersDrawer({
  open,
  onOpenChange,
  activeCount,
  statusFilter,
  onStatusFilterChange,
  tierFilter,
  onTierFilterChange,
  reasonFilter,
  onReasonFilterChange,
  showReasonFilter,
  onClear,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeCount: number;
  statusFilter: VectorBoardStatusFilter;
  onStatusFilterChange: (f: VectorBoardStatusFilter) => void;
  tierFilter: VectorBoardTierFilter;
  onTierFilterChange: (f: VectorBoardTierFilter) => void;
  reasonFilter: VectorClosureReasonFilter;
  onReasonFilterChange: (f: VectorClosureReasonFilter) => void;
  showReasonFilter: boolean;
  onClear: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // BUG FIX (2026-11-14 a11y sweep): this panel is `role="dialog"` but, unlike its exact sibling
  // `VectorAlertsBell` (same "anchored popover behind a trigger button, click-outside closes it"
  // shape), it had no focus trap and no focus restoration — only a bare `keydown` listener for
  // Escape. Tab walked straight out of the open panel into the rest of the board behind it, and
  // closing via Escape (or a filter click) left focus wherever it happened to land instead of
  // returning it to the "Filters" trigger button. Swapped the ad-hoc Escape listener for the same
  // shared `useFocusTrap` hook VectorAlertsBell uses, with the same `lockScroll: false` (a small
  // anchored panel, not a full-page modal).
  useFocusTrap(panelRef, {
    active: open,
    onEscape: () => onOpenChange(false),
    lockScroll: false,
  });

  // Click-outside-to-close — unchanged, same pattern as Select.tsx's own dropdown.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onOpenChange(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, onOpenChange]);

  return (
    <div className="vector-board-filters" ref={rootRef}>
      <button
        type="button"
        className={clsx("vector-board-filters-trigger", open && "is-open", activeCount > 0 && "has-active")}
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <span className="vector-board-filters-icon" aria-hidden>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M1.5 2.5h9M3 6h6M4.5 9.5h3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
          </svg>
        </span>
        Filters
        {activeCount > 0 ? <span className="vector-board-filters-badge tabular-nums">{activeCount}</span> : null}
      </button>
      {open ? (
        <div
          ref={panelRef}
          className="vector-board-filters-panel"
          role="dialog"
          aria-label="Vector board filters"
          tabIndex={-1}
        >
          <div className="vector-board-filters-section">
            <span className="vector-board-filters-heading">Status</span>
            <div className="vector-board-filters-grid">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={clsx("vector-board-filter-chip", statusFilter === opt.id && "is-active")}
                  onClick={() => onStatusFilterChange(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="vector-board-filters-section">
            <span className="vector-board-filters-heading">Tier</span>
            <div className="vector-board-filters-grid">
              {TIER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={clsx("vector-board-filter-chip", tierFilter === opt.id && "is-active")}
                  onClick={() => onTierFilterChange(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          {showReasonFilter ? (
            <div className="vector-board-filters-section">
              <span className="vector-board-filters-heading">Close reason</span>
              <div className="vector-board-filters-grid">
                {VECTOR_BOARD_REASON_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={clsx("vector-board-filter-chip", reasonFilter === opt.id && "is-active")}
                    onClick={() => onReasonFilterChange(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {activeCount > 0 ? (
            <button type="button" className="vector-board-filters-clear" onClick={onClear}>
              Clear all filters
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
