import { Icon, type IconProps } from "./Icon";

/** Two overlapping tiles (Compare). Filled, it's the mark that queues a
 *  file for Compare (lib/heart's CompareMark). */
export function CompareIcon(props: IconProps) {
    return (
        <Icon viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" {...props}>
            <rect x="2.5" y="3" width="11" height="14" rx="3.5" />
            <rect x="10.5" y="7" width="11" height="14" rx="3.5" />
        </Icon>
    );
}
