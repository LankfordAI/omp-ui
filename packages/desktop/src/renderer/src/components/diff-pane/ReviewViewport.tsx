import { Component, type ReactNode, type RefObject } from "react";
import type { ReviewSnapshot } from "@omp-ui/core/native-share-review";

interface Props {
  canvas: RefObject<HTMLDivElement | null>;
  snapshot?: ReviewSnapshot;
  children: ReactNode;
}

type Anchor = { row: HTMLElement; top: number } | null;

/** Read before React changes the DOM, not from an effect after layout. Only
 * compensate for published updates; local jumps and folding own their scroll. */
export class ReviewViewport extends Component<Props, unknown, Anchor> {
  getSnapshotBeforeUpdate(prev: Props): Anchor {
    const canvas = this.props.canvas.current;
    if (!canvas || canvas.scrollTop === 0 || prev.snapshot === this.props.snapshot) return null;
    const top = canvas.getBoundingClientRect().top;
    const rows = canvas.querySelectorAll<HTMLElement>("[data-review-row], [data-review-thread]");
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid]!.getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const row = rows[lo];
    return row ? { row, top: row.getBoundingClientRect().top } : null;
  }

  componentDidUpdate(_props: Props, _state: unknown, anchor?: Anchor) {
    const canvas = this.props.canvas.current;
    if (canvas && anchor && canvas.contains(anchor.row)) {
      canvas.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    }
  }

  render() {
    return <div ref={this.props.canvas} className="min-h-0 flex-1 overflow-y-auto p-3">{this.props.children}</div>;
  }
}
