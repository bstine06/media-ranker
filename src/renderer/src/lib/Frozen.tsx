import { memo, type ReactNode } from "react";

// A hidden view's big part (Browse's grid) left as it was while hidden:
// changes made in another view (each no in a pass's auto-scroll) don't
// re-render it there. It catches up on showing again.

/** `render()`'s result, not called again while `frozen`. */
export const Frozen = memo(
    function Frozen({ render }: { frozen: boolean; render: () => ReactNode }): JSX.Element {
        return <>{render()}</>;
    },
    (_before, next) => next.frozen,
);
